// Task changes the server has not confirmed: they are kept in localStorage under
// `todoapp_unsentTodos`, laid over the server's rows at the next sync, and sent
// again.
//
// Bug symptom: persistMutation only logged a failed write, and the next
// hydrateFromSupabase rebuilt the project from the server's rows. An edit or a
// tick made offline went back to the old version, a deleted task returned, and
// a task added offline disappeared once the app restarted.
//
// A stand-in server holds the rows and applies each request the way Supabase
// does: an update that matches no row is not an error, and an insert whose id
// is taken fails with 23505.

import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';

const KEY = 'todoapp_unsentTodos';

let server;
let listLogic;
let handlers;

function project(id, name) {
    return { id: id, name: name, color: null, target_id: null, position: 0, updated_at: '2026-12-01T00:00:00Z' };
}

function row(id, title, position, extra) {
    return Object.assign({
        id: id, project_id: 'proj-1', title: title, description: null, due_date: null,
        priority: '1', position: position, completed: false, status: 'active',
        recurrence: null, entry_id: null, entry_reviewed_at: null, draft_seen_at: null,
        shipped_at: null, created_at: '2026-12-01T00:00:00Z',
    }, extra || {});
}

function makeServer() {
    return {
        online: true,
        // Set to 'throws' or 'error' for a session that can't be read.
        sessionFault: null,
        user: 'user-1',
        projects: [project('proj-1', 'Synced')],
        todos: [row('a', 'Alpha', 1), row('b', 'Beta', 2), row('c', 'Gamma', 3)],
        refuse: new Set(),
        requests: [],
        // When set, awaited before a todos write is answered.
        hold: null,
        // When set, called once: after a todos read is taken but before it is
        // returned, and after a write is applied.
        afterRead: null,
        afterWrite: null,
    };
}

function find(id) {
    return server.todos.find(function(t) { return t.id === id; });
}

// `req.ids` are the ids a request filters on; null for an insert or a read.
function applyWrite(req) {
    const rows = server[req.table];
    if (req.op === 'insert') {
        if (rows.some(function(r) { return r.id === req.row.id; })) {
            return { data: null, error: { code: '23505', message: 'duplicate key' } };
        }
        rows.push(Object.assign({ created_at: '2026-12-02T00:00:00Z' }, req.row));
    } else if (req.op === 'update') {
        rows.forEach(function(r) { if (req.ids.indexOf(r.id) !== -1) Object.assign(r, req.row); });
    } else {
        server[req.table] = rows.filter(function(r) {
            return req.ids ? req.ids.indexOf(r.id) === -1 : false;
        });
    }
    return { data: null, error: null };
}

async function answer(req) {
    server.requests.push(req);
    if (req.table === 'todos' && server.hold) await server.hold;
    if (!server.online) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
    const ids = req.ids || [req.row && req.row.id];
    if (ids.some(function(id) { return server.refuse.has(id); })) {
        return { data: null, error: { code: '42501', message: 'refused' } };
    }
    const result = applyWrite(req);
    if (server.afterWrite) {
        server.afterWrite();
        server.afterWrite = null;
    }
    return result;
}

function from(table) {
    const req = { table: table, op: 'select', row: null, ids: null };
    const builder = {
        select: function() { return builder; },
        order: () => answerInParts((async function() {
            if (!server.online) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
            const data = JSON.parse(JSON.stringify(server[table]))
                .sort(function(x, y) { return x.position - y.position; });
            if (table === 'todos' && server.afterRead) {
                const hook = server.afterRead;
                server.afterRead = null;
                await hook();
            }
            return { data: data, error: null };
        })()),
        insert: function(r) { req.op = 'insert'; req.row = r; return answer(req); },
        update: function(r) { req.op = 'update'; req.row = r; return builder; },
        delete: function() { req.op = 'delete'; return builder; },
        in: function(_col, ids) { req.ids = ids; return answer(req); },
        eq: function(col, value) {
            if (req.op === 'select') return builder;
            req.ids = col === 'id' ? [value] : null;
            return answer(req);
        },
    };
    return builder;
}

