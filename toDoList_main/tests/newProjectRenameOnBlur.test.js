// A project made in this visit keeps a name corrected in the sidebar when the
// field is left without pressing Enter.
//
// Bug symptom: the sidebar showed the corrected name but nothing was saved, so the
// project opened with no tasks and the old name returned at the next sync. Only
// rows drawn when the app opens saved on leaving the field.
//
// A second one: a new project given another's name with a space after it was
// compared as typed but saved without the space, so it took the other's place and
// its tasks.
//
// The real page is mounted; rows are made with the real "+" button.

import { vi } from 'vitest';

const sent = vi.hoisted(() => []);

vi.mock('../src/supabaseClient.js', () => {
    const ok = () => Promise.resolve({ data: [], error: null });
    // Any call on a query returns the query; awaiting it gives an empty answer.
    const query = (table) => new Proxy({}, {
        get(_, method) {
            if (method === 'then') return (done, fail) => ok().then(done, fail);
            return (payload) => {
                if (['insert', 'upsert', 'update', 'delete'].includes(method)) sent.push({ table, payload });
                return query(table);
            };
        },
    });
    const channel = { on: () => channel, subscribe: () => channel };
    return {
        supabase: {
            auth: {
                getSession: () => Promise.resolve({ data: { session: { user: { id: 'user-1' } } } }),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
            },
            from: query,
            channel: () => channel,
            removeChannel: () => {},
        },
    };
});

localStorage.setItem('todoapp_onboardingComplete', 'true');

// Every project row has its own #projInput. jsdom answers a scoped '#id' lookup
// with the document's first match, where a browser stays in scope, so send those
// through the attribute form.
const scopedQuery = Element.prototype.querySelector;
Element.prototype.querySelector = function(selector) {
    return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
};

let listLogic;
let rebuildFromMemory;
let editProject;

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const $ = (id) => document.getElementById(id);
const rowOf = (field) => field.closest('#projChild');
const pressEnter = (field) => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
const titlesIn = (name) => (listLogic.listItems(name) || []).map((item) => item.tit);
const titlesOnScreen = () => Array.from(document.querySelectorAll('#toDoChild'), (row) => row.__item.tit);
const storedNames = () => listLogic.listProjectsArray();
const sentNames = () => sent.filter((write) => write.table === 'projects').map((write) => write.payload.name);

// Make a project with the "+" button, leaving the field with Enter or by blur.
function create(name, leave) {
    $('projButton').click();
    const fields = document.querySelectorAll('#projInput');
    const field = fields[fields.length - 1];
    field.value = name;
    if (leave === 'blur') field.blur();
    else pressEnter(field);
    return field;
}

// Tap the open project's name and type another one.
function retype(field, name) {
    rowOf(field).click();
    expect(document.activeElement).toBe(field);
    field.value = name;
}

beforeAll(async () => {
    ({ listLogic } = await import('../src/listLogic.js'));
    const main = await import('../src/main.js');
    ({ rebuildFromMemory } = main);
    document.body.appendChild(main.component());
});

afterAll(() => {
    Element.prototype.querySelector = scopedQuery;
});

beforeEach(async () => {
    listLogic._reset();
    $('sideMa').replaceChildren();
    $('mainList').replaceChildren();
    create('Other');
    listLogic.addToDo('Other', 'theirs');
    await settle();
    editProject = vi.spyOn(listLogic, 'editProject');
});

afterEach(() => {
    editProject.mockRestore();
});

