import { beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
    isChatPaneCollapsed,
    setChatPaneCollapsed,
    ASSISTANT_PANE_OPEN_KEY,
} from '../src/prefs.js';
import { component } from '../src/main.js';
import { POSSESSION_EVENT } from '../src/claudeSheet.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the D3 contract: at desktop widths (>=1024px) the persistent chat pane
// (D2) rests closed so the task pane fills the viewport, with the state
// persisted in localStorage (todoapp_assistantPaneOpen, default closed). The top
// bar's #assistantToggle opens and closes it; a collapse `›` button also sits in
// the pane. At mobile widths the preference has no visual effect — the slide-up sheet is
// untouched. The button + body-class wiring lives in main.js, which is too
// large to instantiate in jsdom (per CLAUDE.md), so that half is verified by
// source inspection; the persistence half runs against the real prefs module.

// ── Persistence: the collapse preference round-trips through localStorage.
describe('D3 — chat pane collapse preference (prefs)', () => {
    beforeEach(() => {
        try { localStorage.clear(); } catch (e) { /* ignore */ }
    });

    it('defaults to closed when nothing is stored', () => {
        expect(isChatPaneCollapsed()).toBe(true);
    });

    it('uses the todoapp_-prefixed key', () => {
        expect(ASSISTANT_PANE_OPEN_KEY).toBe('todoapp_assistantPaneOpen');
    });

    it('round-trips open and closed through localStorage', () => {
        setChatPaneCollapsed(false);
        expect(localStorage.getItem(ASSISTANT_PANE_OPEN_KEY)).toBe('true');
        expect(isChatPaneCollapsed()).toBe(false);
        setChatPaneCollapsed(true);
        expect(localStorage.getItem(ASSISTANT_PANE_OPEN_KEY)).toBe('false');
        expect(isChatPaneCollapsed()).toBe(true);
    });

    it('reads any non-"true" stored value as closed (stale/hand-edited safe)', () => {
        localStorage.setItem(ASSISTANT_PANE_OPEN_KEY, 'garbage');
        expect(isChatPaneCollapsed()).toBe(true);
    });

    it('ignores the retired todoapp_chatPaneCollapsed key whatever it holds', () => {
        ['true', 'false', 'garbage'].forEach((old) => {
            localStorage.setItem('todoapp_chatPaneCollapsed', old);
            expect(isChatPaneCollapsed()).toBe(true);
        });
    });
});