async function getSession() {
    if (server.sessionFault === 'throws') throw new Error('Failed to fetch');
    if (server.sessionFault === 'error') return { data: { session: null }, error: { name: 'AuthRetryableFetchError' } };
    return { data: { session: server.user ? { user: { id: server.user } } : null }, error: null };
}

// Load the app's data layer afresh, as an app restart does: memory is gone and
// only localStorage is left.
async function startApp() {
    vi.resetModules();
    const client = await import('../src/supabaseClient.js');
    handlers = {};
    vi.spyOn(client.supabase.auth, 'getSession').mockImplementation(getSession);
    vi.spyOn(client.supabase, 'from').mockImplementation(from);
    vi.spyOn(client.supabase, 'channel').mockImplementation(function(name) {
        const chan = {
            on: function(_evt, _filter, cb) { handlers[name] = cb; return chan; },
            subscribe: function() { return chan; },
        };
        return chan;
    });
    listLogic = (await import('../src/listLogic.js')).listLogic;
}

// Let every request that can finish do so.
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

function titles() {
    return listLogic.listItems('Synced')
        .map(function(i) { return i.tit; })
        .filter(function(t) { return t !== ''; });
}

function edit(id, title) {
    const it = item(id);
    it.tit = title;
    listLogic.saveToStorage();
    listLogic.editToDoItem('Synced', it);
}

function record(user) {
    return (JSON.parse(localStorage.getItem(KEY)) || {})[user || 'user-1'] || {};
}

function todoRequests() {
    return server.requests.filter(function(r) { return r.table === 'todos'; });
}

beforeEach(async function() {
    localStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(function() {});
    vi.spyOn(console, 'log').mockImplementation(function() {});
    vi.spyOn(console, 'error').mockImplementation(function() {});
    server = makeServer();
    await startApp();
    await sync();
    server.requests.length = 0;
});

afterEach(function() {
    vi.restoreAllMocks();
    localStorage.clear();
});


describe('a task change made offline survives the next sync', () => {
    const CHANGES = {
        edit: {
            make: function() { edit('b', 'Beta edited'); },
            check: function() {
                expect(item('b').tit).toBe('Beta edited');
                expect(find('b').title).toBe('Beta edited');
            },
        },
        tick: {
            make: function() { listLogic.setToDoCompleted('Synced', item('b'), true); },
            check: function() {
                expect(item('b').completed).toBe(true);
                expect(find('b').completed).toBe(true);
            },
        },
        add: {
            make: function() { listLogic.addEntryTodo('Synced', 'Delta', 'note', 'entry-1'); },
            check: function() {
                const added = listLogic.listItems('Synced').filter(function(i) { return i.tit === 'Delta'; });
                expect(added.length).toBe(1);
                expect(added[0].desc).toBe('note');
                expect(added[0].entryId).toBe('entry-1');
                expect(find(added[0].id).title).toBe('Delta');
            },
        },
        delete: {
            make: function() { listLogic.removeToDoByItem('Synced', item('b')); },
            check: function() {
                expect(item('b')).toBeUndefined();
                expect(find('b')).toBeUndefined();
            },
        },
    };

    Object.keys(CHANGES).forEach(function(kind) {
        it(kind + ', in the same tab', async () => {
            server.online = false;
            CHANGES[kind].make();
            await settle();
            await sync();
            server.online = true;
            await sync();
            CHANGES[kind].check();
            expect(record()).toEqual({});
        });

        it(kind + ', after a restart', async () => {
            server.online = false;
            CHANGES[kind].make();
            await settle();
            await startApp();
            server.online = true;
            await sync();
            CHANGES[kind].check();
            expect(record()).toEqual({});
        });
    });
});


