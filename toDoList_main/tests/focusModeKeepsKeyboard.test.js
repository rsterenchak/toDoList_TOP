// A redraw of the task list behind focus mode leaves the keyboard alone.
//
// Every draw of the list ends in focusBlankToDoInputIfDesktop, which parks the
// caret in the new-task field. Under focus mode that field is hidden, so the
// caret going there takes Enter and Space away from the overlay's controls and
// lets typed letters add a task nobody can see.

import { focusBlankToDoInputIfDesktop } from '../src/toDoRow.js';

describe('the keyboard in focus mode when the list behind it redraws', () => {
    let button;
    let field;

    beforeEach(() => {
        vi.useFakeTimers();
        document.body.innerHTML =
            '<div id="mainList"><input id="toDoInput" value=""></div>' +
            '<button id="overlayButton">Pipeline</button>';
        button = document.getElementById('overlayButton');
        field = document.getElementById('toDoInput');
        button.focus();
    });

    afterEach(() => {
        vi.useRealTimers();
        document.body.className = '';
        document.body.innerHTML = '';
    });

    it('stays on the focused button while focus mode is on', () => {
        document.body.classList.add('focusModeOpen');
        focusBlankToDoInputIfDesktop();
        vi.runAllTimers();
        expect(document.activeElement).toBe(button);
    });

    it('stays there when focus mode opens just after the redraw was queued', () => {
        focusBlankToDoInputIfDesktop();
        document.body.classList.add('focusModeOpen');
        vi.runAllTimers();
        expect(document.activeElement).toBe(button);
    });

    it('moves to the new-task field with focus mode off', () => {
        focusBlankToDoInputIfDesktop();
        vi.runAllTimers();
        expect(document.activeElement).toBe(field);
    });
});
