import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';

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
        const before = document.activeElement;

        hydrate();

        expect(pane.scrollTop).toBe(120);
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