describe('rule 1: what is recorded, and when it is removed', () => {
    it('is stored before the request goes out and removed once confirmed', async () => {
        let stored = null;
        const push = server.requests.push;
        server.requests.push = function(req) {
            stored = record();
            return push.call(this, req);
        };
        edit('b', 'Beta edited');
        await settle();
        expect(stored.b.op).toBe('update');
        expect(stored.b.payload.title).toBe('Beta edited');
        expect(stored.b.payload.project_id).toBe('proj-1');
        expect(record()).toEqual({});
    });

    it('an older answer never clears a newer change', async () => {
        let release;
        server.hold = new Promise(function(resolve) { release = resolve; });
        edit('b', 'First');
        await settle();
        // The second edit is made while the first is on its way. The first is
        // confirmed, then the connection drops.
        edit('b', 'Second');
        server.afterWrite = function() { server.online = false; };
        release();
        await settle();
        expect(find('b').title).toBe('First');
        expect(record().b.payload.title).toBe('Second');
        server.online = true;
        await sync();
        expect(find('b').title).toBe('Second');
    });

    ['throws', 'error'].forEach(function(fault) {
        it('uses the last user id when the session ' + (fault === 'throws' ? 'read throws' : 'comes back with an error'), async () => {
            server.sessionFault = fault;
            edit('b', 'Beta edited');
            await settle();
            expect(todoRequests()).toEqual([]);
            expect(record('user-1').b.payload.title).toBe('Beta edited');
            server.sessionFault = null;
            await sync();
            expect(item('b').tit).toBe('Beta edited');
            expect(find('b').title).toBe('Beta edited');
        });
    });

    it('records nothing with no account', async () => {
        listLogic.handleSignOut();
        server.user = null;
        await startApp();
        listLogic.addProject('Offline');
        listLogic.addToDo('Offline', 'Local only');
        await settle();
        expect(JSON.parse(localStorage.getItem(KEY)) || {}).toEqual({});
    });

    it('a failed localStorage write is reported and never throws', async () => {
        const reported = [];
        listLogic.setStorageErrorHandler(function(_err, key) { reported.push(key); });
        server.online = false;
        const real = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(key, value) {
            if (key === KEY) throw new Error('QuotaExceededError');
            return real.call(this, key, value);
        });
        edit('b', 'Beta edited');
        await settle();
        expect(reported).toContain(KEY);
        // The copy in memory still covers this tab.
        server.online = true;
        await sync();
        expect(item('b').tit).toBe('Beta edited');
        expect(find('b').title).toBe('Beta edited');
    });
});


