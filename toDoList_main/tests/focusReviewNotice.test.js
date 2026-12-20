// Focus mode's in-overlay "Ready for review" notice: shown when a todo's
// derived phase newly flips to Review on TODO_RUN_STATUS_EVENT, sticky until
// dismissed with ×, stacked (newest three visible, the rest behind a
// "+N more waiting" row), and torn down on exit.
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

import { createFocusMode } from '../src/focusMode.js';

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
function visibleNames() {
    return Array.from(notices())
        .filter((n) => !n.hidden && !n.classList.contains('focusReviewNotice--leaving'))
        .map((n) => n.querySelector('.focusReviewNoticeName').textContent);
}
function moreRow() { return document.querySelector('#focusModeOverlay .focusReviewMore'); }
function flipFive() {
    ['d', 'e'].forEach((id) => items.push({ id, tit: id.toUpperCase() + ' task' }));
    ['a', 'b', 'c', 'd', 'e'].forEach((id) => { phases.set(id, 'accept'); fire(); });
}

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
        expect(n.querySelector('.focusReviewNoticeBar')).toBeNull();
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

    it('stays until dismissed — still present after 60s', () => {
        fm.activate();
        phases.set('a', 'accept');
        fire();
        vi.advanceTimersByTime(60000);
        expect(notices().length).toBe(1);
        expect(notices()[0].classList.contains('focusReviewNotice--leaving')).toBe(false);
    });

    it('clicking the card body does not dismiss it', () => {
        fm.activate();
        phases.set('a', 'accept');
        fire();
        notices()[0].click();
        vi.advanceTimersByTime(1000);
        expect(notices().length).toBe(1);
        expect(notices()[0].classList.contains('focusReviewNotice--leaving')).toBe(false);
    });

    it('five flips show the newest three and a "+2 more waiting" row above them', () => {
        fm.activate();
        flipFive();
        expect(notices().length).toBe(5);
        expect(visibleNames()).toEqual(['Gamma', 'D task', 'E task']);
        const row = moreRow();
        expect(row).not.toBeNull();
        expect(row.hidden).toBe(false);
        expect(row.querySelector('.focusReviewMoreCount').textContent).toBe('+2 more waiting');
        expect(row.querySelector('.focusReviewMoreDismiss').textContent).toBe('Dismiss all');
        expect(row.parentNode.firstElementChild).toBe(row);
    });

    it('dismissing a visible notice surfaces the next older one and updates the count', () => {
        fm.activate();
        flipFive();
        const e = Array.from(notices()).find((n) => n.dataset.todoId === 'e');
        e.querySelector('.focusReviewNoticeClose').click();
        vi.advanceTimersByTime(300);
        expect(visibleNames()).toEqual(['Beta task', 'Gamma', 'D task']);
        expect(moreRow().querySelector('.focusReviewMoreCount').textContent).toBe('+1 more waiting');
        Array.from(notices()).find((n) => n.dataset.todoId === 'd')
            .querySelector('.focusReviewNoticeClose').click();
        vi.advanceTimersByTime(300);
        expect(visibleNames()).toEqual(['Alpha task', 'Beta task', 'Gamma']);
        expect(moreRow().hidden).toBe(true);
    });

    it('Dismiss all clears every notice and the overflow row', () => {
        fm.activate();
        flipFive();
        moreRow().querySelector('.focusReviewMoreDismiss').click();
        vi.advanceTimersByTime(300);
        expect(notices().length).toBe(0);
        expect(moreRow() === null || moreRow().hidden).toBe(true);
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
        vi.advanceTimersByTime(5000);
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
        expect(css).not.toMatch(/focusReviewNoticeBar/);
        expect(css).toMatch(/\.focusReviewMore\[hidden\] \{ display: none; \}/);
    });
});