describe.each(['Enter', 'blur'])('a project made with %s, renamed in the sidebar', (made) => {
    let field;

    beforeEach(async () => {
        field = create('Grocries', made);
        listLogic.addToDo('Grocries', 'Milk');
        await settle();
        sent.length = 0;
    });

    it('is stored and sent under the new name, with its tasks, on leaving the field', async () => {
        retype(field, ' Groceries ');
        field.blur();
        await settle();

        expect(storedNames()).toEqual(['Other', 'Groceries']);
        expect(titlesIn('Groceries')).toContain('Milk');
        expect(Object.keys(JSON.parse(localStorage.getItem('allProjects')))).toContain('Groceries');
        expect(sentNames()).toEqual(['Groceries']);
        expect(field.value).toBe('Groceries');
        expect(titlesOnScreen()).toContain('Milk');
    });

    it('opens with its tasks when the field was left by tapping another project', async () => {
        const other = document.querySelector('#projChild');
        retype(field, 'Groceries');
        other.click();
        await settle();
        expect(titlesOnScreen()).toContain('theirs');
        expect(titlesOnScreen()).not.toContain('Milk');

        rowOf(field).click();
        await settle();
        expect(titlesOnScreen()).toContain('Milk');
        // The one tap opens the project; it does not put the name up for editing.
        expect(document.activeElement).not.toBe(field);
    });

    it('can be renamed again', async () => {
        retype(field, 'Groceries');
        field.blur();
        await settle();
        retype(field, 'Shopping');
        field.blur();
        expect(storedNames()).toEqual(['Other', 'Shopping']);
        expect(titlesIn('Shopping')).toContain('Milk');
    });

    it.each(['Other', ' Other '])('takes the old name back when "%s" is another project', async (taken) => {
        retype(field, taken);
        field.blur();
        await settle();
        expect(field.value).toBe('Grocries');
        expect(storedNames()).toEqual(['Other', 'Grocries']);
        expect(titlesIn('Other')).toContain('theirs');
        expect(titlesIn('Grocries')).toContain('Milk');
        expect(editProject).not.toHaveBeenCalled();
        expect(sentNames()).toEqual([]);
    });

    it.each(['Grocries', 'Grocries ', ''])('keeps its name when the field is left with "%s"', async (left) => {
        retype(field, left);
        field.blur();
        await settle();
        expect(field.value).toBe('Grocries');
        expect(field.style.color).toBe('');
        expect(storedNames()).toEqual(['Other', 'Grocries']);
        expect(editProject).not.toHaveBeenCalled();
        expect(sentNames()).toEqual([]);
    });

    it('is renamed once by Enter', async () => {
        retype(field, 'Groceries');
        pressEnter(field);
        field.blur();
        await settle();
        expect(editProject).toHaveBeenCalledTimes(1);
        expect(sentNames()).toEqual(['Groceries']);
        expect(storedNames()).toEqual(['Other', 'Groceries']);
        expect(titlesIn('Groceries')).toContain('Milk');
    });

    it('still saves on leaving the field after the project menu renamed it', async () => {
        // What the menu does to the row: save, then show the new name on it.
        listLogic.editProject('Grocries', 'Groceries');
        field.value = 'Groceries';
        retype(field, 'Groceries');
        field.blur();
        expect(field.value).toBe('Groceries');
        retype(field, 'Shopping');
        field.blur();
        expect(storedNames()).toEqual(['Other', 'Shopping']);
        expect(titlesIn('Shopping')).toContain('Milk');
    });

    it('still saves on leaving the field after Enter saved a name with a space behind it', async () => {
        retype(field, 'Groceries ');
        pressEnter(field);
        await settle();
        retype(field, 'Groceries');
        field.blur();
        expect(field.value).toBe('Groceries');
        retype(field, 'Shopping');
        field.blur();
        expect(storedNames()).toEqual(['Other', 'Shopping']);
        expect(titlesIn('Shopping')).toContain('Milk');
    });
});

