// A task's title changed in its row reaches the server however the field is
// left, not only on Enter.
//
// Bug symptom: a title changed and then left by clicking away was saved on that
// device alone. Nothing marked it as unsent, so the next hydrateFromSupabase
// rebuilt the task from the server's row and the old title was back.
//
// A stand-in server holds the rows, as in listLogicUnsentTodos.test.js, and
// real rows from buildToDoRow are typed into.

import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';

let server;
let listLogic;
let rows;
let handlers;
let stopListening = [];
const realListen = new Map([
    [window, window.addEventListener],
    [document, document.addEventListener],
]);

function row(id, title, position, extra) {
    return Object.assign({
        id: id, project_id: 'proj-1', title: title, description: null, due_date: '2026-12-20',
        priority: '2', position: position, completed: false, status: 'active',
        recurrence: null, entry_id: null, entry_reviewed_at: null, draft_seen_at: null,
        shipped_at: null, created_at: '2026-12-01T00:00:00Z',
    }, extra || {});
}

function find(id) {
    return server.todos.find(function(t) { return t.id === id; });
}

async function answer(req) {
    if (server.online && req.table === 'todos') server.requests.push(req);
    if (!server.online) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
    const table = server[req.table] || [];
    if (req.op === 'insert') table.push(Object.assign({ created_at: '2026-12-02T00:00:00Z' }, req.row));
    if (req.op === 'update') table.forEach(function(r) { if (r.id === req.id) Object.assign(r, req.row); });
    if (req.op === 'delete') server[req.table] = table.filter(function(r) { return r.id !== req.id; });
    return { data: null, error: null };
}

function from(table) {
    const req = { table: table, op: 'select', row: null, id: null };
    const builder = {
        select: function() { return builder; },
        in: function() { return builder; },
        limit: function() { return builder; },
        order: () => answerInParts((async function() {
            if (!server.online) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
            return { data: JSON.parse(JSON.stringify(server[table] || [])), error: null };
        })()),
        insert: function(r) { req.op = 'insert'; req.row = r; return answer(req); },
        update: function(r) { req.op = 'update'; req.row = r; return builder; },
        delete: function() { req.op = 'delete'; return builder; },
        eq: function(col, value) {
            if (req.op === 'select') return builder;
            req.id = value;
            return answer(req);
        },
    };
    return builder;
}

// Load the app afresh, as a restart does: only localStorage is left. The page
// listeners of the previous load are taken off, since its document is gone too.
async function startApp() {
    stopListening.forEach(function(stop) { stop(); });
    stopListening = [];
    document.body.innerHTML = '<div id="mainList"></div>';
    vi.resetModules();
    [window, document].forEach(function(target) {
        const real = realListen.get(target);
        target.addEventListener = function(type, fn, opts) {
            stopListening.push(function() { target.removeEventListener(type, fn, opts); });
            return real.call(target, type, fn, opts);
        };
    });
    const client = await import('../src/supabaseClient.js');
    handlers = {};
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
    rows = await import('../src/toDoRow.js');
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

// Clear the list without a blur, as Firefox does when it removes a focused
// field, and draw it again.
function clearList() {
    const list = document.getElementById('mainList');
    const swallow = function(event) { event.stopImmediatePropagation(); };
    window.addEventListener('blur', swallow, true);
    while (list.firstChild) list.removeChild(list.firstChild);
    window.removeEventListener('blur', swallow, true);
}

function draw() {
    clearList();
    rows.addToDos_restore(listLogic.listItems('Synced'), 'Synced');
}

function rowOf(id) {
    return Array.from(document.querySelectorAll('#toDoChild')).find(function(r) {
        return r.__item.id === id;
    });
}

function fieldOf(id) {
    return rowOf(id).querySelector('[id="toDoInput"]');
}

function press(field, key) {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true }));
}

function release(field, key) {
    field.dispatchEvent(new KeyboardEvent('keyup', { key: key, bubbles: true }));
}

