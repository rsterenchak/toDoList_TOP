// Bottom-anchored "Deleted X — UNDO" toast used by the STACK mobile
// swipe-left-to-delete flow. Per the mobile task-interactions spec in
// TODO.md, swipe-delete commits the destructive action immediately (no
// upfront confirm modal) and surfaces an undo affordance for 5 seconds —
// the recovery path required by CLAUDE.md's destructive-action rule.
//
// Singleton: at most one toast is on-screen at a time. Showing a new
// toast cancels any prior pending timer and replaces the content in
// place, so a rapid sequence of swipe-deletes always reflects the most
// recent removal.
//
// With `countdownMs` the toast also counts down on screen (the run deck's "Run
// starts in 5s"). That is display only: whatever happens when the time is up
// belongs to the caller's own timer.

const TOAST_DURATION_MS = 5000;
const TOAST_ID          = 'undoToast';

let activeToast      = null;
let activeTimer      = null;
let activeTicker     = null;
let activeOnDismiss  = null;


function destroyActive() {
    if (activeTimer) {
        clearTimeout(activeTimer);
        activeTimer = null;
    }
    if (activeTicker) {
        clearTimeout(activeTicker);
        activeTicker = null;
    }
    if (activeToast && activeToast.parentNode) {
        activeToast.parentNode.removeChild(activeToast);
    }
    activeToast     = null;
    activeOnDismiss = null;
}


// Dismiss any visible toast without firing its undo callback. Called by
// callers that need to clear the toast for an unrelated reason (project
// switch, app teardown).
export function dismissUndoToast() {
    if (activeOnDismiss) {
        const cb = activeOnDismiss;
        activeOnDismiss = null;
        try { cb(); } catch (_) { /* noop */ }
    }
    destroyActive();
}


// Turn a just-shown toast into a countdown: the label steps once a second and a
// bar along the bottom edge drains. The seconds are read from a deadline on every
// tick, and each tick is aimed at the next whole second, so a throttled
// background tab catches up instead of drifting.
function startCountdown(toast, labelEl, opts) {
    const deadline     = Date.now() + opts.countdownMs;
    const totalSeconds = Math.ceil(opts.countdownMs / 1000);

    // The toast is a live region, so a label rewritten every second would be read
    // out every second. Screen readers get one fixed line instead.
    const spokenEl = document.createElement('span');
    spokenEl.className = 'undoToastSpoken';
    labelEl.setAttribute('aria-hidden', 'true');

    const bar = document.createElement('div');
    bar.className = 'undoToastBar';
    bar.style.animationDuration = opts.countdownMs + 'ms';

    function tick() {
        const msLeft = deadline - Date.now();
        if (msLeft <= 0) return; // the toast's own timer is about to remove it
        const secondsLeft = Math.ceil(msLeft / 1000);
        if (typeof opts.label === 'function') labelEl.textContent = opts.label(secondsLeft);
        // Only shows under reduced motion; otherwise the CSS animation owns the width.
        bar.style.width = (secondsLeft / totalSeconds * 100) + '%';
        activeTicker = setTimeout(tick, msLeft % 1000 || 1000);
    }
    tick();

    spokenEl.textContent = opts.spokenLabel || labelEl.textContent;
    toast.classList.add('undoToast--countdown');
    toast.appendChild(spokenEl);
    toast.appendChild(bar);
}


// Show an undo toast. opts:
//   label       — the visible message, e.g. 'Deleted "buy milk"'. With
//                 countdownMs it may be a function of the whole seconds left.
//   onUndo      — fired when the user taps UNDO (toast then disappears)
//   onDismiss   — fired when the toast's time elapses or the toast is
//                 replaced. Use this to release any references the caller
//                 was holding for the undo (e.g. drop a captured item).
//   countdownMs — show a live countdown, and keep the toast up for this long
//                 instead of the usual 5s.
//   spokenLabel — with countdownMs, the one line screen readers hear.
export function showUndoToast(opts) {
    const countdownMs = (opts && opts.countdownMs) || 0;

    // Replace any existing toast — destroyActive fires the previous
    // onDismiss synchronously so the caller can drop its reference.
    if (activeOnDismiss) {
        const cb = activeOnDismiss;
        activeOnDismiss = null;
        try { cb(); } catch (_) { /* noop */ }
    }
    destroyActive();

    const toast = document.createElement('div');
    toast.id = TOAST_ID;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const labelEl = document.createElement('span');
    labelEl.className = 'undoToastLabel';
    labelEl.textContent = opts && opts.label ? String(opts.label) : 'Deleted';

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'undoToastButton';
    undoBtn.textContent = 'UNDO';

    toast.appendChild(labelEl);
    toast.appendChild(undoBtn);

    // Anchor to body so the toast sits above the STACK content + bottom
    // sheet without inheriting their stacking context. Style is in
    // style.css.
    document.body.appendChild(toast);

    activeToast     = toast;
    activeOnDismiss = (opts && typeof opts.onDismiss === 'function') ? opts.onDismiss : null;

    if (countdownMs) startCountdown(toast, labelEl, opts);

    undoBtn.addEventListener('click', function() {
        // Cancel onDismiss for THIS toast — UNDO supersedes the dismiss path.
        activeOnDismiss = null;
        if (opts && typeof opts.onUndo === 'function') {
            try { opts.onUndo(); } catch (_) { /* noop */ }
        }
        destroyActive();
    });

    activeTimer = setTimeout(function() {
        const cb = activeOnDismiss;
        activeOnDismiss = null;
        if (typeof cb === 'function') {
            try { cb(); } catch (_) { /* noop */ }
        }
        destroyActive();
    }, countdownMs || TOAST_DURATION_MS);

    return toast;
}
