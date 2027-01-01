// UNDO after a swipe-delete puts the task back in its own project, and leaves the
// list alone when another project is open by then.
//
// Bug symptom: Undo drew the list again whichever project was open, so a task being
// typed in the other project lost its field, and its open notes closed.
//
// Real rows are swiped and the real UNDO button is tapped.

import { vi } from 'vitest';
import { listLogic } from '../src/listLogic.js';
import { addToDos_restore } from '../src/toDoRow.js';
import { setPhaseFilter, setTaskSort } from '../src/prefs.js';
import { addDraftCountListener } from '../src/taskFilter.js';

const realMatchMedia = window.matchMedia;

// Draw a project's list, as selecting it does.
function open(name) {
    const list = document.getElementById('mainList');
    while (list.firstChild) list.removeChild(list.firstChild);
    addToDos_restore(listLogic.listItems(name), name);
}

function rowsOnScreen() {
    return Array.from(document.querySelectorAll('#toDoChild'));
}

function rowOf(title) {
    return rowsOnScreen().find(function(row) { return row.__item.tit === title; });
}

function titlesOnScreen() {
    return rowsOnScreen().map(function(row) { return row.__item.tit; });
}

function titlesIn(name) {
    return listLogic.listItems(name).map(function(item) { return item.tit; });
}

function swipeAway(title) {
    const row = rowOf(title);
    // Swiping is for touch screens only, and its distance is a share of the width.
    window.matchMedia = function() { return { matches: true, addEventListener: function() {} }; };
    row.getBoundingClientRect = function() {
        return { width: 390, height: 40, top: 0, bottom: 40, left: 0, right: 390 };
    };
    [['touchstart', 300], ['touchmove', 250], ['touchmove', 20], ['touchend', 20]].forEach(function(step) {
        const event = new Event(step[0], { bubbles: true, cancelable: true });
        event.touches = step[0] === 'touchend' ? [] : [{ clientX: step[1], clientY: 10 }];
        row.dispatchEvent(event);
    });
    window.matchMedia = realMatchMedia;
}

function tapUndo() {
    document.querySelector('.undoToastButton').click();
}

beforeEach(function() {
    localStorage.clear();
    document.body.innerHTML = '<div id="mainList"></div>';
    setTaskSort('none');
    setPhaseFilter('all');
    listLogic._reset();
    listLogic.addProject('First');
    listLogic.addProject('Second');
    ['A', 'B', 'C'].forEach(function(title) { listLogic.addToDo('First', title); });
    ['X', 'Y'].forEach(function(title) { listLogic.addToDo('Second', title); });
    open('First');
    swipeAway('B');
    expect(titlesIn('First')).toEqual(['', 'A', 'C']);
});

afterEach(function() {
    window.matchMedia = realMatchMedia;
    document.body.innerHTML = '';
});


describe('Undo with the task\'s project still open', () => {
    it('draws the task back in its place', () => {
        tapUndo();
        expect(titlesIn('First')).toEqual(['', 'A', 'B', 'C']);
        expect(titlesOnScreen()).toEqual(['', 'A', 'B', 'C']);
    });

    it('draws it back after the project was renamed', () => {
        listLogic.editProject('First', 'Renamed');
        open('Renamed');
        tapUndo();
        expect(titlesIn('Renamed')).toEqual(['', 'A', 'B', 'C']);
        expect(titlesOnScreen()).toEqual(['', 'A', 'B', 'C']);
    });
});


describe('Undo after another project was opened', () => {
    it('puts the task back in its own project and keeps the other list', () => {
        open('Second');
        tapUndo();
        expect(titlesIn('First')).toEqual(['', 'A', 'B', 'C']);
        expect(titlesIn('Second')).toEqual(['', 'X', 'Y']);
        expect(titlesOnScreen()).toEqual(['', 'X', 'Y']);

        open('First');
        expect(titlesOnScreen()).toEqual(['', 'A', 'B', 'C']);
    });

    it('does not draw the other list again, so what is being typed there stays', () => {
        open('Second');
        const before = rowsOnScreen();
        const field = before[0].querySelector('#toDoInput');
        field.focus();
        field.value = 'Half a ta';
        tapUndo();
        expect(rowsOnScreen().length).toBe(before.length);
        expect(rowsOnScreen().every(function(row, i) { return row === before[i]; })).toBe(true);
        expect(document.activeElement).toBe(field);
        expect(field.value).toBe('Half a ta');
    });

    it('puts the task back under the project\'s new name', () => {
        open('Second');
        listLogic.editProject('First', 'Renamed');
        // A new project with the old name is not the task's project.
        listLogic.addProject('First');
        tapUndo();
        expect(titlesIn('Renamed')).toEqual(['', 'A', 'B', 'C']);
        expect(titlesIn('First')).toEqual(['']);
        expect(titlesOnScreen()).toEqual(['', 'X', 'Y']);
    });

    // The Pipeline view lists every project's tasks and repaints on this signal.
    it('still tells the views that list every project', () => {
        open('Second');
        const heard = vi.fn();
        const stopHearing = addDraftCountListener(heard);
        tapUndo();
        stopHearing();
        expect(heard).toHaveBeenCalled();
    });
});
