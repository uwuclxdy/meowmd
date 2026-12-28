import test from 'node:test';
import assert from 'node:assert/strict';
import {
    TAB_SESSION_KEY, WIN_PREFIX, LEASE_PREFIX, UNSAVED_KEY,
    latestTabId, latestContentTabId, backfillMtimes, readLease, releaseLease, touchLease,
    resolveTab, saveDocument, touchTabLease,
} from './store.js';

function fakeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    const removed = [];
    let failWrites = false;
    let blocked = false;
    return {
        map, removed,
        failWrites: (on = true) => { failWrites = on; },
        block: () => { blocked = true; },
        get: (k) => (blocked || !map.has(k) ? null : map.get(k)),
        set: (k, v) => {
            if (blocked || failWrites) return false;
            map.set(k, String(v));
            return true;
        },
        remove: (k) => {
            if (blocked) return false;
            removed.push(k);
            map.delete(k);
            return true;
        },
        keys: () => (blocked ? [] : [...map.keys()]),
    };
}
const fakeSession = (initial = {}) => {
    const map = new Map(Object.entries(initial));
    return {
        map,
        get: (k) => (map.has(k) ? map.get(k) : null),
        set: (k, v) => map.set(k, String(v)),
    };
};
const fakeWin = (initial = '') => {
    const w = { value: initial, get: () => w.value, set: (v) => { w.value = v; } };
    return w;
};
const ids = () => {
    let n = 0;
    return () => `tab_new_${++n}`;
};
const lease = (token, ts = 1000) => JSON.stringify({ token, ts });

test('empty storage starts a fresh slot, keeps pointers still, and moves them on the first save', () => {
    const storage = fakeStorage();
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    let tab = resolveTab({ storage, session, win, now: 1000, token: 't1', makeId });
    assert.equal(tab.sourceId, null);
    assert.equal(tab.id, 'tab_new_1');
    assert.equal(tab.owned, true);
    assert.equal(tab.pointer, false);
    assert.equal(tab.storageOk, true);
    assert.equal(session.get(TAB_SESSION_KEY), null);
    assert.equal(win.get(), '');

    const res = saveDocument({
        storage, session, win, state: tab, text: 'hello', title: '', now: 1001, token: 't1', makeId,
    });
    assert.equal(res.ok, true);
    assert.equal(storage.get('meowmd_content_tab_new_1'), 'hello');
    assert.equal(storage.get('meowmd_mtime_tab_new_1'), '1001');
    assert.equal(session.get(TAB_SESSION_KEY), 'tab_new_1');
    assert.equal(win.get(), WIN_PREFIX + 'tab_new_1');
    tab = res.state;

    releaseLease(storage, tab.id, 't1');
    const reloaded = resolveTab({ storage, session, win, now: 2000, token: 't2', makeId });
    assert.equal(reloaded.id, 'tab_new_1');
    assert.equal(reloaded.sourceId, 'tab_new_1');
    assert.equal(reloaded.owned, true);
    assert.equal(storage.get('meowmd_content_tab_new_1'), 'hello');
});

test('a saved document from the version before this one opens under its own id and keeps its keys', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_old': 'old text',
        'meowmd_title_tab_old': 'old title',
    });
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_old' });
    const win = fakeWin();
    const tab = resolveTab({ storage, session, win, now: 1000, token: 't1', makeId: ids() });
    assert.equal(tab.id, 'tab_old');
    assert.equal(tab.sourceId, 'tab_old');
    assert.equal(tab.owned, true);
    assert.equal(tab.storageOk, true);
    assert.equal(session.get(TAB_SESSION_KEY), 'tab_old');
    assert.equal(win.get(), WIN_PREFIX + 'tab_old');
    assert.equal(storage.get('meowmd_content_tab_old'), 'old text');
    assert.equal(storage.get('meowmd_title_tab_old'), 'old title');
    assert.deepEqual(storage.removed, []);
    assert.deepEqual(backfillMtimes(storage, 1000), ['tab_old']);
    assert.equal(storage.get('meowmd_mtime_tab_old'), '1000');
});

