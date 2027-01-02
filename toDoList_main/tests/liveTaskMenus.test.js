// A choice made in the calendar, the status menu or the delete box, and a title
// edited in the phone's task sheet, reaches the task that is in the list now, also
// when a sync landed while it was open.
//
// Bug symptom: a sync makes every task object anew. The three kept the object
// they were opened with, so a choice went to an object no longer in the list, and
// every close of the calendar sent that whole old task over newer changes.
//
// A stand-in server holds the rows, as in titleLeftWithoutEnter.test.js, and real
// rows from buildToDoRow are clicked.

import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';

let server;
let listLogic;
let rows;
let handlers;
let stopListening = [];
const realMatchMedia = window.matchMedia;
const realListen = new Map([
    [window, window.addEventListener],
    [document, document.addEventListener],
]);

function row(id, title, position, extra) {
    return Object.assign({
        id: id, project_id: 'proj-1', title: title, description: null, due_date: '2099-12-20',
        priority: '2', position: position, completed: false, status: 'active',
        recurrence: null, entry_id: null, entry_reviewed_at: null, draft_seen_at: null,
        shipped_at: null, created_at: '2026-12-01T00:00:00Z',
    }, extra || {});
}

function project(id, name, position) {
    return {
        id: id, name: name, color: null, target_id: null, position: position,
        updated_at: '2026-12-01T00:00:00Z',
    };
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
        eq: function(_col, value) {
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
    const status = await import('../src/todoStatus.js');
    status.wireStatusLabelDelegation(document.getElementById('mainList'));
}

function settle() {
    return new Promise(function(resolve) { setTimeout(resolve, 0); });
}

// Draw a project's list afresh, as selecting it does.
function draw(name) {
    const list = document.getElementById('mainList');
    while (list.firstChild) list.removeChild(list.firstChild);
    rows.addToDos_restore(listLogic.listItems(name), name, { fromSync: true });
}

// A full sync, and the redraw main.js makes of the project on screen after it.
async function sync(shownProject) {
    await listLogic.hydrateFromSupabase();
    draw(shownProject || 'Synced');
    await settle();
}

function taskIn(name, id) {
    return listLogic.listItems(name).find(function(i) { return i.id === id; });
}

function item(id) {
    return taskIn('Synced', id);
}

function shownIds() {
    return Array.from(document.querySelectorAll('#toDoChild'))
        .filter(function(r) { return r.__item.tit; })
        .map(function(r) { return r.__item.id; });
}

function rowOf(id) {
    return Array.from(document.querySelectorAll('#toDoChild')).find(function(r) {
        return r.__item.id === id;
    });
}

function part(id, selector) {
    return rowOf(id).querySelector(selector);
}

function click(selector) {
    document.querySelector(selector).click();
}

function escape() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

function openCalendar(id) {
    part(id, '[id="duePill"]').click();
    expect(document.getElementById('dueDatePopover')).not.toBeNull();
}

function clickDay(day) {
    Array.from(document.querySelectorAll('.dueDay:not(.dueDay-neighbor)'))
        .find(function(cell) { return cell.textContent === String(day); })
        .click();
}

function pickRepeat(pattern) {
    const select = document.querySelector('.dueRepeatSelect');
    select.value = pattern;
    select.dispatchEvent(new Event('change'));
}

function openStatusMenu(id) {
    part(id, '.todoStatusLabel').click();
    expect(document.getElementById('todoStatusPopover')).not.toBeNull();
}

function pickStatus(status) {
    click('.todoStatusOption[data-status="' + status + '"]');
}

function openDeleteBox(id) {
    part(id, '[id="closeButtonToDo"]').click();
    expect(document.getElementById('confirmModalBackdrop')).not.toBeNull();
}

// Swipe a row far enough left to delete it, as a finger on a phone does.
function swipeLeft(target) {
    window.matchMedia = function() { return { matches: true, addEventListener: function() {} }; };
    target.getBoundingClientRect = function() { return { width: 390, top: 0, bottom: 40, left: 0, right: 390, height: 40 }; };
    function touch(type, x) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const point = { identifier: 1, clientX: x, clientY: 10, target: target };
        event.touches = type === 'touchend' ? [] : [point];
        event.changedTouches = [point];
        target.dispatchEvent(event);
    }
    touch('touchstart', 300);
    touch('touchmove', 250);
    touch('touchmove', 20);
    touch('touchend', 20);
    window.matchMedia = realMatchMedia;
}

