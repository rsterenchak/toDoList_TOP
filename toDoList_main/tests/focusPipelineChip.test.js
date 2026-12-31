// Focus mode's Pipeline chip and the read-only list under it: the summary text, the
// ways to open and close the list, its rows and footer, what repaints them, and that
// nothing is left running once focus mode is off.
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

import { createFocusMode, setFocusPipelineSource } from '../src/focusMode.js';
import { ACTIVE_RUN_CHANGE_EVENT } from '../src/runState.js';

const here = dirname(fileURLToPath(import.meta.url));
const MINUTE = 60 * 1000;

function stubDesktop() {
    window.matchMedia = (query) => ({
        matches: query.indexOf('min-width: 1024px') !== -1,
        media: query,
        addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {},
    });
}

const run = (project, title, state, minutesAgo) => ({
    projectName: project,
    title,
    state,
    createdAt: Date.now() - minutesAgo * MINUTE,
    correlationId: project + title,
});
const waiting = (project, title, phase) => ({ project, phase, item: { tit: title } });

function fakeSource() {
    const listeners = new Set();
    return {
        runs: [],
        waiting: [],
        review: 0,
        ready: 0,
        listeners,
        notify: () => listeners.forEach((fn) => fn()),
        getInFlightRuns() { return this.runs; },
        onQueueChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
        resolveRunTitle: (r) => r.title,
        readActiveRun: () => null,
        getWaitingItems() { return this.waiting; },
        countReview() { return this.review; },
        countReady() { return this.ready; },
        openPipeline: vi.fn(),
    };
}

const one = (sel) => document.querySelector('#focusModeOverlay ' + sel);
const chip = () => one('.focusPipeChip');
const isOpen = () => one('.focusPipePanel').classList.contains('focusPipePanel--open');
const rows = () => Array.from(document.querySelectorAll('.focusPipeRow')).map((el) => [
    el.querySelector('.focusPipeState').textContent,
    el.querySelector('.focusPipeText').textContent,
]);
const notes = () => Array.from(document.querySelectorAll('.focusPipeNote')).map((el) => el.textContent);

// jsdom does not turn a key press on a button into a click, so do what a browser does:
// click unless a handler cancelled the key.
function pressKey(el, key) {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    if (el.dispatchEvent(e) && el.tagName === 'BUTTON') el.click();
}
const pressEscape = () => document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
const hover = (type) => one('.focusPipeWrap').dispatchEvent(new MouseEvent(type));

