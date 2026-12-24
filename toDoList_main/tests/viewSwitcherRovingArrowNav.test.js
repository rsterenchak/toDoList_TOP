import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createViewSwitcher } from '../src/viewSwitcher.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the contract for roving-tabindex ArrowLeft/ArrowRight navigation across
// the view-switcher pills (PIPELINE / STREAM / UNDERSTANDING / STRUCTURE). They form an
// ARIA tablist: exactly one is in the Tab order (tabindex 0) while the others are
// tabindex -1, and Left/Right move among them WITHOUT wraparound: Right on
// STRUCTURE and Left on PIPELINE are left for the header-wide nav walk, which
// carries on along the top bar. Between pills the handler stops propagation, so
// that walk never also moves focus. Enter/Space activation is left to native
// <button> behaviour.
describe('view-switcher roving-tabindex arrow-key navigation', () => {
    const main = read('main.js');
    // viewSwitcherArrowNav / focusViewPillAt were extracted into viewSwitcher.js
    // (a behaviour-preserving move); the roving-tab wiring and applyActiveView
    // still live in main.js.
    const viewSwitcher = read('viewSwitcher.js');

    function extractNamedFn(name, source = main) {
        const sig = 'function ' + name + '(';
        const start = source.indexOf(sig);
        if (start === -1) throw new Error('function not found: ' + name);
        const bodyStart = source.indexOf('{', start);
        let depth = 0;
        for (let i = bodyStart; i < source.length; i++) {
            const c = source[i];
            if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) return source.slice(bodyStart, i + 1);
            }
        }
        throw new Error('unterminated body for: ' + name);
    }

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

    it('wires the roving arrow-nav keydown handler on both pills', () => {
        // A tablist is only fully navigable if every tab responds to the arrow
        // keys; wiring only one of the two would strand focus on the other. The
        // AGENT pill was retired, so the switcher is STREAM + STRUCTURE.
        expect(main).toMatch(/viewPillProjects\.addEventListener\(\s*['"]keydown['"]\s*,\s*viewSwitcherArrowNav/);
        expect(main).toMatch(/viewPillStructure\.addEventListener\(\s*['"]keydown['"]\s*,\s*viewSwitcherArrowNav/);
        expect(main).toMatch(/viewPillUnderstanding\.addEventListener\(\s*['"]keydown['"]\s*,\s*viewSwitcherArrowNav/);
        expect(main).toMatch(/viewPillPipeline\.addEventListener\(\s*['"]keydown['"]\s*,\s*viewSwitcherArrowNav/);
        expect(main).not.toMatch(/viewPillAgent\.addEventListener/);
    });

    it('orders the four pills PIPELINE · STREAM · UNDERSTANDING · STRUCTURE in the roving set', () => {
        expect(main).toMatch(/const viewSwitcherPills = \[viewPillPipeline, viewPillProjects, viewPillUnderstanding, viewPillStructure\]/);
        expect(main).toMatch(/viewPillUnderstanding\.textContent = 'UNDERSTANDING'/);
        const order = ['viewSwitcher.appendChild(viewPillPipeline)', 'viewSwitcher.appendChild(viewPillProjects)', 'viewSwitcher.appendChild(viewPillUnderstanding)', 'viewSwitcher.appendChild(viewPillStructure)']
            .map((sig) => main.indexOf(sig));
        expect(order.every((i) => i > -1)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('the arrow-nav handler only acts on unmodified Left/Right and bails on modal/popover', () => {
        const body = extractNamedFn('viewSwitcherArrowNav', viewSwitcher);
        expect(body).toMatch(/['"]ArrowLeft['"]/);
        expect(body).toMatch(/['"]ArrowRight['"]/);
        // Shift/Ctrl/Meta/Alt + Arrow are reserved for native selection and
        // OS-level chords, and an open popover owns the keystrokes.
        expect(body).toMatch(/ctrlKey/);
        expect(body).toMatch(/metaKey/);
        expect(body).toMatch(/altKey/);
        expect(body).toMatch(/shiftKey/);
        expect(body).toMatch(/isAnyModalOrPopoverOpen\(\s*\)/);
    });

    it('the arrow-nav handler bails when focus is not on a switcher pill', () => {
        const body = extractNamedFn('viewSwitcherArrowNav', viewSwitcher);
        // indexOf(e.target) === -1 keeps the handler scoped to the three pills.
        expect(body).toMatch(/indexOf\(\s*e\.target\s*\)/);
        expect(body).toMatch(/===\s*-1/);
    });

    it('between pills, the arrow-nav handler takes priority over the header walk by stopping propagation', () => {
        const body = extractNamedFn('viewSwitcherArrowNav', viewSwitcher);
        // Without stopPropagation the document-level cross-pane ArrowLeft/Right
        // handler would also fire in Projects view and yank focus into the task
        // pane. preventDefault suppresses native caret/scroll side effects.
        expect(body).toMatch(/stopPropagation\(\s*\)/);
        expect(body).toMatch(/preventDefault\(\s*\)/);
    });

    it('moving focus hands the roving tabindex 0 to the target and -1 to the rest', () => {
        const body = extractNamedFn('focusViewPillAt', viewSwitcher);
        // Exactly one pill tabbable at a time is what makes this a roving
        // tablist rather than three independent tab stops.
        expect(body).toMatch(/setAttribute\(\s*['"]tabindex['"]\s*,\s*p === pill \? '0' : '-1'\s*\)/);
        expect(body).toMatch(/\.focus\(\s*\)/);
    });

    it('applyActiveView keeps the active pill as the sole Tab stop', () => {
        const body = extractNamedFn('applyActiveView');
        // The active view's pill must own tabindex 0 while the other drops to
        // -1, so a Tab press into the header lands on the current view's pill —
        // the roving marker the nav walk also uses to enter the group.
        expect(body).toMatch(/pillProjects\.setAttribute\(\s*['"]tabindex['"]\s*,\s*safe === 'projects' \? '0' : '-1'\s*\)/);
        expect(body).toMatch(/pillStructure\.setAttribute\(\s*['"]tabindex['"]\s*,\s*safe === 'structure' \? '0' : '-1'\s*\)/);
        expect(body).toMatch(/pillUnderstanding\.setAttribute\(\s*['"]tabindex['"]\s*,\s*safe === 'understanding' \? '0' : '-1'\s*\)/);
        expect(body).toMatch(/pillPipeline\.setAttribute\(\s*['"]tabindex['"]\s*,\s*safe === 'pipeline' \? '0' : '-1'\s*\)/);
        expect(body).not.toMatch(/pillAgent\.setAttribute/);
    });

    it('the header nav walk enters the switcher at the roving tab stop, not a fixed pill', () => {
        const body = extractBlock("nav.addEventListener('keydown'");
        // Entering the switcher from either neighbour must land on whichever
        // pill currently owns tabindex 0 (the active view), so the switcher
        // reads as one internally-navigable group rather than a single fixed
        // stop pinned to Task View.
        expect(body).toMatch(/#viewSwitcher \.viewPill\[tabindex="0"\]/);
        expect(body).toMatch(/nextBtn === viewPillProjects/);
    });
});

// Behavioural check of the arrow walk across four pills: the middle pills are
// reachable in both directions, and at either end the key is handed on untouched.
describe('view-switcher arrow walk across four pills', () => {
    let pills;
    let handedOn;

    beforeEach(() => {
        document.body.innerHTML = '';
        const bar = document.createElement('div');
        document.body.appendChild(bar);
        pills = ['viewPillPipeline', 'viewPillProjects', 'viewPillUnderstanding', 'viewPillStructure'].map((id, i) => {
            const b = document.createElement('button');
            b.id = id;
            b.setAttribute('tabindex', i === 0 ? '0' : '-1');
            bar.appendChild(b);
            return b;
        });
        const nav = createViewSwitcher({ viewSwitcherPills: pills }).viewSwitcherArrowNav;
        pills.forEach((p) => p.addEventListener('keydown', nav));
        // Stands in for the #navBar handler: whatever arrives here was handed on.
        handedOn = [];
        bar.addEventListener('keydown', (e) => handedOn.push([e.target.id, e.key, e.defaultPrevented]));
    });

    function press(key) {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        return document.activeElement.id;
    }
    const tabStops = () => pills.map((p) => p.getAttribute('tabindex'));

    it('ArrowRight walks PIPELINE → STREAM → UNDERSTANDING → STRUCTURE, then hands the key on', () => {
        pills[0].focus();
        expect(press('ArrowRight')).toBe('viewPillProjects');
        expect(press('ArrowRight')).toBe('viewPillUnderstanding');
        expect(press('ArrowRight')).toBe('viewPillStructure');
        expect(tabStops()).toEqual(['-1', '-1', '-1', '0']);
        expect(handedOn).toEqual([]);

        expect(press('ArrowRight')).toBe('viewPillStructure');
        expect(handedOn).toEqual([['viewPillStructure', 'ArrowRight', false]]);
        expect(tabStops()).toEqual(['-1', '-1', '-1', '0']);
    });

    it('ArrowLeft walks STRUCTURE → UNDERSTANDING → STREAM → PIPELINE, then hands the key on', () => {
        pills[3].focus();
        expect(press('ArrowLeft')).toBe('viewPillUnderstanding');
        expect(press('ArrowLeft')).toBe('viewPillProjects');
        expect(press('ArrowLeft')).toBe('viewPillPipeline');
        expect(tabStops()).toEqual(['0', '-1', '-1', '-1']);
        expect(handedOn).toEqual([]);

        expect(press('ArrowLeft')).toBe('viewPillPipeline');
        expect(handedOn).toEqual([['viewPillPipeline', 'ArrowLeft', false]]);
        expect(tabStops()).toEqual(['0', '-1', '-1', '-1']);
    });
});