describe('a name another project has, with a space after it', () => {
    let id;

    beforeEach(async () => {
        create('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        await settle();
        id = listLogic.getProjectId('Groceries');
        sent.length = 0;
    });

    function expectRefused(field, names) {
        expect(field.style.color).toBe('red');
        expect(storedNames()).toEqual(names);
        expect(listLogic.getProjectId('Groceries')).toBe(id);
        expect(titlesIn('Groceries')).toContain('Milk');
        expect(sent).toEqual([]);
    }

    it.each(['Enter', 'blur'])('is refused for a new project left with %s', async (leave) => {
        const field = create('Groceries ', leave);
        await settle();
        expectRefused(field, ['Other', 'Groceries']);

        // The same field still makes the project once the name is free.
        field.focus();
        field.value = 'Groceries 2';
        pressEnter(field);
        expect(storedNames()).toEqual(['Other', 'Groceries', 'Groceries 2']);
        expect(field.style.color).toBe('');
    });

    it('is refused for another new project renamed to it with Enter', async () => {
        const field = create('Chores');
        listLogic.addToDo('Chores', 'Vacuum');
        await settle();
        sent.length = 0;
        retype(field, 'Groceries ');
        pressEnter(field);
        await settle();
        expectRefused(field, ['Other', 'Groceries', 'Chores']);
        expect(titlesIn('Chores')).toContain('Vacuum');
    });

    it('is not saved for another new project left with it', async () => {
        const field = create('Chores');
        listLogic.addToDo('Chores', 'Vacuum');
        await settle();
        sent.length = 0;
        retype(field, 'Groceries ');
        field.blur();
        await settle();
        expect(field.value).toBe('Chores');
        expect(storedNames()).toEqual(['Other', 'Groceries', 'Chores']);
        expect(listLogic.getProjectId('Groceries')).toBe(id);
        expect(titlesIn('Groceries')).toContain('Milk');
        expect(titlesIn('Chores')).toContain('Vacuum');
        expect(sent).toEqual([]);
    });
});

describe('a new project\'s field and Enter', () => {
    it('makes no project from a name of spaces, and still takes a real one', async () => {
        sent.length = 0;
        const field = create('   ');
        await settle();
        expect(storedNames()).toEqual(['Other']);
        expect(sent).toEqual([]);
        // Empty again, so the placeholder shows.
        expect(field.value).toBe('');
        expect(rowOf(field).classList.contains('selectedProject')).toBe(false);

        field.focus();
        field.value = 'Groceries';
        pressEnter(field);
        expect(storedNames()).toEqual(['Other', 'Groceries']);
    });

    it('makes no project from a name of spaces on leaving the field', () => {
        create('   ', 'blur');
        expect(storedNames()).toEqual(['Other']);
        expect(document.querySelectorAll('#projChild')).toHaveLength(1);
    });

    it.each(['Groceries', 'Groceries '])('changes nothing when a project is renamed to its own name, "%s"', async (own) => {
        const field = create('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        await settle();
        sent.length = 0;
        retype(field, own);
        pressEnter(field);
        await settle();
        expect(field.value).toBe('Groceries');
        expect(field.style.color).toBe('');
        expect(storedNames()).toEqual(['Other', 'Groceries']);
        expect(titlesIn('Groceries')).toContain('Milk');
        expect(editProject).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
    });

    it('opens the project with one tap after two renames, and edits its name with a second', async () => {
        const other = document.querySelector('#projChild');
        const field = create('Grocries');
        listLogic.addToDo('Grocries', 'Milk');
        for (const name of ['Groceries', 'Shopping']) {
            retype(field, name);
            pressEnter(field);
        }
        expect(storedNames()).toEqual(['Other', 'Shopping']);

        other.click();
        rowOf(field).click();
        await settle();
        expect(titlesOnScreen()).toContain('Milk');
        expect(document.activeElement).not.toBe(field);
        expect(field.style.pointerEvents).toBe('none');

        rowOf(field).click();
        expect(document.activeElement).toBe(field);
    });
});

// Rows come in two kinds with their own listeners: made with "+" in this visit, or
// drawn from storage when the app opens.
describe.each(['made in this visit', 'drawn at start'])('the name field of a row %s', (kind) => {
    let field;

    const other = () => document.querySelector('#projChild');

    beforeEach(async () => {
        field = create('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        await settle();
        if (kind === 'drawn at start') {
            rebuildFromMemory();
            field = document.querySelectorAll('#projInput')[1];
            expect(field.value).toBe('Groceries');
            // jsdom doesn't find the open project's row here, so open it again.
            rowOf(field).click();
            await settle();
        }
        sent.length = 0;
    });

    function pickDelete() {
        rowOf(field).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        Array.from(document.querySelectorAll('#projContextMenu [role="menuitem"]'))
            .find((item) => item.textContent === 'Delete').click();
    }

    it.each(['Other', ' Other '])('keeps "%s", another project\'s name, open in red after Enter and drops it on leaving', async (taken) => {
        retype(field, taken);
        pressEnter(field);
        expect(field.style.color).toBe('red');
        expect(field.value).toBe(taken);
        expect(document.activeElement).toBe(field);

        // Tapping another project leaves the field.
        other().click();
        await settle();
        expect(field.value).toBe('Groceries');
        expect(field.style.color).toBe('');
        expect(titlesOnScreen()).toContain('theirs');

        rowOf(field).click();
        await settle();
        expect(titlesOnScreen()).toContain('Milk');
        expect(titlesOnScreen()).not.toContain('theirs');
        expect(storedNames()).toEqual(['Other', 'Groceries']);
        expect(editProject).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
    });

    it.each(['Enter', 'blur'])('saves a free name typed after a refused one once, by %s', async (leave) => {
        retype(field, 'Other');
        pressEnter(field);
        field.value = 'Shopping ';
        if (leave === 'Enter') pressEnter(field);
        field.blur();
        await settle();
        expect(field.value).toBe('Shopping');
        expect(field.style.color).toBe('');
        expect(editProject).toHaveBeenCalledTimes(1);
        expect(sentNames()).toEqual(['Shopping']);

        other().click();
        rowOf(field).click();
        await settle();
        expect(titlesOnScreen()).toContain('Milk');
    });

    it.each(['Enter', 'blur'])('drops spaces typed around its own name, left with %s', async (leave) => {
        retype(field, ' Groceries ');
        if (leave === 'Enter') pressEnter(field);
        field.blur();
        expect(field.value).toBe('Groceries');

        other().click();
        rowOf(field).click();
        await settle();
        expect(titlesOnScreen()).toContain('Milk');
        expect(editProject).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
    });

    it('does not stand in the way of Delete, which takes the row\'s own project', async () => {
        retype(field, 'Other');
        pressEnter(field);
        expect(field.style.color).toBe('red');
        pickDelete();
        expect(document.getElementById('confirmModal').textContent)
            .toContain('Delete project "Groceries" and its 1 todo item?');
        document.getElementById('confirmModalConfirm').click();
        await settle();
        expect(storedNames()).toEqual(['Other']);
        expect(titlesIn('Other')).toContain('theirs');
    });

    it('lets Delete take the project under the name it was renamed to', async () => {
        retype(field, 'Shopping');
        field.blur();
        pickDelete();
        document.getElementById('confirmModalConfirm').click();
        await settle();
        expect(storedNames()).toEqual(['Other']);
    });
});
