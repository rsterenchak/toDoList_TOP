import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
    ensurePomodoro,
    destroyPomodoro,
    DEFAULT_DURATIONS,
    POMODORO_STATE_KEY,
} from '../src/pomodoro.js';
import { createPomodoroSubscriber } from '../src/music.js';
import {
    supportsDesktopFocusMode,
    createFocusMode,
    ensureFocusMode,
    destroyFocusMode,
} from '../src/focusMode.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Stub matchMedia so the desktop gate ('(min-width: 1024px) and (pointer:
// fine)') and the reduced-motion query resolve deterministically. jsdom's
// default matchMedia returns matches:false, which is the non-desktop branch.
function stubMatchMedia(desktop) {
    window.matchMedia = function(query) {
        let matches = false;
        if (query.indexOf('min-width: 1024px') !== -1) matches = !!desktop;
        return {
            matches,
            media: query,
            onchange: null,
            addListener: function() {},
            removeListener: function() {},
            addEventListener: function() {},
            removeEventListener: function() {},
            dispatchEvent: function() { return false; },
        };
    };
}

// Focus mode is a desktop-only full-screen study scene. These tests pin the
// controller contract, the desktop gate, the lazy-and-retained overlay, the
// exit affordances (Esc + pill, but NOT clicking the scene), the CSS hooks,
// and the main.js nav wiring so the feature can't silently regress.
describe('focus mode — module surface', () => {
    afterEach(() => {
        destroyFocusMode();
        delete window.matchMedia;
    });

    it('exports supportsDesktopFocusMode / createFocusMode / ensureFocusMode / destroyFocusMode', () => {
        expect(typeof supportsDesktopFocusMode).toBe('function');
        expect(typeof createFocusMode).toBe('function');
        expect(typeof ensureFocusMode).toBe('function');
        expect(typeof destroyFocusMode).toBe('function');
    });

    it('createFocusMode returns a controller with activate/deactivate/isActive/destroy', () => {
        const f = createFocusMode(document);
        expect(typeof f.activate).toBe('function');
        expect(typeof f.deactivate).toBe('function');
        expect(typeof f.isActive).toBe('function');
        expect(typeof f.destroy).toBe('function');
        f.destroy();
    });

    it('supportsDesktopFocusMode reflects the desktop matchMedia gate', () => {
        stubMatchMedia(false);
        expect(supportsDesktopFocusMode()).toBe(false);
        stubMatchMedia(true);
        expect(supportsDesktopFocusMode()).toBe(true);
    });
});

describe('focus mode — controller behavior', () => {
    afterEach(() => {
        destroyFocusMode();
        const stray = document.getElementById('focusModeOverlay');
        if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
        document.body.classList.remove('focusModeOpen');
        delete window.matchMedia;
    });

    it('does not build the overlay and stays inactive when the viewport does not qualify', () => {
        stubMatchMedia(false);
        const f = createFocusMode(document);
        f.activate();
        expect(f.isActive()).toBe(false);
        expect(document.getElementById('focusModeOverlay')).toBeNull();
        f.destroy();
    });

    it('builds the overlay lazily on activate and marks it active on desktop', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        expect(document.getElementById('focusModeOverlay')).toBeNull();
        f.activate();
        const overlay = document.getElementById('focusModeOverlay');
        expect(overlay).not.toBeNull();
        expect(overlay.classList.contains('focusModeOverlay--active')).toBe(true);
        expect(overlay.getAttribute('aria-hidden')).toBe('false');
        expect(document.body.classList.contains('focusModeOpen')).toBe(true);
        expect(f.isActive()).toBe(true);
        f.destroy();
    });

    it('retains the overlay in the DOM after deactivate so re-entry is instant', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        f.deactivate();
        const overlay = document.getElementById('focusModeOverlay');
        // Still mounted, just no longer active — no paint cost while off.
        expect(overlay).not.toBeNull();
        expect(overlay.classList.contains('focusModeOverlay--active')).toBe(false);
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(document.body.classList.contains('focusModeOpen')).toBe(false);
        expect(f.isActive()).toBe(false);
        // Re-entry reuses the same element.
        f.activate();
        expect(document.getElementById('focusModeOverlay')).toBe(overlay);
        expect(f.isActive()).toBe(true);
        f.destroy();
    });

    it('exits on Escape', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        expect(f.isActive()).toBe(true);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(f.isActive()).toBe(false);
        f.destroy();
    });

    it('exits when the dim exit pill is clicked', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        const pill = document.querySelector('.focusExitPill');
        expect(pill).not.toBeNull();
        pill.click();
        expect(f.isActive()).toBe(false);
        f.destroy();
    });

    it('does NOT exit when the scene itself is clicked (stray-click guard)', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        const scene = document.querySelector('.focusScene');
        expect(scene).not.toBeNull();
        scene.click();
        expect(f.isActive()).toBe(true);
        f.destroy();
    });

    it('renders a now-playing chip and a single icon-only session control (no MM:SS)', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        const chip = document.querySelector('.focusNowPlaying');
        const sessionBtn = document.querySelector('.focusSessionBtn');
        expect(chip).not.toBeNull();
        expect(chip.querySelector('.focusEqBars')).not.toBeNull();
        expect(sessionBtn).not.toBeNull();
        expect(sessionBtn.getAttribute('data-pomo-status')).not.toBeNull();
        // The session control carries both play and pause glyphs; CSS swaps
        // them by data-pomo-status. No timer text is rendered anywhere.
        expect(sessionBtn.querySelector('.focusSessionPlay')).not.toBeNull();
        expect(sessionBtn.querySelector('.focusSessionPause')).not.toBeNull();
        expect(document.getElementById('focusModeOverlay').textContent).not.toMatch(/\d{1,2}:\d{2}/);
        f.destroy();
    });

    it('destroy removes the overlay entirely and detaches the Esc handler', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        f.destroy();
        expect(document.getElementById('focusModeOverlay')).toBeNull();
        // A stray Escape after destroy must not throw.
        expect(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))).not.toThrow();
    });

    it('ensureFocusMode returns null off-desktop and a memoized singleton on desktop', () => {
        stubMatchMedia(false);
        expect(ensureFocusMode()).toBeNull();
        stubMatchMedia(true);
        const a = ensureFocusMode();
        const b = ensureFocusMode();
        expect(a).not.toBeNull();
        expect(a).toBe(b);
        destroyFocusMode();
    });
});

