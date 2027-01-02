// A task's notes are saved when they were changed, and only then.
//
// Bug symptom: both notes fields saved the whole task every time they were left.
// With a task's sheet open on the phone, notes rewritten and ticked on the
// computer went back to the old text, unticked, when the sheet was closed. Typed
// notes went onto the item the field was drawn with, which a sync replaces.
//
// A stand-in server holds the rows, as in titleLeftWithoutEnter.test.js, and the
// real field in the row's panel and the real sheet are both typed into.

import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';

// jsdom decodes no images, so a picked file preps to a tiny PNG.
vi.mock('../src/imagePrep.js', async (importOriginal) => ({
    ...(await importOriginal()),
    prepareImage: async () => ({ media_type: 'image/png', data: 'iVBORw0KGgo=' }),
    readImageSize: async () => ({ width: 640, height: 480 }),
}));

// The file picker lists one file.
vi.mock('../src/claudeSheet.js', async (importOriginal) => ({
    ...(await importOriginal()),
    getCachedManifest: () => ({ ok: true, files: ['picked.js'] }),
}));

let server;
let listLogic;
let rows;
let queue;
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
    if (req.table === 'todos') server.requests.push(req);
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

async function startApp() {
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
    queue = await import('../src/agentQueueStore.js');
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

function rowOf(id) {
    return Array.from(document.querySelectorAll('#toDoChild')).find(function(r) {
        return r.__item.id === id;
    });
}

function release(field, key) {
    field.dispatchEvent(new KeyboardEvent('keyup', { key: key, bubbles: true }));
}

function press(field, key, extra) {
    field.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: key, bubbles: true, cancelable: true }, extra)));
}

function type(field, text) {
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    release(field, 'a');
}

// Another device changes a row. `how` is the way this one hears about it: a
// realtime event changes the item in place, a sync puts a new one in its place.
async function changeElsewhere(id, fields, how) {
    const before = item(id);
    Object.assign(find(id), fields);
    if (how === 'sync') {
        await sync();
        expect(item(id)).not.toBe(before);
    } else {
        handlers['public:todos']({ eventType: 'UPDATE', new: Object.assign({}, find(id)), old: { id: id } });
    }
}

// The server tells this device about its own last save too, and that is skipped.
function hearOwnSave(id) {
    handlers['public:todos']({ eventType: 'UPDATE', new: Object.assign({}, find(id)), old: { id: id } });
}

function sentNotes() {
    return server.requests.map(function(r) { return r.op + ' ' + r.row.description; });
}

const PANEL = {
    name: "the row's notes field",
    open: function(id) {
        rowOf(id).querySelector('[id="descToggle"]').click();
        const field = document.getElementById('descInput');
        field.focus();
        return field;
    },
    leave: function(field) { field.blur(); },
};
const SHEET = {
    name: "the phone's sheet",
    open: function(id) {
        rows.openDescEditorForTodoId(id);
        const field = document.getElementById('descEditorModalTextarea');
        field.focus();
        return field;
    },
    leave: function() { document.getElementById('descEditorModalClose').click(); },
};

beforeEach(async function() {
    localStorage.clear();
    ['warn', 'log', 'error'].forEach(function(level) {
        vi.spyOn(console, level).mockImplementation(function() {});
    });
    server = {
        projects: [{ id: 'proj-1', name: 'Synced', color: null, target_id: null, position: 0, updated_at: '2026-12-01T00:00:00Z' }],
        todos: [row('a', 'Alpha', 1), row('b', 'Beta', 2, { description: 'Old notes' })],
        requests: [],
    };
    await startApp();
    await sync();
    listLogic.subscribeToRealtime();
    rows.addToDos_restore(listLogic.listItems('Synced'), 'Synced');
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
    // it writes this test's notes over the next test's.
    listLogic.flushPendingSave();
    localStorage.clear();
});