describe('rule 2: several changes to one task become one entry', () => {
    it('an insert followed by edits stays an insert with the latest values', async () => {
        server.online = false;
        const id = listLogic.addEntryTodo('Synced', 'Delta', '', '');
        await settle();
        edit(id, 'Delta edited');
        await settle();
        expect(record()[id].op).toBe('insert');
        expect(record()[id].payload.title).toBe('Delta edited');
        expect(Object.keys(record())).toEqual([id]);
    });

    it('an edit to a task whose insert failed creates the row', async () => {
        server.online = false;
        const id = listLogic.addEntryTodo('Synced', 'Delta', '', '');
        await settle();
        server.online = true;
        edit(id, 'Delta edited');
        await settle();
        expect(find(id).title).toBe('Delta edited');
        expect(record()).toEqual({});
    });

    it('an edit made while the insert is on its way waits for it and is confirmed', async () => {
        let release;
        server.hold = new Promise(function(resolve) { release = resolve; });
        const id = listLogic.addEntryTodo('Synced', 'Delta', '', '');
        await settle();
        edit(id, 'Delta edited');
        await settle();
        expect(todoRequests().length).toBe(1);
        release();
        await settle();
        expect(todoRequests().map(function(r) { return r.op; })).toEqual(['insert', 'update']);
        expect(find(id).title).toBe('Delta edited');
        expect(record()).toEqual({});
    });

    it('a delete replaces an edit, and a late edit of the deleted task changes nothing', async () => {
        server.online = false;
        const it = item('b');
        edit('b', 'Beta edited');
        listLogic.removeToDoByItem('Synced', it);
        listLogic.editToDoItem('Synced', it);
        await settle();
        expect(record().b.op).toBe('delete');
        server.online = true;
        await sync();
        expect(find('b')).toBeUndefined();
        expect(item('b')).toBeUndefined();
    });

    it('an add after a delete (the undo) is an insert', async () => {
        server.online = false;
        const it = item('b');
        listLogic.removeToDoByItem('Synced', it);
        await settle();
        listLogic.insertToDoAt('Synced', it, 2);
        await settle();
        expect(record().b.op).toBe('insert');
        server.online = true;
        await sync();
        expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
        expect(server.todos.length).toBe(3);
        expect(record()).toEqual({});
    });

    it('cleared columns stay cleared through a later edit, unless set again', async () => {
        find('b').shipped_at = '2026-12-03T00:00:00Z';
        find('b').entry_reviewed_at = '2026-12-04T00:00:00Z';
        await sync();
        server.online = false;
        listLogic.clearEntryShipped('b');
        await settle();
        edit('b', 'Beta edited');
        await settle();
        expect(record().b.payload.clear_columns).toEqual(['shipped_at', 'entry_reviewed_at']);
        listLogic.stampEntryShipped('b');
        await settle();
        expect(record().b.payload.clear_columns).toEqual(['entry_reviewed_at']);
        await startApp();
        server.online = true;
        await sync();
        expect(find('b').entry_reviewed_at).toBeNull();
        expect(find('b').shipped_at).toBe(item('b').shippedAt);
        expect(find('b').shipped_at).not.toBe('2026-12-03T00:00:00Z');
        expect(item('b').entryReviewedAt).toBeUndefined();
    });
});


describe('rule 3: at a sync', () => {
    // An earlier version could move a todo offline; the device may not have synced since.
    it('a todo moved into a project the server does not have yet ends up in that one only', async () => {
        server.online = false;
        listLogic.addProject('Fresh');
        const moved = item('b');
        const items = listLogic.listItems('Synced');
        items.splice(items.indexOf(moved), 1);
        listLogic.listItems('Fresh').push(moved);
        listLogic.saveToStorage();
        await settle();
        server.online = true;
        await sync();
        await settle();
        expect(titles()).toEqual(['Alpha', 'Gamma']);
        expect(listLogic.listItems('Fresh').map(function(i) { return i.id; })).toContain('b');
        expect(find('b').project_id).toBe(listLogic.getProjectId('Fresh'));
    });

    it('sorts by position again once the record is applied', async () => {
        server.online = false;
        listLogic.reorderToDo('Synced', 2, 0);
        await settle();
        await startApp();
        server.online = true;
        await sync();
        expect(titles()).toEqual(['Gamma', 'Alpha', 'Beta']);
    });

    it('sends each entry once, and skips a task whose request is still on its way', async () => {
        server.online = false;
        edit('a', 'Alpha edited');
        await settle();
        server.online = true;
        let release;
        server.hold = new Promise(function(resolve) { release = resolve; });
        edit('b', 'Beta edited');
        await settle();
        server.requests.length = 0;
        await sync();
        expect(todoRequests().map(function(r) { return r.ids; })).toEqual([['a']]);
        // The one on its way is still laid over the old row.
        expect(item('b').tit).toBe('Beta edited');
        release();
        await settle();
        expect(find('b').title).toBe('Beta edited');
        expect(record()).toEqual({});
    });

    it('sends an insert whose row is already on the server as an update', async () => {
        server.online = false;
        const id = listLogic.addEntryTodo('Synced', 'Delta', '', '');
        await settle();
        // The insert did land; only its answer was lost.
        server.todos.push(row(id, 'Delta', 0));
        edit(id, 'Delta edited');
        await settle();
        server.online = true;
        server.requests.length = 0;
        await sync();
        expect(todoRequests().map(function(r) { return r.op; })).toEqual(['update']);
        expect(find(id).title).toBe('Delta edited');
        expect(record()).toEqual({});
    });

    it('a change confirmed while the rows were being read is not undone by them', async () => {
        server.afterRead = async function() {
            edit('b', 'Beta edited');
            listLogic.removeToDoByItem('Synced', item('c'));
            await settle();
            expect(record()).toEqual({});
        };
        await sync();
        expect(titles()).toEqual(['Alpha', 'Beta edited']);
        expect(find('b').title).toBe('Beta edited');
    });
});


