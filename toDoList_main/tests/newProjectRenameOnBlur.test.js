// A project made in this visit keeps a name corrected in the sidebar when the
// field is left without pressing Enter.
//
// Bug symptom: the sidebar showed the corrected name but nothing was saved, so the
// project opened with no tasks and the old name returned at the next sync. Only
// rows drawn when the app opens saved on leaving the field.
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
                if (method === 'update') sent.push({ table, payload });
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
