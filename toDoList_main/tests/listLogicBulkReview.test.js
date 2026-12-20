import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';

// Bulk review writers behind the filter bar's "Accept all": markEntriesReviewed
// stamps `entryReviewedAt` on every named todo with ONE local save and one todos
// update per row; clearEntriesReviewed is its undo and must carry
// `clear_columns: ['entry_reviewed_at']` so the null actually reaches Supabase
// (the update branch drops a plain null). Supabase is mocked with a signed-in
// session so the real persistMutation runs and the rows it sends are captured.

const h = vi.hoisted(() => ({ updates: [] }));

vi.mock('../src/supabaseClient.js', () => {
    const chain = function (table) {
        return {
            update: function (row) {
                return {
                    eq: function (col, id) {
                        h.updates.push({ table: table, row: row, id: id });
                        return Promise.resolve({ error: null });
                    },
                };
            },
            insert: function () { return Promise.resolve({ error: null }); },
            upsert: function () { return Promise.resolve({ error: null }); },
            delete: function () {
                return {
                    eq: function () { return Promise.resolve({ error: null }); },
                    in: function () { return Promise.resolve({ error: null }); },
                };
            },
        };
    };
    return {
        supabase: {
            auth: {
                getSession: () => Promise.resolve({ data: { session: { user: { id: 'u1' } } } }),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
            },
            from: chain,
        },
    };
});

import { listLogic } from '../src/listLogic.js';

function seedShipped(project, title) {
    listLogic.addToDo(project, title);
    const items = listLogic.listItems(project);
    const item = items[items.length - 1];
    listLogic.stampEntryShipped(item.id);
    return item;
}

async function flush() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
}

beforeEach(async () => {
    localStorage.clear();
    listLogic._reset();
    listLogic.addProject('ProjA');
    listLogic.addProject('ProjB');
    await flush();
    h.updates.length = 0;
});

afterEach(() => {
    localStorage.clear();
    listLogic._reset();
});

describe('listLogic.markEntriesReviewed', () => {
    it('stamps every named todo across projects and returns the stamped ids', () => {
        const a = seedShipped('ProjA', 'One');
        const b = seedShipped('ProjA', 'Two');
        const c = seedShipped('ProjB', 'Three');

        const res = listLogic.markEntriesReviewed([a.id, c.id, 'no-such-id']);

        expect(res.sort()).toEqual([a.id, c.id].sort());
        expect(a.entryReviewedAt).toBeTruthy();
        expect(c.entryReviewedAt).toBeTruthy();
        expect(b.entryReviewedAt).toBeFalsy();
        // Ship stamps are untouched.
        expect(a.shippedAt).toBeTruthy();
    });

    it('saves once to localStorage and sends one todos update per row', async () => {
        const a = seedShipped('ProjA', 'One');
        const b = seedShipped('ProjA', 'Two');
        await flush();
        h.updates.length = 0;
        const setItem = vi.spyOn(Storage.prototype, 'setItem');

        listLogic.markEntriesReviewed([a.id, b.id]);

        const saves = setItem.mock.calls.filter((c) => c[0] === 'allProjects');
        expect(saves.length).toBe(1);
        const stored = JSON.parse(localStorage.getItem('allProjects')).ProjA.items;
        expect(stored.find((i) => i.id === a.id).entryReviewedAt).toBeTruthy();
        expect(stored.find((i) => i.id === b.id).entryReviewedAt).toBeTruthy();
        setItem.mockRestore();

        await flush();
        const todoUpdates = h.updates.filter((u) => u.table === 'todos');
        expect(todoUpdates.map((u) => u.id).sort()).toEqual([a.id, b.id].sort());
        todoUpdates.forEach((u) => expect(u.row.entry_reviewed_at).toBeTruthy());
    });

    it('returns an empty list and writes nothing for unknown or missing ids', () => {
        const setItem = vi.spyOn(Storage.prototype, 'setItem');
        expect(listLogic.markEntriesReviewed(['nope'])).toEqual([]);
        expect(listLogic.markEntriesReviewed()).toEqual([]);
        expect(setItem.mock.calls.filter((c) => c[0] === 'allProjects').length).toBe(0);
        setItem.mockRestore();
    });
});

describe('listLogic.clearEntriesReviewed', () => {
    it('nulls entryReviewedAt only, leaving shippedAt in place', () => {
        const a = seedShipped('ProjA', 'One');
        const b = seedShipped('ProjB', 'Two');
        listLogic.markEntriesReviewed([a.id, b.id]);

        const res = listLogic.clearEntriesReviewed([a.id, b.id]);

        expect(res.sort()).toEqual([a.id, b.id].sort());
        expect(a.entryReviewedAt).toBeNull();
        expect(b.entryReviewedAt).toBeNull();
        expect(a.shippedAt).toBeTruthy();
        expect(b.shippedAt).toBeTruthy();
        const stored = JSON.parse(localStorage.getItem('allProjects')).ProjA.items
            .find((i) => i.id === a.id);
        expect(stored.entryReviewedAt).toBeFalsy();
        expect(stored.shippedAt).toBeTruthy();
    });

    it('sends clear_columns so the null reaches Supabase as entry_reviewed_at: null', async () => {
        const a = seedShipped('ProjA', 'One');
        listLogic.markEntriesReviewed([a.id]);
        await flush();
        h.updates.length = 0;
        const persistSpy = vi.spyOn(console, 'log');

        listLogic.clearEntriesReviewed([a.id]);
        await flush();

        const calls = persistSpy.mock.calls.filter((c) => c[0] === '[persistMutation] called:');
        const payloads = calls.map((c) => JSON.parse(c[3]));
        expect(payloads.length).toBe(1);
        expect(payloads[0].clear_columns).toEqual(['entry_reviewed_at']);
        persistSpy.mockRestore();

        const todoUpdates = h.updates.filter((u) => u.table === 'todos');
        expect(todoUpdates.length).toBe(1);
        expect(todoUpdates[0].id).toBe(a.id);
        expect('entry_reviewed_at' in todoUpdates[0].row).toBe(true);
        expect(todoUpdates[0].row.entry_reviewed_at).toBeNull();
        // shipped_at is not cleared.
        expect(todoUpdates[0].row.shipped_at).toBeTruthy();
    });
});