describe('focus mode Pipeline chip', () => {
    let fm;
    let source;
    beforeEach(() => {
        vi.useFakeTimers();
        stubDesktop();
        phases.clear();
        items.length = 0;
        source = fakeSource();
        setFocusPipelineSource(source);
        fm = createFocusMode(document);
    });
    afterEach(() => {
        fm.destroy();
        setFocusPipelineSource(null);
        vi.useRealTimers();
        delete window.matchMedia;
    });

    function fillFour() {
        source.runs = [run('Beta', 'Second', 'queued', 3), run('Alpha', 'First', 'running', 12)];
        source.waiting = [waiting('Gamma', 'Broken', 'stuck'), waiting('Alpha', 'Open PR', 'held')];
    }

    it('builds no chip without a source', () => {
        setFocusPipelineSource(null);
        fm.activate();
        expect(chip()).toBeNull();
        expect(one('.focusPipePanel')).toBeNull();
        fm.deactivate();
    });

    describe('the chip', () => {
        it('says nothing is running, with no amber', () => {
            fm.activate();
            expect(chip().textContent).toBe('Nothing running');
            expect(chip().getAttribute('aria-label')).toBe('Nothing running, open Pipeline summary');
            expect(chip().classList.contains('focusPipeChip--needsYou')).toBe(false);
            expect(one('.focusPipeDot--running')).toBeNull();
        });

        it('counts the queued runs only while none is running', () => {
            source.runs = [run('A', 'x', 'queued', 1), run('B', 'y', 'queued', 2)];
            fm.activate();
            expect(chip().textContent).toBe('2 queued');
            expect(one('.focusPipeDot--running')).toBeNull();
            source.runs.push(run('C', 'z', 'running', 3));
            source.notify();
            expect(chip().textContent).toBe('1 running');
            expect(one('.focusPipeDot--running')).not.toBeNull();
        });

        it('adds what needs you in amber', () => {
            fillFour();
            fm.activate();
            expect(chip().textContent).toBe('1 running · 2 need you');
            expect(one('.focusPipeNeed').textContent).toBe(' · 2 need you');
            expect(chip().classList.contains('focusPipeChip--needsYou')).toBe(true);
            expect(chip().getAttribute('aria-label')).toBe('1 running · 2 need you, open Pipeline summary');
        });

        it('says "needs" when a single entry waits', () => {
            source.waiting = [waiting('Alpha', 'Open PR', 'held')];
            fm.activate();
            expect(chip().textContent).toBe('Nothing running · 1 needs you');
            expect(one('.focusPipeNeed').textContent).toBe(' · 1 needs you');
            expect(chip().getAttribute('aria-label')).toBe('Nothing running · 1 needs you, open Pipeline summary');
        });
    });

    describe('opening and closing the list', () => {
        beforeEach(() => fm.activate());

        it('opens on a click and closes on the second one', () => {
            expect(isOpen()).toBe(false);
            expect(chip().getAttribute('aria-expanded')).toBe('false');
            chip().click();
            expect(isOpen()).toBe(true);
            expect(chip().getAttribute('aria-expanded')).toBe('true');
            chip().click();
            expect(isOpen()).toBe(false);
            expect(chip().getAttribute('aria-expanded')).toBe('false');
        });

        it.each(['Enter', ' '])('opens on the key "%s"', (key) => {
            chip().focus();
            pressKey(chip(), key);
            expect(isOpen()).toBe(true);
            expect(fm.isActive()).toBe(true);
        });

        it('opens on hover and closes when the mouse leaves', () => {
            hover('mouseenter');
            expect(isOpen()).toBe(true);
            hover('mouseleave');
            expect(isOpen()).toBe(false);
        });

        it('a click pins the list that hover opened', () => {
            hover('mouseenter');
            chip().click();
            expect(isOpen()).toBe(true);
            hover('mouseleave');
            expect(isOpen()).toBe(true);
            chip().click();
            expect(isOpen()).toBe(false);
        });

        it.each(['mousedown', 'touchstart'])('closes on an outside %s, not on one inside', (type) => {
            chip().click();
            one('.focusPipeRows').dispatchEvent(new Event(type, { bubbles: true }));
            expect(isOpen()).toBe(true);
            one('.focusScene').dispatchEvent(new Event(type, { bubbles: true }));
            expect(isOpen()).toBe(false);
        });

        it('Escape closes the list first, and only the next one leaves focus mode', () => {
            chip().click();
            one('.focusPipeOpen').focus();
            pressEscape();
            expect(isOpen()).toBe(false);
            expect(fm.isActive()).toBe(true);
            expect(document.activeElement).toBe(chip());
            pressEscape();
            expect(fm.isActive()).toBe(false);
        });
    });

    describe('the list', () => {
        it('lists runs oldest first, then held, then stuck', () => {
            fillFour();
            fm.activate();
            chip().click();
            expect(rows()).toEqual([
                ['Running', 'Alpha · First'],
                ['Queued', 'Beta · Second'],
                ['Held', 'Alpha · Open PR'],
                ['Stuck', 'Gamma · Broken'],
            ]);
            expect(notes()).toEqual([]);
        });

        it('carries the full text as the title of its row', () => {
            const long = 'A title far too long for one line of a list this narrow, so it is cut';
            source.waiting = [waiting('Alpha', long, 'held')];
            fm.activate();
            chip().click();
            expect(one('.focusPipeRow').title).toBe('Alpha · ' + long);
        });

        it('has one line when there is nothing to list', () => {
            fm.activate();
            chip().click();
            expect(rows()).toEqual([]);
            expect(notes()).toEqual(['Nothing running, nothing waiting on you']);
        });

        it('stops at six rows and says how many more there are', () => {
            source.waiting = [1, 2, 3, 4, 5, 6].map((n) => waiting('P', 'Task ' + n, 'stuck'));
            fm.activate();
            chip().click();
            expect(rows().length).toBe(6);
            expect(notes()).toEqual([]);
            source.runs = [run('Q', 'Going', 'running', 1)];
            source.waiting.push(waiting('P', 'Task 7', 'held'));
            source.notify();
            expect(rows().length).toBe(6);
            expect(rows()[0][0]).toBe('Running');
            expect(notes()).toEqual(['+2 more in Pipeline']);
        });

        it.each([
            [3, 5, '3 to accept · 5 ready'],
            [0, 5, '5 ready'],
            [3, 0, '3 to accept'],
            [0, 0, ''],
        ])('the footer for %i to accept and %i ready reads "%s"', (review, ready, text) => {
            source.review = review;
            source.ready = ready;
            fm.activate();
            chip().click();
            expect(one('.focusPipeCounts').textContent).toBe(text);
        });

        it('Open Pipeline leaves focus mode, then opens the view', () => {
            let activeThen = null;
            source.openPipeline.mockImplementation(() => { activeThen = fm.isActive(); });
            fm.activate();
            chip().click();
            one('.focusPipeOpen').click();
            expect(source.openPipeline).toHaveBeenCalledTimes(1);
            expect(activeThen).toBe(false);
            expect(isOpen()).toBe(false);
        });

        it('is read-only: Open Pipeline is its only control', () => {
            fillFour();
            fm.activate();
            chip().click();
            const controls = one('.focusPipePanel').querySelectorAll('button, a, [role="button"], [tabindex]');
            expect(Array.from(controls).map((el) => el.textContent)).toEqual(['Open Pipeline']);
        });

        it('shows no duration anywhere in the overlay', () => {
            fillFour();
            fm.activate();
            chip().click();
            const duration = /<1m|\b\d+\s?m\b|\b\d+h\b|queued \d/;
            const overlay = document.getElementById('focusModeOverlay');
            expect(one('.focusPipeWrap').textContent).not.toMatch(duration);
            overlay.querySelectorAll('[title], [aria-label]').forEach((el) => {
                expect(el.title + ' ' + el.getAttribute('aria-label')).not.toMatch(duration);
            });
        });
    });

    describe('repainting', () => {
        it('repaints chip and open list when the queue changes', () => {
            fm.activate();
            chip().click();
            fillFour();
            source.notify();
            expect(chip().textContent).toBe('1 running · 2 need you');
            expect(rows().length).toBe(4);
        });

        it.each(['todoapp:todoRunStatusChange', ACTIVE_RUN_CHANGE_EVENT])('repaints on %s', (name) => {
            fm.activate();
            fillFour();
            document.dispatchEvent(new CustomEvent(name));
            expect(chip().textContent).toBe('1 running · 2 need you');
        });

        it('drops a run past the cutoff by itself', () => {
            source.runs = [run('A', 'x', 'running', 89.8)];
            fm.activate();
            expect(chip().textContent).toBe('1 running');
            vi.advanceTimersByTime(30 * 1000);
            expect(chip().textContent).toBe('Nothing running');
        });

        it('leaves nothing running once focus mode is off', () => {
            fm.activate();
            chip().click();
            expect(source.listeners.size).toBe(1);
            fm.deactivate();
            expect(source.listeners.size).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
            expect(isOpen()).toBe(false);

            const read = vi.spyOn(source, 'getInFlightRuns');
            document.dispatchEvent(new CustomEvent('todoapp:todoRunStatusChange'));
            document.dispatchEvent(new CustomEvent(ACTIVE_RUN_CHANGE_EVENT));
            vi.advanceTimersByTime(5 * MINUTE);
            expect(read).not.toHaveBeenCalled();
        });

        it('is up to date again, and closed, on the next visit', () => {
            fm.activate();
            chip().click();
            fm.deactivate();
            fillFour();
            fm.activate();
            expect(chip().textContent).toBe('1 running · 2 need you');
            expect(isOpen()).toBe(false);
            expect(document.querySelectorAll('.focusPipeChip').length).toBe(1);
        });
    });

    it('main.js hands focus mode its source once, and focus mode imports none of those modules', () => {
        const read = (name) => readFileSync(resolve(here, '../src/' + name), 'utf8');
        expect(read('main.js').match(/setFocusPipelineSource\(\{/g)).toHaveLength(1);
        expect(read('focusMode.js')).not.toMatch(/from '\.\/(main|agentQueueStore|claudeSheet)\.js'/);
    });
});
