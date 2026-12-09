// Focus mode's in-overlay "Ready for review" notice: shown when a todo's
// derived phase newly flips to Review on TODO_RUN_STATUS_EVENT, auto-dismissed,
// manually dismissable, stacked, and torn down on exit.
import { vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const phases = new Map();
const items = [];

vi.mock('../src/phase.js', () => ({
    PHASE: { NONE: 'none', ACCEPT: 'accept', DRAFT: 'draft' },
    derivePhase: (item) => phases.get(item.id) || 'none',
}));
vi.mock('../src/listLogic.js', () => ({
    listLogic: {
        listProjectsArray: () => ['P'],
        listItems: () => items,
    },
}));
vi.mock('../src/inject.js', () => ({
    TODO_RUN_STATUS_EVENT: 'todoapp:todoRunStatusChange',
}));
vi.mock('../src/music.js', () => ({
    ensureMusic: () => null,
    getMusicPlayerFrame: () => null,
}));
vi.mock('../src/pomodoro.js', () => ({
    ensurePomodoro: () => null,
    DEFAULT_DURATIONS: { focus: 1500, short: 300, long: 900 },
    MODE_LABEL: { focus: 'Focus', short: 'Short break', long: 'Long break' },
    POMODORO_MODES: ['focus', 'short', 'long'],
}));

import { createFocusMode, REVIEW_NOTICE_MS } from '../src/focusMode.js';

const EVT = 'todoapp:todoRunStatusChange';
const here = dirname(fileURLToPath(import.meta.url));

function stubDesktop() {
    window.matchMedia = (query) => ({
        matches: query.indexOf('min-width: 1024px') !== -1,
        media: query,
        addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {},
    });
}

function fire() { document.dispatchEvent(new CustomEvent(EVT)); }
function notices() { return document.querySelectorAll('#focusModeOverlay .focusReviewNotice'); }

describe('focus mode review notice', () => {
    let fm;
    beforeEach(() => {
        vi.useFakeTimers();
        stubDesktop();
        phases.clear();
        items.length = 0;
        items.push({ id: 'a', tit: 'Alpha task' }, { id: 'b', tit: 'Beta task' }, { id: 'c', tit: 'Gamma' });
        fm = createFocusMode(document);
    });
    afterEach(() => {
        fm.destroy();
        vi.useRealTimers();
        delete window.matchMedia;
    });

    it('shows a notice inside the overlay when a todo newly flips to Review', () => {
        fm.activate();
        expect(notices().length).toBe(0);
        phases.set('a', 'accept');
        fire();
        const list = notices();
        expect(list.length).toBe(1);
        const n = list[0];
        expect(n.getAttribute('role')).toBe('status');
        expect(n.querySelector('.focusReviewNoticeLabel').textContent).toBe('Ready for review');
        expect(n.querySelector('.focusReviewNoticeName').textContent).toBe('Alpha task');
        expect(n.querySelector('.focusReviewNoticeSub').textContent).toBe('Run finished · moved to Review');
        expect(n.querySelector('.focusReviewNoticeBar')).not.toBeNull();
        expect(n.closest('.focusReviewStack').parentNode.id).toBe('focusModeOverlay');
    });

    it('does not notify for todos already in Review when focus mode opened', () => {
        phases.set('a', 'accept');
        fm.activate();
        fire();
        expect(notices().length).toBe(0);
    });

    it('does not re-notify the same todo on later events', () => {
        fm.activate();
        phases.set('a', 'accept');
        fire();
        fire();
        expect(notices().length).toBe(1);
    });

    it('auto-dismisses after ~4s with a fade', () => {
        fm.activate();
        phases.set('a', 'accept');
        fire();
        vi.advanceTimersByTime(REVIEW_NOTICE_MS);
        expect(notices()[0].classList.contains('focusReviewNotice--leaving')).toBe(true);
        vi.advanceTimersByTime(300);
        expect(notices().length).toBe(0);
    });

    it('closes on the × control', () => {
        fm.activate();
        phases.set('a', 'accept');
        fire();
        notices()[0].querySelector('.focusReviewNoticeClose').click();
        vi.advanceTimersByTime(300);
        expect(notices().length).toBe(0);
    });

    it('stacks a second notice when another todo flips before the first clears', () => {
        fm.activate();
        phases.set('a', 'accept');
        fire();
        vi.advanceTimersByTime(1000);
        phases.set('b', 'accept');
        fire();
        const names = Array.from(notices()).map((n) => n.querySelector('.focusReviewNoticeName').textContent);
        expect(names).toEqual(['Alpha task', 'Beta task']);
    });

    it('tears everything down on exit and ignores events afterwards', () => {
        fm.activate();
        phases.set('a', 'accept');
        fire();
        fm.deactivate();
        expect(document.querySelector('.focusReviewStack')).toBeNull();
        phases.set('b', 'accept');
        fire();
        vi.advanceTimersByTime(REVIEW_NOTICE_MS + 1000);
        expect(document.querySelector('.focusReviewStack')).toBeNull();
    });

    it('notice styling sits above the overlay in the lower-right using theme tokens', () => {
        const css = readFileSync(resolve(here, '../src/style.css'), 'utf8');
        const stack = css.match(/\.focusReviewStack \{[^}]*\}/)[0];
        expect(stack).toMatch(/position: fixed/);
        expect(stack).toMatch(/right: 18px/);
        expect(stack).toMatch(/bottom: 18px/);
        expect(stack).toMatch(/z-index: 10002/);
        const card = css.match(/\.focusReviewNotice \{[^}]*\}/)[0];
        expect(card).toMatch(/var\(--bg-surface\)/);
        expect(card).toMatch(/0\.5px solid var\(--border-bright\)/);
        expect(card).toMatch(/var\(--radius-md\)/);
    });
});
