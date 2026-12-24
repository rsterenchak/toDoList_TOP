import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

// Regression: on desktop the right-hand detail pane (#descDetailPane) emptied
// while a task was open. The background re-hydrate (window focus, visibility
// change, online, unlock, 5-minute interval) dispatches `listLogicHydrated`,
// whose onHydrate listener in main.js wipes #mainList and replays
// restoreFromStorage — and addToDos_restore calls clearDetailPane(). Nothing
// reopened the task. The hydrate path must now leave the same task open.
//
// These drive the REAL listener: main.js is imported (registering onHydrate),
// its shell is mounted, rows are rebuilt by restoreFromStorage, and the event
// is dispatched exactly as listLogic does after a hydrate.

localStorage.setItem('todoapp_onboardingComplete', 'true');

let main;
let listLogic;
let toDoRow;

const PROJECT = 'Rehydrate Proj';
const realInnerWidth = window.innerWidth;

function setWidth(w) {
    Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
}

// Attribute form: jsdom resolves a scoped `#id` query to the document-first
// match, and every row's toggle shares the id.
function toggleOf(row) {
    return row.querySelector('[id="descToggle"]');
}

function rowFor(id) {
    const rows = document.querySelectorAll('#mainList #toDoChild');
    for (let i = 0; i < rows.length; i++) {
        if (rows[i].__item && rows[i].__item.id === id) return rows[i];
    }
    return null;
}

function itemId(title) {
    return listLogic.listItems(PROJECT).find((i) => i.tit === title).id;
}

function hydrate() {
    document.dispatchEvent(new CustomEvent('listLogicHydrated'));
}

beforeAll(async () => {
    main = await import('../src/main.js');
    ({ listLogic } = await import('../src/listLogic.js'));
    toDoRow = await import('../src/toDoRow.js');
    document.body.appendChild(main.component());
});

beforeEach(() => {
    toDoRow.clearDetailPane();
    listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
    listLogic.addProject(PROJECT);
    listLogic.addToDo(PROJECT, 'First task');
    listLogic.addToDo(PROJECT, 'Second task');
});

afterEach(() => {
    toDoRow.clearDetailPane();
    setWidth(realInnerWidth);
});

function render() {
    const side = document.getElementById('sideMa');
    const list = document.getElementById('mainList');
    while (side.firstChild) side.removeChild(side.firstChild);
    while (list.firstChild) list.removeChild(list.firstChild);
    main.restoreFromStorage();
}

describe('background re-hydrate keeps the open task in the detail pane', () => {
    it('pane mode: the same task is reopened in the pane after listLogicHydrated', () => {
        setWidth(1280);
        render();
        const id = itemId('Second task');
        const row = rowFor(id);
        toDoRow.openRowInDetailPane(row, toggleOf(row));
        const pane = document.getElementById('descDetailPane');
        expect(pane.querySelector('#descSibling').__ownerRow.__item.id).toBe(id);
        expect(toDoRow.getOpenDetailTodoId()).toBe(id);

        hydrate();

        const panel = pane.querySelector('#descSibling');
        expect(panel).toBeTruthy();
        expect(panel.__ownerRow.__item.id).toBe(id);
        // The row in the rebuilt list owns the panel and carries the marker.
        const rebuilt = rowFor(id);
        expect(panel.__ownerRow).toBe(rebuilt);
        expect(rebuilt.classList.contains('todo-detail-open')).toBe(true);
        expect(pane.querySelector('.descDetailEmpty').hidden).toBe(true);
    });

    it('restores the pane scroll offset and does not move keyboard focus', () => {
        setWidth(1280);
        render();
        const id = itemId('First task');
        const row = rowFor(id);
        toDoRow.openRowInDetailPane(row, toggleOf(row));
        const pane = document.getElementById('descDetailPane');
        pane.scrollTop = 120;
        // A long description scrolls inside its own field.
        pane.querySelector('#descInput').scrollTop = 90;
        const list = document.getElementById('mainList');
        list.scrollTop = 300;
        const before = document.activeElement;

        hydrate();

        expect(pane.scrollTop).toBe(120);
        expect(pane.querySelector('#descInput').scrollTop).toBe(90);
        expect(list.scrollTop).toBe(300);
        expect(document.activeElement).toBe(before);
    });

    it('a task deleted elsewhere leaves the pane on its empty state and throws nothing', () => {
        setWidth(1280);
        render();
        const id = itemId('Second task');
        const row = rowFor(id);
        toDoRow.openRowInDetailPane(row, toggleOf(row));
        listLogic.removeToDoById(id);

        expect(() => hydrate()).not.toThrow();

        const pane = document.getElementById('descDetailPane');
        expect(pane.querySelector('#descSibling')).toBeNull();
        expect(pane.querySelector('.descDetailEmpty').hidden).toBe(false);
        expect(toDoRow.getOpenDetailTodoId()).toBeNull();
    });

    it('inline mode (below 1024px): an inline-open panel reopens after the event', () => {
        setWidth(800);
        render();
        const id = itemId('First task');
        toggleOf(rowFor(id)).click();
        const list = document.getElementById('mainList');
        expect(list.querySelector('#descSibling').__ownerRow.__item.id).toBe(id);
        expect(toDoRow.getOpenDetailTodoId()).toBe(id);

        hydrate();

        const panel = list.querySelector('#descSibling');
        expect(panel).toBeTruthy();
        expect(panel.__ownerRow.__item.id).toBe(id);
        expect(panel.__ownerRow).toBe(rowFor(id));
        expect(toggleOf(rowFor(id)).classList.contains('open')).toBe(true);
    });

    it('a project switch (full rebuild outside the hydrate path) still clears the pane', () => {
        setWidth(1280);
        render();
        const id = itemId('Second task');
        const row = rowFor(id);
        toDoRow.openRowInDetailPane(row, toggleOf(row));
        const pane = document.getElementById('descDetailPane');
        expect(pane.querySelector('#descSibling')).toBeTruthy();

        toDoRow.addToDos_restore(listLogic.listItems(PROJECT), PROJECT);

        expect(pane.querySelector('#descSibling')).toBeNull();
        expect(toDoRow.getOpenDetailTodoId()).toBeNull();
    });
});

