import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createDesktopHeaderPlacement } from '../src/desktopHeaderPlacement.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the D1c contract: at desktop widths (>=1024px) the project header
// (#mobileProjHeader) is revealed as a compact project pill — the active
// project name + a ▾ dropdown indicator — that sits at the top-left of the
// main pane and opens the unified slide-in drawer (D1b). The hamburger
// (#sidebarToggle) is hidden at desktop because the pill is now the single
// drawer trigger; the ‹ › carousel chevrons stay mobile-only. Mobile UX is
// unchanged. Verified via source inspection because main.js is too large to
// instantiate in jsdom (per CLAUDE.md guidance).
describe('D1c — desktop project pill', () => {
    const css = read('style.css');
    const main = read('main.js');

    // Slice the dedicated D1c desktop block so assertions can't accidentally
    // read the mobile compressed-header rules (which share selector names).
    function desktopPillBlock() {
        const start = css.indexOf('D1c — DESKTOP PROJECT PILL');
        expect(start).toBeGreaterThan(-1);
        const end = css.indexOf('PHONE ≤ 420px', start);
        expect(end).toBeGreaterThan(start);
        return css.slice(start, end);
    }

    function rule(block, selector) {
        const re = new RegExp(
            selector.replace(/[#.[\]"=:]/g, m => '\\' + m) + '\\s*\\{([^}]*)\\}'
        );
        const m = block.match(re);
        expect(m).not.toBeNull();
        return m[1];
    }

    // The desktop block carries two #mobileProjHeader rules — a one-line grid
    // placement (grid-row: 1) and the full styling rule. Grab the styling one
    // (the rule body that declares display:inline-flex) explicitly.
    function pillStyleRule() {
        const block = desktopPillBlock();
        const m = block.match(/#mobileProjHeader\s*\{([^}]*display:\s*inline-flex[^}]*)\}/);
        expect(m).not.toBeNull();
        return m[1];
    }

    it('(a) #mobileProjHeader is NOT display:none at desktop — it is revealed as the pill', () => {
        // The old desktop-hide rule is gone entirely...
        expect(css).not.toMatch(
            /@media \(min-width:\s*1024px\)\s*\{[\s\S]*?#mobileProjHeader\s*\{\s*display:\s*none\s*;?\s*\}/
        );
        // ...and the pill renders as an inline-flex, content-sized box capped
        // at a reasonable max-width with ellipsis-friendly chrome.
        const header = pillStyleRule();
        expect(header).toMatch(/display:\s*inline-flex/);
        expect(header).toMatch(/max-width:\s*280px/);
        expect(header).toMatch(/justify-self:\s*start/);
        expect(header).toMatch(/cursor:\s*pointer/);
    });

    it('(b) the hamburger (#sidebarToggle) is display:none at desktop', () => {
        expect(rule(desktopPillBlock(), '#sidebarToggle')).toMatch(/display:\s*none/);
    });

    it('(c) the ‹ › carousel chevrons are hidden at desktop, but the eyebrow is now shown', () => {
        const block = desktopPillBlock();
        // #mobileProjPrev / #mobileProjNext both carry the .mobileProjChev
        // class, still set to display:none in the pill block. The open/done
        // counts (#mobileProjStats) are NOT hidden here — the desktop header
        // consolidation lifts them out of the pill into the top header.
        expect(block).toMatch(/\.mobileProjChev\s*\{\s*display:\s*none/);
        // The PROJECT n OF m label is NO LONGER hidden on desktop — it is now
        // the top line (eyebrow) of the two-line desktop project block, so the
        // old combined `#mobileProjLabel, .mobileProjChev { display:none }` rule
        // is gone and the label carries real eyebrow styling instead.
        expect(block).not.toMatch(
            /#mobileProjLabel,\s*\.mobileProjChev\s*\{\s*display:\s*none/
        );
        const eyebrow = rule(block, '#mobileProjLabel');
        expect(eyebrow).not.toMatch(/display:\s*none/);
        expect(eyebrow).toMatch(/text-transform:\s*uppercase/);
        // The dropdown indicator (▾) stays visible — it advertises the drawer.
        expect(rule(block, '.mobileProjDropdownChev')).not.toMatch(/display:\s*none/);
    });

    it('(c2) the dropdown chevron reads as a legible glyph, not a near-invisible dot', () => {
        // The muted-gray 12px chevron read as a faint dot; it is now a 14px
        // accent-purple (70%) chevron so the dropdown affordance is legible.
        const chev = rule(desktopPillBlock(), '.mobileProjDropdownChev');
        expect(chev).toMatch(/font-size:\s*14px/);
        expect(chev.replace(/\s+/g, '')).toMatch(/color:color-mix\(insrgb,var\(--accent-soft\)70%,transparent\)/);
        expect(chev).not.toMatch(/color:\s*var\(--text-muted\)/);
    });

    it('(d) the pill tap activates the project picker (drawer at mobile, dropdown at desktop)', () => {
        // activateProjectPicker is wired on the name and the ▾ chevron and
        // branches on viewport: <1024px opens the unified drawer (sidebar-open
        // via openMobileDrawer), ≥1024px opens the anchored dropdown picker.
        expect(main).toMatch(/mobileProjName\.addEventListener\(\s*['"]click['"]\s*,\s*activateProjectPicker\s*\)/);
        expect(main).toMatch(/mobileProjChevron\.addEventListener\(\s*['"]click['"]\s*,\s*activateProjectPicker\s*\)/);
        const fnIdx = main.indexOf('function openMobileDrawer(');
        expect(fnIdx).toBeGreaterThan(-1);
        const fnBody = main.slice(fnIdx, main.indexOf('}', main.indexOf('{', fnIdx)) + 1);
        expect(fnBody).toMatch(/classList\.add\(\s*['"]sidebar-open['"]\s*\)/);
    });

    it('(e) the pill text reflects the active project name at all breakpoints', () => {
        // updateMobileProjHeader writes the active project name into the pill,
        // and clears it / marks the header empty when there is no active
        // project — the single source of truth for the pill label.
        expect(main).toMatch(/mobileProjName\.textContent\s*=\s*activeName/);
        expect(main).toMatch(/mobileProjHeader\.setAttribute\(\s*['"]data-empty['"]\s*,\s*['"]true['"]\s*\)/);
    });

    it('hides the empty-state pill at desktop (no bare pill without an active project)', () => {
        const block = desktopPillBlock();
        expect(block).toMatch(/#mobileProjHeader\[data-empty="true"\]\s*\{\s*display:\s*none/);
    });

    it('leaves the pill content-sized (no grid row in #mainBar) now that it rides in the top header', () => {
        // The desktop header consolidation lifts the pill out of #mainBar into
        // #navBar via placeDesktopHeader(), so the D1c block no longer reserves
        // a #mainBar grid row for it — #mainBar keeps its base two-track layout
        // (status-filter row, then the list). The styling rule stays (the pill
        // is still a content-sized inline-flex box), just without grid placement.
        const block = desktopPillBlock();
        expect(block).not.toMatch(/#mainBar\s*\{\s*grid-template-rows:\s*auto auto 1fr/);
        expect(block).not.toMatch(/#mobileProjHeader\s*\{\s*grid-row:\s*1\s*;?\s*\}/);
        expect(pillStyleRule()).toMatch(/display:\s*inline-flex/);
    });
});

// The desktop header consolidation: at >=1024px the workspace pill + open/done
// counts move up into the top header (#navBar), and
// SORT BY DUE / EXPAND ALL drop onto the status-filter row. Verified via source
// + CSS inspection because main.js is too large to instantiate in jsdom (per
// CLAUDE.md guidance).
describe('desktop header consolidation', () => {
    const css  = read('style.css');
    const main = read('main.js');
    // placeDesktopHeader was extracted into its own module; the function-body
    // assertions read it there, while the resize wiring stays in main.js.
    const dhp  = read('desktopHeaderPlacement.js');

    // Slice the dedicated consolidation block so assertions read its rules and
    // not similarly-named rules elsewhere.
    function consolidationBlock() {
        const start = css.indexOf('DESKTOP HEADER CONSOLIDATION');
        expect(start).toBeGreaterThan(-1);
        const end = css.indexOf('D2 — DESKTOP TWO-PANE CHAT', start);
        expect(end).toBeGreaterThan(start);
        return css.slice(start, end);
    }

    it('(a) the header no longer styles the view tabs — they live in the footer line', () => {
        expect(css).not.toMatch(/#desktopViewSubBand\s*\{/);
        expect(css).not.toMatch(/#navBar\s+(#viewSwitcher|\.viewPill)/);
        // Still hidden at mobile widths (bottom tab bar is the sole navigator).
        expect(css).toMatch(/@media \(max-width:\s*1023px\)[\s\S]*?#viewSwitcher\s*\{\s*display:\s*none/);
    });

    it('(b) the workspace pill is moved into the top header (#navBar) at desktop', () => {
        // placeDesktopHeader() re-parents #mobileProjHeader into #navBar at
        // desktop widths (and back into #mainBar at mobile), inserting it just
        // before #pomodoroToggle so the header reads pill → timer → Menu.
        // The pill is MOVED, not duplicated, so its drawer/swipe wiring survives.
        const fnIdx = dhp.indexOf('function placeDesktopHeader(');
        expect(fnIdx).toBeGreaterThan(-1);
        const fn = dhp.slice(fnIdx, dhp.indexOf('return {', fnIdx));
        expect(fn).toMatch(/window\.innerWidth\s*>=\s*1024/);
        expect(fn).toMatch(/nav\.insertBefore\(\s*mobileProjHeader\s*,\s*pomodoroToggle\s*\)/);
        // Mobile branch returns it to the task pane (#mainBar / main2).
        expect(fn).toMatch(/main2\.insertBefore\(\s*mobileProjHeader\s*,\s*taskFilterBar\s*\)/);
        // Re-placed on every viewport-crossing resize.
        expect(main).toMatch(/addEventListener\(\s*['"]resize['"]\s*,\s*placeDesktopHeader\s*\)/);
    });

    it('(c) the active view tab is a filled bordered pill at desktop (no #navBar override, no underline)', () => {
        // The flat underlined-text override was retired; the tabs fall through
        // to the base .viewPill bordered-pill treatment beside the bordered
        // project block. No #navBar-scoped pill override or ::after underline
        // remains in the desktop header region.
        const block = consolidationBlock();
        expect(block).not.toMatch(/#navBar\s+\.viewPill\s*\{/);
        expect(block).not.toMatch(/\.viewPill\.active::after/);
        // The base active-pill treatment carries the accent — filled tint,
        // accent text, and a solid purple border.
        const active = css.match(/\n\.viewPill\.active\s*\{([^}]*)\}/);
        expect(active).not.toBeNull();
        expect(active[1]).toMatch(/color:\s*var\(--accent-soft\)/);
        expect(active[1]).toMatch(/background:\s*color-mix\(in srgb, var\(--accent-strong\)/);
        expect(active[1]).toMatch(/border-color:\s*var\(--accent-strong\)/);
    });

    it('(d) the desktop counts collapse into the in-pill count badge', () => {
        // Variant C replaces the separate desktop counts row with the icon-first
        // pill's inline "open/total" badge (.mobileProjCountBadge). The relocated
        // #mobileProjStats therefore no longer paints in #navBar (display:none),
        // though placeDesktopHeader() still relocates it (leaving the pill's
        // drawer/swipe wiring untouched) — at mobile it returns into the header's
        // left column (#mobileProjMain) as the bottom counts line.
        const block = consolidationBlock();
        expect(block).toMatch(/#navBar\s+#mobileProjStats\s*\{[^}]*display:\s*none/);
        const fnIdx = dhp.indexOf('function placeDesktopHeader(');
        const fn = dhp.slice(fnIdx, dhp.indexOf('return {', fnIdx));
        expect(fn).toMatch(/nav\.insertBefore\(\s*mobileProjStats\s*,\s*pomodoroToggle\s*\)/);
        expect(fn).toMatch(/mobileProjMain\.appendChild\(\s*mobileProjStats\s*\)/);
    });

    it('(e) the SORT BY DUE / EXPAND ALL overlay drops onto the filter row, body data-view mirror stays wired', () => {
        const block = consolidationBlock();
        // The phase pills now own the filter bar's first row, so the overlay
        // drops onto the SECOND row (top: 40px) to align with the blocked chip
        // rather than overlapping the pills at the bar's top edge.
        expect(block).toMatch(/#bulkDescActions\s*\{[^}]*top:\s*40px/);
        expect(block).not.toMatch(/#bulkDescActions\s*\{[^}]*top:\s*0\b/);
        // applyActiveView still mirrors the routing attribute onto <body> so
        // any body-scoped data-view hooks stay in lockstep with #mainBar.
        expect(main).toMatch(/document\.body\.setAttribute\(\s*['"]data-view['"]/);
    });

    it('(f) clicking a view tab still updates the active state', () => {
        // The restyle is CSS-only; the click handlers and the active-class
        // toggle in applyActiveView are untouched, so a tab tap still flips
        // which tab is active (and thus which one paints the underline). The
        // AGENT pill was retired, so the bar is STREAM (projects) + STRUCTURE.
        expect(main).toMatch(/viewPillStructure\.addEventListener\(\s*['"]click['"][\s\S]{0,600}applyActiveView\(\s*['"]structure['"]/);
        const fnIdx = main.indexOf('function applyActiveView(');
        expect(fnIdx).toBeGreaterThan(-1);
        const fn = main.slice(fnIdx, fnIdx + 1600);
        expect(fn).toMatch(/pillProjects\.classList\.toggle\(\s*['"]active['"]/);
        expect(fn).toMatch(/pillStructure\.classList\.toggle\(\s*['"]active['"]/);
    });

    it('(regression) the mobile bottom tab bar keeps its own pill styling, untouched by the desktop restyle', () => {
        // The underlined-text restyle is scoped to #navBar .viewPill only; the
        // mobile #mobileTabBar / .mobileTab buttons are a separate element set
        // and must not be affected. Guard that .mobileTab still carries its own
        // styling and is not pulled into the consolidation scope.
        expect(css).toMatch(/\.mobileTab\s*\{/);
        const block = consolidationBlock();
        expect(block).not.toMatch(/mobileTab/);
    });
});

describe('placeDesktopHeader across the 1024px breakpoint', () => {
    const realInnerWidth = window.innerWidth;
    afterEach(() => { window.innerWidth = realInnerWidth; });

    it('seats the pill and counts just before the timer button, and hands them back below 1024px', () => {
        const el = (id, ...children) => {
            const node = document.createElement('div');
            node.id = id;
            node.append(...children);
            return node;
        };
        const mobileProjStats = el('mobileProjStats');
        const mobileProjMain = el('mobileProjMain', mobileProjStats);
        const mobileProjHeader = el('mobileProjHeader', mobileProjMain);
        const taskFilterBar = el('taskFilterBar');
        const main2 = el('mainBar', mobileProjHeader, taskFilterBar);
        const pomodoroToggle = el('pomodoroToggle');
        const nav = el('navBar', el('sidebarToggle'), pomodoroToggle, el('settingsToggle'));
        const { placeDesktopHeader } = createDesktopHeaderPlacement({
            nav, main2, pomodoroToggle, mobileProjHeader, mobileProjStats, mobileProjMain, taskFilterBar,
        });
        const ids = (node) => [...node.children].map((n) => n.id);

        for (let pass = 0; pass < 2; pass++) {
            window.innerWidth = 1024;
            placeDesktopHeader();
            placeDesktopHeader();
            expect(ids(nav)).toEqual(['sidebarToggle', 'mobileProjHeader', 'mobileProjStats', 'pomodoroToggle', 'settingsToggle']);
            expect(ids(main2)).toEqual(['taskFilterBar']);

            window.innerWidth = 1023;
            placeDesktopHeader();
            expect(ids(nav)).toEqual(['sidebarToggle', 'pomodoroToggle', 'settingsToggle']);
            expect(ids(main2)).toEqual(['mobileProjHeader', 'taskFilterBar']);
            expect(ids(mobileProjMain)).toEqual(['mobileProjStats']);
        }
    });
});