function type(field, text) {
    field.value = text;
    release(field, 'a');
}

function open(id) {
    const field = fieldOf(id);
    field.focus();
    return field;
}

function hidePage() {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
}

function pushFromElsewhere(id, title) {
    Object.assign(find(id), { title: title });
    handlers['public:todos']({ eventType: 'UPDATE', new: Object.assign({}, find(id)), old: { id: id } });
}

function sentTitles() {
    return server.requests.map(function(r) { return r.op + ' ' + r.row.title; });
}

beforeEach(async function() {
    localStorage.clear();
    ['warn', 'log', 'error'].forEach(function(level) {
        vi.spyOn(console, level).mockImplementation(function() {});
    });
    server = {
        online: true,
        projects: [{ id: 'proj-1', name: 'Synced', color: null, target_id: null, position: 0, updated_at: '2026-12-01T00:00:00Z' }],
        todos: [row('a', 'Alpha', 1), row('b', 'Beta', 2)],
        requests: [],
    };
    await startApp();
    await sync();
    listLogic.subscribeToRealtime();
    draw();
    await settle();
    server.requests.length = 0;
});

afterEach(function() {
    stopListening.forEach(function(stop) { stop(); });
    stopListening = [];
    realListen.forEach(function(real, target) { target.addEventListener = real; });
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    // A keystroke's save waits 200ms and outlives the module reset. Left pending,
    // it writes this test's titles over the next test's.
    listLogic.flushPendingSave();
    localStorage.clear();
});


describe('a title left by clicking away', () => {
    it('is on the server and survives a sync', async () => {
        const field = open('b');
        type(field, '  Beta edited ');
        field.blur();
        await settle();
        expect(sentTitles()).toEqual(['update Beta edited']);
        await sync();
        expect(item('b').tit).toBe('Beta edited');
        expect(find('b').title).toBe('Beta edited');
    });

    it('survives a restart', async () => {
        const field = open('b');
        type(field, 'Beta edited');
        field.blur();
        await settle();
        await startApp();
        await sync();
        expect(item('b').tit).toBe('Beta edited');
    });

    [false, true].forEach(function(restart) {
        it('offline, is sent at the next sync' + (restart ? ' after a restart' : ''), async () => {
            server.online = false;
            const field = open('b');
            type(field, 'Beta edited');
            field.blur();
            await settle();
            expect(find('b').title).toBe('Beta');
            if (restart) await startApp();
            server.online = true;
            await sync();
            expect(item('b').tit).toBe('Beta edited');
            expect(find('b').title).toBe('Beta edited');
            expect(JSON.parse(localStorage.getItem('todoapp_unsentTodos'))['user-1']).toEqual({});
        });
    });

    it('is saved when the text changed with no keyup', async () => {
        const field = open('b');
        field.value = 'Pasted';
        field.blur();
        await settle();
        expect(sentTitles()).toEqual(['update Pasted']);
        expect(item('b').tit).toBe('Pasted');
        expect(JSON.parse(localStorage.getItem('allProjects')).Synced.items
            .some(function(i) { return i.tit === 'Pasted'; })).toBe(true);
        expect(rowOf('b').querySelector('[id="toDoTitleDisplay"]').textContent).toBe('Pasted');
    });

    it('is sent again when it is changed back in a second edit', async () => {
        let field = open('b');
        type(field, 'Beta edited');
        field.blur();
        field = open('b');
        type(field, 'Beta');
        field.blur();
        await settle();
        expect(sentTitles()).toEqual(['update Beta edited', 'update Beta']);
    });

    it('finds the task when another device renamed its project meanwhile', async () => {
        const field = open('b');
        type(field, 'Beta edited');
        server.projects[0].name = 'Moved';
        handlers['public:projects']({ eventType: 'UPDATE', new: Object.assign({}, server.projects[0]), old: { id: 'proj-1' } });
        field.blur();
        await settle();
        expect(sentTitles()).toEqual(['update Beta edited']);
    });
});


