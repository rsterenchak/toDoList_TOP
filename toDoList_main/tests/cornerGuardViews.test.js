import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pins the corner guard rules for the main header, Stream, Structure, Understanding, the
// tour player and the full-screen code sheet. Source inspection only: jsdom does
// no layout, so the boxes themselves are measured by rendering
// `/?cornerGuard=show`.

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const GUARD = 'html.cornerGuard ';

// The bodies of every top-level `@media (max-width: 1023px)` block.
const phoneCss = [...css.matchAll(/^@media \(max-width: 1023px\) \{([\s\S]*?)^\}/gm)]
    .map((m) => m[1])
    .join('\n');

// Everything the guard declares for `selector` in those blocks.
function guardBody(selector) {
    return [...phoneCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, selectors]) => selectors.split(',').map((s) => s.trim()).includes(GUARD + selector))
        .map(([, , body]) => body)
        .join('\n');
}

const W = 'var(--corner-guard-w)';

// Each row that can hold a control beside the box, and its right padding: the
// row's own padding, where it has any, plus the width of the box.
const INSET_ROWS = {
    '#mobileProjHeader': `calc(16px + ${W})`,
    '#taskFilterBar': `calc(4px + ${W})`,
    '.structureHeader': W,
    '.structureToolbar': W,
    '.understandingHeader': W,
    '.understandingReaderTop': W,
    '.tourPlayer--sheet .tourPlayerHead': `calc(16px + ${W})`,
    '.structureCodeSheetPanel .codeViewerHeader': W,
    '.structureCodeSheetPanel .tourAllHead': W,
    '.structureCodeSheetPanel .claudeReaderHead': `calc(12px + ${W})`,
};

describe('corner guard: main header, Stream, Structure and Understanding', () => {
    it.each(Object.entries(INSET_ROWS))('ends %s left of the box', (selector, value) => {
        expect(guardBody(selector)).toContain(`padding-right: ${value};`);
    });

    it('ends the rows of Ideas left of the box, and the card for a new one only while it is lifted', () => {
        const rule = (selector) => phoneCss.match(new RegExp(`\\n  ${selector} \\{([^}]*)\\}`))[1];
        expect(rule('\\.ideasLists')).toContain(`padding: 6px calc(16px + ${W}) 4px 16px;`);
        expect(rule('\\.ideaBox')).toContain(`margin: 8px calc(16px + min(${W}, 3 * var(--idea-lift, 0px))) 0 16px;`);
        expect(css).not.toMatch(/cornerGuard[^{}]*\.idea/);
    });

    it('starts what is under the project header in Pipeline below the box', () => {
        expect(guardBody('#mobileProjHeader')).toContain(
            'min-height: calc(var(--corner-guard-h) + 4px);');
    });

    // In Stream every row beside the status strip ends left of it, so none has to
    // start below it.
    it('takes the extra height off the first line of Stream', () => {
        expect(guardBody('#mainBar[data-view="projects"] > #mobileProjHeader')).toContain('min-height: 0;');
        expect(css).not.toMatch(/cornerGuard[^{}]*#streamSwitch/);
    });

    it('ends the switch left of the box', () => {
        const rule = phoneCss.match(/#mainBar\[data-view="projects"\] > #streamSwitch \{([^}]*)\}/)[1];
        expect(rule).toContain(`margin: 0 calc(16px + ${W}) 6px 8px;`);
    });

    it('ends the Add a task row and the backup reminder left of the box', () => {
        expect(guardBody('#toDoChild[data-blank-placeholder]')).toContain(`margin-right: calc(4px + ${W});`);
        expect(guardBody('#backupNudge')).toContain(`margin-right: calc(8px + ${W});`);
    });

    it('keeps the filter bar and the Add a task row in line with the task rows from 481px', () => {
        const block = css.match(/^@media \(min-width: 481px\) and \(max-width: 1023px\) \{([\s\S]*?)^\}/m)[1];
        const right = `calc(10px + env(safe-area-inset-right, 0px) + ${W});`;
        expect(block).toMatch(/html\.cornerGuard #taskFilterBar \{\s*padding-right: /);
        expect(block).toMatch(/html\.cornerGuard #toDoChild\[data-blank-placeholder\] \{\s*margin-right: /);
        expect(block.split(right)).toHaveLength(3);
    });

    it('starts the Understanding shelf at the bottom of the box', () => {
        expect(guardBody('.understandingHeader')).toContain(
            'min-height: calc(var(--corner-guard-h) - 60px);');
    });

    it('keeps the code sheet close button from wrapping to the next row', () => {
        expect(guardBody('.structureCodeSheetPanel .codeViewerPath')).toContain('flex-basis: 100%;');
        expect(guardBody('.structureCodeSheetPanel .codeViewerMeta')).toContain(
            'flex: 1 0 calc(100% - 72px);');
    });
});
