// Roving-tabindex ArrowLeft/ArrowRight navigation across the view pills.
// The switcher is an ARIA tablist, so exactly one pill is in the Tab order at a
// time (tabindex 0) while the others are tabindex -1; ArrowLeft / ArrowRight
// move focus among them and hand the roving 0 to the newly-focused pill.
// Movement does not wrap: ArrowRight on the last pill and ArrowLeft on the first
// are left alone, so the key bubbles to footBarArrowNav on #footBar, which walks
// between the pills and the version label at the footer's left end. The active pill's tabindex is kept in sync by
// applyActiveView in main.js; this module just owns the arrow-key walk between
// them.
//
// Both handlers stopPropagation() the keys they take, so the document-level
// cross-pane and todo-row handlers (which would yank focus into the task pane in
// Projects view) never also fire. Enter/Space activation is left to native <button>
// behaviour, so the click handlers in main.js keep switching views on those keys.
//
// The factory closes over the `viewSwitcherPills` array (the pill
// elements, in order) passed in from main.js, so focus movement stays anchored
// to the same ordered set main.js seeds and applyActiveView keeps in sync.
//
// createPipelineTabStatus is separate from the walk: it keeps the ready count and
// the running dot on the Pipeline tab, for the desktop pill and the phone tab alike.

import { isAnyModalOrPopoverOpen } from './modals.js';

export function createViewSwitcher({ viewSwitcherPills, footVersion }) {
    function focusViewPillAt(index) {
        const pill = viewSwitcherPills[index];
        if (!pill) return;
        viewSwitcherPills.forEach(function(p) {
            p.setAttribute('tabindex', p === pill ? '0' : '-1');
        });
        pill.focus();
    }
    function viewSwitcherArrowNav(e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        const idx = viewSwitcherPills.indexOf(e.target);
        if (idx === -1) return;
        const nextIdx = e.key === 'ArrowRight' ? idx + 1 : idx - 1;
        // Past either end the key belongs to footBarArrowNav.
        if (!viewSwitcherPills[nextIdx]) return;
        e.preventDefault();
        e.stopPropagation();
        focusViewPillAt(nextIdx);
    }
    // The rest of the footer line. A Left or Right key only gets here from a pill
    // at the end it is leaving by: Left goes on to the version label, and Right
    // from the label comes back to the active pill, or to the first one while
    // Stream, which has no pill with an account, is on screen. There is nothing to the right
    // of the last pill and nothing below any of them, so those keys do nothing.
    function footBarArrowNav(e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowDown') return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        const onPill = viewSwitcherPills.includes(e.target);
        const intoPills = e.target === footVersion && e.key === 'ArrowRight';
        if (!onPill && !intoPills) return;
        e.preventDefault();
        e.stopPropagation();
        if (intoPills) {
            focusViewPillAt(Math.max(0, viewSwitcherPills.findIndex(function(p) { return p.classList.contains('active'); })));
        } else if (e.key === 'ArrowLeft') {
            footVersion.focus();
        }
    }
    return { focusViewPillAt, viewSwitcherArrowNav, footBarArrowNav };
}

// Appends the count and the dot to `tab`, after its label, and keeps its accessible
// name saying the same. `runningClass` is what style.css shows the dot by.
export function createPipelineTabStatus(tab, runningClass) {
    const count = document.createElement('span');
    count.className = 'viewTabCount';
    count.setAttribute('aria-hidden', 'true');
    const dot = document.createElement('span');
    dot.className = 'agentWorkingMarker';
    dot.setAttribute('aria-hidden', 'true');
    tab.append(count, dot);

    let ready = 0;
    let running = false;

    function paint() {
        count.textContent = String(ready);
        count.hidden = ready === 0;
        tab.classList.toggle(runningClass, running);
        const parts = ['Pipeline'];
        if (ready) parts.push(ready + ' ready');
        if (running) parts.push('a run going');
        tab.setAttribute('aria-label', parts.join(', '));
    }
    paint();

    return {
        setReady: function(n) { ready = n; paint(); },
        setRunning: function(on) { running = on; paint(); },
    };
}
