// Arrow-key moves between the desktop bars and the main pane: ArrowUp from the
// view pills in the footer line into the visible view above them, and the control
// in the top bar that ArrowUp out of the top of the pane lands on.
import { isAnyModalOrPopoverOpen } from './modals.js';
import { isRendered } from './popoverNav.js';
import { firstFocusableInTaskFilterBar } from './taskFilter.js';
import { firstFocusableInActiveMainView } from './main.js';

// ArrowUp drop-in from the view pills into the visible main pane, which sits
// above them. The destination depends on the currently active view so the
// keystroke lands on rendered items rather than a hidden node:
//   • PIPELINE and RESULTS — the view's first control.
//   • TESTING — the check on its card, or the line that says there is none.
//   • STREAM — the status/sort filter bar at the top of the pane; a second key
//     (handled on the bar's controls) moves on from there. The bar is
//     display:none in the other views, so firstFocusableInTaskFilterBar returns
//     null there and focus falls straight into the pane. While the search shows
//     its results the bar is hidden too, and the key lands in the search field.
// stopPropagation keeps the document-level todo arrow-nav handler from also
// firing and clobbering the focus we just placed.
export function dropFocusIntoMainView(e) {
    if (e.key !== 'ArrowUp') return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (isAnyModalOrPopoverOpen()) return;
    const target = firstFocusableInTaskFilterBar() || firstFocusableInActiveMainView();
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    target.focus();
}

// Where ArrowUp goes from the top of the pane: the first control showing in the
// top bar. Null below 1024px, where the bar is empty.
export function firstFocusableInTopBar() {
    const controls = document.querySelectorAll('#navBar button, #navBar [tabindex="0"]');
    return Array.prototype.find.call(controls, isRendered) || null;
}
