// Enter in a task's title gives a date to a new task only.
//
// Bug symptom: a task without a due date got today's when its title was edited
// with Enter, so it turned up under Today and was overdue the day after.
//
// Real rows from buildToDoRow are typed into, and every request that would go to
// the server is recorded.

import { vi } from 'vitest';
import { listLogic } from '../src/listLogic.js';
import { addToDos_restore } from '../src/toDoRow.js';
import { resetMobileCreateSession } from '../src/mobileTaskCreate.js';
import { supabase } from '../src/supabaseClient.js';
import { PHASE_FILTER_KEY } from '../src/prefs.js';

const realWidth = window.innerWidth;
let requests;
let project;
let projectSeq = 0;

function from(table) {
    function record(op, row) {
        if (table === 'todos') requests.push({ op: op, title: row.title, due: row.due_date });
        return Promise.resolve({ data: null, error: null });
    }
    return {
        insert: function(row) { return record('insert', row); },
        update: function(row) { return { eq: function() { return record('update', row); } }; },
    };
}

function settle() {
    return new Promise(function(resolve) { setTimeout(resolve, 0); });
}

function items() {
    return listLogic.listItems(project);
}

function saved() {
    return items().find(function(i) { return i.tit; });
}

// Draw the project's list with one saved task in it.
async function drawSaved(due) {
    listLogic.addToDo(project, 'Alpha');
    saved().due = due;
    addToDos_restore(items(), project);
    await settle();
    requests.length = 0;
}

function fieldOf(item) {
    return Array.from(document.querySelectorAll('#toDoChild')).find(function(row) {
        return row.__item === item;
    }).querySelector('[id="toDoInput"]');
}

function blankField() {
    return document.querySelector('[data-original-blank="true"] [id="toDoInput"]');
}

function chip(name) {
    return document.querySelector('#createChipRow [data-chip="' + name + '"]');
}

function type(field, text) {
    field.focus();
    field.value = text;
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }));
}

function pressEnter(field) {
    field.focus();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

function day(offset) {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return (d.getMonth() + 1) + '-' + d.getDate() + '-' + d.getFullYear();
}

beforeEach(async function() {
    localStorage.clear();
    document.body.innerHTML = '<div id="mainList"></div>';
    resetMobileCreateSession();
    requests = [];
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
        data: { session: { user: { id: 'user-1' } } }, error: null,
    });
    vi.spyOn(supabase, 'from').mockImplementation(from);
    project = 'KeepsDate' + (++projectSeq);
    listLogic.addProject(project);
    await settle();
});

afterEach(async function() {
    await settle();
    listLogic.flushPendingSave();
    vi.restoreAllMocks();
    window.innerWidth = realWidth;
    document.body.innerHTML = '';
    localStorage.clear();
});


[['a phone', 390], ['a desktop', 1300]].forEach(function(screen) {
    describe('Enter in a title on ' + screen[0], function() {
        beforeEach(function() { window.innerWidth = screen[1]; });

        it('leaves a saved task without a date without one', async function() {
            await drawSaved('');
            const field = fieldOf(saved());
            type(field, 'Alpha edited');
            pressEnter(field);
            await settle();
            expect(saved().tit).toBe('Alpha edited');
            expect(saved().due).toBe('');
            expect(requests).toEqual([{ op: 'update', title: 'Alpha edited', due: null }]);
        });

        it('sends nothing for a saved task without a date when nothing changed', async function() {
            await drawSaved('');
            pressEnter(fieldOf(saved()));
            await settle();
            expect(saved().due).toBe('');
            expect(requests).toEqual([]);
        });

        it('keeps the date a saved task has', async function() {
            await drawSaved('12-20-2026');
            const field = fieldOf(saved());
            type(field, 'Alpha edited');
            pressEnter(field);
            await settle();
            expect(saved().due).toBe('12-20-2026');
            expect(requests).toEqual([{ op: 'update', title: 'Alpha edited', due: '2026-12-20' }]);
        });

        it('takes a saved task for a saved one when the list has no blank row', async function() {
            await drawSaved('');
            localStorage.setItem(PHASE_FILTER_KEY, 'inprogress');
            const status = saved().status;
            const field = fieldOf(saved());
            items().splice(items().findIndex(function(i) { return !i.tit; }), 1);
            type(field, 'Alpha edited');
            pressEnter(field);
            await settle();
            expect(saved().due).toBe('');
            expect(saved().status).toBe(status);
            const titles = requests.filter(function(r) { return r.title === 'Alpha edited'; });
            expect(titles.length).toBeGreaterThan(0);
            expect(requests.every(function(r) { return r.op === 'update' && r.due === null; })).toBe(true);
            // The list gets its blank row back.
            expect(items().filter(function(i) { return !i.tit; }).length).toBe(1);
            expect(blankField()).not.toBeNull();
        });

        it('gives a new task today, and a later edit leaves the date alone', async function() {
            addToDos_restore(items(), project);
            const field = blankField();
            type(field, 'New task');
            pressEnter(field);
            await settle();
            expect(saved().due).toBe(day(0));
            expect(requests.filter(function(r) { return r.op === 'insert'; }).length).toBe(1);

            saved().due = '';
            requests.length = 0;
            type(field, 'New task edited');
            pressEnter(field);
            await settle();
            expect(saved().due).toBe('');
            expect(requests).toEqual([{ op: 'update', title: 'New task edited', due: null }]);
        });

        it('gives a new task today when its field was left before Enter', async function() {
            addToDos_restore(items(), project);
            const field = blankField();
            type(field, 'New task');
            field.blur();
            pressEnter(field);
            await settle();
            expect(saved().tit).toBe('New task');
            expect(saved().due).toBe(day(0));
        });

        it('keeps a date picked in the calendar for a new task', async function() {
            addToDos_restore(items(), project);
            const field = blankField();
            field.closest('#toDoChild').__item.due = '6-15-2027';
            type(field, 'New task');
            field.blur();
            pressEnter(field);
            await settle();
            expect(saved().due).toBe('6-15-2027');
        });
    });
});

it('gives a new task the picked Tomorrow on a phone, also when its field was left before Enter', async function() {
    window.innerWidth = 390;
    addToDos_restore(items(), project);
    const field = blankField();
    type(field, 'New task');
    chip('tomorrow').click();
    field.blur();
    pressEnter(field);
    await settle();
    expect(saved().due).toBe(day(1));
});
