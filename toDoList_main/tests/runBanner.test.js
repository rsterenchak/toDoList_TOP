import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRunBanner, formatElapsed, selectShownRuns } from '../src/runBanner.js';
import { createMobileUtilitySheet } from '../src/mobileUtilitySheet.js';
import { clearActiveRun, readActiveRun, writeActiveRun } from '../src/runState.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-12-24T12:00:00Z');

let runs;
let selected;
let calls;
let switchResult;
let queueListener;
let documentListeners;

function run(over) {
    return Object.assign({
        id: 'q1',
        projectName: 'Alpha',
        state: 'running',
        createdAt: NOW - 4 * MINUTE,
        startedAt: null,
        correlationId: 'c1',
        todoId: 't1',
        draft: 'Fix the header',
        runUrl: '',
    }, over);
}

function mount() {
    const banner = createRunBanner({
        getInFlightRuns: () => runs,
        onQueueChange(fn) { queueListener = fn; },
        resolveRunTitle: (r) => r.draft,
        readActiveRun,
        getSelectedProjectName: () => selected,
        switchProject(name) {
            calls.push('switch:' + name);
            if (switchResult) selected = name;
            return switchResult;
        },
        openPipeline() { calls.push('open'); },
    });
    document.body.appendChild(banner.el);
    banner.refresh();
    return banner;
}

const text = (b) => b.el.querySelector('.runBannerText').textContent;
const time = (b) => b.el.querySelector('.runBannerTime').textContent;
const breathing = (b) => b.el.querySelector('.runBannerDot').classList.contains('runBannerDot--running');
const showing = (b) => !b.el.hidden && document.body.classList.contains('runBannerShowing');

function setVisibility(state) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    document.body.innerHTML = '';
    document.body.className = '';
    localStorage.clear();
    runs = [];
    selected = 'Alpha';
    calls = [];
    switchResult = true;
    documentListeners = vi.spyOn(document, 'addEventListener');
});

afterEach(() => {
    // The banner lives as long as the page, so it never unhooks itself; without
    // this every earlier test's banner would answer the next one's events.
    documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
    documentListeners.mockRestore();
    delete document.visibilityState;
    vi.useRealTimers();
});

describe('what the banner says', () => {
    it('is hidden with nothing in flight', () => {
        const b = mount();
        expect(b.el.hidden).toBe(true);
        expect(document.body.classList.contains('runBannerShowing')).toBe(false);
    });

    it('names one running run, with a breathing dot and its time', () => {
        runs = [run()];
        const b = mount();
        expect(showing(b)).toBe(true);
        expect(text(b)).toBe('Alpha · Fix the header');
        expect(time(b)).toBe('4m');
        expect(breathing(b)).toBe(true);
    });

    it('marks a queued run, with a still dot', () => {
        runs = [run({ state: 'dispatched', createdAt: NOW - MINUTE })];
        const b = mount();
        expect(time(b)).toBe('queued 1m');
        expect(breathing(b)).toBe(false);
    });

    it('shows the project alone when the run has no title', () => {
        runs = [run({ draft: '' })];
        expect(text(mount())).toBe('Alpha');
    });

    it('lists two runs oldest first, green when either is running', () => {
        runs = [
            run({ id: 'new', projectName: 'Beta', state: 'dispatched', createdAt: NOW - MINUTE }),
            run({ id: 'old' }),
        ];
        const b = mount();
        expect(text(b)).toBe('2 running · Alpha 4m · Beta 1m');
        expect(time(b)).toBe('');
        expect(breathing(b)).toBe(true);
    });

    it('drops a row in flight for more than 90 minutes', () => {
        runs = [run({ createdAt: NOW - 90 * MINUTE })];
        const b = mount();
        expect(time(b)).toBe('1h 30m');
        runs = [run({ createdAt: NOW - 90 * MINUTE - 1 })];
        b.refresh();
        expect(showing(b)).toBe(false);
    });

    it('formats the three elapsed shapes', () => {
        expect(formatElapsed(59 * 1000)).toBe('<1m');
        expect(formatElapsed(-5000)).toBe('<1m');
        expect(formatElapsed(4 * MINUTE)).toBe('4m');
        expect(formatElapsed(59 * MINUTE)).toBe('59m');
        expect(formatElapsed(65 * MINUTE)).toBe('1h 05m');
    });

    it('prefers this device\'s own dispatch time, but only for the same run', () => {
        runs = [run({ createdAt: NOW - 60 * MINUTE })];
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: NOW - 2 * MINUTE });
        const b = mount();
        expect(time(b)).toBe('2m');
        writeActiveRun('Alpha', { correlationId: 'other', dispatchedAt: NOW - 2 * MINUTE });
        expect(time(b)).toBe('1h 00m');
    });

    it('counts from the run\'s real start when this device did not start it', () => {
        runs = [run({ createdAt: NOW - 60 * MINUTE, startedAt: NOW - 5 * MINUTE })];
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: NOW - 2 * MINUTE });
        const b = mount();
        expect(time(b)).toBe('2m');
        clearActiveRun('Alpha');
        expect(time(b)).toBe('5m');
        runs = [run({ createdAt: NOW - 60 * MINUTE, startedAt: null })];
        b.refresh();
        expect(time(b)).toBe('1h 00m');
    });

    it('shows an old row whose run started recently, and orders by that start', () => {
        runs = [run({ createdAt: NOW - 180 * MINUTE })];
        const b = mount();
        expect(showing(b)).toBe(false);
        const restarted = run({ createdAt: NOW - 180 * MINUTE, startedAt: NOW - 4 * MINUTE });
        runs = [restarted];
        queueListener();
        expect(showing(b)).toBe(true);
        expect(time(b)).toBe('4m');
        runs = [restarted, run({ id: 'q2', projectName: 'Beta', createdAt: NOW - 10 * MINUTE })];
        b.refresh();
        expect(text(b)).toBe('2 running · Beta 10m · Alpha 4m');
    });

    it('keeps the time out of its accessible name and is no live region', () => {
        runs = [run()];
        const b = mount();
        expect(b.el.tagName).toBe('BUTTON');
        expect(b.el.getAttribute('aria-label')).toBe('1 run in progress, open Pipeline');
        selected = 'Beta';
        b.refresh();
        expect(b.el.getAttribute('aria-label')).toBe('1 run in progress in Alpha, open Pipeline');
        runs = [run(), run({ id: 'q2', projectName: 'Gamma' })];
        b.refresh();
        expect(b.el.getAttribute('aria-label')).toBe('2 runs in progress, open Pipeline');
        expect(b.el.hasAttribute('aria-live')).toBe(false);
        expect(b.el.hasAttribute('role')).toBe(false);
    });
});