describe('rule 4: edited on another device meanwhile', () => {
    it('the unsent local change wins for the whole task', async () => {
        server.online = false;
        edit('b', 'Mine');
        await settle();
        Object.assign(find('b'), { title: 'Theirs', description: 'their note' });
        server.online = true;
        await sync();
        expect(item('b').tit).toBe('Mine');
        expect(item('b').desc).toBe('');
        expect(find('b').title).toBe('Mine');
        expect(find('b').description).toBeNull();
    });

    it('a live update to a task with an unsent change is ignored, and to others is not', async () => {
        listLogic.subscribeToRealtime();
        server.online = false;
        edit('b', 'Mine');
        await settle();
        const push = function(id, title) {
            handlers['public:todos']({ eventType: 'UPDATE', new: row(id, title, 1), old: { id: id } });
        };
        // The first event for a task written here is taken for its own echo.
        push('b', 'Mine');
        push('b', 'Theirs');
        push('a', 'Alpha theirs');
        expect(item('b').tit).toBe('Mine');
        expect(item('a').tit).toBe('Alpha theirs');
    });
});


describe('rule 5: a reorder is only an order', () => {
    it('puts back the position and keeps what another device changed', async () => {
        server.online = false;
        listLogic.reorderToDo('Synced', 2, 0);
        await settle();
        Object.assign(find('b'), { title: 'Theirs', description: 'their note', completed: true });
        server.online = true;
        server.requests.length = 0;
        await sync();
        expect(item('b').tit).toBe('Theirs');
        expect(item('b').desc).toBe('their note');
        expect(item('b').completed).toBe(true);
        expect(find('b').title).toBe('Theirs');
        expect(find('c').position).toBe(1);
        todoRequests().forEach(function(r) { expect(Object.keys(r.row)).toEqual(['position']); });
        expect(todoRequests().length).toBe(3);
        expect(record()).toEqual({});
    });

    it('the re-sort after a tick is an order too', async () => {
        server.online = false;
        listLogic.setToDoCompleted('Synced', item('a'), true);
        listLogic.sortCompletedToBottom('Synced');
        await settle();
        expect(record().a.order).toBeUndefined();
        expect(record().b.order).toBe(true);
        find('b').title = 'Theirs';
        server.online = true;
        await sync();
        expect(titles()).toEqual(['Theirs', 'Gamma', 'Alpha']);
        expect(find('a').completed).toBe(true);
        expect(find('b').title).toBe('Theirs');
    });

    it('on top of an unsent edit keeps the edit', async () => {
        server.online = false;
        edit('b', 'Beta edited');
        await settle();
        listLogic.reorderToDo('Synced', 1, 0);
        await settle();
        await startApp();
        server.online = true;
        await sync();
        expect(titles()).toEqual(['Beta edited', 'Alpha', 'Gamma']);
        expect(find('b').title).toBe('Beta edited');
        expect(find('b').position).toBe(1);
    });

    // Bug symptom: online, the re-sort after a tick and a drag sent every task
    // of the project whole, as this device last knew it, so a task another
    // device had ticked or renamed since went back to its old version.
    const MOVES = {
        'a tick here': {
            make: function() {
                listLogic.setToDoCompleted('Synced', item('a'), true);
                listLogic.sortCompletedToBottom('Synced');
            },
            order: ['b', 'c', 'a'],
        },
        'a drag here': {
            make: function() { listLogic.reorderToDo('Synced', 2, 0); },
            order: ['c', 'a', 'b'],
        },
    };

    Object.keys(MOVES).forEach(function(kind) {
        it(kind + ', online, keeps what another device changed', async () => {
            find('b').completed = true;
            find('c').title = 'Theirs';
            MOVES[kind].make();
            await settle();
            expect(find('b').completed).toBe(true);
            expect(find('c').title).toBe('Theirs');
            expect(find('a').completed).toBe(kind === 'a tick here');
            expect(MOVES[kind].order.map(function(id) { return find(id).position; })).toEqual([1, 2, 3]);
            todoRequests().filter(function(r) { return r.ids[0] !== 'a'; })
                .forEach(function(r) { expect(Object.keys(r.row)).toEqual(['position']); });
            expect(record()).toEqual({});
        });
    });

    ['is confirmed', 'fails'].forEach(function(outcome) {
        it('a drag made before an edit\'s request has ended keeps the edit when that request ' + outcome, async () => {
            let endEdit;
            let endDrag;
            server.hold = new Promise(function(resolve) { endEdit = resolve; });
            edit('b', 'Beta edited');
            await settle();
            listLogic.reorderToDo('Synced', 1, 0);
            await settle();
            server.hold = new Promise(function(resolve) { endDrag = resolve; });
            server.online = outcome === 'is confirmed';
            endEdit();
            await settle();
            expect(find('b').title).toBe(server.online ? 'Beta edited' : 'Beta');
            server.online = true;
            endDrag();
            await settle();
            expect(find('b').title).toBe('Beta edited');
            expect(find('b').position).toBe(1);
            expect(record().b).toBeUndefined();
        });
    });

    it('a drag of a task whose insert failed creates the whole row', async () => {
        server.online = false;
        const id = listLogic.addEntryTodo('Synced', 'Delta', 'note', '');
        await settle();
        server.online = true;
        listLogic.reorderToDo('Synced', 3, 0);
        await settle();
        expect(find(id).title).toBe('Delta');
        expect(find(id).description).toBe('note');
        expect(find(id).position).toBe(1);
        expect(record()).toEqual({});
    });
});


