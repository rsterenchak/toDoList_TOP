// Focus mode's lit controls take the color of the background showing: the overlay
// carries the scene's name in `data-focus-scene`, and style.css turns that (or the
// video class) into one set of accent tokens that every lit rule reads.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { createFocusMode, destroyFocusMode } from '../src/focusMode.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8');

const WHITE = 'rgba(255,255,255,0.9)';

function overlay() {
    return document.getElementById('focusModeOverlay');
}

function open() {
    window.matchMedia = (query) => ({
        matches: query.indexOf('min-width: 1024px') !== -1,
        media: query,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
    });
    const f = createFocusMode(document);
    f.activate();
    return f;
}

// The body of the one rule in style.css whose whole selector is `selector`.
function ruleBody(selector) {
    const start = css.indexOf('\n' + selector + ' {');
    expect(start, selector).toBeGreaterThan(-1);
    expect(css.indexOf('\n' + selector + ' {', start + 1), selector + ' is declared once').toBe(-1);
    return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
}

function sceneSelector(name) {
    return '.focusModeOverlay[data-focus-scene="' + name + '"]';
}

describe('focus mode — the overlay names the scene showing', () => {
    beforeEach(() => {
        localStorage.removeItem('todoapp_focusTheme');
    });
    afterEach(() => {
        destroyFocusMode();
        if (overlay()) overlay().remove();
        const popover = document.getElementById('musicPopover');
        if (popover) popover.remove();
        document.body.classList.remove('focusModeOpen', 'focusVideoOn');
        localStorage.removeItem('todoapp_focusTheme');
        delete window.matchMedia;
    });

    it('is stars by default', () => {
        const f = open();
        expect(overlay().getAttribute('data-focus-scene')).toBe('stars');
        f.destroy();
    });

    it('is stars when the stored scene is invalid', () => {
        localStorage.setItem('todoapp_focusTheme', 'lava');
        const f = open();
        expect(overlay().getAttribute('data-focus-scene')).toBe('stars');
        f.destroy();
    });

    it.each(['matrix', 'rainforest', 'aurora'])('is the stored scene when built: %s', (name) => {
        localStorage.setItem('todoapp_focusTheme', name);
        const f = open();
        expect(overlay().getAttribute('data-focus-scene')).toBe(name);
        f.destroy();
    });

    it('follows each card picked', () => {
        const f = open();
        ['matrix', 'rainforest', 'aurora', 'stars'].forEach((name) => {
            document.querySelector('.focusThemeBtn').click();
            document.querySelector('[data-focus-theme="' + name + '"]').click();
            expect(overlay().getAttribute('data-focus-scene')).toBe(name);
        });
        f.destroy();
    });

    it('keeps the scene name while the video shows and after it is hidden', () => {
        localStorage.setItem('todoapp_focusTheme', 'matrix');
        const popover = document.createElement('div');
        popover.id = 'musicPopover';
        popover.innerHTML = '<div class="musicPlayerWrap"><iframe id="musicPlayerTarget"></iframe></div>';
        document.body.appendChild(popover);
        const f = open();
        const videoBtn = document.querySelector('.focusVideoBtn');
        videoBtn.click();
        expect(overlay().classList.contains('focusModeOverlay--video')).toBe(true);
        expect(overlay().getAttribute('data-focus-scene')).toBe('matrix');
        videoBtn.click();
        expect(overlay().classList.contains('focusModeOverlay--video')).toBe(false);
        expect(overlay().getAttribute('data-focus-scene')).toBe('matrix');
        f.destroy();
    });
});

describe('focus mode — scene accent CSS', () => {
    it('defaults the tokens to the app theme on the overlay', () => {
        const body = ruleBody('.focusModeOverlay');
        expect(body).toContain('--focus-accent: var(--accent);');
        expect(body).toContain('--focus-accent-strong: var(--accent-strong);');
        expect(body).toContain('--focus-accent-soft: var(--accent-soft);');
        expect(body).toContain('--focus-accent-on: #fff;');
        expect(body).toContain('--focus-rf-accent: #7cc79a;');
    });

    it.each([
        ['matrix', 'var(--focus-matrix-glyph)', '#04140a'],
        ['rainforest', 'var(--focus-rf-accent)', '#04140a'],
        ['aurora', 'var(--focus-aurora-teal)', '#03130f'],
    ])('gives the %s scene its own color', (name, color, on) => {
        const body = ruleBody(sceneSelector(name));
        expect(body).toContain('--focus-accent: ' + color + ';');
        expect(body).toContain('--focus-accent-strong: ' + color + ';');
        expect(body).toContain('--focus-accent-soft: ' + color + ';');
        expect(body).toContain('--focus-accent-on: ' + on + ';');
    });

    // Both kinds of rule weigh the same, so only the order lets the video win.
    it('turns the tokens white over the video, after every scene rule', () => {
        const video = '.focusModeOverlay.focusModeOverlay--video';
        const body = ruleBody(video);
        expect(body).toContain('--focus-accent: ' + WHITE + ';');
        expect(body).toContain('--focus-accent-strong: ' + WHITE + ';');
        expect(body).toContain('--focus-accent-soft: ' + WHITE + ';');
        expect(body).toContain('--focus-accent-on: #101010;');
        ['matrix', 'rainforest', 'aurora'].forEach((name) => {
            expect(css.indexOf('\n' + video + ' {')).toBeGreaterThan(css.indexOf('\n' + sceneSelector(name) + ' {'));
        });
    });

    it.each([
        '.focusEqBars span',
        '.focusNowPlaying[aria-expanded="true"]',
        '.focusNowPlaying:focus-visible',
        '.focusVolumeTrack:focus-visible',
        '.focusVolumeFill',
        '.focusVolumeThumb',
        '.focusMuteBtn',
        '.focusMuteBtn:hover',
        '.focusMuteBtn:focus-visible',
        '.focusVolumePopover--muted .focusMuteBtn',
        '.focusSessionBtn:hover',
        '.focusSessionBtn:focus-visible',
        '.focusSessionBtn[data-pomo-status="RUNNING"]',
        '.focusPomoWrap .focusSessionBtn[data-pomo-status="RUNNING"]',
        '.focusPomoStep:hover',
        '.focusPomoStep:focus-visible',
        '.focusPomoDot--active',
        '.focusVideoBtn:hover:not(:disabled)',
        '.focusVideoBtn:focus-visible',
        '.focusVideoBtn[aria-pressed="true"]',
        '.focusThemeBtn:hover,\n.focusThemeBtn[aria-expanded="true"]',
        '.focusThemeBtn:focus-visible',
        '.focusThemeCard:focus-visible',
        '.focusThemeCard--active',
        '.focusExitPill:focus-visible',
    ])('reads the scene tokens, not the app theme, in %s', (selector) => {
        const body = ruleBody(selector);
        expect(body).toContain('var(--focus-accent');
        expect(body).not.toContain('var(--accent');
    });

    it('colors the running timer icon to be read on its fill', () => {
        expect(ruleBody('.focusPomoWrap .focusSessionBtn[data-pomo-status="RUNNING"]'))
            .toContain('color: var(--focus-accent-on);');
    });

    it('leaves the Pipeline chip its fixed green and amber', () => {
        expect(ruleBody('.focusPipeDot--running')).toContain('#2ea043');
        expect(ruleBody('.focusPipeNeed')).toContain('#f0b95a');
        expect(ruleBody('.focusPipeChip.focusPipeChip--needsYou')).toContain('#f0b95a');
    });
});