// Tap the title in the phone's task sheet and type another one.
function typeTitle(text) {
    click('#descEditorModalTitleText');
    document.getElementById('descEditorModalTitleInput').value = text;
}

// Leave the sheet's title field, as tapping elsewhere does.
function leaveTitle() {
    document.getElementById('descEditorModalTitleInput').dispatchEvent(new Event('blur'));
}

function sheetTitle() {
    return document.getElementById('descEditorModalTitleText').textContent;
}

function storedTask(id) {
    listLogic.flushPendingSave();
    return Object.values(JSON.parse(localStorage.getItem('allProjects')))
        .flatMap(function(p) { return p.items; })
        .find(function(i) { return i.id === id; });
}

beforeEach(async function() {
    localStorage.clear();
    ['warn', 'log', 'error'].forEach(function(level) {
        vi.spyOn(console, level).mockImplementation(function() {});
    });
    server = {
        projects: [project('proj-1', 'Synced', 0), project('proj-2', 'Other', 1)],
        todos: [
            row('a', 'Alpha', 1), row('b', 'Beta', 2), row('c', 'Gamma', 3),
            row('x', 'Xi', 1, { project_id: 'proj-2' }),
        ],
        requests: [],
    };
    await startApp();
    await sync();
    listLogic.subscribeToRealtime();
    server.requests.length = 0;
});

afterEach(function() {
    stopListening.forEach(function(stop) { stop(); });
    stopListening = [];
    realListen.forEach(function(real, target) { target.addEventListener = real; });
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    listLogic.flushPendingSave();
    localStorage.clear();
});


describe('the calendar', () => {
    it('sets a day on the task a sync made, and keeps what the sync brought', async () => {
        openCalendar('a');
        Object.assign(find('a'), { completed: true, description: 'From the phone', title: 'Alpha 2' });
        await sync();
        clickDay(24);
        await settle();

        expect(item('a')).toMatchObject({ due: '12-24-2099', completed: true, desc: 'From the phone', tit: 'Alpha 2' });
        expect(server.requests).toHaveLength(1);
        expect(find('a')).toMatchObject({
            due_date: '2099-12-24', completed: true, description: 'From the phone', title: 'Alpha 2',
        });
        expect(document.getElementById('dueDatePopover')).toBeNull();
    });

    it('does the same for a quick date and for Clear', async () => {
        const ways = [['.quickDateBtn[data-offset="1"]', /^\d+-\d+-\d+$/, true], ['.dueClearBtn', /^$/, false]];
        for (const [selector, due, isSoon] of ways) {
            openCalendar('b');
            find('b').description = 'Notes ' + selector;
            await sync();
            server.requests.length = 0;
            click(selector);
            await settle();
            expect(item('b').due).toMatch(due);
            expect(item('b').due).not.toBe('12-20-2099');
            expect(rowOf('b').classList.contains('due-soon')).toBe(isSoon);
            expect(server.requests).toHaveLength(1);
            expect(find('b').description).toBe('Notes ' + selector);
        }
        expect(find('b').due_date).toBeNull();
    });

    it.each(['Escape', 'an outside click', 'the pill'])('closed by %s after a sync, writes nothing', async (how) => {
        openCalendar('a');
        Object.assign(find('a'), { completed: true, due_date: '2099-12-28', recurrence: { pattern: 'weekly' } });
        await sync();
        const before = JSON.stringify(find('a'));
        const stored = JSON.stringify(item('a'));
        if (how === 'Escape') escape();
        else if (how === 'the pill') part('a', '[id="duePill"]').click();
        else document.body.click();
        await settle();

        expect(document.getElementById('dueDatePopover')).toBeNull();
        expect(server.requests).toEqual([]);
        expect(JSON.stringify(find('a'))).toBe(before);
        expect(JSON.stringify(item('a'))).toBe(stored);
    });

    it('opened and closed with no sync, writes nothing either', async () => {
        item('a').recurrence = { pattern: 'monthly', interval: 3 };
        openCalendar('a');
        escape();
        await settle();
        expect(server.requests).toEqual([]);
        expect(item('a').recurrence).toEqual({ pattern: 'monthly', interval: 3 });
    });

    it('sends a chosen day once when the task has no repeat', async () => {
        openCalendar('a');
        clickDay(22);
        await settle();
        expect(server.requests.map(function(r) { return r.op + ' ' + r.row.due_date; })).toEqual(['update 2099-12-22']);
    });

    it('saves a changed repeat on close, on the task a sync made', async () => {
        openCalendar('a');
        pickRepeat('weekly');
        Object.assign(find('a'), { due_date: '2099-12-29', completed: true });
        await sync();
        escape();
        await settle();

        expect(item('a')).toMatchObject({ due: '12-29-2099', completed: true, recurrence: { pattern: 'weekly' } });
        expect(server.requests).toHaveLength(1);
        expect(find('a')).toMatchObject({ due_date: '2099-12-29', completed: true, recurrence: { pattern: 'weekly' } });
        expect(part('a', '[id="recurringGlyph"]')).not.toBeNull();
    });

    it('keeps a repeat set on another device when only a day is chosen', async () => {
        openCalendar('a');
        find('a').recurrence = { pattern: 'daily', interval: 1, intervalUnit: 'day', basis: 'dueDate', endDate: null };
        await sync();
        clickDay(24);
        await settle();
        expect(find('a')).toMatchObject({ due_date: '2099-12-24', recurrence: { pattern: 'daily' } });
        expect(part('a', '[id="recurringGlyph"]')).not.toBeNull();
    });

    it('does nothing when the task is gone', async () => {
        openCalendar('a');
        pickRepeat('daily');
        server.todos = server.todos.filter(function(t) { return t.id !== 'a'; });
        await sync();
        clickDay(24);
        await settle();
        expect(document.getElementById('dueDatePopover')).toBeNull();
        expect(server.requests).toEqual([]);
        expect(shownIds()).toEqual(['b', 'c']);
        expect(console.error).not.toHaveBeenCalled();
    });

    it('finds the task when another device renamed its project', async () => {
        openCalendar('a');
        server.projects[0] = Object.assign({}, server.projects[0], { name: 'Renamed' });
        await sync('Renamed');
        clickDay(24);
        await settle();
        expect(taskIn('Renamed', 'a').due).toBe('12-24-2099');
        expect(find('a')).toMatchObject({ due_date: '2099-12-24', project_id: 'proj-1' });
    });
});