// ── CSS: the collapsed-state layout contract.
describe('D3 — chat pane collapse (layout source)', () => {
    const css = read('style.css');

    // Slice the dedicated D3 block so assertions can't accidentally read
    // unrelated rules elsewhere in the sheet.
    function d3Block() {
        const start = css.indexOf('D3 — DESKTOP CHAT PANE COLLAPSE');
        expect(start).toBeGreaterThan(-1);
        const end = css.indexOf('PHONE ≤ 420px', start);
        expect(end).toBeGreaterThan(start);
        return css.slice(start, end);
    }

    it('(a) the collapse button is display:none by default (outside the desktop media query)', () => {
        expect(d3Block()).toMatch(/#chatCollapseButton\s*\{\s*display:\s*none\s*;?\s*\}/);
    });

    it('(b) the collapse button is shown (inline-flex) at >=1024px', () => {
        expect(d3Block()).toMatch(
            /@media\s*\(\s*min-width:\s*1024px\s*\)\s*\{[\s\S]*?#chatCollapseButton\s*\{[^}]*display:\s*inline-flex/
        );
    });

    it('(c) the collapsed class hides the pane at desktop', () => {
        expect(d3Block()).toMatch(
            /@media\s*\(\s*min-width:\s*1024px\s*\)\s*\{[\s\S]*?body\.chatPaneCollapsed\s+#desktopChatPane\s*\{\s*display:\s*none\s*;?\s*\}/
        );
    });

    it('(d) the task pane reclaims full width when collapsed', () => {
        expect(d3Block()).toMatch(
            /body\.chatPaneCollapsed\s+#mainSec\s*\{[^}]*flex:\s*1 1 100%/
        );
    });

    it('(e) the right-edge expand tab is gone from the page and the stylesheet', () => {
        expect(css).not.toMatch(/chatExpandButton/);
        expect(read('main.js')).not.toMatch(/chatExpand/);
    });

    it('(f) the collapsed-state rules are desktop-scoped — the mobile sheet is never gated by the class', () => {
        // The collapsed-pane rules must only exist inside the
        // 1024px media query, so applying the class at mobile does nothing.
        const block = d3Block();
        const mediaIdx = block.indexOf('@media');
        expect(mediaIdx).toBeGreaterThan(-1);
        const beforeMedia = block.slice(0, mediaIdx);
        // No collapsed-state layout RULE (selector usage) appears before the
        // media query opens — only the prose doc comment may name the class.
        expect(beforeMedia).not.toMatch(/body\.chatPaneCollapsed\s*[#.{]/);
        // And the class never targets the slide-up sheet at all.
        expect(block).not.toMatch(/body\.chatPaneCollapsed\s+#claudeSheet\b/);
    });
});

// ── main.js: the controls and their wiring.
describe('D3 — chat pane collapse (main.js wiring)', () => {
    const main = read('main.js');

    it('builds a collapse button with the documented id and aria-label', () => {
        expect(main).toMatch(/chatCollapseBtn\.id\s*=\s*['"]chatCollapseButton['"]/);
        expect(main).toMatch(/chatCollapseBtn\.setAttribute\(\s*['"]aria-label['"]\s*,\s*['"]Collapse chat pane['"]\s*\)/);
    });

    it('builds the assistant button in the top bar, just before the menu trigger', () => {
        expect(main).toMatch(/assistantToggle\.id\s*=\s*['"]assistantToggle['"]/);
        expect(main).toMatch(/assistantToggle\.setAttribute\(\s*['"]aria-controls['"]\s*,\s*['"]desktopChatPane['"]\s*\)/);
        expect(main).toMatch(/nav\.appendChild\(assistantToggle\);\s*nav\.appendChild\(settingsToggle\)/);
    });

    it('seats the collapse button inside the chat pane', () => {
        expect(main).toMatch(/desktopChatPane\.appendChild\(chatCollapseBtn\)/);
    });

    it('toggles the body class, persists and syncs the button on click', () => {
        // A single helper flips the class, persists, and is wired to both buttons.
        const helper = main.match(/function applyChatPaneCollapsed\(collapsed\) \{([\s\S]*?)\n    \}/)[1];
        expect(helper).toMatch(/document\.body\.classList\.toggle\(\s*['"]chatPaneCollapsed['"]\s*,\s*collapsed\s*\)/);
        expect(helper).toMatch(/setChatPaneCollapsed\(collapsed\)/);
        expect(helper).toMatch(/syncAssistantToggle\(assistantToggle\)/);
        expect(main).toMatch(/chatCollapseBtn\.addEventListener\(\s*['"]click['"][\s\S]*?applyChatPaneCollapsed\(true\)/);
    });

    it('explains itself instead of opening while the assistant is unavailable', () => {
        // The button and the menu's Assistant row share one function, each
        // hanging the note from the button that was used.
        expect(main).toMatch(/assistantToggle\.addEventListener\('click', function\(\) \{ toggleAssistantPane\(assistantToggle\); \}\)/);
        expect(main).toMatch(/toggleAssistant: function\(\) \{ toggleAssistantPane\(settingsToggle\); \}/);
        const click = main.match(/function toggleAssistantPane\(anchor\) \{([\s\S]*?)\n    \}/)[1];
        const gate = click.indexOf('isClaudeUnavailable()');
        const tip = click.indexOf('showClaudeUnavailableTooltip(anchor)');
        const bail = click.indexOf('return;');
        const apply = click.indexOf("applyChatPaneCollapsed(!document.body.classList.contains('chatPaneCollapsed'))");
        expect(gate).toBeGreaterThan(-1);
        expect(tip).toBeGreaterThan(gate);
        expect(bail).toBeGreaterThan(tip);
        expect(apply).toBeGreaterThan(bail);
    });

    it('seeds the body class from the persisted pref on mount (no flash on reload)', () => {
        expect(main).toMatch(/document\.body\.classList\.toggle\(\s*['"]chatPaneCollapsed['"]\s*,\s*isChatPaneCollapsed\(\)\s*\)/);
    });
});

// ── Possession: only a pane the ghost is in has anything to hand back.
describe('closing an unpossessed pane', () => {
    it('fires no possession event, from either control', () => {
        localStorage.clear();
        document.body.innerHTML = '';
        document.body.className = '';
        Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true });
        document.body.appendChild(component());
        const onFlip = vi.fn();
        document.addEventListener(POSSESSION_EVENT, onFlip);

        const paneOpen = () => !document.body.classList.contains('chatPaneCollapsed');
        const toggle = document.getElementById('assistantToggle');
        ['chatCollapseButton', 'assistantToggle'].forEach((id) => {
            toggle.click();
            expect(paneOpen()).toBe(true);
            document.getElementById(id).click();
            expect(paneOpen()).toBe(false);
        });

        expect(onFlip).not.toHaveBeenCalled();
        document.removeEventListener(POSSESSION_EVENT, onFlip);
        document.body.innerHTML = '';
        document.body.className = '';
    });
});

// ── CSS: the top-bar button itself.
describe('assistant button (style source)', () => {
    const css = read('style.css');

    it('is a 36x36 kin of #usageSpendToggle', () => {
        const rule = (sel) => css.match(new RegExp('^' + sel + ' \\{([^}]*)\\}', 'm'))[1];
        const mine = rule('#assistantToggle');
        const spend = rule('#usageSpendToggle');
        ['width', 'height', 'border', 'border-radius', 'background', 'color', 'transition'].forEach((prop) => {
            const read = (body) => body.match(new RegExp('^\\s*' + prop + ':\\s*([^;]+);', 'm'))[1];
            expect(read(mine)).toBe(read(spend));
        });
    });

    it('takes the pressed look while the pane is open, and dims while unavailable', () => {
        expect(css).toMatch(/#assistantToggle\[aria-expanded="true"\]\s*\{[^}]*border-color:\s*var\(--accent\)/);
        expect(css).toMatch(/body\.claudeUnavailable #assistantToggle:hover\s*\{[^}]*opacity:/);
    });

    it('is hidden below 1024px', () => {
        expect(css).toMatch(/@media \(max-width:\s*1023px\)\s*\{[\s\S]*?#pomodoroToggle,\s*#assistantToggle,[^{]*\{\s*display:\s*none/);
    });
});
