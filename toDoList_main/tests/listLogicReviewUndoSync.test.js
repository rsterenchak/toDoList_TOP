// The undo of an accept, as another open device takes it in.
//
// Bug symptom: accepting a change stamps `entry_reviewed_at` on its task and
// Undo nulls it on the server, but the other device copied the column only when
// it was set. It kept the change as accepted even after a full sync, and its
// next edit of the task sent the old stamp back.
//
// The app here is that other device. A stand-in server holds the rows and
// merges each update into them, as Supabase does.

import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';

const STAMP = '2026-12-30T10:00:00+00:00';

let server;
let listLogic;
let handlers;

function row(id, title, position, extra) {
    return Object.assign({
        id: id, project_id: 'proj-1', title: title, description: null, due_date: null,
        priority: '1', position: position, completed: false, status: 'active',
        recurrence: null, entry_id: 'entry-' + id, entry_reviewed_at: STAMP,
        draft_seen_at: STAMP, shipped_at: STAMP, created_at: '2026-12-01T00:00:00Z',
    }, extra || {});
}

function find(id) {
    return server.todos.find(function(t) { return t.id === id; });
}

function from(table) {
    let change = null;
    const builder = {
        select: function() { return builder; },
        order: () => answerInParts((async function() {
            return { data: JSON.parse(JSON.stringify(server[table])), error: null };
        })()),
        update: function(r) { change = r; return builder; },
        eq: function(_col, id) {
            if (!change) return builder;
            if (!server.online) return Promise.resolve({ error: { message: 'Failed to fetch' } });
            server.updates.push({ id: id, row: change });
            Object.assign(server[table].find(function(r) { return r.id === id; }), change);
            return Promise.resolve({ error: null });
        },
    };
    return builder;
}

function settle() {
    return new Promise(function(resolve) { setTimeout(resolve, 0); });
}

async function sync() {
    await listLogic.hydrateFromSupabase();
    await settle();
}

function item(id) {
    return listLogic.listItems('Synced').find(function(i) { return i.id === id; });
}

// What the cache on the device holds, which is what a restart reads.
function cached(id) {
    return JSON.parse(localStorage.getItem('allProjects')).Synced.items
        .find(function(i) { return i.id === id; });
}

function push(eventType, next) {
    handlers['public:todos']({ eventType: eventType, new: next, old: { id: next.id } });
}

// The row as the server has it, without the review column.
function withoutColumn(id) {
    const next = Object.assign({}, find(id));
    delete next.entry_reviewed_at;
    return next;
}

beforeEach(async function() {
    localStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(function() {});
    vi.spyOn(console, 'log').mockImplementation(function() {});
    server = {
        online: true,
        projects: [{ id: 'proj-1', name: 'Synced', color: null, position: 0 }],
        todos: [row('a', 'Alpha', 1), row('b', 'Beta', 2, { entry_reviewed_at: null })],
        updates: [],
    };
    handlers = {};
    vi.resetModules();
    const client = await import('../src/supabaseClient.js');
    vi.spyOn(client.supabase.auth, 'getSession').mockImplementation(async function() {
        return { data: { session: { user: { id: 'user-1' } } }, error: null };
    });
    vi.spyOn(client.supabase, 'from').mockImplementation(from);
    vi.spyOn(client.supabase, 'channel').mockImplementation(function(name) {
        const chan = {
            on: function(_evt, _filter, cb) { handlers[name] = cb; return chan; },
            subscribe: function() { return chan; },
        };
        return chan;
    });
    listLogic = (await import('../src/listLogic.js')).listLogic;
    await sync();
    listLogic.subscribeToRealtime();
});

afterEach(function() {
    vi.restoreAllMocks();
    localStorage.clear();
});


// The two ways the server's row reaches the device.
const ARRIVALS = {
    'a live update': async function(id, next) { push('UPDATE', next); },
    'a sync': async function(id, next) {
        server.todos = server.todos.map(function(t) { return t.id === id ? next : t; });
        await sync();
    },
};

Object.keys(ARRIVALS).forEach(function(kind) {
    describe(kind, () => {
        const arrive = ARRIVALS[kind];

        it('with a null clears the stamp, here and in the cache, and nothing else', async () => {
            expect(item('a').entryReviewedAt).toBe(STAMP);
            await arrive('a', row('a', 'Alpha', 1, {
                entry_reviewed_at: null, entry_id: null, draft_seen_at: null, shipped_at: null,
            }));
            expect(item('a').entryReviewedAt).toBeFalsy();
            expect(cached('a').entryReviewedAt).toBeFalsy();
            // These three keep the device's value over a null.
            expect(item('a').entryId).toBe('entry-a');
            expect(item('a').draftSeenAt).toBe(STAMP);
            expect(item('a').shippedAt).toBe(STAMP);
        });

        it('with a stamp sets it', async () => {
            await arrive('b', row('b', 'Beta', 2));
            expect(item('b').entryReviewedAt).toBe(STAMP);
        });

        it('without the column keeps the stamp', async () => {
            await arrive('a', withoutColumn('a'));
            expect(item('a').entryReviewedAt).toBe(STAMP);
            expect(cached('a').entryReviewedAt).toBe(STAMP);
        });

        it('after the clearing, the next edit does not accept the change again', async () => {
            // The undo made on the first device.
            find('a').entry_reviewed_at = null;
            await arrive('a', Object.assign({}, find('a')));
            const it = item('a');
            it.tit = 'Alpha edited';
            listLogic.editToDoItem('Synced', it);
            await settle();
            expect(server.updates.length).toBe(1);
            expect(server.updates[0].row.title).toBe('Alpha edited');
            expect(server.updates[0].row.entry_reviewed_at).toBeUndefined();
            expect(find('a').entry_reviewed_at).toBeNull();
        });
    });
});


describe('a change made here and not sent yet', () => {
    beforeEach(() => { server.online = false; });

    // The first event for a task written here is taken for its own echo, so each
    // push goes out twice.
    function pushTwice(eventType, next) {
        push(eventType, next);
        push(eventType, next);
    }

    ['UPDATE', 'INSERT'].forEach(function(eventType) {
        it('an accept survives a live ' + eventType + ' with a null', async () => {
            listLogic.markEntriesReviewed(['b']);
            await settle();
            const mine = item('b').entryReviewedAt;
            expect(mine).toBeTruthy();
            pushTwice(eventType, Object.assign({}, find('b')));
            expect(item('b').entryReviewedAt).toBe(mine);
        });

        it('an undo survives a live ' + eventType + ' with the old stamp', async () => {
            listLogic.clearEntriesReviewed(['a']);
            await settle();
            pushTwice(eventType, Object.assign({}, find('a')));
            expect(item('a').entryReviewedAt).toBeFalsy();
        });
    });

    it('an accept survives a sync and is sent by it', async () => {
        listLogic.markEntriesReviewed(['b']);
        await settle();
        const mine = item('b').entryReviewedAt;
        server.online = true;
        await sync();
        expect(item('b').entryReviewedAt).toBe(mine);
        expect(find('b').entry_reviewed_at).toBe(mine);
        await sync();
        expect(item('b').entryReviewedAt).toBe(mine);
    });

    it('an undo survives a sync and is sent by it', async () => {
        listLogic.clearEntriesReviewed(['a']);
        await settle();
        server.online = true;
        await sync();
        expect(item('a').entryReviewedAt).toBeFalsy();
        expect(find('a').entry_reviewed_at).toBeNull();
        await sync();
        expect(item('a').entryReviewedAt).toBeFalsy();
    });
});