[PANEL, SHEET].forEach(function(host) {
    describe(host.name + ', left without typing', () => {
        it('saves nothing and sends nothing', async () => {
            const field = host.open('b');
            const save = vi.spyOn(Storage.prototype, 'setItem');
            release(field, 'ArrowLeft');
            host.leave(field);
            await settle();
            expect(save.mock.calls.filter(function(c) { return c[0] === 'allProjects'; })).toEqual([]);
            expect(sentNotes()).toEqual([]);
            expect(item('b').desc).toBe('Old notes');
        });

        ['realtime', 'sync'].forEach(function(how) {
            it('keeps the notes and the tick another device sent (' + how + ')', async () => {
                const field = host.open('b');
                await changeElsewhere('b', { description: 'New notes', completed: true }, how);
                release(field, 'ArrowLeft');
                host.leave(field);
                await settle();
                expect(sentNotes()).toEqual([]);
                expect(item('b')).toMatchObject({ desc: 'New notes', completed: true });
                expect(find('b')).toMatchObject({ description: 'New notes', completed: true });
            });

            it('gives the task its own notes back when the typing is undone (' + how + ')', async () => {
                const field = host.open('b');
                type(field, 'Old notes!');
                await changeElsewhere('b', { description: 'New notes' }, how);
                type(field, 'Old notes!!');
                type(field, 'Old notes');
                host.leave(field);
                await settle();
                expect(sentNotes()).toEqual([]);
                expect(item('b').desc).toBe('New notes');
            });
        });
    });


    describe(host.name + ', with typed notes', () => {
        it('sends them once', async () => {
            const field = host.open('b');
            type(field, 'Typed\n  - indented \n');
            host.leave(field);
            await settle();
            expect(sentNotes()).toEqual(['update Typed\n  - indented \n']);
            expect(item('b').desc).toBe('Typed\n  - indented \n');
            expect(localStorage.getItem('allProjects')).toContain('indented');
        });

        it('sends them when no key was released, as after a paste with the mouse', async () => {
            const field = host.open('b');
            field.value = 'Pasted';
            host.leave(field);
            await settle();
            expect(sentNotes()).toEqual(['update Pasted']);
        });

        ['realtime', 'sync'].forEach(function(how) {
            it('writes them to the task as it is now (' + how + ')', async () => {
                const field = host.open('b');
                type(field, 'Typed');
                await changeElsewhere('b', { title: 'Renamed', completed: true, due_date: '2026-12-31' }, how);
                type(field, 'Typed more');
                expect(item('b').desc).toBe('Typed more');
                host.leave(field);
                await settle();
                expect(sentNotes()).toEqual(['update Typed more']);
                expect(find('b')).toMatchObject({
                    title: 'Renamed', completed: true, due_date: '2026-12-31', description: 'Typed more',
                });
                await sync();
                expect(item('b').desc).toBe('Typed more');
            });
        });

        it('wins over notes changed on another device meanwhile', async () => {
            const field = host.open('b');
            type(field, 'Mine');
            await changeElsewhere('b', { description: 'Theirs' }, 'realtime');
            host.leave(field);
            await settle();
            expect(find('b').description).toBe('Mine');
            expect(item('b').desc).toBe('Mine');
        });

        it('finds the task when its project was renamed meanwhile', async () => {
            const field = host.open('b');
            type(field, 'Typed');
            server.projects[0].name = 'Moved';
            handlers['public:projects']({ eventType: 'UPDATE', new: Object.assign({}, server.projects[0]), old: { id: 'proj-1' } });
            host.leave(field);
            await settle();
            expect(sentNotes()).toEqual(['update Typed']);
        });

        it('does not bring back a task deleted elsewhere', async () => {
            const field = host.open('b');
            type(field, 'Typed');
            server.todos = server.todos.filter(function(t) { return t.id !== 'b'; });
            handlers['public:todos']({ eventType: 'DELETE', new: {}, old: { id: 'b' } });
            type(field, 'Typed more');
            host.leave(field);
            await settle();
            expect(sentNotes()).toEqual([]);
            expect(item('b')).toBeUndefined();
            expect(find('b')).toBeUndefined();
            expect(localStorage.getItem('allProjects')).not.toContain('Typed');
        });
    });


    describe(host.name + ', filled without typing', () => {
        function shot() {
            return new File(['x'], 'shot.png', { type: 'image/png' });
        }

        async function attach() {
            const pick = document.querySelector('.descScreenshotRow');
            const input = pick.querySelector('.descScreenshotInput');
            Object.defineProperty(input, 'files', { configurable: true, value: [shot()] });
            input.dispatchEvent(new Event('change'));
            await pick.screenshotStagePromise;
            await settle();
        }

        it('saves a screenshot line on the task a sync made, and its removal', async () => {
            const field = host.open('b');
            await changeElsewhere('b', { completed: true }, 'sync');
            await attach();
            expect(item('b').desc).toContain('- Screenshot: docs/context/' + item('b').entryId + '.png');
            expect(find('b')).toMatchObject({ completed: true, description: item('b').desc });
            document.querySelector('.descScreenshotRemove').click();
            await settle();
            expect(find('b')).toMatchObject({ completed: true, description: item('b').desc });
            expect(item('b').desc).not.toContain('Screenshot');

            // What was just saved is no longer a change of this field.
            hearOwnSave('b');
            server.requests.length = 0;
            await changeElsewhere('b', { description: 'New notes' }, 'realtime');
            host.leave(field);
            await settle();
            expect(sentNotes()).toEqual([]);
            expect(item('b').desc).toBe('New notes');
        });

        it('saves a generated draft on the task a sync made', async () => {
            const field = host.open('b');
            await changeElsewhere('b', { completed: true }, 'sync');
            queue.setQueueRows([{ id: 'q-' + host.name, todo_id: 'b', state: 'drafted', draft: 'Drafted entry' }], 'Synced');
            document.querySelectorAll('.generateBtn').forEach(rows.syncGenerateControl);
            await settle();
            expect(field.value).toBe('Drafted entry');
            expect(find('b')).toMatchObject({ completed: true, description: 'Drafted entry' });

            hearOwnSave('b');
            server.requests.length = 0;
            await changeElsewhere('b', { description: 'New notes' }, 'realtime');
            host.leave(field);
            await settle();
            expect(sentNotes()).toEqual([]);
            expect(item('b').desc).toBe('New notes');
        });
    });
});