test('full storage keeps the open document and its pointer, and a save that did not happen is said', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_old': 'saved 62k document',
        'meowmd_mtime_tab_old': '900',
    });
    storage.failWrites();
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_old' });
    const win = fakeWin(WIN_PREFIX + 'tab_old');
    const makeId = ids();
    const tab = resolveTab({ storage, session, win, now: 1000, token: 't2', makeId });
    assert.equal(tab.id, 'tab_old');
    assert.equal(tab.sourceId, 'tab_old');
    assert.equal(tab.owned, false);
    assert.equal(tab.storageOk, false);
    assert.equal(tab.unsaved, false);
    assert.equal(session.get(TAB_SESSION_KEY), 'tab_old');
    assert.equal(win.get(), WIN_PREFIX + 'tab_old');
    assert.equal(storage.get('meowmd_content_tab_old'), 'saved 62k document');

    const res = saveDocument({
        storage, session, win, state: tab, text: 'edited', title: '', now: 2000, token: 't2', makeId,
    });
    assert.equal(res.ok, false);
    assert.equal(res.state.id, 'tab_old');
    assert.equal(session.get(TAB_SESSION_KEY), 'tab_old');
    assert.equal(win.get(), WIN_PREFIX + 'tab_old');
    assert.equal(storage.get('meowmd_content_tab_old'), 'saved 62k document');
    assert.equal(session.get(UNSAVED_KEY), '1');
});

test('full storage in a fresh tab still shows the newest saved document, never the sample', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_old': 'saved document',
        'meowmd_mtime_tab_old': '900',
    });
    storage.failWrites();
    const session = fakeSession();
    const win = fakeWin();
    const tab = resolveTab({ storage, session, win, now: 1000, token: 't2', makeId: ids() });
    assert.equal(tab.sourceId, 'tab_old');
    assert.equal(tab.id, 'tab_old');
    assert.equal(tab.owned, false);
    assert.equal(tab.storageOk, false);
    assert.equal(session.get(TAB_SESSION_KEY), 'tab_old');
    assert.notEqual(session.get(TAB_SESSION_KEY), 'tab_new_1');
    assert.equal(storage.get('meowmd_content_tab_old'), 'saved document');
});

test('a new tab shows a live tab\'s document with no copy until the first save', () => {
    const now = 5000;
    const storage = fakeStorage({
        'meowmd_content_tab_a': 'doc A',
        'meowmd_title_tab_a': 'A',
        'meowmd_mtime_tab_a': '900',
        [`${LEASE_PREFIX}tab_a`]: lease('ownerA', now - 1000),
    });
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    const before = storage.keys().sort();
    const tab = resolveTab({ storage, session, win, now, token: 'B', makeId });
    assert.equal(tab.sourceId, 'tab_a');
    assert.notEqual(tab.id, 'tab_a');
    assert.equal(tab.owned, false);
    assert.equal(tab.pointer, false);
    assert.deepEqual(storage.keys().sort(), before);
    assert.equal(session.get(TAB_SESSION_KEY), null);

    const res = saveDocument({
        storage, session, win, state: tab, text: 'doc A plus B', title: 'A', now: now + 1, token: 'B', makeId,
    });
    assert.equal(res.ok, true);
    assert.equal(res.state.id, tab.id);
    assert.equal(storage.get(`meowmd_content_${tab.id}`), 'doc A plus B');
    assert.equal(storage.get('meowmd_content_tab_a'), 'doc A');
    assert.equal(readLease(storage, 'tab_a').token, 'ownerA');
    assert.equal(readLease(storage, tab.id).token, 'B');
    assert.equal(session.get(TAB_SESSION_KEY), tab.id);
    assert.equal(win.get(), WIN_PREFIX + tab.id);
});

test('a duplicate tab with the same session id borrows the live document and copies it on save', () => {
    const now = 5000;
    const storage = fakeStorage({
        'meowmd_content_tab_one': 'doc one',
        'meowmd_title_tab_one': 'one',
        'meowmd_mtime_tab_one': '900',
        [`${LEASE_PREFIX}tab_one`]: lease('first', now - 1000),
    });
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_one' });
    const win = fakeWin();
    const makeId = ids();
    const tab = resolveTab({ storage, session, win, now, token: 'second', makeId });
    assert.notEqual(tab.id, 'tab_one');
    assert.equal(tab.sourceId, 'tab_one');
    assert.equal(tab.owned, false);
    assert.equal(storage.get(`meowmd_content_${tab.id}`), null);
    assert.equal(session.get(TAB_SESSION_KEY), 'tab_one');
    assert.equal(readLease(storage, 'tab_one').token, 'first');

    const res = saveDocument({
        storage, session, win, state: tab, text: 'doc two', title: 'one', now: now + 1, token: 'second', makeId,
    });
    assert.equal(res.ok, true);
    assert.equal(storage.get(`meowmd_content_${tab.id}`), 'doc two');
    assert.equal(storage.get('meowmd_content_tab_one'), 'doc one');
    assert.equal(readLease(storage, 'tab_one').token, 'first');
    assert.equal(session.get(TAB_SESSION_KEY), tab.id);
    assert.equal(win.get(), WIN_PREFIX + tab.id);
});

