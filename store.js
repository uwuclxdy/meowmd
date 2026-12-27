// Tab identity and autosave bookkeeping for meowmd.
// Tab ids live in sessionStorage when it works, then window.name, then the
// newest saved document in localStorage, then a fresh random id. A live lease
// gives a duplicated tab its own id and a copy of the document, so two tabs
// never write over each other. Nothing here deletes a saved document.

export const TAB_SESSION_KEY = 'meowmd_tab_id';
export const WIN_PREFIX = 'meowmd_tab_id:';
export const LEASE_PREFIX = 'meowmd_live_';
export const LEASE_TTL = 10 * 60 * 1000;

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

export function latestTabId(storage) {
    let best = null;
    let bestTime = -Infinity;
    for (const [id, kinds] of tabIds(storage)) {
        if (!kinds.has('content') && !kinds.has('title')) continue;
        const time = mtimeOf(storage, id);
        const score = Number.isFinite(time) ? time : 0;
        if (score >= bestTime) {
            best = id;
            bestTime = score;
        }
    }
    return best;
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

export function isLiveLease(storage, id, now, token, ttl = LEASE_TTL) {
    const lease = readLease(storage, id);
    if (!lease || lease.token === token) return false;
    return now - lease.ts <= ttl;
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
    if (lease && lease.token !== token && now - lease.ts <= LEASE_TTL) return false;
    return !!writeLease(storage, id, token, now);
}

function windowTabId(win) {
    const name = win.get();
    if (typeof name !== 'string' || !name.startsWith(WIN_PREFIX)) return null;
    const id = name.slice(WIN_PREFIX.length);
    return id || null;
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

function copyDocument(storage, from, to) {
    for (const kind of ['content', 'title', 'mtime']) {
        const value = storage.get(`meowmd_${kind}_${from}`);
        if (value !== null && value !== undefined) storage.set(`meowmd_${kind}_${to}`, value);
    }
}

export function resolveTabId({ storage, session, win, now, token, makeId }) {
    let id = windowTabId(win) || session.get(TAB_SESSION_KEY) || latestTabId(storage) || makeId();
    let copied = false;
    for (let attempt = 0; attempt < 4; attempt++) {
        if (!isLiveLease(storage, id, now, token) && writeLease(storage, id, token, now)) break;
        const from = id;
        id = freshId(storage, makeId);
        if (!copied) {
            copyDocument(storage, from, id);
            copied = true;
        }
    }
    session.set(TAB_SESSION_KEY, id);
    win.set(WIN_PREFIX + id);
    return id;
}