// Every row repeats the same ids. Browsers match a scoped or compound `#id`
// selector against all of them; jsdom only tries the first element carrying the
// id, so an open task reads as absent and the empty-state block always mounts.
// Attribute form restores the browser's answer for the rendering code itself.
function matchRepeatedIds() {
    const spies = [Document.prototype, Element.prototype].flatMap((proto) =>
        ['querySelector', 'querySelectorAll'].map((method) => {
            const real = proto[method];
            return vi.spyOn(proto, method).mockImplementation(function (sel) {
                return real.call(this, String(sel).replace(/#([A-Za-z][\w-]*)/g, '[id="$1"]'));
            });
        }));
    return () => spies.forEach((spy) => spy.mockRestore());
}

// A blank row's keystrokes never reach the model, so a re-sync that started
// while the new-task field was empty and lands mid-typing would wipe them.
describe('a rebuild carries over what is typed in the new-task field', () => {
    let restoreSelectors;
    beforeEach(() => { restoreSelectors = matchRepeatedIds(); });
    afterEach(() => restoreSelectors());

    function blankInput() {
        const row = document.querySelector('#mainList [data-original-blank="true"]');
        return row.querySelector('input[type="text"]');
    }

    it('puts text, caret and focus back into the rebuilt field', () => {
        setWidth(1280);
        render();
        const before = blankInput();
        before.focus();
        before.value = 'half-typed task';
        before.setSelectionRange(4, 6);

        hydrate();

        const after = blankInput();
        expect(after).not.toBe(before);
        expect(after.value).toBe('half-typed task');
        expect(document.activeElement).toBe(after);
        expect([after.selectionStart, after.selectionEnd]).toEqual([4, 6]);
        // Still uncommitted: the model holds no partial title, even once the
        // field is emptied and left.
        after.value = '';
        after.blur();
        expect(after.value).toBe('');
        expect(listLogic.listItems(PROJECT).map((i) => i.tit)).toEqual(['', 'First task', 'Second task']);
    });

    it('keeps text the user has clicked away from, without taking focus back', () => {
        setWidth(1280);
        render();
        const before = blankInput();
        before.focus();
        before.value = 'left for later';
        before.blur();

        main.rebuildFromMemory();

        expect(blankInput().value).toBe('left for later');
        expect(document.activeElement).not.toBe(blankInput());
    });

    it('moves text from the empty-state field to the new-task row when the first task arrives', () => {
        setWidth(1280);
        listLogic.listItems(PROJECT).filter((i) => i.tit).forEach((i) => listLogic.removeToDoById(i.id));
        render();
        const es = document.getElementById('emptyStateInput');
        es.focus();
        es.value = 'typing the first one';
        listLogic.addToDo(PROJECT, 'Arrived from elsewhere');

        main.rebuildFromMemory();

        expect(document.getElementById('emptyStateInput')).toBeNull();
        expect(blankInput().value).toBe('typing the first one');
        expect(document.activeElement).toBe(blankInput());
    });
});

describe('a rebuild after a rename made elsewhere', () => {
    let restoreSelectors;
    beforeEach(() => { restoreSelectors = matchRepeatedIds(); });
    afterEach(() => restoreSelectors());

    it('stays on the open project under its new name', () => {
        setWidth(1280);
        listLogic.addProject('Another project');
        render();
        const selected = () => document.querySelector('#projChild.selectedProject #projInput').value;
        expect(selected()).toBe(PROJECT);

        // Second in the order, so falling back to the first project would show.
        listLogic.editProject(PROJECT, 'Renamed elsewhere');
        listLogic.reorderProject(0, 1);
        main.rebuildFromMemory();

        expect(selected()).toBe('Renamed elsewhere');
    });
});