describe('the status menu', () => {
    it('sets the status on the task a sync made, and keeps what the sync brought', async () => {
        openStatusMenu('a');
        Object.assign(find('a'), { description: 'From the phone', due_date: '2099-12-28' });
        await sync();
        pickStatus('in_progress');
        await settle();

        expect(item('a')).toMatchObject({ status: 'in_progress', desc: 'From the phone', due: '12-28-2099' });
        expect(part('a', '.todoStatusLabel').getAttribute('data-status')).toBe('in_progress');
        expect(server.requests).toHaveLength(1);
        expect(find('a')).toMatchObject({ status: 'in_progress', description: 'From the phone', due_date: '2099-12-28' });
        expect(shownIds()).toEqual(['a', 'b', 'c']);
    });

    it('does nothing when the task is gone', async () => {
        openStatusMenu('a');
        server.todos = server.todos.filter(function(t) { return t.id !== 'a'; });
        await sync();
        pickStatus('in_progress');
        await settle();
        expect(document.getElementById('todoStatusPopover')).toBeNull();
        expect(server.requests).toEqual([]);
        expect(shownIds()).toEqual(['b', 'c']);
    });

    it('leaves the list on screen alone when the task moved to another project', async () => {
        openStatusMenu('a');
        find('a').project_id = 'proj-2';
        await sync();
        pickStatus('in_progress');
        await settle();
        expect(taskIn('Other', 'a').status).toBe('in_progress');
        expect(find('a')).toMatchObject({ status: 'in_progress', project_id: 'proj-2' });
        expect(shownIds()).toEqual(['b', 'c']);
    });

    it('the Manual status control does the same while a panel or sheet stays open', async () => {
        const { buildManualStatusControl } = await import('../src/todoStatus.js');
        const control = buildManualStatusControl(item('a'), 'Synced');
        document.body.appendChild(control);
        find('a').description = 'From the phone';
        await sync();
        control.querySelector('[data-status="in_progress"]').click();
        await settle();
        expect(item('a').status).toBe('in_progress');
        expect(part('a', '.todoStatusLabel').getAttribute('data-status')).toBe('in_progress');
        expect(server.requests).toHaveLength(1);
        expect(find('a')).toMatchObject({ status: 'in_progress', description: 'From the phone' });
    });
});


