import test from 'node:test';
import assert from 'node:assert/strict';
import {
    TAB_SESSION_KEY, WIN_PREFIX, LEASE_PREFIX, LEASE_TTL,
    latestTabId, backfillMtimes, readLease, resolveTabId, releaseLease, touchLease, isLiveLease,
} from './store.js';

function fakeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    const removed = [];
    return {
        map, removed,
        get: (k) => (map.has(k) ? map.get(k) : null),
        set: (k, v) => { map.set(k, String(v)); return true; },
        remove: (k) => { removed.push(k); return map.delete(k); },
        keys: () => [...map.keys()],
    };
}
const fakeSession = (initial = {}) => {
    const map = new Map(Object.entries(initial));
    return { map, get: (k) => (map.has(k) ? map.get(k) : null), set: (k, v) => map.set(k, String(v)) };
};
const fakeWin = () => {
    const w = { value: '', get: () => w.value, set: (v) => { w.value = v; } };
    return w;
};
const ids = () => {
    let n = 0;
    return () => `tab_new_${++n}`;
};

test('a duplicate tab gets its own id and a copy, and the old id stays untouched', () => {
    const now = 1_000_000;
    const storage = fakeStorage({
        'meowmd_content_tab_one': '# doc\n\nbody',
        'meowmd_title_tab_one': 'doc',
        'meowmd_mtime_tab_one': String(now - 5000),
        [`${LEASE_PREFIX}tab_one`]: JSON.stringify({ token: 'first', ts: now - 1000 }),
    });
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_one' });
    const win = fakeWin();
    const id = resolveTabId({ storage, session, win, now, token: 'second', makeId: ids() });
    assert.notEqual(id, 'tab_one');
    assert.equal(session.get(TAB_SESSION_KEY), id);
    assert.equal(win.get(), WIN_PREFIX + id);
    assert.equal(storage.get(`meowmd_content_${id}`), '# doc\n\nbody');
    assert.equal(storage.get(`meowmd_title_${id}`), 'doc');
    assert.equal(storage.get(`meowmd_mtime_${id}`), String(now - 5000));
    assert.equal(storage.get('meowmd_content_tab_one'), '# doc\n\nbody');
    assert.equal(readLease(storage, 'tab_one').token, 'first');
    assert.equal(readLease(storage, id).token, 'second');
    assert.deepEqual(storage.removed, []);
});

test('a reload of the same tab keeps its saved document', () => {
    const now = 2_000_000;
    const storage = fakeStorage({
        'meowmd_content_tab_one': 'the doc',
        'meowmd_mtime_tab_one': String(now - 1000),
    });
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_one' });
    const win = fakeWin();
    const first = resolveTabId({ storage, session, win, now, token: 'load1', makeId: ids() });
    assert.equal(first, 'tab_one');
    releaseLease(storage, first, 'load1');
    const second = resolveTabId({ storage, session, win, now: now + 100, token: 'load2', makeId: ids() });
    assert.equal(second, 'tab_one');
    assert.equal(storage.get('meowmd_content_tab_one'), 'the doc');
    assert.deepEqual(storage.removed, [`${LEASE_PREFIX}tab_one`]);
});

test('with sessionStorage blocked, the newest saved document is found and stays stable', () => {
    const now = 3_000_000;
    const storage = fakeStorage({
        'meowmd_content_tab_old': 'old doc',
        'meowmd_mtime_tab_old': String(now - 90_000),
        'meowmd_content_tab_new': 'new doc',
        'meowmd_mtime_tab_new': String(now - 10_000),
    });
    const win = fakeWin();
    const first = resolveTabId({
        storage, session: { get: () => null, set: () => {} }, win, now, token: 't1', makeId: ids(),
    });
    assert.equal(first, 'tab_new');
    assert.equal(storage.get(`meowmd_content_${first}`), 'new doc');
    releaseLease(storage, first, 't1');
    // the next load in the same tab reads the id window.name kept
    const second = resolveTabId({
        storage, session: { get: () => null, set: () => {} }, win, now: now + 1000, token: 't2', makeId: ids(),
    });
    assert.equal(second, 'tab_new');
});

test('window.name keeps a rotated tab id across a reload that reuses the old session id', () => {
    const now = 3_500_000;
    const storage = fakeStorage({
        'meowmd_content_tab_one': 'doc one',
        'meowmd_mtime_tab_one': String(now - 1000),
        'meowmd_content_rotated': 'doc two',
        'meowmd_mtime_rotated': String(now - 500),
    });
    const win = fakeWin();
    win.set(WIN_PREFIX + 'rotated');
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_one' });
    const id = resolveTabId({ storage, session, win, now, token: 't', makeId: ids() });
    assert.equal(id, 'rotated');
    assert.equal(storage.get('meowmd_content_rotated'), 'doc two');
    assert.equal(session.get(TAB_SESSION_KEY), 'rotated');
});

test('a crashed tab lease expires and the same document is reclaimed', () => {
    const now = 4_000_000;
    const storage = fakeStorage({
        'meowmd_content_tab_one': 'kept',
        'meowmd_mtime_tab_one': String(now - 1000),
        [`${LEASE_PREFIX}tab_one`]: JSON.stringify({ token: 'crashed', ts: now - LEASE_TTL - 1 }),
    });
    const session = fakeSession({ [TAB_SESSION_KEY]: 'tab_one' });
    const win = fakeWin();
    assert.equal(isLiveLease(storage, 'tab_one', now, 'new', LEASE_TTL), false);
    const id = resolveTabId({ storage, session, win, now, token: 'fresh', makeId: ids() });
    assert.equal(id, 'tab_one');
    assert.equal(readLease(storage, 'tab_one').token, 'fresh');
    assert.equal(storage.get('meowmd_content_tab_one'), 'kept');
    assert.deepEqual(storage.removed, []);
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
