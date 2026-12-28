// Tab identity and autosave bookkeeping for meowmd.
//
// States: a tab owns at most one slot (a tab id), and writes only the slot
// whose lease carries its own token.
//
// | state                               | stored                         | on screen   | a reload finds                        |
// | empty storage, new tab              | nothing                        | sample      | sample                                |
// | saved doc, no live page             | content/title/mtime, no lease  | that doc    | same slot, lease claimed              |
// | saved doc, live page owns its slot  | doc + other token's lease      | that doc    | same text, copy on first save         |
// | duplicate tab (copied session id)   | same as above                  | that doc    | same text, copy on first save         |
// | owner asleep past ten minutes       | doc + owner's lease            | owner's doc | same slots; the owner keeps its lease |
// | owner crashed (lease left behind)   | doc + dead token's lease       | that doc    | treated as owned by a page; copy on save |
// | storage full or nearly full         | doc still readable             | saved doc   | saved doc + not-saved notice          |
// | localStorage blocked                | nothing readable               | sample      | sample + not-saved notice             |
// | sessionStorage blocked              | doc in localStorage            | doc         | doc via window.name / newest saved    |
// | version before this one             | meowmd_{content,title,mtime}_<id>, session meowmd_tab_id | that doc | same slot, mtime backfilled |
// | save fails after earlier saves      | older doc                      | newer text  | older doc + not-saved notice          |
//
// Rules:
// 1. A page writes content only into a slot whose lease is its own token; a
//    lease holding another token is never taken over, however old its
//    timestamp.
// 2. A pointer (sessionStorage meowmd_tab_id, window.name) moves only after
//    the content write to the slot it names succeeds; a failed write leaves
//    the pointer and every saved document where they were.
// 3. Loading reads the tab's own slot if it has content, else the newest saved
//    document; showing a saved document needs no write, and nothing here
//    deletes a saved document.
// 4. A new tab adopts the newest saved document's slot when its lease is free.
//    When another page holds that lease, the tab shows the same text with an
//    empty fresh slot and copies it into that slot on the first save.
// 5. A failed write sets meowmd_unsaved in sessionStorage so the next load
//    says it; a successful save clears it.

export const TAB_SESSION_KEY = 'meowmd_tab_id';
export const WIN_PREFIX = 'meowmd_tab_id:';
export const LEASE_PREFIX = 'meowmd_live_';
export const UNSAVED_KEY = 'meowmd_unsaved';

const TAB_KEY = /^meowmd_(content|title|mtime)_(.+)$/;

export function parseTabKey(key) {
    const m = TAB_KEY.exec(key || '');
    return m ? { kind: m[1], id: m[2] } : null;
}

export function tabIds(storage) {
    const ids = new Map();
    for (const key of storage.keys()) {
        const parsed = parseTabKey(key);
        if (!parsed) continue;
        if (!ids.has(parsed.id)) ids.set(parsed.id, new Set());
        ids.get(parsed.id).add(parsed.kind);
    }
    return ids;
}

function mtimeOf(storage, id) {
    const raw = storage.get(`meowmd_mtime_${id}`);
    if (raw === null || raw === undefined || raw === '') return NaN;
    return Number(raw);
}

function newestWith(storage, kinds) {
    let best = null;
    let bestTime = -Infinity;
    for (const [id, have] of tabIds(storage)) {
        if (![...kinds].some((kind) => have.has(kind))) continue;
        const time = mtimeOf(storage, id);
        const score = Number.isFinite(time) ? time : 0;
        if (score >= bestTime) {
            best = id;
            bestTime = score;
        }
    }
    return best;
}

export function latestTabId(storage) {
    return newestWith(storage, ['content', 'title']);
}

export function latestContentTabId(storage) {
    return newestWith(storage, ['content']);
}

function hasContent(storage, id) {
    const value = storage.get(`meowmd_content_${id}`);
    return value !== null && value !== undefined;
}

function hasTitle(storage, id) {
    const value = storage.get(`meowmd_title_${id}`);
    return value !== null && value !== undefined && value !== '';
}

function sourceFor(storage, preferredId) {
    if (preferredId && hasContent(storage, preferredId)) return preferredId;
    const newest = latestContentTabId(storage);
    if (newest) return newest;
    if (preferredId && hasTitle(storage, preferredId)) return preferredId;
    return latestTabId(storage);
}

export function backfillMtimes(storage, now) {
    const filled = [];
    for (const [id] of tabIds(storage)) {
        if (Number.isFinite(mtimeOf(storage, id))) continue;
        if (storage.set(`meowmd_mtime_${id}`, String(now))) filled.push(id);
    }
    return filled;
}

export function readLease(storage, id) {
    const raw = storage.get(LEASE_PREFIX + id);
    if (!raw) return null;
    try {
        const lease = JSON.parse(raw);
        if (lease && typeof lease.token === 'string' && typeof lease.ts === 'number') return lease;
    } catch { /* a damaged lease is no lease */ }
    return null;
}

export function writeLease(storage, id, token, now) {
    const lease = { token, ts: now };
    if (!storage.set(LEASE_PREFIX + id, JSON.stringify(lease))) return null;
    const back = readLease(storage, id);
    return back && back.token === token ? lease : null;
}

export function releaseLease(storage, id, token) {
    const lease = readLease(storage, id);
    if (lease && lease.token === token) storage.remove(LEASE_PREFIX + id);
}