describe('the delete box', () => {
    it('deletes the task a sync made, and marks the row that takes its place', async () => {
        openDeleteBox('a');
        find('a').description = 'From the phone';
        await sync();
        click('#confirmModalConfirm');
        await settle();

        expect(item('a')).toBeUndefined();
        expect(shownIds()).toEqual(['b', 'c']);
        expect(server.requests.map(function(r) { return r.op + ' ' + r.id; })).toEqual(['delete a']);
        expect(rowOf('b').classList.contains('todo-active')).toBe(true);
    });

    it('does nothing when the task is gone', async () => {
        openDeleteBox('a');
        server.todos = server.todos.filter(function(t) { return t.id !== 'a'; });
        await sync();
        click('#confirmModalConfirm');
        await settle();
        expect(server.requests).toEqual([]);
        expect(shownIds()).toEqual(['b', 'c']);
        expect(document.getElementById('confirmModalBackdrop')).toBeNull();
    });

    it('draws the list again when its project was renamed a moment ago and the row not yet redrawn', async () => {
        openDeleteBox('a');
        server.projects[0].name = 'Renamed';
        handlers['public:projects']({ eventType: 'UPDATE', new: Object.assign({}, server.projects[0]), old: { id: 'proj-1' } });
        click('#confirmModalConfirm');
        await settle();
        expect(taskIn('Renamed', 'a')).toBeUndefined();
        expect(shownIds()).toEqual(['b', 'c']);
    });
});


describe('the swipe to delete', () => {
    // A row held over a sync, as when the swipe was already under way.
    it('deletes the task a sync made, and Undo brings back what the sync brought', async () => {
        const held = rowOf('b');
        find('b').description = 'From the phone';
        await listLogic.hydrateFromSupabase();
        swipeLeft(held);
        await settle();
        expect(item('b')).toBeUndefined();
        expect(shownIds()).toEqual(['a', 'c']);
        expect(server.requests.map(function(r) { return r.op; })).toEqual(['delete']);

        click('.undoToastButton');
        await settle();
        expect(item('b').desc).toBe('From the phone');
        expect(find('b')).toMatchObject({ description: 'From the phone', project_id: 'proj-1' });
        expect(shownIds()).toEqual(['a', 'b', 'c']);
    });

    it('Undo after a sync puts the task in its project, renamed meanwhile', async () => {
        swipeLeft(rowOf('b'));
        await settle();
        server.projects[0].name = 'Renamed';
        await sync('Renamed');
        click('.undoToastButton');
        await settle();
        expect(taskIn('Renamed', 'b').tit).toBe('Beta');
        expect(shownIds()).toEqual(['a', 'b', 'c']);
    });

    it('Undo does not add a task that is in the list again', async () => {
        swipeLeft(rowOf('b'));
        await settle();
        server.todos.splice(1, 0, row('b', 'Beta from elsewhere', 2));
        await sync();
        server.requests.length = 0;
        click('.undoToastButton');
        await settle();
        expect(shownIds()).toEqual(['a', 'b', 'c']);
        expect(item('b').tit).toBe('Beta from elsewhere');
        expect(server.requests).toEqual([]);
    });

    it('Undo from another project leaves that project on screen', async () => {
        swipeLeft(rowOf('b'));
        await settle();
        draw('Other');
        click('.undoToastButton');
        await settle();
        expect(item('b').tit).toBe('Beta');
        expect(shownIds()).toEqual(['x']);
    });
});