describe('selectShownRuns', () => {
    it('orders by real start, oldest first, and drops what is over 90 minutes', () => {
        const local = run({ id: 'local', createdAt: NOW - 200 * MINUTE });
        const remote = run({ id: 'remote', projectName: 'Beta', correlationId: 'c2', startedAt: NOW - 7 * MINUTE });
        const stale = run({ id: 'stale', projectName: 'Gamma', correlationId: 'c3', createdAt: NOW - 91 * MINUTE });
        const input = [local, stale, remote];
        const read = (name) => (name === 'Alpha' ? { correlationId: 'c1', dispatchedAt: NOW - 3 * MINUTE } : null);
        expect(selectShownRuns(input, read, NOW)).toEqual([
            { run: remote, startedAt: NOW - 7 * MINUTE },
            { run: local, startedAt: NOW - 3 * MINUTE },
        ]);
        expect(input).toEqual([local, stale, remote]);
    });

    it('keeps a run last seen alive within 90 minutes, still timed and ordered by its start', () => {
        const waited = run({ id: 'waited', createdAt: NOW - 95 * MINUTE, aliveAt: NOW - 90 * MINUTE });
        const silent = run({ id: 'silent', createdAt: NOW - 95 * MINUTE, aliveAt: NOW - 91 * MINUTE });
        const fresh = run({ id: 'fresh', createdAt: NOW - 3 * MINUTE, aliveAt: null });
        expect(selectShownRuns([fresh, silent, waited], () => null, NOW)).toEqual([
            { run: waited, startedAt: NOW - 95 * MINUTE },
            { run: fresh, startedAt: NOW - 3 * MINUTE },
        ]);
    });
});

describe('when it repaints', () => {
    it('follows the queue store and this device\'s run changes', () => {
        const b = mount();
        runs = [run({ state: 'dispatched' })];
        queueListener();
        expect(time(b)).toBe('queued 4m');
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: NOW });
        expect(time(b)).toBe('queued <1m');
        clearActiveRun('Alpha');
        expect(time(b)).toBe('queued 4m');
        runs = [];
        queueListener();
        expect(showing(b)).toBe(false);
    });

    it('ticks every 30 seconds only while it shows on a visible page', () => {
        const b = mount();
        const idle = vi.getTimerCount();
        runs = [run()];
        b.refresh();
        expect(vi.getTimerCount()).toBe(idle + 1);
        vi.advanceTimersByTime(MINUTE);
        expect(time(b)).toBe('5m');

        setVisibility('hidden');
        expect(vi.getTimerCount()).toBe(idle);
        vi.setSystemTime(NOW + 10 * MINUTE);
        setVisibility('visible');
        expect(time(b)).toBe('14m');
        expect(vi.getTimerCount()).toBe(idle + 1);

        runs = [];
        b.refresh();
        expect(vi.getTimerCount()).toBe(idle);
    });
});

