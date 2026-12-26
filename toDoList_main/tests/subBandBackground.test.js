import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the contract that the desktop view-tab sub-band (#desktopViewSubBand)
// has been RETIRED: the view tabs now ride inside the footer line (#footBar)
// rather than in a dedicated sub-band beneath the header. This
// suite previously pinned the sub-band's --bg-base paint and its box-shadow
// row-fill; it is rewritten to pin the removal — no #desktopViewSubBand rule
// survives anywhere, and the view tabs keep the base bordered-pill treatment
// (the flat underlined-text override was retired). Verified via source inspection because jsdom does no layout
// and main.js is too large to instantiate (per CLAUDE.md guidance).
describe('desktop view sub-band retired (view tabs moved into the footer line)', () => {
    const css = read('style.css');

    // The desktop header consolidation media region (>= 1024px) that used to
    // hold the sub-band rule now holds the header-scoped view-tab styling.
    function consolidationBlock() {
        const start = css.indexOf('DESKTOP HEADER CONSOLIDATION');
        expect(start).toBeGreaterThan(-1);
        const end = css.indexOf('D2 — DESKTOP TWO-PANE CHAT', start);
        expect(end).toBeGreaterThan(start);
        return css.slice(start, end);
    }

    it('(a) no #desktopViewSubBand rule remains anywhere in the stylesheet', () => {
        // The whole element is gone — not merely hidden. A future refactor that
        // re-introduces the band (and its chat-pane overhang collision) is
        // caught here.
        expect(css).not.toMatch(/#desktopViewSubBand\s*\{/);
    });

    it('(b) no rule still styles the view tabs as part of #navBar, and they take no auto margin', () => {
        expect(css).not.toMatch(/#navBar\s+(#viewSwitcher|\.viewPill)/);
        expect(css.match(/\n#viewSwitcher\s*\{([^}]*)\}/)[1]).not.toMatch(/margin/);
    });

    it('(c) the view tabs keep the base bordered-pill treatment, with no #navBar override', () => {
        // The flat underlined-text override (#navBar .viewPill / .active /
        // .active::after) is retired; the tabs fall through to the base
        // .viewPill bordered-pill rules so they read as pills beside the
        // bordered project block.
        const block = consolidationBlock();
        expect(block).not.toMatch(/#navBar\s+\.viewPill\s*\{/);
        expect(block).not.toMatch(/\.viewPill\.active::after/);
        // The base active-pill treatment carries the accent — a solid fill and
        // border of it, with the text in the base colour.
        const active = css.match(/\n\.viewPill\.active\s*\{([^}]*)\}/);
        expect(active).not.toBeNull();
        expect(active[1]).toMatch(/\n\s*color:\s*var\(--bg-base\)/);
        expect(active[1]).toMatch(/border-color:\s*var\(--accent\)/);
    });

    it('(d) main.js seats #viewSwitcher in #footBar, never in the header or a sub-band', () => {
        const js = read('main.js');
        expect(js).toMatch(/foot\.insertBefore\(viewSwitcher,\s*footCounts\)/);
        expect(js).not.toMatch(/nav\.(insertBefore|appendChild)\(viewSwitcher/);
        // The retired sub-band element is not constructed or appended.
        expect(js).not.toMatch(/desktopViewSubBand/);
    });
});

// Pins the contract that the desktop filter+sort band (#taskFilterBar, which
// also hosts the absolutely-positioned Sort dropdown overlay) carries NO
// distinct background at desktop: it clears to `transparent` so it falls
// through to its parent #mainBar's --bg-base page bg, matching the view-tab
// sub-band directly above it rather than painting the greyer --bg-elevated
// chrome colour.
//
// A previous entry set this band to --bg-elevated on the theory that the band
// should match the sub-band's "effective" colour; that shipped the inverse of
// what was wanted and made the seam more pronounced. The band must be
// transparent (or, equivalently, match #mainBar's --bg-base) — never
// --bg-elevated. Verified by source inspection because jsdom does no stylesheet
// resolution and main.js is too large to instantiate per CLAUDE.md guidance.
describe('desktop filter+sort band background falls through to the page bg', () => {
    const css = read('style.css');

    function consolidationBlock() {
        const start = css.indexOf('DESKTOP HEADER CONSOLIDATION');
        expect(start).toBeGreaterThan(-1);
        const end = css.indexOf('D2 — DESKTOP TWO-PANE CHAT', start);
        expect(end).toBeGreaterThan(start);
        return css.slice(start, end);
    }

    function filterBarDesktopRule() {
        const block = consolidationBlock();
        // The bare `#taskFilterBar { ... }` rule inside the desktop consolidation
        // block — not the compound `#mainBar[data-view=...] #taskFilterBar` rules
        // (those live outside this block).
        const re = /(^|[\s}])#taskFilterBar\s*\{([^}]*)\}/m;
        const m = block.match(re);
        expect(m).not.toBeNull();
        return m[2];
    }

    it('(a) the filter+sort band clears to transparent at desktop, not the greyer --bg-elevated chrome', () => {
        const rule = filterBarDesktopRule();
        // It must clear to transparent so it inherits #mainBar's --bg-base.
        expect(rule).toMatch(/background:\s*transparent/);
        // It must NOT paint the --bg-elevated chrome colour — that was the
        // inverse the previous entry shipped, which made the seam worse.
        expect(rule).not.toMatch(/background:\s*var\(--bg-elevated\)/);
    });

    it('(b) the top project-switcher row (#navBar) keeps its greyer --bg-elevated chrome (unchanged)', () => {
        // Pin the top row so a future "match everything to the page bg" refactor
        // can't silently strip the chrome this entry intentionally preserves.
        // #navBar's background is declared once, in the base (non-media) rules.
        const m = css.match(/#navBar\s*\{([^}]*)\}/);
        expect(m).not.toBeNull();
        expect(m[1]).toMatch(/background:\s*var\(--bg-elevated\)/);
    });
});