test('a lease older than ten minutes is never taken over; each tab keeps its own slot', () => {
    const now = 10_000_000;
    const storage = fakeStorage({
        'meowmd_content_tab_a': 'A doc',
        'meowmd_mtime_tab_a': String(now - 1000),
        [`${LEASE_PREFIX}tab_a`]: lease('owner', now - 11 * 60 * 1000),
    });
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    const tabB = resolveTab({ storage, session, win, now, token: 'B', makeId });
    assert.notEqual(tabB.id, 'tab_a');
    assert.equal(tabB.sourceId, 'tab_a');
    assert.equal(tabB.owned, false);
    assert.equal(readLease(storage, 'tab_a').token, 'owner');

    const resB = saveDocument({
        storage, session, win, state: tabB, text: 'B doc', title: '', now: now + 1, token: 'B', makeId,
    });
    assert.equal(resB.ok, true);
    assert.notEqual(resB.state.id, 'tab_a');
    assert.equal(storage.get('meowmd_content_tab_a'), 'A doc');

    assert.equal(touchLease(storage, 'tab_a', 'owner', now + 40_000), true);
    assert.equal(readLease(storage, 'tab_a').token, 'owner');
    const stateA = { id: 'tab_a', sourceId: 'tab_a', owned: true, pointer: true, storageOk: true, unsaved: false };
    const resA = saveDocument({
        storage, session, win, state: stateA, text: 'A edit', title: '', now: now + 41_000, token: 'owner', makeId,
    });
    assert.equal(resA.ok, true);
    assert.equal(storage.get('meowmd_content_tab_a'), 'A edit');
    assert.equal(storage.get(`meowmd_content_${resB.state.id}`), 'B doc');
});

test('a slot whose lease another token holds is never written; the tab rotates to a fresh slot', () => {
    const storage = fakeStorage({
        [`${LEASE_PREFIX}tab_a`]: lease('thief', 1000),
    });
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    const stolen = touchTabLease({
        storage, state: { id: 'tab_a', sourceId: 'tab_a', owned: true }, now: 2000, token: 'mine', makeId,
    });
    assert.equal(stolen.owned, false);
    assert.notEqual(stolen.id, 'tab_a');
    const res = saveDocument({
        storage, session, win, state: { ...stolen, pointer: true, storageOk: true, unsaved: false },
        text: 'mine', title: '', now: 2001, token: 'mine', makeId,
    });
    assert.equal(res.ok, true);
    assert.equal(res.state.id, stolen.id);
    assert.equal(storage.get(`meowmd_content_${stolen.id}`), 'mine');
    assert.equal(readLease(storage, 'tab_a').token, 'thief');
});

test('saveDocument never writes a slot whose lease another token holds', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_a': 'theirs',
        [`${LEASE_PREFIX}tab_a`]: lease('thief', 1000),
    });
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    const state = { id: 'tab_a', sourceId: 'tab_a', owned: true, pointer: true, storageOk: true, unsaved: false };
    const res = saveDocument({
        storage, session, win, state, text: 'mine', title: '', now: 1001, token: 'mine', makeId,
    });
    assert.equal(res.ok, true);
    assert.notEqual(res.state.id, 'tab_a');
    assert.equal(storage.get('meowmd_content_tab_a'), 'theirs');
    assert.equal(storage.get(`meowmd_content_${res.state.id}`), 'mine');
    assert.equal(readLease(storage, 'tab_a').token, 'thief');
    assert.equal(session.get(TAB_SESSION_KEY), res.state.id);
});

test('a failed first save in a tab that borrowed another leaves its pointer where it was', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_a': 'doc A',
        [`${LEASE_PREFIX}tab_a`]: lease('owner', 1000),
    });
    const originalSet = storage.set;
    storage.set = (k, v) => (k.startsWith('meowmd_content_') ? false : originalSet(k, v));
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    const tab = resolveTab({ storage, session, win, now: 1000, token: 'B', makeId });
    const res = saveDocument({
        storage, session, win, state: tab, text: 'doc B', title: '', now: 1001, token: 'B', makeId,
    });
    assert.equal(res.ok, false);
    assert.equal(session.get(TAB_SESSION_KEY), null);
    assert.equal(win.get(), '');
    assert.equal(storage.get('meowmd_content_tab_a'), 'doc A');
    assert.equal(storage.get(`meowmd_content_${tab.id}`), null);
    assert.equal(session.get(UNSAVED_KEY), '1');
});

