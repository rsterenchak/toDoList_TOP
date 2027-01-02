// The arrows and Enter work on the box, list or button of the date picker that has
// the focus, and on the calendar only when the focus is there or on nothing.
//
// Bug symptom: with the cursor in a Repeat box, the arrows moved the day marked in
// the calendar and Enter picked it and closed the picker.

import { vi } from 'vitest';
import { listLogic } from '../src/listLogic.js';
import { showDueDatePopover, hideDueDatePopover } from '../src/dueDate.js';

const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

let task;
let reachedPage;

function notePage(event) {
    reachedPage.push(event.key);
}

function popover() {
    return document.getElementById('dueDatePopover');
}

function inPicker(selector) {
    return popover().querySelector(selector);
}

// Press a key where the focus is. True when the browser is left to act on it.
function press(key) {
    const event = new KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true });
    return document.activeElement.dispatchEvent(event);
}

function markedDay() {
    return inPicker('.dueMonthTitle').textContent + ' ' + inPicker('.dueDay-focused').textContent;
}

beforeEach(() => {
    task = {
        id: 'a', tit: 'Alpha', due: '12-16-2099',
        recurrence: {
            pattern: 'custom', interval: 2, intervalUnit: 'week', basis: 'dueDate', endDate: '2100-03-01',
        },
    };
    vi.spyOn(listLogic, 'listProjectsArray').mockReturnValue(['Home']);
    vi.spyOn(listLogic, 'listItems').mockReturnValue([task]);
    vi.spyOn(listLogic, 'setRecurrence').mockImplementation(() => {});

    document.body.innerHTML = '<div id="mainList"><div id="toDoChild" data-value="Home">'
        + '<button id="duePill"></button></div></div>';
    const row = document.getElementById('toDoChild');
    row.__item = task;
    showDueDatePopover(document.getElementById('duePill'), task, row);

    reachedPage = [];
    document.addEventListener('keydown', notePage);
});

afterEach(() => {
    document.removeEventListener('keydown', notePage);
    hideDueDatePopover();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});


describe('in a box or a list of the picker', () => {
    it.each([
        ['the number box', '.dueRepeatNumber'],
        ['the end date', '.dueRepeatEndInput'],
        ['the pattern list', '[aria-label="Repeat pattern"]'],
        ['the unit list', '[aria-label="Interval unit"]'],
        ['the completion-date checkbox', '.dueRepeatCheckbox'],
    ])('leaves the arrows and Enter to %s', (_name, selector) => {
        const box = inPicker(selector);
        box.focus();
        ARROWS.concat('Enter').forEach((key) => {
            expect(press(key)).toBe(true);
            expect(markedDay()).toBe('December 2099 16');
            expect(document.activeElement).toBe(box);
        });
        expect(reachedPage).toEqual(ARROWS.concat('Enter'));
        expect(task.due).toBe('12-16-2099');
        expect(listLogic.setRecurrence).not.toHaveBeenCalled();
    });

    it('still closes on Escape, and leaves Backspace to the box', () => {
        inPicker('.dueRepeatNumber').focus();
        expect(press('Backspace')).toBe(true);
        expect(popover()).not.toBeNull();
        press('Escape');
        expect(popover()).toBeNull();
        expect(task.due).toBe('12-16-2099');
    });
});


describe('on a button of the picker', () => {
    it.each([
        '.dueNav', '.quickDateBtn', '.dueRepeatEndRemove', '.dueClearBtn',
    ])('leaves Enter to %s', (selector) => {
        inPicker(selector).focus();
        expect(press('Enter')).toBe(true);
        expect(popover()).not.toBeNull();
        expect(task.due).toBe('12-16-2099');
    });

    it('takes the arrows to the calendar, where Enter then picks the marked day', () => {
        inPicker('.dueNav').focus();
        expect(press('ArrowRight')).toBe(false);
        expect(markedDay()).toBe('December 2099 17');
        expect(press('Enter')).toBe(false);
        expect(popover()).toBeNull();
        expect(task.due).toBe('12-17-2099');
    });
});


describe('on the calendar', () => {
    it.each([
        ['the picker as it opens', () => popover().focus()],
        ['a day', () => inPicker('.dueDay').focus()],
        ['nothing', () => document.activeElement.blur()],
    ])('moves the marked day and picks it with the focus on %s', (_name, putFocus) => {
        const steps = [['ArrowRight', 17], ['ArrowDown', 24], ['ArrowLeft', 23], ['ArrowUp', 16], ['ArrowUp', 9]];
        steps.forEach(([key, day]) => {
            putFocus();
            expect(press(key)).toBe(false);
            expect(markedDay()).toBe('December 2099 ' + day);
        });
        putFocus();
        expect(press('Enter')).toBe(false);
        expect(popover()).toBeNull();
        expect(task.due).toBe('12-9-2099');
        expect(listLogic.setRecurrence).toHaveBeenCalledTimes(1);
    });
});
