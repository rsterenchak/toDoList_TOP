import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the contract for the Menu button at the right edge of the top nav and
// the dropdown it opens, which houses the Tools section (its behaviour is
// covered in settingsMenuTools.test.js), then Theme, Toggle
// floating ghost, a divider, the HELP section (Replay welcome tour, Help),
// another divider, and the ACCOUNT section (Sign out). The trigger itself
// stays static; the floating-ghost companion (toggled from inside the
// menu) is the one that drifts. A subtle hover-pulse animation cycles on
// the trigger while idle for discoverability.
describe('ghost menu — top-nav trigger + dropdown', () => {
    const main = read('main.js');
    // The desktop settings-menu builders + handlers were extracted from
    // component() into settingsMenu.js (closure-to-factory carve-out). The
    // Menu trigger (settingsToggle) and its nav wiring stay in main.js, so
    // assertions split by surface: toggle/nav read main, menu content reads
    // settingsMenu.
    const settings = read('settingsMenu.js');
    const modals = read('modals.js');
    const css = read('style.css');

    function extractTopLevelRule(selector) {
        let depth = 0;
        for (let i = 0; i < css.length; i++) {
            const c = css[i];
            if (c === '{') { depth++; continue; }
            if (c === '}') { depth--; continue; }
            if (depth !== 0) continue;
            if (css.startsWith(selector, i) && /[\s{]/.test(css[i + selector.length] || '')) {
                const blockStart = css.indexOf('{', i);
                const blockEnd = css.indexOf('}', blockStart);
                return css.slice(blockStart + 1, blockEnd);
            }
        }
        throw new Error(`Top-level rule for "${selector}" not found`);
    }

    it('appends a settingsToggle button to the nav with menu aria metadata', () => {
        expect(main).toMatch(/settingsToggle\.id\s*=\s*['"]settingsToggle['"]/);
        expect(main).toMatch(/settingsToggle\.setAttribute\(\s*['"]aria-haspopup['"]\s*,\s*['"]menu['"]/);
        expect(main).toMatch(/settingsToggle\.setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]false['"]/);
        expect(main).toMatch(/nav\.appendChild\(\s*settingsToggle\s*\)/);
    });

    it('renders a three-line glyph and the word Menu inside the trigger', () => {
        // Scope the assertions to the captured `settingsToggle.innerHTML` value
        // (up to its terminating `;`) so markup elsewhere in main.js can't be
        // picked up by an unanchored match.
        const assignment = main.match(/settingsToggle\.innerHTML\s*=\s*([\s\S]*?);/);
        expect(assignment).not.toBeNull();
        const triggerMarkup = assignment[1];
        expect(triggerMarkup.match(/<line /g)).toHaveLength(3);
        expect(triggerMarkup).toMatch(/stroke="currentColor"/);
        expect(triggerMarkup).toMatch(/<span class="settingsToggleLabel">Menu<\/span>/);
        expect(triggerMarkup).not.toMatch(/ghostIcon|gearIcon|<circle/);
        expect(main).toMatch(/settingsToggle\.setAttribute\(\s*'aria-label'\s*,\s*'Open menu'\s*\)/);
    });

    it('removes the previous save/import icon cluster from the nav', () => {
        // The save (download) and import (upload) icon buttons that lived
        // immediately to the left of the kebab are gone — Export and
        // Import now live as items inside the dropdown.
        expect(main).not.toMatch(/createExportImportControls\s*\(/);
        expect(main).not.toMatch(/nav\.appendChild\(\s*exportImportControls\s*\)/);
    });

    it('does not render the old companion pill-switch or standalone theme button in the nav', () => {
        expect(main).not.toMatch(/companionToggle\.id\s*=/);
        expect(main).not.toMatch(/nav\.appendChild\(\s*companionToggle\s*\)/);
        expect(main).not.toMatch(/nav\.appendChild\(\s*themeToggle\s*\)/);
    });

    it('builds Theme and Toggle floating ghost menu items via the shared helper', () => {
        // The previous DRIVE section (heading + state-aware Sync row) was
        // removed when Drive sync was retired. The remaining toggle items
        // go through buildSettingsMenuItem so a future row addition picks
        // up the same chrome.
        expect(settings).toMatch(/function\s+buildSettingsMenuItem\s*\(/);
        expect(settings).toMatch(/buildSettingsMenuItem\(\s*'Theme'\s*,/);
        expect(settings).toMatch(/buildSettingsMenuItem\(\s*'Toggle floating ghost'\s*,/);
    });

    it('renders a divider between the toggle group and the HELP section', () => {
        // The CSS class is consumed both for visual styling and as the
        // semantic anchor — the divider's render order in showSettingsMenu
        // determines which items sit above and below it.
        expect(settings).toMatch(/function\s+buildSettingsMenuDivider\s*\(/);
        expect(settings).toMatch(/settingsMenuDivider/);

        // Order in source: Theme → Toggle floating ghost → divider → Help
        // heading → Replay welcome tour. The previous DRIVE heading +
        // Sync row are gone.
        const themeIdx     = settings.indexOf("'Theme'");
        const ghostIdx     = settings.indexOf("'Toggle floating ghost'");
        const dividerIdx   = settings.indexOf('menu.appendChild(buildSettingsMenuDivider()');
        const helpHeadIdx  = settings.indexOf("helpHeading.textContent = 'Help'");
        expect(themeIdx).toBeGreaterThan(-1);
        expect(ghostIdx).toBeGreaterThan(themeIdx);
        expect(dividerIdx).toBeGreaterThan(themeIdx);
        expect(helpHeadIdx).toBeGreaterThan(dividerIdx);
    });

    it('does not render a DRIVE section heading or Drive Sync row builder', () => {
        // Drive sync was removed; no DRIVE heading, sync row builder, or
        // Drive-anchored menu hooks should remain in source.
        expect(settings).not.toMatch(/driveHeadingLabel\.textContent\s*=\s*['"]Drive['"]/);
        expect(settings).not.toMatch(/function\s+buildDriveSyncRow\s*\(/);
        expect(settings).not.toMatch(/menu\.appendChild\(\s*buildDriveSyncRow\s*\(\s*\)\s*\)/);
        // No LOCAL section heading either — long since removed.
        expect(settings).not.toMatch(/localHeading\.textContent\s*=\s*['"]Local['"]/);
    });

    it('Toggle floating ghost item flips the companion pref and mounts/destroys the singleton', () => {
        const idx = settings.indexOf("'Toggle floating ghost'");
        expect(idx).toBeGreaterThan(-1);
        const slice = settings.slice(idx, idx + 800);
        expect(slice).toMatch(/setCompanionEnabled\s*\(\s*next\s*\)/);
        expect(slice).toMatch(/ensureCompanion\s*\(\s*\)/);
        expect(slice).toMatch(/destroyCompanion\s*\(\s*\)/);
    });

    it('Theme item cycles Dark → Light → Phosphor → Onyx through the shared switchTheme', () => {
        const idx = settings.indexOf("'Theme'");
        expect(idx).toBeGreaterThan(-1);
        const slice = settings.slice(idx, idx + 1000);
        expect(slice).toMatch(/switchTheme\s*\(\s*nextThemeInCycle\s*\(\s*getCurrentTheme\(\)\s*\)\s*\)/);
    });

    it('shows the current state on the toggle items — ON/OFF for floating ghost, the current theme name for theme', () => {
        expect(settings).toMatch(/isCompanionEnabled\(\)\s*\?\s*'ON'\s*:\s*'OFF'/);
        expect(settings).toMatch(/\{\s*dark:\s*'Dark',\s*light:\s*'Light',\s*phosphor:\s*'Phosphor',\s*onyx:\s*'Onyx'\s*\}/);
        expect(settings).toMatch(/themeLabels\[getCurrentTheme\(\)\]/);
    });

    it('closes the dropdown on selection, outside click, and Escape', () => {
        const itemBuilderStart = settings.indexOf('function buildSettingsMenuItem');
        expect(itemBuilderStart).toBeGreaterThan(-1);
        const itemBuilder = settings.slice(itemBuilderStart, itemBuilderStart + 1200);
        expect(itemBuilder).toMatch(/hideSettingsMenu\s*\(\s*\)/);

        expect(settings).toMatch(/function\s+onSettingsOutsideClick\s*\(/);
        expect(settings).toMatch(/function\s+onSettingsKeydown\s*\(/);
        const escHandler = settings.slice(settings.indexOf('function onSettingsKeydown'));
        expect(escHandler.slice(0, 400)).toMatch(/event\.key\s*===\s*['"]Escape['"]/);
        expect(escHandler.slice(0, 400)).toMatch(/hideSettingsMenu\s*\(\s*\)/);

        const outsideHandler = settings.slice(settings.indexOf('function onSettingsOutsideClick'));
        expect(outsideHandler.slice(0, 600)).toMatch(/menu\.contains\s*\(\s*event\.target\s*\)/);
        expect(outsideHandler.slice(0, 600)).toMatch(/settingsToggle\.contains\s*\(\s*event\.target\s*\)/);
    });

    it('participates in isAnyModalOrPopoverOpen so global shortcuts are gated while open', () => {
        expect(modals).toMatch(/document\.getElementById\(\s*['"]settingsMenu['"]\s*\)/);
    });

    it('styles #settingsToggle as a labeled 36px-tall button', () => {
        const rule = extractTopLevelRule('#settingsToggle');
        expect(rule).toMatch(/height:\s*36px\s*;/);
        expect(rule).not.toMatch(/(^|\s)width:/);
        expect(rule).toMatch(/font-size:\s*12px\s*;/);
        expect(rule).toMatch(/background:\s*transparent\s*;/);
    });

    it('gives the auto margin to the timer while it shows, and to Menu otherwise', () => {
        expect(extractTopLevelRule('#pomodoroToggle')).toMatch(/margin-left:\s*auto\s*;/);
        // Below 1024px Menu is hidden, so only the desktop rules move the margin.
        expect(extractTopLevelRule('#settingsToggle')).not.toMatch(/margin-left/);
        const tools = css.slice(css.indexOf('/* TOP BAR TOOLS'));
        const block = tools.slice(0, tools.indexOf('\n}\n'));
        expect(block).toMatch(/@media \(min-width: 1024px\)/);
        expect(block).toMatch(/\n {2}#settingsToggle \{ margin-left: auto; \}/);
        ['RUNNING', 'PAUSED', 'COMPLETE_UNACKED'].forEach((status) => {
            expect(block).toContain(`#pomodoroToggle[data-pomo-status="${status}"] ~ #settingsToggle`);
        });
        expect(block).toMatch(/~ #settingsToggle \{\s*margin-left: 0;/);
    });

    it('hides the other four tool buttons at desktop width', () => {
        const tools = css.slice(css.indexOf('/* TOP BAR TOOLS'));
        const selectors = tools.slice(tools.indexOf('{') + 1, tools.indexOf('{', tools.indexOf('{') + 1));
        ['#musicToggle', '#focusModeToggle', '#usageSpendToggle', '#assistantToggle'].forEach((id) => {
            expect(selectors).toContain(id + ',');
        });
    });

    it('drives a hover-pulse animation on #settingsToggle for discoverability', () => {
        // Subtle scale + opacity loop around the ~700ms cycle the task
        // calls out. The animation only runs while the trigger is idle —
        // hover, focus-visible, and aria-expanded="true" (menu open) all
        // cancel it.
        const rule = extractTopLevelRule('#settingsToggle');
        expect(rule).toMatch(/animation:\s*ghostMenuPulse\s+700ms/);
        expect(css).toMatch(/@keyframes\s+ghostMenuPulse\s*\{[\s\S]*?scale\s*\(\s*1[\.0-9]*\s*\)[\s\S]*?opacity:\s*[01](\.\d+)?[\s\S]*?\}/);

        const hover = extractTopLevelRule('#settingsToggle:hover');
        expect(hover).toMatch(/animation:\s*none\s*;/);
        const focus = extractTopLevelRule('#settingsToggle:focus-visible');
        expect(focus).toMatch(/animation:\s*none\s*;/);
        const open = extractTopLevelRule('#settingsToggle[aria-expanded="true"]');
        expect(open).toMatch(/animation:\s*none\s*;/);
    });

    it('disables the hover-pulse under prefers-reduced-motion', () => {
        // The pulse is ambient motion; reduced-motion users get the static
        // icon at full opacity / rest scale.
        expect(css).toMatch(/@media\s+\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?#settingsToggle[\s\S]*?animation:\s*none/);
    });

    it('styles #settingsMenu as a fixed-position dropdown surface', () => {
        const rule = extractTopLevelRule('#settingsMenu');
        expect(rule).toMatch(/position:\s*fixed\s*;/);
        expect(rule).toMatch(/background:\s*var\(--bg-surface\)/);
    });

    it('styles .settingsMenuDivider as a thin hairline that separates the data and toggle groups', () => {
        const rule = extractTopLevelRule('.settingsMenuDivider');
        expect(rule).toMatch(/height:\s*1px\s*;/);
        expect(rule).toMatch(/background:\s*var\(--border-dim\)/);
    });
});