test('a crashed tab\'s leftover lease: its text loads, and a save writes a new slot instead of over it', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_old': 'kept text',
        'meowmd_mtime_tab_old': '900',
        [`${LEASE_PREFIX}tab_old`]: lease('dead-page', 500),
    });
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_old' });
    const win = fakeWin(WIN_PREFIX + 'tab_old');
    const makeId = ids();
    const tab = resolveTab({ storage, session, win, now: 1000, token: 'fresh', makeId });
    assert.equal(tab.sourceId, 'tab_old');
    assert.notEqual(tab.id, 'tab_old');
    assert.equal(tab.owned, false);
    assert.equal(session.get(TAB_SESSION_KEY), 'tab_old');
    const res = saveDocument({
        storage, session, win, state: tab, text: 'kept text and more', title: '', now: 1001, token: 'fresh', makeId,
    });
    assert.equal(res.ok, true);
    assert.notEqual(res.state.id, 'tab_old');
    assert.equal(storage.get('meowmd_content_tab_old'), 'kept text');
    assert.equal(readLease(storage, 'tab_old').token, 'dead-page');
    assert.equal(storage.get(`meowmd_content_${res.state.id}`), 'kept text and more');
    assert.equal(session.get(TAB_SESSION_KEY), res.state.id);
});

test('with sessionStorage blocked, the newest saved document is adopted and kept through window.name', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_old': 'old doc',
        'meowmd_mtime_tab_old': '1000',
        'meowmd_content_tab_new': 'new doc',
        'meowmd_mtime_tab_new': '2000',
    });
    const win = fakeWin();
    const blockedSession = { get: () => null, set: () => {} };
    const makeId = ids();
    const first = resolveTab({ storage, session: blockedSession, win, now: 3000, token: 't1', makeId });
    assert.equal(first.id, 'tab_new');
    assert.equal(first.sourceId, 'tab_new');
    assert.equal(win.get(), WIN_PREFIX + 'tab_new');
    releaseLease(storage, first.id, 't1');
    const second = resolveTab({ storage, session: blockedSession, win, now: 4000, token: 't2', makeId });
    assert.equal(second.id, 'tab_new');
    assert.equal(second.sourceId, 'tab_new');
});

test('blocked localStorage reads nothing, takes no lease, and a save fails loudly', () => {
    const storage = fakeStorage();
    storage.block();
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    const tab = resolveTab({ storage, session, win, now: 1000, token: 't1', makeId });
    assert.equal(tab.sourceId, null);
    assert.equal(tab.owned, false);
    assert.equal(tab.storageOk, false);
    assert.equal(tab.pointer, false);
    assert.equal(session.get(TAB_SESSION_KEY), null);
    const res = saveDocument({
        storage, session, win, state: tab, text: 'text', title: '', now: 1001, token: 't1', makeId,
    });
    assert.equal(res.ok, false);
    assert.equal(session.get(UNSAVED_KEY), '1');
    assert.equal(storage.get(`meowmd_content_${tab.id}`), null);
});

test('a save that failed after an earlier save shows on reload; a later save clears it', () => {
    const storage = fakeStorage();
    const session = fakeSession();
    const win = fakeWin();
    const makeId = ids();
    const first = resolveTab({ storage, session, win, now: 1000, token: 't1', makeId });
    const saved = saveDocument({
        storage, session, win, state: first, text: 'one', title: '', now: 1001, token: 't1', makeId,
    });
    assert.equal(saved.ok, true);
    storage.failWrites();
    const failed = saveDocument({
        storage, session, win, state: saved.state, text: 'two', title: '', now: 1002, token: 't1', makeId,
    });
    assert.equal(failed.ok, false);
    assert.equal(session.get(UNSAVED_KEY), '1');
    assert.equal(storage.get(`meowmd_content_${saved.state.id}`), 'one');
    assert.equal(session.get(TAB_SESSION_KEY), saved.state.id);

    releaseLease(storage, saved.state.id, 't1');
    const reloaded = resolveTab({ storage, session, win, now: 2000, token: 't2', makeId });
    assert.equal(reloaded.id, saved.state.id);
    assert.equal(reloaded.sourceId, saved.state.id);
    assert.equal(reloaded.unsaved, true);

    storage.failWrites(false);
    const cleared = saveDocument({
        storage, session, win, state: reloaded, text: 'three', title: '', now: 2001, token: 't2', makeId,
    });
    assert.equal(cleared.ok, true);
    assert.equal(session.get(UNSAVED_KEY), '');
    assert.equal(storage.get(`meowmd_content_${reloaded.id}`), 'three');
});