export function touchLease(storage, id, token, now) {
    const lease = readLease(storage, id);
    if (lease && lease.token !== token) return false;
    return !!writeLease(storage, id, token, now);
}

function windowTabId(win) {
    const name = win.get();
    if (typeof name !== 'string' || !name.startsWith(WIN_PREFIX)) return null;
    const id = name.slice(WIN_PREFIX.length);
    return id || null;
}

function point(session, win, id) {
    session.set(TAB_SESSION_KEY, id);
    win.set(WIN_PREFIX + id);
}

function freshId(storage, makeId) {
    for (let i = 0; i < 8; i++) {
        const id = makeId();
        if (storage.get(`meowmd_content_${id}`) === null
            && storage.get(`meowmd_title_${id}`) === null
            && storage.get(`meowmd_mtime_${id}`) === null
            && storage.get(LEASE_PREFIX + id) === null) return id;
    }
    return makeId();
}

function borrowed({ storage, sourceId, makeId, unsaved }) {
    return {
        id: freshId(storage, makeId),
        sourceId,
        owned: false,
        pointer: false,
        storageOk: true,
        unsaved,
    };
}

// Works out which document this tab shows (sourceId) and which empty or owned
// slot it will save into (id). Writes nothing except the lease of a slot it
// adopts and the pointers that already named it or point at saved text.
export function resolveTab({ storage, session, win, now, token, makeId }) {
    const unsaved = session.get(UNSAVED_KEY) === '1';
    const pointer = windowTabId(win) || session.get(TAB_SESSION_KEY) || null;
    if (pointer) {
        const lease = readLease(storage, pointer);
        if (!lease || lease.token === token) {
            if (writeLease(storage, pointer, token, now)) {
                point(session, win, pointer);
                return {
                    id: pointer, sourceId: sourceFor(storage, pointer), owned: true,
                    pointer: true, storageOk: true, unsaved,
                };
            }
            const after = readLease(storage, pointer);
            if (after && after.token !== token) {
                return borrowed({ storage, sourceId: sourceFor(storage, pointer), makeId, unsaved });
            }
            point(session, win, pointer);
            return {
                id: pointer, sourceId: sourceFor(storage, pointer), owned: false,
                pointer: true, storageOk: false, unsaved,
            };
        }
        return borrowed({ storage, sourceId: sourceFor(storage, pointer), makeId, unsaved });
    }
    const latest = latestContentTabId(storage) || latestTabId(storage);
    if (latest) {
        const lease = readLease(storage, latest);
        if (!lease) {
            if (writeLease(storage, latest, token, now)) {
                point(session, win, latest);
                return {
                    id: latest, sourceId: sourceFor(storage, latest), owned: true,
                    pointer: true, storageOk: true, unsaved,
                };
            }
            const after = readLease(storage, latest);
            if (!after || after.token === token) {
                point(session, win, latest);
                return {
                    id: latest, sourceId: sourceFor(storage, latest), owned: false,
                    pointer: true, storageOk: false, unsaved,
                };
            }
        }
        return borrowed({ storage, sourceId: sourceFor(storage, latest), makeId, unsaved });
    }
    const id = freshId(storage, makeId);
    const owned = !!writeLease(storage, id, token, now);
    return { id, sourceId: null, owned, pointer: false, storageOk: owned, unsaved };
}

// Writes text and title into the tab's own slot. A slot whose lease belongs to
// another page is never written: the tab moves to a fresh slot first. The
// pointers move only after the content write succeeded.
export function saveDocument({ storage, session, win, state, text, title, now, token, makeId }) {
    let id = state.id;
    let owned = state.owned;
    let lease = readLease(storage, id);
    if (lease && lease.token !== token) {
        id = freshId(storage, makeId);
        owned = false;
        lease = null;
    }
    if (!owned || !lease) {
        if (!writeLease(storage, id, token, now)) {
            session.set(UNSAVED_KEY, '1');
            return { ok: false, state: { ...state, id, owned } };
        }
        owned = true;
    }
    if (!storage.set(`meowmd_content_${id}`, text)) {
        session.set(UNSAVED_KEY, '1');
        return { ok: false, state: { ...state, id, owned } };
    }
    const clean = String(title || '').trim();
    const titleOk = clean
        ? storage.set(`meowmd_title_${id}`, clean)
        : storage.remove(`meowmd_title_${id}`);
    const mtimeOk = storage.set(`meowmd_mtime_${id}`, String(now));
    session.set(TAB_SESSION_KEY, id);
    win.set(WIN_PREFIX + id);
    const ok = !!(titleOk && mtimeOk);
    session.set(UNSAVED_KEY, ok ? '' : '1');
    return {
        ok,
        state: {
            ...state, id, sourceId: id, owned: true, pointer: true,
            storageOk: true, unsaved: !ok,
        },
    };
}

// Heartbeat: renew the lease while this tab's token still owns the slot. If
// another token took the slot, stop owning it and prepare a fresh slot; the
// screen keeps its text and the next save copies it there.
export function touchTabLease({ storage, state, now, token, makeId }) {
    if (!state.owned) return state;
    const lease = readLease(storage, state.id);
    if (lease && lease.token !== token) {
        return { ...state, owned: false, id: freshId(storage, makeId) };
    }
    writeLease(storage, state.id, token, now);
    return state;
}
