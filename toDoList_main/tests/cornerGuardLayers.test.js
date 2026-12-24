import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pins which centered dialogs and bottom sheets the corner guard pushes below
// its box. Source inspection only: jsdom does no layout, so the rules' effect is
// checked by rendering `/?cornerGuard=show`; what this file catches is a dialog
// left out of the lists.

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const GUARD = 'html.cornerGuard ';

const BACKDROPS = [
    '#confirmModalBackdrop', '#textPromptModalBackdrop', '#changelogModalBackdrop',
    '#descEditorModalBackdrop', '#assignmentEditorModalBackdrop', '#helpModalBackdrop',
    '#usageSpendBackdrop', '#modelsPanelBackdrop', '#coverageDetailModalBackdrop',
    '#coverageClearConfirmBackdrop', '#proposalReviewModalBackdrop', '#seedTasksModalBackdrop',
    '#missedDatesModalBackdrop', '#statsModalBackdrop', '#settingsModalBackdrop',
    '#authModalBackdrop', '.mockupOverlayBackdrop', '#injectSettingsBackdrop',
    '#injectTargetSubBackdrop', '#injectOnboardBackdrop', '#repoSetupBackdrop',
    '#pinLockBackdrop', '#appLockOverlay',
];

const DIALOGS = [
    '#confirmModal', '#textPromptModal', '#changelogModal', '#descEditorModal',
    '#assignmentEditorModal', '#helpModal', '#usageSpendModal', '#modelsPanelModal',
    '#coverageDetailModal', '#coverageClearConfirmModal', '#proposalReviewModal',
    '#seedTasksModal', '#missedDatesModal', '#statsModal', '#settingsModal', '#authModal',
    '.mockupOverlay', '#injectSettingsModal', '#injectTargetSubModal', '#injectOnboardModal',
    '#repoSetupModal', '#pinLockModal', '.appLockCard',
];

const BOTTOM_SHEETS = [
    '#completedMobileSheet', '#taskSortSheet', '#changelogMobileSheet',
    '#todoMdViewerOverflowMobileSheet',
];

// Centered full-window layers that stay out of the guard rule, and why.
const ALLOWED = {
    '.voiceOverlay': 'its only corner control, .voiceDiscard, moves left of the box instead',
    '#runDeckBackdrop': 'the deck fills the window on a phone and its header is inset instead',
};

// Innermost `selector { declarations }` pairs, inside media queries or not.
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selectors: selector.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
    body,
}));

const padRule = rules.find((r) => r.selectors.includes(GUARD + '#confirmModalBackdrop'));

// Every `max-height` the guard gives a selector, across all the rules naming it.
function guardCaps(selector) {
    return rules
        .filter((r) => r.selectors.includes(GUARD + selector))
        .flatMap((r) => [...r.body.matchAll(/max-height:\s*([^;]+);/g)].map((m) => m[1]));
}

describe('corner guard: dialogs and bottom sheets', () => {
    it('pads every centered backdrop past the corner box', () => {
        expect(padRule).toBeDefined();
        expect(padRule.body).toMatch(/padding-top:\s*calc\(var\(--corner-guard-h\) \+ 8px\);/);
        expect([...padRule.selectors].sort()).toEqual(BACKDROPS.map((s) => GUARD + s).sort());
    });

    it('leaves no centered full-window layer unaccounted for', () => {
        const centered = rules
            .filter((r) => /position:\s*fixed/.test(r.body)
                && /(?:^|[\s;])inset:\s*0\s*;/.test(r.body)
                && /align-items:\s*center/.test(r.body))
            .flatMap((r) => r.selectors);
        // A parser that finds nothing would pass the next check for free.
        expect(centered).toContain('#settingsModalBackdrop');

        const missing = centered.filter((s) => !BACKDROPS.includes(s) && !(s in ALLOWED));
        expect(missing).toEqual([]);
        for (const selector of Object.keys(ALLOWED)) expect(centered).toContain(selector);
    });

    it('caps every dialog at the room left below the corner box', () => {
        expect(css).toMatch(
            /--corner-guard-room:\s*calc\(100dvh - var\(--corner-guard-h\) - 8px\);/);
        for (const selector of DIALOGS) {
            const caps = guardCaps(selector);
            expect(caps, selector).not.toEqual([]);
            for (const cap of caps) expect(cap, selector).toContain('var(--corner-guard-room)');
        }
    });

    it('caps the shared bottom sheets the same way', () => {
        for (const selector of BOTTOM_SHEETS) {
            expect(guardCaps(selector), selector).toEqual(['min(85vh, var(--corner-guard-room))']);
        }
    });

    it('shortens the assistant sheet on phone layouts', () => {
        const rule = rules.find((r) => r.selectors.includes(GUARD + '#claudeSheet'));
        const value = 'min(86%, calc(100% - var(--corner-guard-h) - 8px))';
        expect(rule).toBeDefined();
        expect(rule.body).toContain(` height: ${value};`);
        expect(rule.body).toContain(`max-height: ${value};`);
    });

    it('uses the guard room only under the guard class', () => {
        const users = rules.filter((r) => r.body.includes('--corner-guard-room'));
        for (const rule of users) {
            for (const selector of rule.selectors) expect(selector).toMatch(/^html\.cornerGuard(?: |$)/);
        }
    });
});