describe('a field that was only visited', () => {
    it('sends nothing', async () => {
        const field = open('b');
        release(field, 'Tab');
        field.blur();
        await settle();
        expect(sentTitles()).toEqual([]);
    });

    ['before the visit', 'during the visit'].forEach(function(when) {
        ['blur', 'Enter', 'Escape'].forEach(function(how) {
            it('keeps a title sent by another device ' + when + ', left by ' + how, async () => {
                if (when === 'before the visit') pushFromElsewhere('b', 'Theirs');
                const field = open('b');
                if (when === 'during the visit') pushFromElsewhere('b', 'Theirs');
                expect(field.value).toBe('Beta');
                release(field, 'ArrowLeft');
                if (how === 'blur') field.blur(); else press(field, how);
                hidePage();
                await settle();
                expect(sentTitles()).toEqual([]);
                expect(item('b').tit).toBe('Theirs');
                expect(rowOf('b').querySelector('[id="toDoTitleDisplay"]').textContent).toBe('Theirs');
                expect(field.value).toBe('Theirs');
                expect(find('b').title).toBe('Theirs');
            });
        });
    });

    it('emptied, keeps a title sent by another device', async () => {
        const field = open('b');
        type(field, 'B');
        pushFromElsewhere('b', 'Theirs');
        type(field, '');
        field.blur();
        await settle();
        expect(sentTitles()).toEqual([]);
        expect(item('b').tit).toBe('Theirs');
        expect(field.value).toBe('Theirs');
    });
});


describe('Enter', () => {
    it('sends the change once', async () => {
        const field = open('b');
        type(field, 'Beta edited');
        press(field, 'Enter');
        hidePage();
        await settle();
        expect(document.activeElement).not.toBe(field);
        expect(sentTitles()).toEqual(['update Beta edited']);
        expect(item('b').tit).toBe('Beta edited');
    });

    it('gives a task that has no due date none, and sends nothing', async () => {
        item('b').due = '';
        const field = open('b');
        press(field, 'Enter');
        await settle();
        expect(sentTitles()).toEqual([]);
        expect(item('b').due).toBe('');
    });
});


describe('Escape and an emptied field', () => {
    function leave(field, how) {
        if (how === 'Escape') { press(field, 'Escape'); return; }
        type(field, '');
        field.blur();
    }

    ['Escape', 'emptied'].forEach(function(how) {
        it(how + ' puts the old title back and sends nothing', async () => {
            const field = open('b');
            type(field, 'Half');
            leave(field, how);
            await settle();
            expect(sentTitles()).toEqual([]);
            expect(item('b').tit).toBe('Beta');
            expect(field.value).toBe('Beta');
            expect(localStorage.getItem('allProjects')).not.toContain('Half');
        });

        it(how + ' sends the old title once the half typed one was sent', async () => {
            const field = open('b');
            type(field, 'Half');
            hidePage();
            leave(field, how);
            await settle();
            expect(sentTitles()).toEqual(['update Half', 'update Beta']);
            expect(item('b').tit).toBe('Beta');
            expect(find('b').title).toBe('Beta');
        });
    });
});


describe('the blank row', () => {
    function blank() {
        return document.querySelector('[data-original-blank="true"] #toDoInput');
    }

    it('gets no title and sends nothing until Enter', async () => {
        const field = blank();
        const blankItem = field.closest('#toDoChild').__item;
        field.focus();
        type(field, 'Not yet');
        hidePage();
        field.blur();
        // A second visit used to take the typed text for the title to put back.
        field.focus();
        type(field, '');
        field.blur();
        field.focus();
        press(field, 'Escape');
        window.dispatchEvent(new Event('pagehide'));
        await settle();
        expect(blankItem.tit).toBe('');
        expect(sentTitles()).toEqual([]);
        expect(localStorage.getItem('allProjects')).not.toContain('Not yet');
    });

    it('becomes a task on Enter with one insert', async () => {
        const field = blank();
        field.focus();
        type(field, 'New task');
        press(field, 'Enter');
        await settle();
        expect(sentTitles().filter(function(t) { return /^insert/.test(t); })).toEqual(['insert New task']);
        expect(server.todos.filter(function(t) { return t.title === 'New task'; }).length).toBe(1);
    });
});


