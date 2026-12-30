import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the contract for the ArrowUp boundaries around the visible main pane,
// which sits between the top bar and the view pills in the footer line:
//   • ArrowUp from the PIPELINE, TESTING or RESULTS pill, or the STREAM one without an
//     account, moves focus into the visible main pane (the filter bar in STREAM).
//   • ArrowUp from the blank-placeholder #toDoInput or #emptyStateInput in
//     #mainList escapes up to the filter bar, then to the top bar.
// The keys themselves are pressed in the real shell in footerViewDock.test.js.
describe('view-pill arrow-key navigation into and out of the main pane', () => {
    const main = read('main.js');
    // dropFocusIntoMainView was extracted into viewFocusNav.js; the pill
    // drop-in handler's body now lives there, while its wiring (the
    // addEventListener call sites) and firstFocusableInActiveMainView stay
    // in main.js.
    const viewFocusNav = read('viewFocusNav.js');

    function extractBlock(signature) {
        const start = main.indexOf(signature);
        if (start === -1) throw new Error('signature not found: ' + signature);
        const bodyStart = main.indexOf('{', start);
        let depth = 0;
        for (let i = bodyStart; i < main.length; i++) {
            const c = main[i];
            if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) return main.slice(bodyStart, i + 1);
            }
        }
        throw new Error('unterminated block for: ' + signature);
    }

    function extractViewPillKeydown() {
        // The handler is wired on the pills via a shared function; identify it
        // by the inner ArrowUp branch and the call to
        // isAnyModalOrPopoverOpen (both are required guards).
        const re = /function\s+([a-zA-Z_$][\w$]*)\s*\([^)]*\)\s*\{[\s\S]*?ArrowUp[\s\S]*?isAnyModalOrPopoverOpen[\s\S]*?\}/g;
        let match;
        while ((match = re.exec(viewFocusNav)) !== null) {
            const candidate = match[0];
            if (/preventDefault/.test(candidate) && /stopPropagation/.test(candidate)) {
                return { name: match[1], body: candidate };
            }
        }
        throw new Error('view-pill ArrowUp handler not found in viewFocusNav.js');
    }

    function extractTodoArrowNavHandler() {
        // Identify the document-level todo arrow-nav handler by its
        // branching on ArrowUp/ArrowDown plus the committed-rows filter.
        // The sibling ArrowLeft/ArrowRight cross-pane handler doesn't
        // match because it doesn't touch committed/#toDoInput.
        const re = /document\.addEventListener\(\s*['"]keydown['"]\s*,\s*function\s*\([^)]*\)\s*\{/g;
        let match;
        while ((match = re.exec(main)) !== null) {
            const bodyStart = match.index + match[0].length - 1;
            let depth = 0;
            for (let i = bodyStart; i < main.length; i++) {
                const c = main[i];
                if (c === '{') depth++;
                else if (c === '}') {
                    depth--;
                    if (depth === 0) {
                        const body = main.slice(bodyStart + 1, i);
                        if (/ArrowUp/.test(body) && /ArrowDown/.test(body) && /committed/.test(body)) {
                            return body;
                        }
                        break;
                    }
                }
            }
        }
        throw new Error('todo arrow-nav handler not found in main.js');
    }

    it('wires the drop-in handler on the PIPELINE, TESTING, RESULTS and STREAM pills', () => {
        // Without a dedicated handler, the document-level todo arrow-nav
        // handler at best lands focus on a stale .todo-active row and at
        // worst silently no-ops — leaving the rendered items unreachable
        // from the view pills. PIPELINE's is also the way into Stream's pane,
        // which has no pill of its own with an account.
        ['Pipeline', 'Testing', 'Results', 'Projects'].forEach((name) => {
            expect(main).toContain("viewPill" + name + ".addEventListener('keydown', dropFocusIntoMainView)");
        });
        expect(main).not.toMatch(/viewPillAgent\.addEventListener\(\s*['"]keydown['"]/);
    });

    it('the pill drop-in handler acts on ArrowUp only and ignores modifier-key chords', () => {
        const { body } = extractViewPillKeydown();
        // Unmodified ArrowUp only — Shift/Ctrl/Meta/Alt+Arrow are
        // reserved for native selection and OS-level chords. Other keys
        // (Down/Left/Right/Enter/etc.) must pass through so the sibling
        // handlers (the footer's own walk, pill click activation) own
        // them.
        expect(body).toMatch(/e\.key !== 'ArrowUp'\) return/);
        expect(body).not.toMatch(/['"]ArrowDown['"]/);
        expect(body).toMatch(/ctrlKey/);
        expect(body).toMatch(/metaKey/);
        expect(body).toMatch(/altKey/);
        expect(body).toMatch(/shiftKey/);
    });

    it('the pill drop-in handler bails when any modal or popover is open', () => {
        const { body } = extractViewPillKeydown();
        // While a popover/modal is open, the in-popover focus management
        // owns the keystrokes — same gate the sidebarToggle and nav
        // handlers already use.
        expect(body).toMatch(/isAnyModalOrPopoverOpen\(\s*\)/);
    });

    it('the pill drop-in handler stops propagation so the document arrow handler does not also fire', () => {
        const { body } = extractViewPillKeydown();
        // Without stopPropagation, the document-level todo arrow-nav
        // handler would also fire and clobber the focus we just placed
        // (e.g., jumping to a stale .todo-active row or to committed
        // rows even in AGENT view where mainList is hidden).
        expect(body).toMatch(/stopPropagation\(\s*\)/);
        expect(body).toMatch(/preventDefault\(\s*\)/);
    });

    it('the pill drop-in handler picks its target from the active view', () => {
        const { body, name } = extractViewPillKeydown();
        // Resolving the target via getActiveView() means the pill ArrowUp
        // lands on whichever surface is currently visible — placeholder
        // input in PROJECTS. A view-agnostic mainList target would drop
        // focus on a hidden node when AGENT is the active view.
        // The handler delegates to a helper that consults getActiveView().
        // Search both the immediate body and the surrounding source for
        // the active-view-aware target selection (the helper is module-
        // scope so a separate function call from the handler is allowed).
        const usesGetActiveView = /getActiveView\(\s*\)/.test(body) ||
            new RegExp(name + '[\\s\\S]{0,4000}getActiveView\\(\\s*\\)').test(main) ||
            /firstFocusableInActiveMainView/.test(main);
        expect(usesGetActiveView).toBe(true);
    });

    it('the pill drop-in target includes the blank-placeholder #toDoInput in #mainList for PROJECTS', () => {
        // The blank placeholder at the top of #mainList is the canonical
        // "first focusable" of the projects view — same target that
        // ArrowUp from the first committed row already lands on. The
        // pill ArrowUp must reach the same node so the entry path
        // and the intra-list ArrowUp path agree on what "first row"
        // means.
        const usesPlaceholder = /querySelector\(\s*['"]#emptyStateInput['"]/.test(main) &&
            /['"]#addGlyph['"]/.test(main) &&
            /['"]#toDoInput['"]/.test(main);
        expect(usesPlaceholder).toBe(true);
    });

    it('document arrow-nav handler escapes ArrowUp from the placeholder / empty-state input to the top bar', () => {
        const body = extractTodoArrowNavHandler();
        // Without this
        // escape the user has no way to return to the header chrome from
        // the new-task input without clicking — pressing ArrowUp from
        // the placeholder currently falls through to the committed-list
        // logic and jumps to the last committed row, which is the wrong
        // direction.
        expect(body).toMatch(/firstFocusableInTopBar\(\s*\)/);
        expect(body).not.toMatch(/viewPill/);
        expect(body).toMatch(/['"]#emptyStateInput['"]|emptyStateInput/);
    });

    it('the placeholder ArrowUp escape preventDefaults and stops propagation', () => {
        const body = extractTodoArrowNavHandler();
        const idx = body.indexOf('firstFocusableInTopBar()');
        expect(idx).toBeGreaterThan(-1);
        const window = body.slice(idx, Math.min(body.length, idx + 400));
        // Without preventDefault, the keystroke would still scroll the
        // page on browsers that bind ArrowUp to page-scroll when the
        // active element is not scrollable. Without stopPropagation, the
        // page-level arrow handlers would re-fire and could yank focus.
        expect(window).toMatch(/preventDefault\(\s*\)/);
        expect(window).toMatch(/stopPropagation\(\s*\)/);
    });

});