describe('a tap', () => {
    it('selects the run\'s project first, then opens Pipeline', () => {
        runs = [run({ projectName: 'Beta' })];
        mount().el.click();
        expect(calls).toEqual(['switch:Beta', 'open']);
    });

    it('still opens Pipeline when the switch finds no such project', () => {
        switchResult = false;
        runs = [run({ projectName: 'Beta' })];
        mount().el.click();
        expect(calls).toEqual(['switch:Beta', 'open']);
        expect(selected).toBe('Alpha');
    });

    it('switches nothing for a run in the selected project', () => {
        runs = [run()];
        mount().el.click();
        expect(calls).toEqual(['open']);
    });

    it('switches nothing when two runs show', () => {
        runs = [run({ projectName: 'Beta' }), run({ id: 'q2', projectName: 'Gamma' })];
        mount().el.click();
        expect(calls).toEqual(['open']);
    });
});

describe('sitting on the tab bar', () => {
    it('hides with the bar for the drawer and the no-projects state', () => {
        const base = document.createElement('div');
        const main1 = document.createElement('div');
        const mainList = document.createElement('div');
        document.body.append(base, main1);
        const { refreshTabBarVisibility } = createMobileUtilitySheet({
            base, main1, mainList,
            applyActiveView() {},
        });
        runs = [run()];
        const b = mount();
        base.appendChild(b.el);

        main1.classList.add('sidebar-open');
        refreshTabBarVisibility();
        expect(b.el.classList.contains('hidden-by-drawer')).toBe(true);
        main1.classList.remove('sidebar-open');
        document.body.insertAdjacentHTML('beforeend', '<div id="emptyState" class="emptyStateNoProjects"></div>');
        refreshTabBarVisibility();
        expect(b.el.classList.contains('hidden-by-drawer')).toBe(false);
        expect(b.el.classList.contains('hidden-by-empty')).toBe(true);
    });

    it('is phone only, and only its body class gives it height', () => {
        expect(css).toMatch(/#runBanner\s*\{\s*display:\s*none;\s*\}/);
        expect(css.match(/--run-banner-h:\s*[^;]+;/g)).toEqual(['--run-banner-h: 0px;', '--run-banner-h: 36px;', '--run-banner-h: 0px;']);
        expect(css).toMatch(/@media \(max-width: 1023px\)\s*\{\s*body\.runBannerShowing\s*\{\s*--run-banner-h: 36px;/);
        expect(css).toMatch(/body\.viewportSettling #runBanner\s*\{\s*opacity: 0;/);
    });

    it('gives way to the Pipeline view\'s own Running strip, on the phone', () => {
        const phone = css.match(/@media \(max-width: 1023px\)\s*\{\s*body\.runBannerShowing[\s\S]*?\n\}/)[0];
        // After the rule that raises it, since the two are equally specific.
        expect(phone).toMatch(/--run-banner-h: 36px;\s*\}\s*body\[data-view="pipeline"\]\s*\{\s*--run-banner-h: 0px;/);
        expect(phone).toMatch(/body\[data-view="pipeline"\] #runBanner\s*\{\s*display: none;/);
    });

    it('lifts everything that clears the tab bar', () => {
        ['#mainList', '.understandingReaderNav', '#mobileUpdatePill', '#undoToast',
            '#structureView', '.understandingShelf'].forEach((selector) => {
            const rule = new RegExp(selector + '\\s*\\{[^}]*var\\(--run-banner-h, 0px\\)');
            expect(css, selector).toMatch(rule);
        });
    });

    it('breathes only when motion is allowed', () => {
        const uses = [...css.matchAll(/\.runBannerDot--running[^{}]*\{[^{}]*animation/g)];
        expect(uses).toHaveLength(1);
        // From the nearest @media down to the rule: the block opens, and only
        // whole rules stand between, so the rule is directly inside it.
        const before = css.slice(0, uses[0].index);
        expect(before.slice(before.lastIndexOf('@media')))
            .toMatch(/^@media \(prefers-reduced-motion: no-preference\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*$/);
    });
});