describe('focus mode — CSS hooks', () => {
    const css = read('style.css');

    it('the overlay sits above the companion (z-index 10001) at z-index 10002', () => {
        const block = css.match(/\.focusModeOverlay\s*\{([^}]*)\}/);
        expect(block).not.toBeNull();
        expect(block[1]).toMatch(/z-index:\s*10002\b/);
        expect(block[1]).toMatch(/position:\s*fixed/);
    });

    it('drives visibility/animation off the .focusModeOverlay--active class', () => {
        expect(css).toMatch(/\.focusModeOverlay--active\s*\{/);
        // Scene drift animations are scoped to the active class so no paint
        // cost is incurred while off.
        expect(css).toMatch(/\.focusModeOverlay--active\s+\.focusStars--far/);
    });

    it('respects prefers-reduced-motion by disabling the scene animations', () => {
        // The reduced-motion block collapses the enter scale and stills the
        // drift/twinkle/shoot/pulse animations.
        expect(css).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.focusModeOverlay--active\s*\{\s*animation:\s*none/);
        expect(css).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.focusShootingStar/);
    });

    it('styles the #focusModeToggle nav button', () => {
        expect(css).toMatch(/#focusModeToggle\s*\{/);
    });

    it('hides #focusModeToggle on mobile alongside the other right-cluster toggles', () => {
        expect(css).toMatch(/#focusModeToggle,\s*\n\s*#settingsToggle\s*\{\s*display:\s*none/);
    });
});

describe('focus mode — main.js nav wiring', () => {
    const js = read('main.js');

    it('imports ensureFocusMode from ./focusMode.js', () => {
        expect(js).toMatch(/import\s*\{[^}]*ensureFocusMode[^}]*\}\s*from\s*['"]\.\/focusMode\.js['"]/);
    });

    it('creates a #focusModeToggle button and appends it to the nav cluster', () => {
        expect(js).toMatch(/focusModeToggle\.id\s*=\s*['"]focusModeToggle['"]/);
        expect(js).toMatch(/nav\.appendChild\(focusModeToggle\)/);
    });

    it('wires the toggle click to activate the focus-mode controller', () => {
        // The click handler resolves the singleton and calls activate().
        const idx = js.indexOf("focusModeToggle.addEventListener('click'");
        expect(idx).toBeGreaterThan(-1);
        const body = js.slice(idx, idx + 260);
        expect(body).toMatch(/ensureFocusMode\s*\(\s*\)|getFocusModeController\s*\(\s*\)/);
        expect(body).toMatch(/\.activate\s*\(/);
    });

    it('includes focusModeToggle in the header arrow-key navigation order', () => {
        // The API-spend and assistant nav buttons sit between focus-mode and
        // settings in the right cluster, so they appear in the arrow-key order
        // between them too.
        expect(js).toMatch(/musicToggle,\s*focusModeToggle,\s*spendToggle,\s*assistantToggle,\s*settingsToggle/);
    });
});

// The scene swap promotes the live YouTube player iframe with CSS classes —
// it never touches the DOM tree the frame lives in. Moving an iframe reloads
// its document, which severs the YT.Player handshake and stops playback, so
// the parent-identity assertions below are the point of these tests: any
// reparent, removal or recreation of the frame is the regression this feature
// must not reintroduce.
describe('focus mode — video scene swap', () => {
    function mountFakePlayer() {
        const popover = document.createElement('div');
        popover.id = 'musicPopover';
        const wrap = document.createElement('div');
        wrap.className = 'musicPlayerWrap';
        const frame = document.createElement('iframe');
        frame.id = 'musicPlayerTarget';
        wrap.appendChild(frame);
        popover.appendChild(wrap);
        document.body.appendChild(popover);
        return { popover, wrap, frame };
    }

    afterEach(() => {
        destroyFocusMode();
        const stray = document.getElementById('focusModeOverlay');
        if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
        const pop = document.getElementById('musicPopover');
        if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
        document.body.classList.remove('focusModeOpen');
        document.body.classList.remove('focusVideoOn');
        delete window.matchMedia;
    });

    it('renders a third icon-only control after the session button in the corner cluster', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        const corner = document.querySelector('.focusCorner');
        const videoBtn = corner.querySelector('.focusVideoBtn');
        expect(videoBtn).not.toBeNull();
        // Order: chip, session button (in its mode-selector pill), the
        // divider, then the scene swap.
        const kids = Array.from(corner.children);
        const pomoWrap = corner.querySelector('.focusSessionBtn').parentElement;
        expect(pomoWrap.classList.contains('focusPomoWrap')).toBe(true);
        const sep = kids[kids.indexOf(pomoWrap) + 1];
        expect(sep.classList.contains('focusPomoSep')).toBe(true);
        expect(sep.getAttribute('aria-hidden')).toBe('true');
        expect(kids.indexOf(videoBtn)).toBe(kids.indexOf(pomoWrap) + 2);
        // Icon-only, inline stroke SVG — no text label.
        expect(videoBtn.querySelector('svg[stroke="currentColor"]')).not.toBeNull();
        expect(videoBtn.textContent.trim()).toBe('');
        f.destroy();
    });

    it('mounts no video host element — the frame is promoted where it lives', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        expect(document.querySelector('#focusModeOverlay .focusVideoLayer')).toBeNull();
        expect(document.querySelector('#focusModeOverlay iframe')).toBeNull();
        f.destroy();
    });

    it('is disabled and a no-op when no player iframe exists yet', () => {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        const videoBtn = document.querySelector('.focusVideoBtn');
        expect(videoBtn.disabled).toBe(true);
        videoBtn.click();
        expect(document.getElementById('focusModeOverlay').classList.contains('focusModeOverlay--video')).toBe(false);
        expect(document.body.classList.contains('focusVideoOn')).toBe(false);
        expect(videoBtn.getAttribute('aria-pressed')).toBe('false');
        f.destroy();
    });

    it('promotes via body/overlay classes and leaves the iframe exactly where it was', () => {
        stubMatchMedia(true);
        const { wrap, frame } = mountFakePlayer();
        const f = createFocusMode(document);
        f.activate();
        const videoBtn = document.querySelector('.focusVideoBtn');
        expect(videoBtn.disabled).toBe(false);
        videoBtn.click();
        // The node never moves — same frame, same parent, still the only one.
        expect(frame.parentNode).toBe(wrap);
        expect(wrap.querySelector('iframe')).toBe(frame);
        expect(document.querySelectorAll('iframe').length).toBe(1);
        expect(document.body.classList.contains('focusVideoOn')).toBe(true);
        expect(document.getElementById('focusModeOverlay').classList.contains('focusModeOverlay--video')).toBe(true);
        expect(videoBtn.getAttribute('aria-pressed')).toBe('true');
        f.destroy();
    });

    it('toggling off drops both classes without moving the iframe', () => {
        stubMatchMedia(true);
        const { wrap, frame } = mountFakePlayer();
        const f = createFocusMode(document);
        f.activate();
        const videoBtn = document.querySelector('.focusVideoBtn');
        videoBtn.click();
        videoBtn.click();
        expect(frame.parentNode).toBe(wrap);
        expect(document.querySelectorAll('iframe').length).toBe(1);
        expect(document.body.classList.contains('focusVideoOn')).toBe(false);
        expect(document.getElementById('focusModeOverlay').classList.contains('focusModeOverlay--video')).toBe(false);
        expect(videoBtn.getAttribute('aria-pressed')).toBe('false');
        f.destroy();
    });

    it('never mutates the player DOM across toggle on, off and focus exit', () => {
        stubMatchMedia(true);
        const { popover, wrap, frame } = mountFakePlayer();
        const f = createFocusMode(document);
        // Any structural mutation under the popover would reload the iframe.
        const seen = [];
        const obs = new MutationObserver(function(records) {
            for (let i = 0; i < records.length; i++) seen.push(records[i]);
        });
        obs.observe(popover, { childList: true, subtree: true, attributes: true });
        f.activate();
        const videoBtn = document.querySelector('.focusVideoBtn');
        videoBtn.click();
        videoBtn.click();
        videoBtn.click();
        f.deactivate();
        obs.takeRecords().forEach(function(r) { seen.push(r); });
        obs.disconnect();
        expect(seen).toEqual([]);
        expect(frame.parentNode).toBe(wrap);
        expect(wrap.parentNode).toBe(popover);
        f.destroy();
    });

    it('exiting focus mode clears the promotion even while the swap is still on, and re-entry starts on the star scene', () => {
        stubMatchMedia(true);
        const { wrap, frame } = mountFakePlayer();
        const f = createFocusMode(document);
        f.activate();
        document.querySelector('.focusVideoBtn').click();
        f.deactivate();
        expect(frame.parentNode).toBe(wrap);
        expect(document.body.classList.contains('focusVideoOn')).toBe(false);
        const overlay = document.getElementById('focusModeOverlay');
        expect(overlay.classList.contains('focusModeOverlay--video')).toBe(false);
        // Re-entry: star scene, toggle reset to off.
        f.activate();
        expect(overlay.classList.contains('focusModeOverlay--video')).toBe(false);
        expect(document.body.classList.contains('focusVideoOn')).toBe(false);
        expect(document.querySelector('.focusVideoBtn').getAttribute('aria-pressed')).toBe('false');
        f.destroy();
    });

    it('Escape exits and clears the promotion', () => {
        stubMatchMedia(true);
        const { wrap, frame } = mountFakePlayer();
        const f = createFocusMode(document);
        f.activate();
        document.querySelector('.focusVideoBtn').click();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(f.isActive()).toBe(false);
        expect(document.body.classList.contains('focusVideoOn')).toBe(false);
        expect(frame.parentNode).toBe(wrap);
        f.destroy();
    });

    it('destroy clears the promotion before tearing the overlay down', () => {
        stubMatchMedia(true);
        const { wrap, frame } = mountFakePlayer();
        const f = createFocusMode(document);
        f.activate();
        document.querySelector('.focusVideoBtn').click();
        f.destroy();
        expect(document.body.classList.contains('focusVideoOn')).toBe(false);
        expect(frame.parentNode).toBe(wrap);
        expect(document.getElementById('focusModeOverlay')).toBeNull();
    });
});

describe('focus mode — video scene CSS hooks', () => {
    const css = read('style.css');

    // The whole point of the CSS-promotion approach: the popover and its
    // player wrap are restyled in place, so no JS ever moves the iframe.
    it('promotes the music popover full-bleed under body.focusVideoOn', () => {
        const block = css.match(/body\.focusVideoOn #musicPopover\s*\{([^}]*)\}/);
        expect(block).not.toBeNull();
        expect(block[1]).toMatch(/display:\s*flex/);
        expect(block[1]).toMatch(/position:\s*fixed/);
        expect(block[1]).toMatch(/inset:\s*0/);
        // Below the overlay (10002) so the overlay is the legibility scrim.
        expect(block[1]).toMatch(/z-index:\s*10001\b/);
        expect(block[1]).toMatch(/background:\s*transparent/);
        expect(block[1]).toMatch(/border:\s*none/);
        expect(block[1]).toMatch(/box-shadow:\s*none/);
    });

    it('hides the popover chrome and stretches the wrap and iframe to fill', () => {
        expect(css).toMatch(/body\.focusVideoOn #musicPopover > :not\(\.musicPlayerWrap\)\s*\{\s*display:\s*none/);
        const wrap = css.match(/body\.focusVideoOn \.musicPlayerWrap\s*\{([^}]*)\}/);
        expect(wrap).not.toBeNull();
        expect(wrap[1]).toMatch(/position:\s*absolute/);
        expect(wrap[1]).toMatch(/inset:\s*0/);
        expect(wrap[1]).toMatch(/width:\s*auto/);
        const frame = css.match(/body\.focusVideoOn \.musicPlayerWrap iframe\s*\{([^}]*)\}/);
        expect(frame).not.toBeNull();
        expect(frame[1]).toMatch(/width:\s*100%/);
        expect(frame[1]).toMatch(/height:\s*100%/);
    });

    // Regression: the wrap rendered full-width x 150px (the UA default
    // intrinsic iframe height), vertically centred, because the base
    // .musicPlayerWrap rule's `align-self: center` still applies to the
    // abspos wrap inside the flex popover — any non-stretch self-alignment
    // resolves `top: 0; bottom: 0; height: auto` to intrinsic height rather
    // than stretching. Both overrides are kept; either one alone fixes it.
    it('overrides the base align-self so the promoted wrap really stretches', () => {
        const wrap = css.match(/body\.focusVideoOn \.musicPlayerWrap\s*\{([^}]*)\}/);
        expect(wrap).not.toBeNull();
        expect(wrap[1]).toMatch(/align-self:\s*stretch/);
        expect(wrap[1]).toMatch(/height:\s*100%/);
        expect(wrap[1]).not.toMatch(/height:\s*auto/);
        // The base rule keeps its centred, fixed-size layout for the normal popover.
        const base = css.match(/\n\.musicPlayerWrap\s*\{([^}]*)\}/);
        expect(base).not.toBeNull();
        expect(base[1]).toMatch(/align-self:\s*center/);
        expect(base[1]).toMatch(/height:\s*135px/);
    });

    // The visualizer mounts inside .musicPlayerWrap at inset: 0 with an opaque
    // radial-gradient backdrop above the iframe, so a stretched wrap would let
    // it cover the whole video. Suppressed for the duration of the swap only.
    it('hides the decorative visualizer while the video swap is on', () => {
        expect(css).toMatch(/body\.focusVideoOn \.musicViz\s*\{\s*display:\s*none/);
    });

    it('turns the overlay itself into the scrim so the video shows through', () => {
        const block = css.match(/\.focusModeOverlay--video\s*\{([^}]*)\}/);
        expect(block).not.toBeNull();
        expect(block[1]).toMatch(/background:\s*rgba\(0,\s*0,\s*0,\s*0\.35\)/);
    });

    it('hides the star scene via the --video class, not an inline style', () => {
        expect(css).toMatch(/\.focusModeOverlay--video\s+\.focusScene\s*\{\s*display:\s*none/);
        expect(read('focusMode.js')).not.toMatch(/style\.display/);
    });

    // Regression guard: the borrow/return implementation is gone for good.
    // Reintroducing a DOM move here is what reloaded the iframe and broke
    // playback, and neither the old host element nor its scrim exist now.
    it('keeps no trace of the old borrow/return implementation', () => {
        const js = read('focusMode.js');
        expect(js).not.toMatch(/appendChild\(\s*(?:borrowedFrame|frame)\s*\)/);
        expect(js).not.toMatch(/focusVideoLayer/);
        expect(js).not.toMatch(/getMusicPlayerHome/);
        expect(css).not.toMatch(/\.focusVideoLayer/);
        expect(css).not.toMatch(/\.focusVideoScrim/);
    });

    it('gives the swap control a scene-colored active state and a disabled state', () => {
        const active = css.match(/\.focusVideoBtn\[aria-pressed="true"\]\s*\{([^}]*)\}/);
        expect(active).not.toBeNull();
        expect(active[1]).toMatch(/color-mix\(in srgb, var\(--focus-accent-strong\) 28%, transparent\)/);
        expect(active[1]).toMatch(/var\(--focus-accent-soft\)/i);
        expect(css).toMatch(/\.focusVideoBtn:disabled\s*\{/);
    });
});

describe('focus mode — scene theme picker', () => {
    beforeEach(() => {
        localStorage.removeItem('todoapp_focusTheme');
    });
    afterEach(() => {
        destroyFocusMode();
        const stray = document.getElementById('focusModeOverlay');
        if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
        document.body.classList.remove('focusModeOpen');
        localStorage.removeItem('todoapp_focusTheme');
        delete window.matchMedia;
    });

    function open() {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        return f;
    }

    it('adds a fourth round control after the video button in the corner cluster', () => {
        const f = open();
        const corner = document.querySelector('.focusCorner');
        const kids = Array.from(corner.children);
        const wrap = corner.querySelector('.focusThemeWrap');
        expect(kids.length).toBe(5); // chip, pomodoro pill, divider, video, scene
        expect(kids.indexOf(wrap)).toBe(kids.indexOf(corner.querySelector('.focusVideoBtn')) + 1);
        const btn = wrap.querySelector('.focusThemeBtn');
        expect(btn.getAttribute('aria-expanded')).toBe('false');
        expect(btn.textContent.trim()).toBe('');
        f.destroy();
    });

    it('defaults to the stars scene with both variants present and the vignette on top', () => {
        const f = open();
        const scene = document.querySelector('.focusScene');
        expect(scene.classList.contains('focusScene--stars')).toBe(true);
        expect(scene.classList.contains('focusScene--matrix')).toBe(false);
        expect(scene.querySelector('.focusMatrix .focusMatrixCol')).not.toBeNull();
        expect(scene.querySelector('.focusStars--far')).not.toBeNull();
        expect(scene.lastElementChild.classList.contains('focusVignette')).toBe(true);
        f.destroy();
    });

    it('falls back to stars when the stored theme is invalid', () => {
        localStorage.setItem('todoapp_focusTheme', 'lava');
        const f = open();
        expect(document.querySelector('.focusScene').classList.contains('focusScene--stars')).toBe(true);
        f.destroy();
    });

    it('opens a four-card popover; picking Matrix swaps the scene, marks the card and persists', () => {
        const f = open();
        const btn = document.querySelector('.focusThemeBtn');
        const pop = document.querySelector('.focusThemePopover');
        btn.click();
        expect(pop.classList.contains('focusThemePopover--open')).toBe(true);
        expect(btn.getAttribute('aria-expanded')).toBe('true');
        const cards = pop.querySelectorAll('.focusThemeCard');
        expect(Array.from(cards).map(c => c.textContent.trim())).toEqual(['Stars', 'Matrix', 'Rainforest', 'Aurora']);
        pop.querySelector('[data-focus-theme="matrix"]').click();
        const scene = document.querySelector('.focusScene');
        expect(scene.classList.contains('focusScene--matrix')).toBe(true);
        expect(scene.classList.contains('focusScene--stars')).toBe(false);
        expect(pop.querySelector('[data-focus-theme="matrix"]').classList.contains('focusThemeCard--active')).toBe(true);
        expect(pop.querySelector('[data-focus-theme="stars"]').classList.contains('focusThemeCard--active')).toBe(false);
        expect(localStorage.getItem('todoapp_focusTheme')).toBe('matrix');
        // Selecting a card closes the popover.
        expect(pop.classList.contains('focusThemePopover--open')).toBe(false);
        f.destroy();
    });

    it('picking Rainforest swaps the scene to the rainforest layers, marks the card and persists', () => {
        const f = open();
        document.querySelector('.focusThemeBtn').click();
        const pop = document.querySelector('.focusThemePopover');
        const card = pop.querySelector('[data-focus-theme="rainforest"]');
        expect(card.querySelector('.focusThemeThumb--rainforest')).not.toBeNull();
        card.click();
        const scene = document.querySelector('.focusScene');
        expect(scene.classList.contains('focusScene--rainforest')).toBe(true);
        expect(scene.classList.contains('focusScene--stars')).toBe(false);
        expect(scene.classList.contains('focusScene--matrix')).toBe(false);
        expect(card.classList.contains('focusThemeCard--active')).toBe(true);
        expect(card.getAttribute('aria-checked')).toBe('true');
        expect(localStorage.getItem('todoapp_focusTheme')).toBe('rainforest');
        expect(pop.classList.contains('focusThemePopover--open')).toBe(false);
        f.destroy();
    });

    it('builds the rainforest layers beneath the vignette', () => {
        const f = open();
        const scene = document.querySelector('.focusScene');
        const rf = scene.querySelector('.focusRainforest');
        expect(rf).not.toBeNull();
        ['.focusRfSky', '.focusRfStars', '.focusRfLightning', '.focusRfRidge--far',
            '.focusRfRidge--near', '.focusRfPool', '.focusRfRain--1', '.focusRfRain--2'].forEach(sel => {
            expect(rf.querySelector(sel)).not.toBeNull();
        });
        expect(rf.querySelectorAll('.focusRfPool .focusRfRipple').length).toBe(3);
        expect(scene.lastElementChild.classList.contains('focusVignette')).toBe(true);
        f.destroy();
    });

    it('reads a persisted rainforest theme when the overlay is built', () => {
        localStorage.setItem('todoapp_focusTheme', 'rainforest');
        const f = open();
        expect(document.querySelector('.focusScene').classList.contains('focusScene--rainforest')).toBe(true);
        f.destroy();
    });

    it('picking Aurora swaps the scene to the aurora layers, marks the card and persists', () => {
        const f = open();
        document.querySelector('.focusThemeBtn').click();
        const pop = document.querySelector('.focusThemePopover');
        const card = pop.querySelector('[data-focus-theme="aurora"]');
        expect(card.querySelector('.focusThemeThumb--aurora')).not.toBeNull();
        card.click();
        const scene = document.querySelector('.focusScene');
        expect(scene.classList.contains('focusScene--aurora')).toBe(true);
        ['stars', 'matrix', 'rainforest'].forEach(t => {
            expect(scene.classList.contains('focusScene--' + t)).toBe(false);
        });
        expect(card.classList.contains('focusThemeCard--active')).toBe(true);
        expect(card.getAttribute('aria-checked')).toBe('true');
        expect(localStorage.getItem('todoapp_focusTheme')).toBe('aurora');
        expect(pop.classList.contains('focusThemePopover--open')).toBe(false);
        f.destroy();
    });

    it('builds the aurora layers above the shared star field and beneath the vignette', () => {
        const f = open();
        const scene = document.querySelector('.focusScene');
        const au = scene.querySelector('.focusAurora');
        expect(au).not.toBeNull();
        ['.focusAuroraBase', '.focusAuroraBand--1', '.focusAuroraBand--2',
            '.focusAuroraRidge--back', '.focusAuroraRidge--front'].forEach(sel => {
            expect(au.querySelector(sel)).not.toBeNull();
        });
        expect(scene.querySelector('.focusStars')).not.toBeNull();
        expect(scene.lastElementChild.classList.contains('focusVignette')).toBe(true);
        expect(scene.lastElementChild.previousElementSibling).toBe(au);
        f.destroy();
    });

    it('reads a persisted aurora theme when the overlay is built', () => {
        localStorage.setItem('todoapp_focusTheme', 'aurora');
        const f = open();
        expect(document.querySelector('.focusScene').classList.contains('focusScene--aurora')).toBe(true);
        expect(document.querySelector('[data-focus-theme="aurora"]').getAttribute('aria-checked')).toBe('true');
        f.destroy();
    });

    it('reads the persisted theme when the overlay is built', () => {
        localStorage.setItem('todoapp_focusTheme', 'matrix');
        const f = open();
        expect(document.querySelector('.focusScene').classList.contains('focusScene--matrix')).toBe(true);
        expect(document.querySelector('[data-focus-theme="matrix"]').getAttribute('aria-checked')).toBe('true');
        f.destroy();
    });

    it('closes on an outside click without exiting focus mode', () => {
        const f = open();
        document.querySelector('.focusThemeBtn').click();
        const pop = document.querySelector('.focusThemePopover');
        document.querySelector('.focusScene').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(pop.classList.contains('focusThemePopover--open')).toBe(false);
        expect(f.isActive()).toBe(true);
        f.destroy();
    });

    it('Escape closes the picker first, then a second Escape exits focus mode', () => {
        const f = open();
        document.querySelector('.focusThemeBtn').click();
        const pop = document.querySelector('.focusThemePopover');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(pop.classList.contains('focusThemePopover--open')).toBe(false);
        expect(f.isActive()).toBe(true);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(f.isActive()).toBe(false);
        f.destroy();
    });

    it('exiting focus mode closes an open picker', () => {
        const f = open();
        document.querySelector('.focusThemeBtn').click();
        f.deactivate();
        expect(document.querySelector('.focusThemePopover').classList.contains('focusThemePopover--open')).toBe(false);
        f.destroy();
    });

    // The expanded timer pill pushes the scene button right, which would run
    // an open picker off a 1024px window.
    describe('with the timer pill', () => {
        const pill = () => document.querySelector('.focusPomoWrap');
        const themeBtn = () => document.querySelector('.focusThemeBtn');
        const pickerOpen = () => document.querySelector('.focusThemePopover')
            .classList.contains('focusThemePopover--open');
        const enterPill = () => pill().dispatchEvent(new MouseEvent('mouseenter'));

        it('opening the picker collapses a tap-opened pill', () => {
            const f = open();
            pill().click();
            expect(pill().classList.contains('focusPomoWrap--open')).toBe(true);
            themeBtn().click();
            expect(pickerOpen()).toBe(true);
            expect(pill().classList.contains('focusPomoWrap--open')).toBe(false);
            f.destroy();
        });

        it('opening the picker moves focus from the pill to the scene button', () => {
            const f = open();
            document.querySelector('.focusSessionBtn').focus();
            themeBtn().click();
            expect(document.activeElement).toBe(themeBtn());
            expect(pickerOpen()).toBe(true);
            f.destroy();
        });

        it('opening the picker leaves focus outside the pill where it was', () => {
            const f = open();
            const exit = document.querySelector('.focusExitPill');
            exit.focus();
            themeBtn().click();
            expect(document.activeElement).toBe(exit);
            f.destroy();
        });

        it('the pointer moving onto the pill closes an open picker', () => {
            const f = open();
            themeBtn().click();
            enterPill();
            expect(pickerOpen()).toBe(false);
            expect(themeBtn().getAttribute('aria-expanded')).toBe('false');
            expect(f.isActive()).toBe(true);
            f.destroy();
        });

        it('focus moving to another control closes an open picker', () => {
            const f = open();
            themeBtn().click();
            document.querySelector('.focusVideoBtn')
                .dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            expect(pickerOpen()).toBe(false);
            f.destroy();
        });

        it('focus moving onto a scene card leaves the picker open', () => {
            const f = open();
            themeBtn().click();
            document.querySelector('.focusThemeCard')
                .dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            expect(pickerOpen()).toBe(true);
            f.destroy();
        });

        it('the pointer moving onto the pill changes nothing once the picker is closed', () => {
            const f = open();
            const unbind = vi.spyOn(pill(), 'removeEventListener');
            themeBtn().click();
            themeBtn().click();
            expect(pickerOpen()).toBe(false);
            expect(unbind).toHaveBeenCalledWith('mouseenter', expect.any(Function));
            const before = document.querySelector('.focusCorner').outerHTML;
            enterPill();
            expect(document.querySelector('.focusCorner').outerHTML).toBe(before);
            f.destroy();
        });
    });
});

describe('focus mode — scene theme CSS hooks', () => {
    const css = read('style.css');

    it('gates the matrix fall on the active overlay class', () => {
        expect(css).toMatch(/\.focusModeOverlay--active\s+\.focusScene--matrix\s+\.focusMatrixCol\s*\{\s*animation:\s*focusMatrixFall/);
    });

    it('shows the matrix only under its modifier and hides the star layers there', () => {
        expect(css).toMatch(/\.focusScene--matrix\s+\.focusMatrix\s*\{\s*display:\s*block/);
        expect(css).toMatch(/\.focusScene--matrix\s+\.focusStars,/);
    });

    it('disables the matrix fall under prefers-reduced-motion', () => {
        const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce) {\n  .focusModeOverlay--active { animation: none; }'));
        expect(block).toMatch(/\.focusModeOverlay--active\s+\.focusScene--matrix\s+\.focusMatrixCol,/);
    });
});

describe('focus mode — rainforest scene CSS hooks', () => {
    const css = read('style.css');

    it('shows the rainforest only under its modifier and hides the other scenes there', () => {
        expect(css).toMatch(/\.focusScene--rainforest\s+\.focusRainforest\s*\{\s*display:\s*block/);
        const hide = css.match(/(\.focusScene--rainforest\s+\.focus\w+,\s*)+\.focusScene--rainforest\s+\.focus\w+\s*\{\s*display:\s*none/);
        expect(hide).not.toBeNull();
        ['focusStars', 'focusNebula', 'focusTwinkle', 'focusShootingStar', 'focusMatrix'].forEach(cls => {
            expect(hide[0]).toMatch(new RegExp('\\.focusScene--rainforest\\s+\\.' + cls + '\\b'));
        });
    });

    it('gates the rain, ripple and lightning animations on the active overlay class', () => {
        expect(css).toMatch(/\.focusModeOverlay--active\s+\.focusRfRain--1\s*\{\s*animation:/);
        expect(css).toMatch(/\.focusModeOverlay--active\s+\.focusRfRipple--1\s*\{\s*animation:/);
        expect(css).toMatch(/\.focusModeOverlay--active\s+\.focusRfLightning\s*\{\s*animation:/);
    });

    it('styles a rainforest picker thumbnail', () => {
        expect(css).toMatch(/\.focusThemeThumb--rainforest\s*\{/);
    });

    it('disables the rain, ripple and lightning animations under prefers-reduced-motion', () => {
        const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce) {\n  .focusModeOverlay--active { animation: none; }'));
        const rule = block.slice(0, block.indexOf('animation: none;\n  }'));
        ['focusRfRain--1', 'focusRfRain--2', 'focusRfRipple--1', 'focusRfRipple--2', 'focusRfRipple--3', 'focusRfLightning'].forEach(cls => {
            expect(rule).toMatch(new RegExp('\\.focusModeOverlay--active\\s+\\.' + cls + '[,\\s]'));
        });
    });
});

describe('focus mode — aurora scene CSS hooks', () => {
    const css = read('style.css');

    it('shows the aurora only under its modifier and hides the other scenes but keeps the stars', () => {
        expect(css).toMatch(/\.focusScene--aurora\s+\.focusAurora\s*\{\s*display:\s*block/);
        const hide = css.match(/(\.focusScene--aurora\s+\.focus\w+,\s*)+\.focusScene--aurora\s+\.focus\w+\s*\{\s*display:\s*none/);
        expect(hide).not.toBeNull();
        ['focusNebula', 'focusTwinkle', 'focusShootingStar', 'focusMatrix', 'focusRainforest'].forEach(cls => {
            expect(hide[0]).toMatch(new RegExp('\\.focusScene--aurora\\s+\\.' + cls + '\\b'));
        });
        expect(hide[0]).not.toMatch(/\.focusScene--aurora\s+\.focusStars\b/);
    });

    it('keeps the aurora hidden by default so other scenes never show it', () => {
        expect(css).toMatch(/\.focusAurora\s*\{[^}]*display:\s*none/);
    });

    it('drifts the bands with a translate keyframe gated on the active overlay class', () => {
        expect(css).toMatch(/\.focusModeOverlay--active\s+\.focusAuroraBand--1\s*\{\s*animation:\s*focusAuroraDrift/);
        expect(css).toMatch(/\.focusModeOverlay--active\s+\.focusAuroraBand--2\s*\{\s*animation:\s*focusAuroraDrift/);
        const kf = css.slice(css.indexOf('@keyframes focusAuroraDrift'));
        expect(kf.slice(0, kf.indexOf('}\n}'))).toMatch(/translate:/);
        expect(css).not.toMatch(/^\.focusAuroraBand[^{]*\{[^}]*animation:/m);
    });

    it('cuts the ridges with clip-path polygons', () => {
        expect(css).toMatch(/\.focusAuroraRidge--back\s*\{[^}]*clip-path:\s*polygon\(/);
        expect(css).toMatch(/\.focusAuroraRidge--front\s*\{[^}]*clip-path:\s*polygon\(/);
    });

    it('colours the scene from aurora tokens that the light theme overrides', () => {
        expect(css).toMatch(/:root\[data-theme="light"\]\s+\.focusModeOverlay\s*\{[^}]*--focus-aurora-night:/);
        const block = css.slice(css.indexOf('.focusAuroraBase {'), css.indexOf('.focusModeOverlay--active .focusAuroraBand--1'));
        expect(block).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
    });

    it('styles an aurora picker thumbnail', () => {
        expect(css).toMatch(/\.focusThemeThumb--aurora\s*\{/);
    });

    it('disables the band drift under prefers-reduced-motion', () => {
        const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce) {\n  .focusModeOverlay--active { animation: none; }'));
        const rule = block.slice(0, block.indexOf('animation: none;\n  }'));
        ['focusAuroraBand--1', 'focusAuroraBand--2'].forEach(cls => {
            expect(rule).toMatch(new RegExp('\\.focusModeOverlay--active\\s+\\.' + cls + '[,\\s]'));
        });
    });
});

describe('focus mode — pomodoro mode selector', () => {
    beforeEach(() => {
        destroyPomodoro();
        localStorage.removeItem(POMODORO_STATE_KEY);
    });
    afterEach(() => {
        destroyFocusMode();
        destroyPomodoro();
        localStorage.removeItem(POMODORO_STATE_KEY);
        const stray = document.getElementById('focusModeOverlay');
        if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
        document.body.classList.remove('focusModeOpen');
        delete window.matchMedia;
    });

    function open() {
        stubMatchMedia(true);
        const f = createFocusMode(document);
        f.activate();
        return f;
    }
    const q = (sel) => document.querySelector('#focusModeOverlay ' + sel);
    const activeDot = () => q('.focusPomoDot--active').getAttribute('data-pomo-mode');

    it('stacks the session button, a ◀ label ▶ stepper and three dots', () => {
        const f = open();
        const wrap = q('.focusPomoWrap');
        expect(wrap.children[0].classList.contains('focusSessionBtn')).toBe(true);
        const stepper = wrap.querySelector('.focusPomoStepper');
        expect(stepper.children[0].classList.contains('focusPomoStep--prev')).toBe(true);
        expect(stepper.children[1].classList.contains('focusPomoLabel')).toBe(true);
        expect(stepper.children[2].classList.contains('focusPomoStep--next')).toBe(true);
        expect(stepper.children[0].getAttribute('aria-label')).toBe('Previous pomodoro mode');
        expect(stepper.children[2].getAttribute('aria-label')).toBe('Next pomodoro mode');
        expect(wrap.querySelectorAll('.focusPomoDots .focusPomoDot').length).toBe(3);
        f.destroy();
    });

    it('labels the armed mode with its duration from DEFAULT_DURATIONS, never MM:SS', () => {
        const f = open();
        expect(q('.focusPomoName').textContent).toBe('Focus');
        expect(q('.focusPomoDuration').textContent).toBe((DEFAULT_DURATIONS.focus / 60) + ' min');
        expect(activeDot()).toBe('focus');
        expect(q('.focusSessionBtn').getAttribute('aria-label')).toBe('Start focus session');
        expect(document.getElementById('focusModeOverlay').textContent).not.toMatch(/\d{1,2}:\d{2}/);
        f.destroy();
    });

    it('▶ cycles Focus → Short break → Long break → Focus through setMode', () => {
        const f = open();
        const next = q('.focusPomoStep--next');
        next.click();
        expect(ensurePomodoro().getState().mode).toBe('short');
        expect(q('.focusPomoName').textContent).toBe('Short break');
        expect(q('.focusPomoDuration').textContent).toBe((DEFAULT_DURATIONS.short / 60) + ' min');
        expect(activeDot()).toBe('short');
        expect(q('.focusSessionBtn').getAttribute('aria-label')).toBe('Start short break');
        next.click();
        expect(ensurePomodoro().getState().mode).toBe('long');
        expect(q('.focusPomoDuration').textContent).toBe((DEFAULT_DURATIONS.long / 60) + ' min');
        expect(activeDot()).toBe('long');
        expect(q('.focusSessionBtn').getAttribute('aria-label')).toBe('Start long break');
        next.click();
        expect(ensurePomodoro().getState().mode).toBe('focus');
        expect(activeDot()).toBe('focus');
        f.destroy();
    });

    it('◀ wraps from Focus back to Long break', () => {
        const f = open();
        q('.focusPomoStep--prev').click();
        expect(ensurePomodoro().getState().mode).toBe('long');
        expect(q('.focusPomoName').textContent).toBe('Long break');
        q('.focusPomoStep--prev').click();
        expect(ensurePomodoro().getState().mode).toBe('short');
        f.destroy();
    });

    it('step clicks do not toggle the session or exit focus mode', () => {
        const f = open();
        q('.focusPomoStep--next').click();
        expect(ensurePomodoro().getState().status).toBe('IDLE');
        expect(f.isActive()).toBe(true);
        f.destroy();
    });

    it('the round button names the active mode in its Pause / Resume label', () => {
        const f = open();
        q('.focusPomoStep--next').click();
        const btn = q('.focusSessionBtn');
        btn.click();
        expect(ensurePomodoro().getState().status).toBe('RUNNING');
        expect(btn.getAttribute('data-pomo-status')).toBe('RUNNING');
        expect(btn.getAttribute('aria-label')).toBe('Pause short break');
        btn.click();
        expect(btn.getAttribute('aria-label')).toBe('Resume short break');
        ensurePomodoro().reset();
        f.destroy();
    });

    it('a press after a finished session starts the next one in the mode showing and ends the alert', () => {
        vi.useFakeTimers();
        try {
            const f = open();
            const btn = q('.focusSessionBtn');
            const pom = ensurePomodoro();
            btn.click();
            vi.advanceTimersByTime(DEFAULT_DURATIONS.focus * 1000 + 500);
            expect(pom.getState().status).toBe('COMPLETE_UNACKED');
            expect(document.body.classList.contains('pomodoro-alert')).toBe(true);

            q('.focusPomoStep--next').click();
            expect(btn.getAttribute('aria-label')).toBe('Start short break');
            btn.click();
            expect(pom.getState().status).toBe('RUNNING');
            expect(pom.getState().mode).toBe('short');
            expect(pom.getState().remainingMs).toBe(DEFAULT_DURATIONS.short * 1000);
            expect(btn.getAttribute('aria-label')).toBe('Pause short break');
            expect(document.body.classList.contains('pomodoro-alert')).toBe(false);

            btn.click();
            expect(pom.getState().status).toBe('PAUSED');
            f.destroy();
        } finally {
            destroyPomodoro();
            vi.useRealTimers();
        }
    });

    it('a press after a finished session lets the music the alert paused go on', () => {
        vi.useFakeTimers();
        try {
            const f = open();
            const pom = ensurePomodoro();
            const music = {
                _handlePomodoroAlertStart: vi.fn(),
                _handlePomodoroAlertEnd: vi.fn(),
            };
            pom.subscribe(createPomodoroSubscriber(pom, music));
            q('.focusSessionBtn').click();
            vi.advanceTimersByTime(DEFAULT_DURATIONS.focus * 1000 + 500);
            expect(music._handlePomodoroAlertStart).toHaveBeenCalledTimes(1);
            expect(music._handlePomodoroAlertEnd).not.toHaveBeenCalled();
            q('.focusSessionBtn').click();
            expect(music._handlePomodoroAlertEnd).toHaveBeenCalledTimes(1);
            f.destroy();
        } finally {
            destroyPomodoro();
            vi.useRealTimers();
        }
    });

    it('lays the selector out as one 42px pill with label aria-live intact', () => {
        const f = open();
        const wrap = q('.focusPomoWrap');
        expect(wrap.nextElementSibling.classList.contains('focusPomoSep')).toBe(true);
        expect(wrap.nextElementSibling.nextElementSibling.classList.contains('focusVideoBtn')).toBe(true);
        expect(q('.focusPomoLabel').getAttribute('aria-live')).toBe('polite');
        expect(q('.focusPomoLabel').contains(q('.focusPomoName'))).toBe(true);
        expect(q('.focusPomoLabel').contains(q('.focusPomoDuration'))).toBe(true);
        f.destroy();
    });

    it('styles the selector with theme tokens', () => {
        const css = read('style.css');
        expect(css).toMatch(/\.focusPomoWrap\s*\{[^}]*flex-direction:\s*row/);
        expect(css).toMatch(/\.focusPomoWrap\s*\{[^}]*height:\s*42px/);
        expect(css).toMatch(/\.focusPomoWrap\s*\{[^}]*border-radius:\s*21px/);
        expect(css).toMatch(/\.focusPomoWrap\s*\{[^}]*padding:\s*0 14px 0 0/);
        expect(css).toMatch(/\.focusPomoSep\s*\{[^}]*width:\s*1px[^}]*height:\s*26px/);
        expect(css).toMatch(/\.focusPomoLabel\s*\{[^}]*width:\s*72px/);
        expect(css).toMatch(/\.focusPomoWrap \.focusSessionBtn\[data-pomo-status="RUNNING"\]\s*\{[^}]*background:\s*var\(--focus-accent\)/);
        expect(css).toMatch(/\.focusPomoDot--active\s*\{[^}]*var\(--focus-accent\)/);
    });
});