describe("the title in the phone's task sheet", () => {
    it('saves a new title on the task a sync made, and keeps what the sync brought', async () => {
        rows.openDescEditorForTodoId('a');
        Object.assign(find('a'), {
            status: 'in_progress', due_date: '2099-11-05', completed: true, description: 'From the phone',
        });
        await sync();
        typeTitle('Alpha two');
        leaveTitle();
        await settle();

        const kept = { status: 'in_progress', due: '11-5-2099', completed: true, desc: 'From the phone' };
        expect(item('a')).toMatchObject(Object.assign({ tit: 'Alpha two' }, kept));
        expect(storedTask('a')).toMatchObject(Object.assign({ tit: 'Alpha two' }, kept));
        expect(server.requests.map(function(r) { return r.op + ' ' + r.id; })).toEqual(['update a']);
        expect(server.requests[0].row).toMatchObject({
            title: 'Alpha two', status: 'in_progress', due_date: '2099-11-05', completed: true,
            description: 'From the phone',
        });
        expect(sheetTitle()).toBe('Alpha two');
        expect(part('a', '[id="toDoInput"]').value).toBe('Alpha two');
        expect(part('a', '[id="toDoTitleDisplay"]').textContent).toBe('Alpha two');
    });

    it('does the same when the sync lands while the field is open, with Enter', async () => {
        rows.openDescEditorForTodoId('a');
        typeTitle('Alpha two');
        find('a').status = 'in_progress';
        await sync();
        document.getElementById('descEditorModalTitleInput')
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        leaveTitle();
        await settle();
        expect(server.requests).toHaveLength(1);
        expect(find('a')).toMatchObject({ title: 'Alpha two', status: 'in_progress' });
        expect(part('a', '[id="toDoTitleDisplay"]').textContent).toBe('Alpha two');
    });

    it('writes nothing when the field is left unchanged, also after a title from another device', async () => {
        rows.openDescEditorForTodoId('a');
        click('#descEditorModalTitleText');
        find('a').title = 'Alpha from elsewhere';
        await sync();
        leaveTitle();
        await settle();
        expect(server.requests).toEqual([]);
        expect(item('a').tit).toBe('Alpha from elsewhere');
        expect(sheetTitle()).toBe('Alpha from elsewhere');

        // The field opens with the title the task has now.
        click('#descEditorModalTitleText');
        expect(document.getElementById('descEditorModalTitleInput').value).toBe('Alpha from elsewhere');
        leaveTitle();
        await settle();
        expect(server.requests).toEqual([]);
    });

    it('saves nothing when the task, or its project, is gone', async () => {
        rows.openDescEditorForTodoId('a');
        server.todos = server.todos.filter(function(t) { return t.id !== 'a'; });
        await sync();
        typeTitle('Alpha two');
        leaveTitle();
        await settle();
        expect(server.requests).toEqual([]);
        expect(storedTask('a')).toBeUndefined();
        expect(shownIds()).toEqual(['b', 'c']);
        expect(sheetTitle()).toBe('Alpha');

        rows.openDescEditorForTodoId('b');
        server.projects.shift();
        server.todos = server.todos.filter(function(t) { return t.project_id !== 'proj-1'; });
        await sync('Other');
        typeTitle('Beta two');
        leaveTitle();
        await settle();
        expect(server.requests).toEqual([]);
        expect(shownIds()).toEqual(['x']);
    });

    it('finds the task when another device renamed its project', async () => {
        rows.openDescEditorForTodoId('a');
        server.projects[0].name = 'Renamed';
        await sync('Renamed');
        typeTitle('Alpha two');
        leaveTitle();
        await settle();
        expect(taskIn('Renamed', 'a').tit).toBe('Alpha two');
        expect(server.requests).toHaveLength(1);
        expect(find('a')).toMatchObject({ title: 'Alpha two', project_id: 'proj-1' });
        expect(part('a', '[id="toDoTitleDisplay"]').textContent).toBe('Alpha two');
    });

    it('keeps the old title of a repeating task, with and without a sync', async () => {
        find('b').recurrence = { pattern: 'daily' };
        server.todos.push(row('b-done', 'Beta', 4, { completed: true, due_date: '2026-12-19' }));
        await sync();
        rows.openDescEditorForTodoId('b');
        typeTitle('Beta two');
        leaveTitle();
        await settle();
        const past = [{ tit: 'Beta', until: '12-19-2026' }];
        expect(server.requests).toHaveLength(1);
        expect(server.requests[0].row.recurrence.pastTitles).toEqual(past);

        find('b').title = 'Beta';
        find('b').recurrence = { pattern: 'daily' };
        await sync();
        typeTitle('Beta three');
        leaveTitle();
        await settle();
        expect(server.requests).toHaveLength(2);
        expect(server.requests[1].row).toMatchObject({ title: 'Beta three', recurrence: { pastTitles: past } });
        expect(item('b').recurrence.pastTitles).toEqual(past);
    });
});