test('window.name wins over the session id, and an empty saved document is a document', () => {
    const now = 3_500_000;
    const storage = fakeStorage({
        'meowmd_content_tab_one': 'doc one',
        'meowmd_mtime_tab_one': String(now - 1000),
        'meowmd_content_rotated': '',
        'meowmd_mtime_rotated': String(now - 500),
    });
    const win = fakeWin(WIN_PREFIX + 'rotated');
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_one' });
    const tab = resolveTab({ storage, session, win, now, token: 't', makeId: ids() });
    assert.equal(tab.id, 'rotated');
    assert.equal(tab.sourceId, 'rotated');
    assert.equal(session.get(TAB_SESSION_KEY), 'rotated');
    assert.equal(storage.get('meowmd_content_rotated'), '');
    assert.equal(latestContentTabId(storage), 'rotated');
});

test('latestContentTabId ignores a title-only tab while latestTabId still sees it', () => {
    const storage = fakeStorage({
        'meowmd_content_tab_doc': 'doc text',
        'meowmd_mtime_tab_doc': '1000',
        'meowmd_title_tab_titleonly': 'just a title',
        'meowmd_mtime_tab_titleonly': '900',
    });
    const session = fakeSession();
    const win = fakeWin();
    const tab = resolveTab({ storage, session, win, now: 2000, token: 't', makeId: ids() });
    assert.equal(tab.sourceId, 'tab_doc');
    assert.equal(tab.id, 'tab_doc');
    assert.equal(latestTabId(storage), 'tab_doc');

    storage.set('meowmd_mtime_tab_titleonly', '3000');
    assert.equal(latestTabId(storage), 'tab_titleonly');
    assert.equal(latestContentTabId(storage), 'tab_doc');
});

test('backfill gives every tab without an mtime one and deletes nothing', () => {
    const now = 5_000_000;
    const storage = fakeStorage({
        'meowmd_content_tab_nomtime': 'no mtime doc',
        'meowmd_content_tab_old': '8 days old',
        'meowmd_mtime_tab_old': String(now - 8 * 86400000),
        'meowmd_content_tab_recent': '6 days old',
        'meowmd_mtime_tab_recent': String(now - 6 * 86400000),
        'meowmd_title_tab_titleonly': 'just a title',
        'meowmd_mode': 'split',
    });
    const before = storage.keys().filter((k) => k.startsWith('meowmd_') && !k.startsWith(LEASE_PREFIX)).sort();
    const filled = backfillMtimes(storage, now).sort();
    assert.deepEqual(filled, ['tab_nomtime', 'tab_titleonly']);
    assert.equal(storage.get('meowmd_mtime_tab_nomtime'), String(now));
    assert.equal(storage.get('meowmd_mtime_tab_titleonly'), String(now));
    assert.equal(storage.get('meowmd_mtime_tab_old'), String(now - 8 * 86400000));
    const after = storage.keys().filter((k) => k.startsWith('meowmd_') && !k.startsWith(LEASE_PREFIX)).sort();
    assert.deepEqual(after.filter((k) => !k.startsWith('meowmd_mtime_')), before.filter((k) => !k.startsWith('meowmd_mtime_')));
    assert.deepEqual(storage.removed, []);
    assert.equal(latestTabId(storage), 'tab_titleonly');
});

test('a lease is released only by its own tab, and another tab cannot touch it', () => {
    const now = 6_000_000;
    const storage = fakeStorage();
    storage.set(`${LEASE_PREFIX}tab_a`, JSON.stringify({ token: 'owner', ts: now }));
    releaseLease(storage, 'tab_a', 'intruder');
    assert.equal(readLease(storage, 'tab_a').token, 'owner');
    assert.equal(touchLease(storage, 'tab_a', 'intruder', now + 10), false);
    assert.equal(readLease(storage, 'tab_a').ts, now);
    releaseLease(storage, 'tab_a', 'owner');
    assert.equal(readLease(storage, 'tab_a'), null);
});
