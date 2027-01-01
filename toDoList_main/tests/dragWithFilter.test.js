// Dragging a task while some tasks are hidden moves the task that was dragged,
// to beside the visible task it was dropped at.
//
// Bug symptom: the drag counts only the rows that show, and reorderToDo took
// those numbers as places in the whole project, so with a filter on two hidden
// tasks swapped places and the dragged one went back to where it was.
//
// Real rows are dragged through the real listeners. jsdom lays nothing out, so the
// size and place of a row are worked out here from the classes that hide it.

import { vi } from 'vitest';
import { listLogic } from '../src/listLogic.js';
import { addToDos_restore } from '../src/toDoRow.js';
import { setPhaseFilter, setTaskSort, setCompletedSectionOpen } from '../src/prefs.js';

const ROW_HEIGHT = 40;
const TOUCH_HOLD_MS = 200;

const PROJECT = 'P';
const realOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');

function isShown(row) {
    const folded = row.classList.contains('completed') &&
        row.parentNode.classList.contains('completedCollapsed');
    return !row.classList.contains('taskFilterHidden') && !folded;
}

function shownRows() {
    return Array.from(document.querySelectorAll('#toDoChild')).filter(isShown);
}

function rowOf(title) {
    return Array.from(document.querySelectorAll('#toDoChild')).find(function(row) {
        return row.__item.tit === title;
    });
}

function layOut() {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
        configurable: true,
        get: function() { return this.id === 'toDoChild' && isShown(this) ? this.parentNode : null; },
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function() {
        const place = shownRows().indexOf(this);
        const height = place === -1 ? 0 : ROW_HEIGHT;
        const top = place === -1 ? 0 : place * ROW_HEIGHT;
        return { top: top, bottom: top + height, height: height, left: 0, right: 300, width: 300 };
    });
}

// A point in the upper or the lower part of a row that shows.
function pointAt(title, where) {
    const top = rowOf(title).getBoundingClientRect().top;
    return where === 'above' ? top + 5 : top + ROW_HEIGHT - 5;
}

function dragWithMouse(title, where, target) {
    const row = rowOf(title);
    const y = pointAt(target, where);
    row.dispatchEvent(new MouseEvent('dragstart', { bubbles: true, cancelable: true }));
    document.getElementById('mainList')
        .dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: y }));
    row.dispatchEvent(new MouseEvent('dragend', { bubbles: true }));
}

function dragWithTouch(title, where, target) {
    const row = rowOf(title);
    const y = pointAt(target, where);
    function touch(type, clientY) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        event.touches = type === 'touchend' ? [] : [{ clientX: 10, clientY: clientY }];
        row.dispatchEvent(event);
    }
    vi.useFakeTimers();
    touch('touchstart', row.getBoundingClientRect().top + 20);
    vi.advanceTimersByTime(TOUCH_HOLD_MS);
    touch('touchmove', y);
    touch('touchend');
    vi.useRealTimers();
}

// The project's tasks, in order. `inProgress` and `completed` name some of them.
function start(titles, inProgress, completed) {
    titles.split('').forEach(function(title) { listLogic.addToDo(PROJECT, title); });
    listLogic.listItems(PROJECT).forEach(function(item) {
        if (item.tit && inProgress.includes(item.tit)) listLogic.setToDoStatus(PROJECT, item, 'in_progress');
        if (item.tit && completed.includes(item.tit)) item.completed = true;
    });
    addToDos_restore(listLogic.listItems(PROJECT), PROJECT);
}

function order() {
    return listLogic.listItems(PROJECT).map(function(item) { return item.tit || '_'; }).join('');
}

function drawnOrder() {
    return Array.from(document.querySelectorAll('#toDoChild'))
        .map(function(row) { return row.__item.tit || '_'; }).join('');
}

beforeEach(function() {
    localStorage.clear();
    document.body.innerHTML = '<div id="mainList"></div>';
    listLogic.addProject(PROJECT);
    setTaskSort('none');
    setPhaseFilter('all');
    layOut();
});

afterEach(function() {
    vi.restoreAllMocks();
    if (realOffsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', realOffsetParent);
    listLogic.removeProject(PROJECT);
    document.body.innerHTML = '';
});


describe.each([
    ['the mouse', dragWithMouse],
    ['a finger', dragWithTouch],
])('a task dragged with %s', function(_name, drag) {
    function expectOrder(expected) {
        expect(order()).toBe(expected);
        expect(drawnOrder()).toBe(expected);
    }

    it('goes right before the visible task it was dropped above', () => {
        setPhaseFilter('inprogress');
        start('ABCDE', 'CE', '');
        drag('E', 'above', 'C');
        expectOrder('_ABECD');
    });

    it('goes right after the visible task it was dropped below', () => {
        setPhaseFilter('inprogress');
        start('ABCDE', 'AC', '');
        drag('A', 'below', 'C');
        expectOrder('_BCADE');
    });

    it('lands between two visible tasks with hidden ones around them', () => {
        setPhaseFilter('inprogress');
        start('ABCDEFG', 'BDG', '');
        drag('G', 'above', 'D');
        expectOrder('_ABCGDEF');
    });

    it('moves among the open tasks while the Completed part is folded away', () => {
        setCompletedSectionOpen(false);
        setPhaseFilter('inprogress');
        start('ABCDEF', 'BDF', 'EF');
        drag('D', 'above', 'B');
        expectOrder('_ADBCEF');
        drag('D', 'below', 'B');
        expectOrder('_ABDCEF');
    });

    it('moves among the finished tasks while open ones are hidden', () => {
        setCompletedSectionOpen(true);
        setPhaseFilter('inprogress');
        start('ABCDEF', 'B', 'DEF');
        drag('F', 'above', 'D');
        expectOrder('_ABCFDE');
    });

    it('stays where it is when dropped at its own place', () => {
        setPhaseFilter('inprogress');
        start('ABCDE', 'CE', '');
        drag('E', 'below', 'C');
        expectOrder('_ABCDE');
    });

    it('moves as before with nothing hidden', () => {
        setCompletedSectionOpen(true);
        start('ABCDE', '', 'DE');
        drag('C', 'above', 'A');
        expectOrder('_CABDE');
        drag('C', 'below', 'A');
        expectOrder('_ACBDE');
        drag('E', 'above', 'A');
        expectOrder('_ACBED');
        drag('A', 'below', 'D');
        expectOrder('_CBAED');
    });
});