describe('rule 6: deletes', () => {
    it('a task deleted here stays deleted even if it was edited elsewhere', async () => {
        server.online = false;
        listLogic.removeToDoByItem('Synced', item('b'));
        await settle();
        find('b').title = 'Theirs';
        server.online = true;
        await sync();
        expect(item('b')).toBeUndefined();
        expect(find('b')).toBeUndefined();
    });

    it('clearing completed tasks offline deletes them all at the next sync', async () => {
        listLogic.setToDoCompleted('Synced', item('a'), true);
        listLogic.setToDoCompleted('Synced', item('b'), true);
        await settle();
        server.online = false;
        listLogic.removeCompletedToDos('Synced');
        await settle();
        await startApp();
        server.online = true;
        await sync();
        expect(titles()).toEqual(['Gamma']);
        expect(server.todos.map(function(t) { return t.id; })).toEqual(['c']);
        expect(record()).toEqual({});
    });

    it('a task deleted elsewhere stays deleted despite an unsent edit, and its entry is dropped', async () => {
        server.online = false;
        edit('b', 'Beta edited');
        await settle();
        server.todos = server.todos.filter(function(t) { return t.id !== 'b'; });
        server.online = true;
        server.requests.length = 0;
        await sync();
        expect(item('b')).toBeUndefined();
        expect(find('b')).toBeUndefined();
        expect(todoRequests()).toEqual([]);
        expect(record()).toEqual({});
    });

    it('changes in a project the server no longer has are dropped', async () => {
        server.projects.push(project('proj-2', 'Doomed'));
        server.todos.push(row('d', 'Delta', 1, { project_id: 'proj-2' }));
        await sync();
        server.online = false;
        listLogic.setToDoCompleted('Doomed', listLogic.listItems('Doomed')[1], true);
        listLogic.addEntryTodo('Doomed', 'Epsilon', '', '');
        await settle();
        server.projects.pop();
        server.todos.pop();
        server.online = true;
        server.requests.length = 0;
        await sync();
        expect(listLogic.listProjectsArray()).toEqual(['Synced']);
        expect(server.requests).toEqual([]);
        expect(record()).toEqual({});
    });

    it('a project that exists only here is still pushed with its tasks, each once', async () => {
        server.online = false;
        listLogic.addProject('Offline');
        const id = listLogic.addEntryTodo('Offline', 'Delta', '', '');
        await settle();
        await startApp();
        server.online = true;
        server.requests.length = 0;
        await sync();
        expect(server.projects.map(function(p) { return p.name; })).toEqual(['Synced', 'Offline']);
        expect(find(id).title).toBe('Delta');
        expect(todoRequests().map(function(r) { return r.op; })).toEqual(['insert']);
        expect(record()).toEqual({});
    });
});


