import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Cover for Stream's clock band: the button for the project drawer in the real app, and
// that the band's rules in style.css reach nothing without `html.clockBand`. When the
// class is on is in cornerGuard.test.js. jsdom does no layout, so the band itself is
// checked by rendering `/?cornerGuard=clock`.

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const STREAM = 'html.clockBand #mainBar[data-view="projects"]';
const BAND_QUERY = '(min-width: 600px) and (max-width: 1023px) {';
const [bandCss] = css.split('\n@media ')
    .filter((part) => part.startsWith(BAND_QUERY) && part.includes('html.clockBand'))
    .map((part) => part.slice(BAND_QUERY.length, part.indexOf('\n}')));

const rulesOf = (source) => [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
    selectors: selectors.split(/,(?![^(]*\))/).map((s) => s.trim()),
    body,
}));

// Everything the band's block declares for exactly this selector.
function body(selector) {
    return rulesOf(bandCss).filter((r) => r.selectors.includes(selector)).map((r) => r.body).join('\n');
}

describe('the button for the project drawer', () => {
    const realInnerWidth = window.innerWidth;
    let button;

    beforeAll(async () => {
        ['log', 'warn', 'error'].forEach((m) => vi.spyOn(console, m).mockImplementation(() => {}));
        window.innerWidth = 669;
        const main = await import('../src/main.js');
        document.body.replaceChildren(main.component());
        button = document.getElementById('streamProjectsBtn');
    });

    afterAll(() => {
        window.innerWidth = realInnerWidth;
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    it('is a real button with a name', () => {
        expect(button.tagName).toBe('BUTTON');
        expect(button.type).toBe('button');
        expect(button.getAttribute('aria-label')).toBe('Switch project');
        expect(button.querySelector('svg').getAttribute('aria-hidden')).toBe('true');
    });

    it('is there only while there is a project', async () => {
        const { listLogic } = await import('../src/listLogic.js');
        const { restoreFromStorage } = await import('../src/main.js');
        const settle = () => new Promise((r) => setTimeout(r, 0));
        await vi.waitFor(() => expect(button.hidden).toBe(true));
        listLogic.addProject('Work');
        restoreFromStorage();
        await settle();
        expect(button.hidden).toBe(false);
    });

    it('opens the project drawer, and the name still does', () => {
        const drawer = document.getElementById('sideBar');
        [button, document.getElementById('mobileProjName')].forEach((control) => {
            drawer.classList.remove('sidebar-open');
            control.click();
            expect(drawer.classList.contains('sidebar-open')).toBe(true);
        });
    });
});

describe('the clock band in style.css', () => {
    it('touches nothing without html.clockBand', () => {
        const selectors = rulesOf(bandCss).flatMap((r) => r.selectors);
        expect(selectors.length).toBeGreaterThan(10);
        expect(selectors.filter((s) => !s.startsWith('html.clockBand '))).toEqual([]);
        expect(css.replace(bandCss, '')).not.toMatch(/clockBand [^{]*#/);
    });

    it('hides the button for the project drawer everywhere else, and with no project', () => {
        const hidden = rulesOf(css).find((r) => r.selectors.includes('#streamProjectsBtn'));
        expect(hidden.body.trim()).toBe('display: none;');
        const shown = rulesOf(css).filter((r) => r.selectors.some((s) => s.includes('#streamProjectsBtn'))
            && /display:\s*inline-flex/.test(r.body));
        expect(shown.map((r) => r.selectors)).toEqual([[
            `${STREAM} > #streamProjectsBtn:not([hidden])`,
        ]]);
        expect(shown[0].body).toContain('min-width: 44px;');
        expect(shown[0].body).toContain('height: 44px;');
    });

    it('puts the name in the band and left of the status items', () => {
        const rule = body(`${STREAM} > #mobileProjHeader`);
        expect(rule).toMatch(/grid-row: 1;\s*grid-column: 1 \/ -1;/);
        expect(rule).toContain('height: var(--clock-band-h);');
        expect(rule).toContain('padding: 26px 216px calc(var(--clock-band-h) - 70px) 16px;');
        expect(body(`${STREAM} .mobileProjDropdownChev`)).toContain('display: none;');
    });

    it('puts the search, the button and the filter bar on one line under it', () => {
        // The search takes the room the other two leave, and at least 150px.
        expect(body(STREAM)).toContain('grid-template-columns: minmax(150px, 1fr) auto minmax(0, auto);');
        expect(body(`${STREAM} > *`)).toContain('grid-column: 1 / -1;');
        expect(body(`${STREAM} > #streamSearch`)).toMatch(/grid-row: 2;\s*grid-column: 1;/);
        expect(body(`${STREAM} > #streamProjectsBtn:not([hidden])`)).toMatch(/grid-row: 2;\s*grid-column: 2;/);
        expect(body(`${STREAM} > #taskFilterBar`)).toContain('grid-column: 3;');
    });

    it('shows the search field itself, not its button, with the results below that line', () => {
        expect(body('html.clockBand #streamSearchBtn')).toContain('display: none;');
        expect(body('html.clockBand #streamSearchField')).toContain('display: flex;');
        expect(body('html.clockBand #mainBar[data-search-results] > #streamSearchResults')).toContain('grid-row: 3 / -1;');
    });

    it('keeps the filter bar under the band on the page for the first project', () => {
        const rule = body(`${STREAM} > #streamProjectsBtn[hidden] ~ #taskFilterBar`);
        expect(rule).toContain('margin-top: var(--clock-band-h);');
        expect(rule).toContain('grid-column: 1 / -1;');
    });

    it('shortens Accept all and drops the dots of the filter pill', () => {
        ['.taskFilterDots', '.taskAcceptAllWord', '.taskAcceptAllSep'].forEach((part) => {
            expect(body(`html.clockBand ${part}`)).toContain('display: none;');
        });
        expect(body('html.clockBand .taskAcceptAllBtn::before')).toContain("content: '✓\\00a0';");
    });
});