describe('a page that goes away, or a list drawn again, with the field open', () => {
    it('sends each text once', async () => {
        const field = open('b');
        field.value = 'One';
        hidePage();
        window.dispatchEvent(new Event('pagehide'));
        await settle();
        expect(sentTitles()).toEqual(['update One']);
        expect(document.activeElement).toBe(field);
        type(field, 'Two');
        hidePage();
        field.blur();
        window.dispatchEvent(new Event('pagehide'));
        await settle();
        expect(sentTitles()).toEqual(['update One', 'update Two']);
    });

    it('pagehide alone is enough, and the change outlives the page', async () => {
        server.online = false;
        open('b').value = 'Closed';
        window.dispatchEvent(new Event('pagehide'));
        await settle();
        await startApp();
        server.online = true;
        await sync();
        expect(item('b').tit).toBe('Closed');
        expect(find('b').title).toBe('Closed');
    });

    it('a redraw with no blur saves the title and shows it', async () => {
        open('b').value = 'Redrawn';
        draw();
        hidePage();
        await settle();
        expect(sentTitles()).toEqual(['update Redrawn']);
        expect(fieldOf('b').value).toBe('Redrawn');
    });

    it('a redraw after a sync puts the title on the task the sync made', async () => {
        const before = item('b');
        type(open('b'), 'Redrawn');
        await sync();
        expect(item('b')).not.toBe(before);
        expect(item('b').tit).toBe('Beta');
        draw();
        await settle();
        expect(item('b').tit).toBe('Redrawn');
        expect(fieldOf('b').value).toBe('Redrawn');
        expect(sentTitles()).toEqual(['update Redrawn']);
    });

    it('a reorder saves the title', async () => {
        open('b').value = 'Moved';
        rows.reorderToDoDOM('Synced');
        await settle();
        expect(sentTitles()).toEqual(['update Moved']);
    });

    it('a redraw with an emptied field shows the old title', async () => {
        const field = open('b');
        type(field, 'B');
        type(field, '');
        draw();
        await settle();
        expect(sentTitles()).toEqual([]);
        expect(fieldOf('b').value).toBe('Beta');
        expect(item('b').tit).toBe('Beta');
    });

    it('does not bring back a task that was deleted', async () => {
        type(open('b'), 'Gone');
        listLogic.removeToDoByItem('Synced', item('b'));
        draw();
        hidePage();
        await settle();
        expect(server.requests.map(function(r) { return r.op; }).filter(function(op) { return op !== 'delete'; })).toEqual([]);
        expect(find('b')).toBeUndefined();
    });

    it('adds no page listener per row', () => {
        const before = stopListening.length;
        rows.buildToDoRow(item('a'), 'Synced');
        expect(stopListening.length).toBe(before);
    });
});


describe('a repeating task', () => {
    it('sends its old title in pastTitles once', async () => {
        find('b').recurrence = { pattern: 'daily' };
        server.todos.push(row('done', 'Beta', 3, { completed: true, due_date: '2026-12-19' }));
        await sync();
        draw();
        server.requests.length = 0;
        const field = open('b');
        type(field, 'Beta edited');
        hidePage();
        field.blur();
        await settle();
        expect(sentTitles()).toEqual(['update Beta edited']);
        expect(server.requests[0].row.recurrence.pastTitles).toEqual([{ tit: 'Beta', until: '12-19-2026' }]);
    });
});