describe('rule 7: sign-out', () => {
    it('keeps the record for the same account and never uses it for another', async () => {
        server.online = false;
        edit('b', 'Beta edited');
        await settle();
        listLogic.handleSignOut();
        expect(record('user-1').b.payload.title).toBe('Beta edited');

        server.online = true;
        server.user = 'user-2';
        server.requests.length = 0;
        await sync();
        expect(item('b').tit).toBe('Beta');
        expect(todoRequests()).toEqual([]);
        expect(record('user-1').b.payload.title).toBe('Beta edited');

        listLogic.handleSignOut();
        server.user = 'user-1';
        await sync();
        expect(item('b').tit).toBe('Beta edited');
        expect(find('b').title).toBe('Beta edited');
        expect(record('user-1')).toEqual({});
    });

    it('a write still waiting its turn at sign-out is not sent for the next account', async () => {
        let release;
        server.hold = new Promise(function(resolve) { release = resolve; });
        edit('b', 'First');
        await settle();
        edit('b', 'Second');
        await settle();
        listLogic.handleSignOut();
        server.user = 'user-2';
        release();
        await settle();
        expect(todoRequests().length).toBe(1);
        expect(record('user-1').b.payload.title).toBe('Second');
    });
});


describe('rule 8: a change the server refuses', () => {
    it('is kept and tried once at each sync, and does not stop the others', async () => {
        server.refuse.add('a');
        server.online = false;
        edit('a', 'Alpha edited');
        edit('b', 'Beta edited');
        await settle();
        server.online = true;
        for (let round = 0; round < 3; round++) {
            server.requests.length = 0;
            console.warn.mockClear();
            await sync();
            expect(todoRequests().filter(function(r) { return r.ids[0] === 'a'; }).length).toBe(1);
            expect(console.warn).toHaveBeenCalledWith('[persistMutation] update error:', expect.anything());
            expect(item('a').tit).toBe('Alpha edited');
            expect(find('b').title).toBe('Beta edited');
            expect(Object.keys(record())).toEqual(['a']);
        }
        server.refuse.clear();
        await sync();
        expect(find('a').title).toBe('Alpha edited');
        expect(record()).toEqual({});
    });
});


describe('rule 9: a wipe and replace', () => {
    it('empties the record for that account first', async () => {
        server.online = false;
        edit('b', 'Beta edited');
        listLogic.removeToDoByItem('Synced', item('c'));
        await settle();
        const all = JSON.parse(localStorage.getItem(KEY));
        all['user-2'] = { z: { op: 'delete', payload: { id: 'z' }, token: 't' } };
        localStorage.setItem(KEY, JSON.stringify(all));

        listLogic.replaceAllProjects([{ name: 'Imported', items: [] }]);
        await settle();
        expect(record('user-1')).toEqual({});
        expect(Object.keys(record('user-2'))).toEqual(['z']);
    });
});
