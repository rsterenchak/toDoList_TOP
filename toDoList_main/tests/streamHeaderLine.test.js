import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pins Stream's first line on the phone: the project's name and counts, with the button for
// the search at the end, and the field over them while it is open. Source inspection only: jsdom does no layout, so the line itself is
// measured by rendering the app.

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const STREAM = '#mainBar[data-view="projects"]';
const TOP = 'calc(max(env(safe-area-inset-top, 0px), 12px) + 28px)';

// The inside of every top-level block with this media query.
function mediaCss(query) {
    return css.split('\n@media ')
        .filter((part) => part.startsWith(query + ' {'))
        .map((part) => part.slice(0, part.indexOf('\n}')))
        .join('\n');
}
const phoneCss = mediaCss('(max-width: 1023px)');
const outsidePhoneCss = css.split('\n@media ')
    .map((part) => (part.startsWith('(max-width: 1023px) {') ? part.slice(part.indexOf('\n}')) : part))
    .join('\n');

// Everything `source` declares for exactly this selector.
function body(source, selector) {
    return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, selectors]) => selectors.split(/,(?![^(]*\))/).map((s) => s.trim()).includes(selector))
        .map(([, , declarations]) => declarations)
        .join('\n');
}

describe('Stream on the phone: a line for the project', () => {
    it('ends the name 8px before the button for the search', () => {
        expect(body(phoneCss, STREAM)).toBe('');
        const header = body(phoneCss, `${STREAM} > #mobileProjHeader`);
        expect(header).toContain('padding-right: calc(68px + var(--corner-guard-w));');
        // In the cell of the search, which lies over its end. Left to place itself it
        // would go under the list.
        expect(header).toMatch(/grid-row: 1;\s*grid-column: 1;/);
        expect(body(css, '#streamSearch')).toMatch(/grid-row: 1;\s*grid-column: 1;/);
        expect(css).not.toMatch(/streamSwitch|ideasTitle|ideasView|data-stream/);
    });

    it('has a 44px button for the search at its end', () => {
        expect(body(phoneCss, '#streamSearch')).toMatch(/align-self: end;\s*justify-self: end;/);
        expect(body(phoneCss, '#streamSearch')).toContain('margin: 0 calc(16px + var(--corner-guard-w)) 6px 16px;');
        expect(body(phoneCss, '#streamSearchBtn')).toMatch(/width: 44px;\s*height: 44px;/);
        expect(body(phoneCss, '#streamSearchField')).toContain('display: none;');
        expect(body(outsidePhoneCss, '#streamSearchBtn')).toContain('display: none;');
    });

    it('puts the open field over the whole line, with text iOS does not zoom in on', () => {
        expect(body(phoneCss, '#mainBar[data-search-open] > #streamSearch')).toContain('justify-self: stretch;');
        expect(body(phoneCss, '#mainBar[data-search-open] #streamSearchBtn')).toContain('display: none;');
        expect(body(phoneCss, '#mainBar[data-search-open] #streamSearchField')).toContain('display: flex;');
        expect(body(phoneCss, '#streamSearchInput')).toContain('font-size: 16px;');
    });

    it('makes the line 44px tall under the status bar', () => {
        expect(body(phoneCss, `${STREAM} #mobileProjMain`)).toContain('min-height: 44px;');
        expect(body(phoneCss, '#mobileProjHeader')).toContain(`padding: ${TOP} 16px 6px 16px;`);
    });

    it('hides "Project N of M" in Stream only', () => {
        expect(body(phoneCss, `${STREAM} #mobileProjLabel`)).toContain('display: none;');
        expect(body(phoneCss, '#mobileProjLabel')).not.toContain('display: none;');
        expect(body(outsidePhoneCss, `${STREAM} #mobileProjLabel`)).toBe('');
    });

    it('pads the filter bar like the task rows from 481px', () => {
        const bar = body(mediaCss('(min-width: 481px) and (max-width: 1023px)'), '#taskFilterBar');
        expect(bar).toContain('padding-left: calc(10px + env(safe-area-inset-left, 0px));');
        expect(bar).toContain('padding-right: calc(10px + env(safe-area-inset-right, 0px));');
        expect(body(phoneCss, '#toDoChild')).toContain(
            'margin: 3px calc(10px + env(safe-area-inset-right, 0px)) 3px calc(10px + env(safe-area-inset-left, 0px));');
    });
});
