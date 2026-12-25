import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { DESC_PANEL_CHILD_SELECTORS, refreshDescStatusDots, setStuckReasonResolver } from '../src/toDoRow.js';
import { buildStatusLabel } from '../src/todoStatus.js';
import { setQueueRows } from '../src/agentQueueStore.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}


// Locks in the fix for: pressing Enter on the blank "Add a task"
// placeholder was only writing to localStorage and skipping the
// Supabase INSERT. The placeholder is filtered from every prior
// write because its title is empty, and the Enter handler promotes
// it by mutating item.tit in place rather than re-routing through
// addToDo — so without an explicit commit call the row never lands
// in the backend, and the followup sortCompletedToBottom fires
// UPDATEs against an id Supabase has never seen (silently 204s).
// The fix wires a listLogic.commitBlankPlaceholder call between
// saveToStorage and the appendNewToDoRow / focusBlankToDoInput
// branch in the Enter handler so the INSERT fires first.
//
// buildToDoRow is too heavily wired for a full jsdom instantiation
// here (see mobileCopyTitleAndSlimDuePill.test.js for the same
// caveat), so the regression is pinned at the source level — the
// behaviour test in listLogicSupabase.test.js covers the listLogic
// side of the contract.
describe('toDoRow Enter-to-commit fires a Supabase INSERT via commitBlankPlaceholder', () => {
    const toDoRow = read('toDoRow.js');

    function extractRange(startNeedle, endNeedle) {
        const startIdx = toDoRow.indexOf(startNeedle);
        expect(startIdx).toBeGreaterThan(-1);
        const endIdx = toDoRow.indexOf(endNeedle, startIdx + startNeedle.length);
        expect(endIdx).toBeGreaterThan(-1);
        return toDoRow.slice(startIdx, endIdx);
    }

    it('the Enter keydown handler in buildToDoRow calls listLogic.commitBlankPlaceholder with toDoName and item', () => {
        const enter = extractRange(
            'toDoInput keydown — Enter to commit title',
            '// toDoInput keyup'
        );
        expect(enter).toMatch(
            /listLogic\.commitBlankPlaceholder\s*\(\s*toDoName\s*,\s*item\s*\)/
        );
    });

    it('the commitBlankPlaceholder call lands between saveToStorage and the appendNewToDoRow / focusBlankToDoInput branch', () => {
        // INSERT must fire before sortCompletedToBottom (called from
        // appendNewToDoRow) so the UPDATEs that follow have a real
        // row to update — otherwise Supabase silently 204s every
        // UPDATE because the id never existed on the backend.
        const enter = extractRange(
            'toDoInput keydown — Enter to commit title',
            '// toDoInput keyup'
        );
        const saveIdx = enter.search(/listLogic\.saveToStorage\s*\(\s*\)/);
        const commitIdx = enter.search(/listLogic\.commitBlankPlaceholder\s*\(/);
        const appendIdx = enter.search(/appendNewToDoRow\s*\(/);
        const focusIdx  = enter.search(/focusBlankToDoInput\s*\(/);
        expect(saveIdx).toBeGreaterThan(-1);
        expect(commitIdx).toBeGreaterThan(-1);
        expect(appendIdx).toBeGreaterThan(-1);
        expect(focusIdx).toBeGreaterThan(-1);
        expect(saveIdx).toBeLessThan(commitIdx);
        expect(commitIdx).toBeLessThan(appendIdx);
        expect(commitIdx).toBeLessThan(focusIdx);
    });

    it('the commit call appears exactly once in the Enter handler so no double-INSERT is possible', () => {
        const enter = extractRange(
            'toDoInput keydown — Enter to commit title',
            '// toDoInput keyup'
        );
        const matches = enter.match(/listLogic\.commitBlankPlaceholder\s*\(/g) || [];
        expect(matches.length).toBe(1);
    });
});


// Regression: toggling a todo description open/closed inserts or removes
// #descSibling directly into #mainList, shifting every row below it —
// including an expanded TODO.md viewer card's header. The viewer card caches
// its body height from a one-time snapshot (applyExpandedHeight), recomputed
// only on window resize or its own collapse toggle, so without a nudge the
// card's body overruns the room actually left and collides with neighboring
// rows. wireDescToggle must call refreshViewerExpandedHeight() after the
// insert/remove so the cached height tracks the live layout.
describe('wireDescToggle nudges the viewer card to recompute its expanded height', () => {
    const toDoRow = read('toDoRow.js');
    const viewer = read('todoMdViewer.js');

    function wireDescToggleBody() {
        const startIdx = toDoRow.indexOf('function wireDescToggle');
        expect(startIdx).toBeGreaterThan(-1);
        // Up to (but not into) the next top-level export/function after it.
        const endIdx = toDoRow.indexOf('export function buildToDoRow', startIdx);
        expect(endIdx).toBeGreaterThan(-1);
        return toDoRow.slice(startIdx, endIdx);
    }

    it('imports refreshViewerExpandedHeight from todoMdViewer.js', () => {
        expect(toDoRow).toMatch(
            /import\s*\{\s*refreshViewerExpandedHeight\s*\}\s*from\s*['"]\.\/todoMdViewer\.js['"]/
        );
    });

    it('calls refreshViewerExpandedHeight() inside the descToggle click handler', () => {
        const body = wireDescToggleBody();
        expect(body).toMatch(/refreshViewerExpandedHeight\s*\(\s*\)/);
    });

    it('makes the recompute call after both the open and close branches, so it fires for both', () => {
        // The panel now mounts into a breakpoint-resolved host (the detail pane on
        // desktop, the inline slot on mobile) via openPanel()/closePanel() rather
        // than a literal insertBefore/removeChild in the handler. The invariant is
        // unchanged: a single refresh runs after both branches so an expanded viewer
        // card re-snapshots on open and on close alike.
        const body = wireDescToggleBody();
        const clickIdx = body.indexOf('descToggle.addEventListener("click"');
        expect(clickIdx).toBeGreaterThan(-1);
        const handler = body.slice(clickIdx);
        const openIdx = handler.indexOf('openPanel()');
        const closeIdx = handler.indexOf('closePanel()');
        const refreshIdx = handler.indexOf('refreshViewerExpandedHeight()');
        expect(openIdx).toBeGreaterThan(-1);
        expect(closeIdx).toBeGreaterThan(-1);
        expect(refreshIdx).toBeGreaterThan(-1);
        // The single refresh call sits after both branches of the toggle.
        expect(refreshIdx).toBeGreaterThan(openIdx);
        expect(refreshIdx).toBeGreaterThan(closeIdx);
    });

    it('todoMdViewer.js exports refreshViewerExpandedHeight, which drives the resize handler (the applyExpandedHeight seam)', () => {
        expect(viewer).toMatch(
            /export\s+function\s+refreshViewerExpandedHeight\s*\(\s*\)\s*\{[\s\S]{0,200}viewerResizeHandler\s*\(\s*\)/
        );
    });
});


// The live sweep over a row whose description panel is open, which is what mounts,
// updates and clears the notes in it.
describe('the HELD note in the open description panel', () => {
    const PR = 'https://github.com/me/app/pull/76';
    const panel = () => document.getElementById('descSibling');
    const label = () => document.querySelector('.todoStatusLabel');

    function sweep(row) {
        setQueueRows([{ id: 'q1', todo_id: 't1', entry_id: 'e1', failure_reason: 'Built it.', ...row }]);
        refreshDescStatusDots();
    }

    beforeEach(() => {
        const item = { id: 't1', tit: 'Held task', desc: '', status: 'active' };
        document.body.innerHTML = '<div id="mainList"><div id="toDoChild"><span id="descIndicator"></span></div>'
            + '<div id="descSibling"><textarea id="descInput"></textarea></div></div>';
        const row = document.getElementById('toDoChild');
        row.__item = item;
        row.append(buildStatusLabel(item));
        setStuckReasonResolver((queueRow) => queueRow.failure_reason);
    });

    afterEach(() => {
        document.body.innerHTML = '';
        setQueueRows([]);
        setStuckReasonResolver(null);
    });

    it('mounts with the link and the summary, and no Retry', () => {
        sweep({ state: 'no_change', pr_url: PR });
        expect(label().getAttribute('data-status')).toBe('held');
        expect(label().textContent).toBe('⌁ HELD');
        const note = panel().querySelector('.descEditorModalHeld');
        expect(note.querySelector('a').getAttribute('href')).toBe(PR);
        expect(note.lastElementChild.textContent).toBe('Built it.');
        expect(panel().querySelector('.descEditorModalStuck')).toBeNull();
        expect(panel().querySelector('.descDispatchBlock')).toBeNull();

        sweep({ state: 'no_change', pr_url: PR, failure_reason: 'Still open.' });
        expect(panel().querySelector('.descEditorModalHeld')).toBe(note);
        expect(note.lastElementChild.textContent).toBe('Still open.');
    });

    it('gives way to the STUCK block and its Retry once the link is gone', () => {
        sweep({ state: 'no_change', pr_url: PR });
        sweep({ state: 'no_change', pr_url: null });
        expect(label().textContent).toBe('⌁ STUCK');
        expect(panel().querySelector('.descEditorModalHeld')).toBeNull();
        expect(panel().querySelector('.descEditorModalStuck')).not.toBeNull();
        expect(panel().querySelector('.descDispatchBlock').getAttribute('data-dispatch-mode')).toBe('retry');
        sweep({ state: 'dispatched', pr_url: PR });
        expect(panel().querySelector('.descEditorModalHeld, .descEditorModalStuck')).toBeNull();
    });

    it('has a place in the panel\'s grid', () => {
        expect(DESC_PANEL_CHILD_SELECTORS).toContain('#descSibling .descEditorModalHeld');
    });
});