describe('the ways out of the row field', () => {
    it('Ctrl+Enter sends the notes once, and nothing when they are unchanged', async () => {
        let field = PANEL.open('b');
        press(field, 'Enter', { ctrlKey: true });
        await settle();
        expect(sentNotes()).toEqual([]);
        field.focus();
        type(field, 'Typed');
        press(field, 'Enter', { ctrlKey: true });
        await settle();
        expect(document.activeElement).not.toBe(field);
        expect(sentNotes()).toEqual(['update Typed']);
    });

    it('Escape puts back the text from when the field was focused', async () => {
        const field = PANEL.open('b');
        type(field, 'Half typed');
        press(field, 'Escape');
        await settle();
        expect(field.value).toBe('Old notes');
        expect(item('b').desc).toBe('Old notes');
        expect(find('b').description).toBe('Old notes');
        expect(localStorage.getItem('allProjects')).not.toContain('Half typed');
    });

    it('Escape leaves notes sent by another device alone', async () => {
        const field = PANEL.open('b');
        await changeElsewhere('b', { description: 'New notes' }, 'realtime');
        type(field, 'Half typed');
        press(field, 'Escape');
        await settle();
        expect(sentNotes()).toEqual([]);
        expect(item('b').desc).toBe('New notes');
    });

    it('Escape also takes back a screenshot line pasted into the focused field', async () => {
        const field = PANEL.open('b');
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        paste.clipboardData = { files: [new File(['x'], 'shot.png', { type: 'image/png' })] };
        field.dispatchEvent(paste);
        await document.querySelector('.descScreenshotRow').screenshotStagePromise;
        await settle();
        expect(find('b').description).toContain('Screenshot');
        press(field, 'Escape');
        await settle();
        expect(find('b').description).toBe('Old notes');
        expect(item('b').desc).toBe('Old notes');
    });

    it('a second visit counts from the text it finds', async () => {
        const field = PANEL.open('b');
        type(field, 'Typed');
        field.blur();
        field.focus();
        type(field, 'Old notes');
        field.blur();
        await settle();
        expect(sentNotes()).toEqual(['update Typed', 'update Old notes']);
    });

    it('a pasted entry is saved on the task a sync made', async () => {
        const field = PANEL.open('b');
        await changeElsewhere('b', { completed: true }, 'sync');
        document.querySelector('.descPasteInput').value = '- [ ] **[LOW]** Pasted entry\n  - Type: bug';
        document.querySelector('.descPasteParse').click();
        field.blur();
        await settle();
        expect(item('b').desc).toContain('- Type: bug');
        expect(find('b')).toMatchObject({ completed: true, description: item('b').desc });
    });
});


describe('the ways out of the sheet', () => {
    ['Escape', 'the backdrop'].forEach(function(how) {
        it('left by ' + how + ', it sends typed notes once', async () => {
            const field = SHEET.open('b');
            type(field, 'Typed');
            if (how === 'Escape') press(field, 'Escape');
            else document.getElementById('descEditorModalBackdrop').click();
            await settle();
            expect(document.getElementById('descEditorModal')).toBeNull();
            expect(sentNotes()).toEqual(['update Typed']);
        });
    });

    it('Clear empties the notes on the task a sync made', async () => {
        const field = SHEET.open('b');
        await changeElsewhere('b', { completed: true }, 'sync');
        document.getElementById('descEditorModalClear').click();
        document.getElementById('confirmModalConfirm').click();
        expect(field.value).toBe('');
        SHEET.leave(field);
        await settle();
        expect(find('b').completed).toBe(true);
        expect(find('b').description || '').toBe('');
        expect(server.requests.length).toBe(1);
    });

    it('notes changed back after a status change sent them are sent again', async () => {
        const field = SHEET.open('b');
        type(field, 'Half typed');
        Array.from(document.querySelectorAll('#descEditorModalStatusRow button')).find(function(b) {
            return b.getAttribute('aria-checked') !== 'true' && b.getAttribute('aria-pressed') !== 'true';
        }).click();
        await settle();
        expect(find('b').description).toBe('Half typed');
        type(field, 'Old notes');
        SHEET.leave(field);
        await settle();
        expect(find('b').description).toBe('Old notes');
    });
});


describe('the file picker', () => {
    [PANEL, SHEET].forEach(function(host) {
        it('saves its File line on the task a sync made, in ' + host.name, async () => {
            const field = host.open('b');
            await changeElsewhere('b', { completed: true }, 'sync');
            // The row's panel mounts the list already shown, so a first click hides it.
            const trigger = document.querySelector('.filePickTrigger');
            trigger.click();
            if (!document.querySelector('.filePickRow')) trigger.click();
            document.querySelector('.filePickRow').click();
            host.leave(field);
            await settle();
            expect(item('b').desc).toMatch(/Old notes\n.*- File: .*picked\.js/);
            expect(find('b')).toMatchObject({ completed: true, description: item('b').desc });
        });
    });
});
