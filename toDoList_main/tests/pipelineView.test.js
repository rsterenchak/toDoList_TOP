import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPipelineView } from '../src/pipelineView.js';
import {
    clearActiveRedeploy, clearActiveRun, readActiveRedeploy, readActiveRun, writeActiveRedeploy, writeActiveRun,
    REDEPLOY_GIVE_UP_MS,
} from '../src/runState.js';
import { initInjectConfig, refreshShippedMarkers, TODO_RUN_STATUS_EVENT } from '../src/inject.js';

// The Pipeline view against stub deps: its Running strip, what waits in other repos, the merged work to accept, the rows it builds from the unrun entries,
// its Finished section, its Repos rows, where the picked repo stands, what each button asks for, and when it repaints. pipelineViewWiring.test.js
// covers the same view inside the real app.

function entry(title, priority, type) {
    return {
        tit: title,
        entryId: 'e-' + title,
        desc: '- [ ] **[' + priority + ']** ' + title + '\n  - Type: ' + type + '\n  - Description: Body of ' + title,
    };
}

let ready;
let stuck;
let reasons;
let held;
let waiting;
let merged;
let linked;
let deps;
let countListener;
let view;
let runs;
let selected;
let active;
let unavailable;
let queueListener;
let checksListener;
let runsListener;
let records;
let targets;
let inTesting;
let storedTargets;
let routes;
let documentListeners;
let windowListeners;

const MINUTE = 60 * 1000;
// The standing's own timer, which runs whenever the selected project has a repo.
const STANDING_TICKER = 1;
const NOW = Date.parse('2026-12-24T12:00:00Z');

function run(over) {
    return Object.assign({
        id: 'q1',
        projectName: 'Alpha',
        state: 'running',
        createdAt: NOW - 4 * MINUTE,
        startedAt: null,
        correlationId: 'c1',
        draft: 'Fix the header',
        runUrl: '',
    }, over);
}

const $ = (sel) => view.el.querySelector(sel);
const titles = () => Array.from(view.el.querySelectorAll('.pipelineRowTitle'), (n) => n.textContent);
const textButtons = () => Array.from(view.el.querySelectorAll('.pipelineRowText'));
const runButtons = () => Array.from(view.el.querySelectorAll('.pipelineBtn--run'));

beforeEach(() => {
    localStorage.clear();
    documentListeners = vi.spyOn(document, 'addEventListener');
    windowListeners = vi.spyOn(window, 'addEventListener');
    runs = [];
    records = [];
    selected = 'Alpha';
    active = true;
    unavailable = false;
    targets = [];
    storedTargets = targets;
    routes = {};
    ready = [entry('First thing', 'HIGH', 'feature'), entry('Second thing', 'LOW', 'bug')];
    stuck = [];
    reasons = {};
    held = [];
    waiting = [];
    merged = [];
    inTesting = 0;
    linked = true;
    deps = {
        getReadyItems: () => ready.slice(),
        getStuckItems: () => stuck.slice(),
        stuckReason: (item) => reasons[item.tit],
        getHeldItems: () => held.slice(),
        heldInfo: (item) => ({ prUrl: 'https://github.com/me/r/pull/76', prNumber: 76, reason: reasons[item.tit] }),
        getWaitingItems: () => waiting.filter((e) => e.project !== selected),
        getReviewItems: () => merged.slice(),
        countInTesting: () => inTesting,
        openTesting: vi.fn(),
        acceptItems: vi.fn(),
        onReadyCount: (fn) => { countListener = fn; },
        openRunDeck: vi.fn(),
        runEntry: vi.fn(),
        isRunLocked: (name) => !!readActiveRedeploy(name),
        isRunGoing: (name) => !!readActiveRun(name) || !!readActiveRedeploy(name),
        hasLinkedRepo: () => linked,
        openInjectSettings: vi.fn(),
        getInFlightRuns: () => runs,
        onQueueChange: (fn) => { queueListener = fn; },
        resolveRunTitle: (r) => r.draft,
        readActiveRun,
        getSelectedProjectName: () => selected,
        switchProject: vi.fn(),
        isActive: () => active,
        onRunningChange: vi.fn(),
        getRunRecords: () => records.slice(),
        buildFinishedRow: vi.fn((record) => {
            const row = document.createElement('div');
            row.className = 'claudeRunRow';
            row.tabIndex = 0;
            row.textContent = record.title + ' ' + record.status;
            return row;
        }),
        onRunsChange: (fn) => { runsListener = fn; },
        refreshShippedMarkers: vi.fn(),
        openAssistant: vi.fn(),
        isAssistantUnavailable: () => unavailable,
        showAssistantUnavailable: vi.fn(),
        getTargets: () => targets,
        reloadTargets: async () => { targets = storedTargets; },
        projectsForTarget: (id) => Object.keys(routes).filter((name) => routes[name] === id),
        countReady: () => 0,
        hasMarkersForRepo: () => true,
        refreshTargetMarkers: vi.fn(),
        getPresentMarkersForRepo: () => [],
        getOpenEntries: () => [],
        wasNeverStarted: () => true,
        fetchUnattended: vi.fn(async () => ({ ok: true, state: 'on' })),
        getShippedItems: () => [],
        listWaiting: () => [],
        listRepoBuilds: () => [],
        listRepoChecks: () => [],
        onTestChecksChange: (fn) => { checksListener = fn; },
    };
    view = createPipelineView(deps);
    document.body.replaceChildren(view.el);
});

// The view lives as long as the page and never unhooks itself.
afterEach(() => {
    documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
    documentListeners.mockRestore();
    windowListeners.mock.calls.forEach(([type, fn]) => window.removeEventListener(type, fn));
    windowListeners.mockRestore();
    delete document.visibilityState;
    vi.useRealTimers();
});

describe('the Running strip', () => {
    const rows = () => Array.from(view.el.querySelectorAll('.pipelineRun'));
    const lines = () => rows().map((r) => [
        r.querySelector('.runBannerText').textContent,
        r.querySelector('.runBannerTime').textContent,
    ]);
    const green = (r) => r.querySelector('.runBannerDot').classList.contains('runBannerDot--running');

    function show(list) {
        runs = list;
        queueListener();
    }

    function setVisibility(state) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
        document.dispatchEvent(new Event('visibilitychange'));
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
    });

    it('sits above Ready and is one quiet line with nothing in flight', () => {
        expect($('.pipelineStanding').nextElementSibling).toBe($('.pipelineRunning'));
        expect($('.pipelineStanding').hidden).toBe(true);
        expect($('.pipelineRunning').textContent).toBe('Nothing running');
        show([run()]);
        expect($('.pipelineRunning').textContent).not.toContain('Nothing running');
        show([]);
        expect($('.pipelineRunning').textContent).toBe('Nothing running');
    });

    it('names each run oldest first, with a green dot only while it runs', () => {
        show([
            run({ id: 'q2', projectName: 'Beta', correlationId: 'c2', state: 'dispatched', createdAt: NOW - 3 * MINUTE }),
            run(),
            run({ id: 'q3', projectName: 'Gamma', correlationId: 'c3', createdAt: NOW, draft: '' }),
        ]);
        expect(lines()).toEqual([
            ['Alpha · Fix the header', '4m'],
            ['Beta · Fix the header', 'queued 3m'],
            ['Gamma', '<1m'],
        ]);
        expect(rows().map(green)).toEqual([true, false, true]);
    });

    it('labels each run Running or Queued ahead of its text, and follows one that starts', () => {
        const labels = () => rows().map((r) => [
            r.classList.contains('pipelineRun--running'),
            r.querySelector('.pipelineRunState').textContent,
        ]);
        const queued = run({ id: 'q2', projectName: 'Beta', correlationId: 'c2', state: 'dispatched', createdAt: NOW });
        show([run(), queued]);
        expect(labels()).toEqual([[true, 'Running'], [false, 'Queued']]);
        rows().forEach((r) => {
            expect(r.querySelector('.pipelineRunState').nextElementSibling).toBe(r.querySelector('.runBannerText'));
        });
        show([run(), Object.assign({}, queued, { state: 'running' })]);
        expect(labels()).toEqual([[true, 'Running'], [true, 'Running']]);

        show([]);
        expect($('.pipelineRunState')).toBeNull();
        writeActiveRun('Alpha', { correlationId: 'b1', dispatchedAt: NOW });
        expect(labels()).toEqual([[true, 'Running']]);
    });

    it('says when it starts and stops listing runs, also while hidden', () => {
        const told = () => deps.onRunningChange.mock.calls.map(([any]) => any);
        expect(told()).toEqual([false]);
        active = false;
        show([run({ projectName: 'Beta' })]);
        expect(told().at(-1)).toBe(true);
        show([]);
        expect(told().at(-1)).toBe(false);
        writeActiveRun('Alpha', { correlationId: 'backlog', dispatchedAt: NOW });
        expect(told().at(-1)).toBe(true);
    });

    it('offers the switch only on another project\'s run', () => {
        show([run(), run({ id: 'q2', projectName: 'Beta', correlationId: 'c2', createdAt: NOW })]);
        const [own, other] = rows();
        expect(own.querySelector('button')).toBeNull();
        own.querySelector('.pipelineRunMain').click();
        expect(deps.switchProject).not.toHaveBeenCalled();
        other.querySelector('button').click();
        expect(deps.switchProject.mock.calls).toEqual([['Beta']]);

        selected = 'Beta';
        view.render();
        expect(rows().map((r) => !!r.querySelector('button'))).toEqual([true, false]);
    });

    it('ends in a GitHub link when the run has a url, which leaves the row alone', () => {
        show([run({ projectName: 'Beta', runUrl: 'https://github.com/me/r/actions/runs/1' })]);
        const link = rows()[0].querySelector('a');
        expect(link.textContent).toBe('GitHub ↗');
        expect(link.getAttribute('href')).toBe('https://github.com/me/r/actions/runs/1');
        expect(link.target).toBe('_blank');
        expect(link.rel).toBe('noopener');
        link.addEventListener('click', (e) => e.preventDefault());
        link.click();
        expect(deps.switchProject).not.toHaveBeenCalled();
        show([run({ projectName: 'Beta' })]);
        expect(rows()[0].querySelector('a')).toBeNull();
    });

    it('shows a Run backlog run, which has no queue row, until it is cleared', () => {
        writeActiveRun('Alpha', { correlationId: 'b1', dispatchedAt: NOW - 2 * MINUTE });
        expect(lines()).toEqual([['Alpha · Run in progress', '2m']]);
        expect(rows()[0].querySelector('button')).toBeNull();
        writeActiveRun('Alpha', { correlationId: 'b1' });
        expect(lines()).toEqual([['Alpha · Run in progress', '']]);

        show([run({ id: 'q2', projectName: 'Beta', correlationId: 'c2' })]);
        expect(lines().map((l) => l[0])).toEqual(['Beta · Fix the header', 'Alpha · Run in progress']);
        show([run()]);
        expect(lines().map((l) => l[0])).toEqual(['Alpha · Fix the header']);
        show([]);
        clearActiveRun('Alpha');
        expect(rows()).toHaveLength(0);
    });

    it('does not bring a settled run back while this device still holds its record', () => {
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: NOW - MINUTE });
        show([run()]);
        expect(lines()).toEqual([['Alpha · Fix the header', '1m']]);
        show([]);
        expect(readActiveRun('Alpha')).not.toBeNull();
        expect($('.pipelineRunning').textContent).toBe('Nothing running');
    });

    it('moves the time in place, keeping focus on the row', () => {
        show([run({ projectName: 'Beta', createdAt: NOW })]);
        const button = rows()[0].querySelector('button');
        button.focus();
        vi.advanceTimersByTime(30 * 1000);
        expect(lines()[0][1]).toBe('<1m');
        vi.advanceTimersByTime(30 * 1000);
        expect(lines()[0][1]).toBe('1m');
        expect(document.activeElement).toBe(button);
    });

    it('ticks only while the view is active, the page visible and a run shows', () => {
        expect(vi.getTimerCount()).toBe(0);
        show([run()]);
        expect(vi.getTimerCount()).toBe(1);
        active = false;
        view.render();
        expect(vi.getTimerCount()).toBe(0);
        queueListener();
        expect(vi.getTimerCount()).toBe(0);
        active = true;
        view.render();
        expect(vi.getTimerCount()).toBe(1);

        setVisibility('hidden');
        expect(vi.getTimerCount()).toBe(0);
        vi.setSystemTime(NOW + 10 * MINUTE);
        setVisibility('visible');
        expect(lines()[0][1]).toBe('14m');
        expect(vi.getTimerCount()).toBe(1);
        show([]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('repaints once the projects have landed', () => {
        runs = [run()];
        document.dispatchEvent(new CustomEvent('listLogicHydrated'));
        expect(rows()).toHaveLength(1);
    });
});

describe('the Ready section', () => {
    it('lists each unrun entry in order, with its chips and the count in the heading', () => {
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 2');
        expect(titles()).toEqual(['First thing', 'Second thing']);
        const chips = Array.from(view.el.querySelectorAll('.pipelineRow'), (row) =>
            Array.from(row.querySelectorAll('.runDeckChip'), (c) => c.textContent));
        expect(chips).toEqual([['HIGH', 'feature'], ['LOW', 'bug']]);
    });

    it('runs its own entry from each Run button, with no dialog', () => {
        expect(runButtons()[1].getAttribute('aria-label')).toBe('Run Second thing');
        expect(runButtons()[1].hasAttribute('aria-haspopup')).toBe(false);
        runButtons()[1].click();
        expect(deps.runEntry.mock.calls.map((c) => c[0])).toEqual([ready[1]]);
        expect(deps.openRunDeck).not.toHaveBeenCalled();
    });

    it('opens the deck on its own entry from each row\'s text', () => {
        textButtons()[1].click();
        expect(deps.openRunDeck).toHaveBeenLastCalledWith(ready[1]);
        textButtons()[0].click();
        expect(deps.openRunDeck).toHaveBeenLastCalledWith(ready[0]);
        expect(deps.runEntry).not.toHaveBeenCalled();
        const text = textButtons()[1];
        expect(text.type).toBe('button');
        expect(text.getAttribute('aria-haspopup')).toBe('dialog');
        expect(text.getAttribute('aria-label')).toBe('Open Second thing in the run deck');
    });

    it('opens the whole deck from the heading button', () => {
        $('.pipelineRunDeckBtn').click();
        expect(deps.openRunDeck).toHaveBeenCalledWith();
    });

    it('repaints when the count listener fires', () => {
        ready = [ready[1], entry('Third thing', 'MEDIUM', 'feature'), ready[0]];
        countListener(3);
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 3');
        expect(titles()).toEqual(['Second thing', 'Third thing', 'First thing']);
        ready = [];
        countListener(0);
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 0');
        expect(titles()).toEqual([]);
    });

    it('keeps focus on a Run button when a pass changes nothing, and still runs the current item', () => {
        runButtons()[1].focus();
        const replaced = entry('Second thing', 'LOW', 'bug');
        ready = [ready[0], replaced]; // a sync swaps the item objects
        countListener(2);
        expect(document.activeElement).toBe(runButtons()[1]);
        document.activeElement.click();
        expect(deps.runEntry.mock.calls[0][0]).toBe(replaced);
    });
});

describe('the section headings', () => {
    it('hold the label and the count in spans of their own, and read as before', () => {
        targets = [{ id: 't1', repo: 'me/one' }, { id: 't2', repo: 'me/two' }];
        records = [{ correlationId: 'r1', title: 'Done', status: 'SHIPPED' }];
        stuck = [entry('Broken thing', 'HIGH', 'bug')];
        view.render();
        const parts = (id) => Array.from($(id).children, (n) => [n.className, n.textContent]);
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 2 · 1 stuck');
        expect(parts('#pipelineReadyTitle')).toEqual([
            ['pipelineTitleLabel', 'Ready'], ['pipelineTitleCount', '2'], ['pipelineStuckCount', ' · 1 stuck'],
        ]);
        expect($('#pipelineFinishedTitle').textContent).toBe('Finished 1');
        expect(parts('#pipelineFinishedTitle')).toEqual([['pipelineTitleLabel', 'Finished'], ['pipelineTitleCount', '1']]);
        expect($('#pipelineReposTitle').textContent).toBe('Repos 2');
        expect(parts('#pipelineReposTitle')).toEqual([['pipelineTitleLabel', 'Repos'], ['pipelineTitleCount', '2']]);
    });
});

describe('the bar under the Ready heading', () => {
    const meter = () => $('.pipelineReadyMeter');
    const segments = () => Array.from(meter().children, (n) => [n.className.replace('pipelineMeter--', ''), n.style.flexGrow]);
    const some = (count, prefix) => Array.from({ length: count }, (_, i) => entry(prefix + i, 'LOW', 'bug'));

    it('sits between the heading and the lock line, out of the accessibility tree', () => {
        const head = $('#pipelineReadyTitle').parentElement;
        expect(head.lastElementChild).toBe(meter());
        expect(head.nextElementSibling).toBe($('.pipelineLocked'));
        expect(meter().getAttribute('aria-hidden')).toBe('true');
    });

    it.each([
        [1, 1, 2, [['stuck', '1'], ['held', '1'], ['ready', '2']]],
        [0, 0, 3, [['ready', '3']]],
        [2, 0, 1, [['stuck', '2'], ['ready', '1']]],
        [0, 2, 0, [['held', '2']]],
        [0, 0, 0, []],
    ])('with %i stuck, %i held and %i ready', (stuckCount, heldCount, readyCount, expected) => {
        stuck = some(stuckCount, 's');
        held = some(heldCount, 'h');
        ready = some(readyCount, 'r');
        view.render();
        expect(segments()).toEqual(expected);
        expect(meter().hidden).toBe(expected.length === 0);
    });

    it('is left alone by a pass that changes nothing', () => {
        const before = meter().firstElementChild;
        countListener(2);
        expect(meter().firstElementChild).toBe(before);
    });
});

describe('starting a run from Ready', () => {
    const words = () => runButtons().map((b) => b.textContent);
    const disabled = () => runButtons().map((b) => b.disabled);
    const lockLine = () => $('.pipelineLocked');
    const hooks = () => deps.runEntry.mock.lastCall[1];

    it('marks the tapped entry and disables every Run button until UNDO', () => {
        const button = runButtons()[1];
        button.click();
        expect(words()).toEqual(['Run', 'Starting…']);
        expect(disabled()).toEqual([true, true]);
        expect(textButtons().map((b) => b.disabled)).toEqual([false, false]);
        expect(lockLine().hidden).toBe(true);
        button.click();
        runButtons()[0].click();
        expect(deps.runEntry).toHaveBeenCalledTimes(1);

        hooks().onUndo();
        expect(words()).toEqual(['Run', 'Run']);
        expect(disabled()).toEqual([false, false]);
        expect(document.activeElement).toBe(button);
        expect(button.getAttribute('aria-label')).toBe('Run Second thing');
    });

    it('follows the entry when the list changes under the countdown', () => {
        runButtons()[1].click();
        ready = [ready[1], entry('Third thing', 'LOW', 'bug')];
        countListener(2);
        expect(words()).toEqual(['Starting…', 'Run']);
        expect(disabled()).toEqual([true, true]);
        hooks().onUndo();
        expect(document.activeElement).toBe(runButtons()[0]);
    });

    it('keeps the other project\'s buttons disabled too, and leaves focus there alone', () => {
        runButtons()[0].click();
        selected = 'Beta';
        ready = [entry('Beta thing', 'LOW', 'bug')];
        view.render();
        expect(words()).toEqual(['Run']);
        expect(disabled()).toEqual([true]);
        textButtons()[0].focus();
        hooks().onUndo();
        expect(disabled()).toEqual([false]);
        expect(document.activeElement).toBe(textButtons()[0]);
    });

    it('leaves focus in a deck that was opened over the countdown', () => {
        runButtons()[0].click();
        const deck = document.createElement('div');
        deck.id = 'runDeckBackdrop';
        document.body.append(deck);
        hooks().onUndo();
        expect(document.activeElement).toBe(document.body);
    });

    it('hands over to the lock once the run has started, then drops the entry', () => {
        runButtons()[0].click();
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: Date.now() });
        hooks().onStarted();
        expect(words()).toEqual(['Run', 'Run']);
        expect(disabled()).toEqual([false, false]);
        expect(lockLine().hidden).toBe(false);
        ready = ready.slice(1);
        countListener(1);
        expect(titles()).toEqual(['Second thing']);
        expect(disabled()).toEqual([false]);
    });

    it('goes back to Run when the dispatch is refused, also at once', () => {
        runButtons()[0].click();
        hooks().onFailed();
        expect(words()).toEqual(['Run', 'Run']);
        expect(disabled()).toEqual([false, false]);
        deps.runEntry.mockImplementation((item, h) => h.onFailed());
        runButtons()[0].click();
        expect(disabled()).toEqual([false, false]);
    });

    it('stays enabled while the project has a run in flight, is locked during a redeploy, and says so', () => {
        expect(lockLine().hidden).toBe(true);
        const text = textButtons()[0];
        text.focus();
        [
            [() => writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: Date.now() }), () => clearActiveRun('Alpha'),
                false, 'A run is going. The next one you start waits its turn.'],
            [() => writeActiveRedeploy('Alpha', { startedAt: Date.now() }), () => clearActiveRedeploy('Alpha'),
                true, 'A redeploy is in progress. Run unlocks when it lands.'],
        ].forEach(([lock, unlock, blocked, line]) => {
            lock();
            expect(disabled()).toEqual([blocked, blocked]);
            expect(lockLine().hidden).toBe(false);
            expect(lockLine().textContent).toBe(line);
            expect($('#pipelineReadyTitle').parentElement.nextElementSibling).toBe(lockLine());
            expect(text.disabled).toBe(false);
            unlock();
            expect(disabled()).toEqual([false, false]);
            expect(lockLine().hidden).toBe(true);
            expect(document.activeElement).toBe(text);
        });
    });

    it('says the next run waits on a queue change alone, for a run from another device', () => {
        let going = true;
        deps.isRunGoing = () => going;
        queueListener();
        expect(disabled()).toEqual([false, false]);
        expect(lockLine().hidden).toBe(false);
        runButtons()[1].click();
        expect(deps.runEntry).toHaveBeenCalledTimes(1);
        going = false;
        queueListener();
        expect(lockLine().hidden).toBe(true);
    });

    it('locks and unlocks on a queue change alone', () => {
        let locked = true;
        deps.isRunLocked = () => locked;
        queueListener();
        expect(disabled()).toEqual([true, true]);
        locked = false;
        queueListener();
        expect(disabled()).toEqual([false, false]);
    });

    it('is not locked by another project\'s run, and shows no reason with nothing to run', () => {
        writeActiveRun('Beta', { correlationId: 'c1', dispatchedAt: Date.now() });
        expect(disabled()).toEqual([false, false]);
        ready = [];
        selected = 'Beta';
        view.render();
        expect(lockLine().hidden).toBe(true);
    });

    it('unlocks on its own once an abandoned redeploy has expired', () => {
        vi.useFakeTimers();
        writeActiveRedeploy('Alpha', { startedAt: Date.now() });
        expect(disabled()).toEqual([true, true]);
        vi.advanceTimersByTime(REDEPLOY_GIVE_UP_MS + 30 * 1000);
        expect(disabled()).toEqual([false, false]);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('stuck entries in Ready', () => {
    const LONG = 'The routine stopped before opening a pull request. '.repeat(8).trim();
    const heading = () => $('#pipelineReadyTitle').textContent;
    const rows = () => Array.from(view.el.querySelectorAll('.pipelineRow'));
    const buttons = () => rows().map((r) => r.querySelector('.pipelineBtn'));
    const words = () => buttons().map((b) => b.textContent);
    const disabled = () => buttons().map((b) => b.disabled);
    const lockLine = () => $('.pipelineLocked');
    const hooks = () => deps.runEntry.mock.lastCall[1];

    beforeEach(() => {
        stuck = [entry('Broken thing', 'HIGH', 'bug')];
        reasons = { 'Broken thing': LONG };
        queueListener();
    });

    it('come first, each with its chip, its reason and Retry', () => {
        expect(titles()).toEqual(['Broken thing', 'First thing', 'Second thing']);
        expect(rows().map((r) => r.classList.contains('pipelineRow--stuck'))).toEqual([true, false, false]);
        expect(Array.from(rows()[0].querySelectorAll('.runDeckChip'), (c) => c.textContent)).toEqual(['HIGH', 'bug', 'Stuck']);
        expect(Array.from(view.el.querySelectorAll('.pipelineRowReason'), (n) => n.textContent)).toEqual([LONG]);
        expect(words()).toEqual(['Retry', 'Run', 'Run']);
        expect(buttons()[0].getAttribute('aria-label')).toBe('Retry Broken thing');
        expect(buttons()[0].classList.contains('pipelineBtn--retry')).toBe(true);
    });

    it('show the chip on an entry that names no priority or type', () => {
        stuck = [{ tit: 'Plain', entryId: 'e-plain', desc: 'Some words.' }];
        reasons = { Plain: 'The run failed.' };
        queueListener();
        expect(Array.from(rows()[0].querySelectorAll('.runDeckChip'), (c) => c.textContent)).toEqual(['Stuck']);
    });

    it('are counted after the ready ones in the heading', () => {
        expect(heading()).toBe('Ready 2 · 1 stuck');
        expect($('.pipelineStuckCount').textContent).toBe(' · 1 stuck');
        stuck = [];
        queueListener();
        expect(heading()).toBe('Ready 2');
        expect($('.pipelineStuckCount')).toBeNull();
    });

    it('unfold and fold the reason on a tap, and never open the deck', () => {
        const text = textButtons()[0];
        expect(text.getAttribute('aria-expanded')).toBe('false');
        expect(text.hasAttribute('aria-haspopup')).toBe(false);
        text.click();
        expect(text.getAttribute('aria-expanded')).toBe('true');
        text.click();
        expect(text.getAttribute('aria-expanded')).toBe('false');
        expect(deps.openRunDeck).not.toHaveBeenCalled();
        textButtons()[1].click();
        expect(deps.openRunDeck).toHaveBeenLastCalledWith(ready[0]);
    });

    it('stand alone with nothing ready, in place of the empty state', () => {
        ready = [];
        countListener(0);
        expect(heading()).toBe('Ready 0 · 1 stuck');
        expect(titles()).toEqual(['Broken thing']);
        expect($('.pipelineRunDeckBtn').disabled).toBe(true);
        expect($('.pipelineSectionBody .pipelineEmpty')).toBeNull();
        expect(lockLine().hidden).toBe(true);
        writeActiveRedeploy('Alpha', { startedAt: Date.now() });
        expect(disabled()).toEqual([true]);
        expect(lockLine().hidden).toBe(false);

        clearActiveRedeploy('Alpha');
        stuck = [];
        queueListener();
        expect($('.pipelineSectionBody .pipelineEmpty').textContent).toBe('Nothing waiting. Injected entries show up here.');
    });

    it('retry through the same path as Run, back to Retry on UNDO', () => {
        const button = buttons()[0];
        button.click();
        expect(deps.runEntry.mock.calls.map((c) => c[0])).toEqual([stuck[0]]);
        expect(words()).toEqual(['Starting…', 'Run', 'Run']);
        expect(button.getAttribute('aria-label')).toBe('Starting Broken thing');
        expect(disabled()).toEqual([true, true, true]);
        hooks().onUndo();
        expect(words()).toEqual(['Retry', 'Run', 'Run']);
        expect(disabled()).toEqual([false, false, false]);
        expect(document.activeElement).toBe(button);
    });

    it('go back to Retry when the run is refused, keeping focus', () => {
        const button = buttons()[0];
        button.focus();
        deps.runEntry.mockImplementation((item, h) => h.onFailed());
        button.click();
        expect(words()).toEqual(['Retry', 'Run', 'Run']);
        expect(disabled()).toEqual([false, false, false]);
        expect(document.activeElement).toBe(button);
    });

    it('take focus back when a dispatch is refused late, unless it has moved on', () => {
        const button = buttons()[0];
        button.click();
        button.blur(); // as a browser does to a focused button that gets disabled
        hooks().onFailed();
        expect(document.activeElement).toBe(button);
        button.click();
        textButtons()[1].focus();
        hooks().onFailed();
        expect(document.activeElement).toBe(textButtons()[1]);
    });

    it('leave once the retry is dispatched, and come back with the new reason', () => {
        const [item] = stuck;
        buttons()[0].click();
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: Date.now() });
        hooks().onStarted();
        expect(words()).toEqual(['Retry', 'Run', 'Run']);
        expect(disabled()).toEqual([false, false, false]);
        stuck = [];
        queueListener();
        expect(titles()).toEqual(['First thing', 'Second thing']);

        clearActiveRun('Alpha');
        stuck = [item];
        reasons = { 'Broken thing': 'Tests failed.' };
        queueListener();
        expect($('.pipelineRowReason').textContent).toBe('Tests failed.');
        expect(disabled()).toEqual([false, false, false]);
    });

    it('are locked together with the ready ones', () => {
        deps.isRunLocked = () => true;
        queueListener();
        expect(disabled()).toEqual([true, true, true]);
        expect(lockLine().hidden).toBe(false);
        deps.isRunLocked = () => false;
        queueListener();
        expect(disabled()).toEqual([false, false, false]);
        buttons()[1].click();
        expect(words()).toEqual(['Retry', 'Starting…', 'Run']);
        expect(disabled()).toEqual([true, true, true]);
    });

    it('keep focus and an open reason until something they show changes', () => {
        const text = textButtons()[0];
        text.click();
        text.focus();
        stuck = [entry('Broken thing', 'HIGH', 'bug')]; // a sync swaps the item objects
        queueListener();
        countListener(2);
        expect(textButtons()[0]).toBe(text);
        expect(text.getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(text);
        reasons = { 'Broken thing': 'Tests failed.' };
        queueListener();
        expect($('.pipelineRowReason').textContent).toBe('Tests failed.');
    });
});

describe('held entries in Ready', () => {
    const heading = () => $('#pipelineReadyTitle').textContent;
    const row = () => $('.pipelineRow--held');
    const link = () => row().querySelector('a');
    const buttons = () => Array.from(view.el.querySelectorAll('.pipelineRow > button.pipelineBtn'));
    const lock = () => writeActiveRedeploy('Alpha', { startedAt: Date.now() });

    beforeEach(() => {
        stuck = [entry('Broken thing', 'HIGH', 'bug')];
        held = [entry('Held thing', 'LOW', 'feature')];
        reasons = { 'Broken thing': 'Tests failed.', 'Held thing': 'Built it and left the PR open.' };
        queueListener();
    });

    it('come between the stuck and the ready ones, each with its chip and its line', () => {
        expect(titles()).toEqual(['Broken thing', 'Held thing', 'First thing', 'Second thing']);
        expect(Array.from(row().querySelectorAll('.runDeckChip'), (c) => c.textContent)).toEqual(['LOW', 'feature', 'Held for review']);
        expect(row().querySelector('.pipelineRowReason').textContent).toBe('Pull request 76 is open. It ships when you merge it.');
        deps.heldInfo = () => ({ prUrl: 'https://github.com/me/r/pull/76', prNumber: null, reason: '' });
        queueListener();
        expect(row().querySelector('.pipelineRowReason').textContent).toBe('Its pull request is open. It ships when you merge it.');
    });

    it('end in a link to the pull request, with nothing to run', () => {
        expect(link().textContent).toBe('Open PR ↗');
        expect(link().getAttribute('href')).toBe('https://github.com/me/r/pull/76');
        expect(link().target).toBe('_blank');
        expect(link().rel).toBe('noopener');
        expect(buttons().map((b) => b.textContent)).toEqual(['Retry', 'Run', 'Run']);
    });

    it('are counted last in the heading, each part only when it is not zero', () => {
        expect(heading()).toBe('Ready 2 · 1 stuck · 1 held');
        expect($('.pipelineHeldCount').textContent).toBe(' · 1 held');
        stuck = [];
        queueListener();
        expect(heading()).toBe('Ready 2 · 1 held');
        held = [];
        queueListener();
        expect(heading()).toBe('Ready 2');
        expect($('.pipelineHeldCount')).toBeNull();
    });

    it('unfold and fold the closing summary on a tap, and never open the deck', () => {
        const text = row().querySelector('.pipelineRowText');
        expect(row().querySelector('.pipelineRowSummary').textContent).toBe('Built it and left the PR open.');
        expect(text.getAttribute('aria-expanded')).toBe('false');
        text.click();
        expect(text.getAttribute('aria-expanded')).toBe('true');
        text.click();
        expect(text.getAttribute('aria-expanded')).toBe('false');
        expect(deps.openRunDeck).not.toHaveBeenCalled();
    });

    it('stand alone in place of the empty state, with no lock line', () => {
        stuck = [];
        ready = [];
        lock();
        expect(heading()).toBe('Ready 0 · 1 held');
        expect(titles()).toEqual(['Held thing']);
        expect($('.pipelineRunDeckBtn').disabled).toBe(true);
        expect($('.pipelineLocked').hidden).toBe(true);
        expect($('.pipelineSectionBody .pipelineEmpty')).toBeNull();
        clearActiveRedeploy('Alpha');
    });

    it('keep their link while Run and Retry are locked, which still find their own rows', () => {
        const before = link();
        lock();
        expect(buttons().map((b) => b.disabled)).toEqual([true, true, true]);
        expect($('.pipelineLocked').hidden).toBe(false);
        expect(link()).toBe(before);
        clearActiveRedeploy('Alpha');
        buttons()[1].click();
        expect(deps.runEntry.mock.lastCall[0]).toBe(ready[0]);
        expect(buttons().map((b) => b.textContent)).toEqual(['Retry', 'Starting…', 'Run']);
        deps.runEntry.mock.lastCall[1].onUndo();
        expect(document.activeElement).toBe(buttons()[1]);
        buttons()[0].click();
        expect(deps.runEntry.mock.lastCall[0]).toBe(stuck[0]);
    });

    it('repaint when their pull request changes, and keep focus while nothing does', () => {
        link().focus();
        held = [entry('Held thing', 'LOW', 'feature')]; // a sync swaps the item objects
        queueListener();
        expect(document.activeElement).toBe(link());
        deps.heldInfo = () => ({ prUrl: 'https://github.com/me/r/pull/80', prNumber: 80, reason: '' });
        queueListener();
        expect(link().getAttribute('href')).toBe('https://github.com/me/r/pull/80');
    });
});

describe('entries that start by themselves', () => {
    const AT = (clock) => Date.parse('2026-12-24T' + clock + 'Z');
    let answer;
    let order;
    let started;
    let known;
    let others;

    const auto = (title) => {
        const item = entry(title, 'HIGH', 'feature');
        item.desc += '\n  - Unattended: yes';
        return item;
    };
    const chips = () => Array.from(view.el.querySelectorAll('.pipelineRow'), (row) =>
        Array.from(row.querySelectorAll('.runDeckChip'), (c) => c.textContent).join(' '));
    const lineEl = () => view.el.querySelector('#pipelineAutoLine');
    // The line with its row's title, or null when no row has it.
    const line = () => lineEl() && [
        lineEl().closest('.pipelineRow').querySelector('.pipelineRowTitle').textContent, lineEl().textContent,
    ];
    const text = () => lineEl() && lineEl().textContent;
    const clock = (time) => new Date(AT(time)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const flush = () => vi.advanceTimersByTimeAsync(0);
    const asked = () => deps.fetchUnattended.mock.calls.map(([t]) => t.repo);

    async function show() {
        view.render();
        await flush();
    }

    function setVisibility(state) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
        document.dispatchEvent(new Event('visibilitychange'));
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(AT('13:05:00'));
        targets = [{ id: 't1', repo: 'me/one' }, { id: 't2', repo: 'me/two' }];
        routes = { Alpha: 't1', Beta: 't2' };
        ready = [auto('Low'), entry('Plain', 'LOW', 'bug'), auto('Top')];
        order = ['e-Plain', 'e-Top', 'e-Low'];
        started = [];
        known = true;
        others = {};
        answer = { ok: true, state: 'on' };
        deps.hasMarkersForRepo = () => known;
        deps.getPresentMarkersForRepo = (repo) => (repo === 'me/one' ? order : []);
        deps.getOpenEntries = (name) => (name === 'Alpha' ? ready : others[name] || []);
        deps.wasNeverStarted = (item) => !started.includes(item.entryId);
        deps.fetchUnattended.mockImplementation(async () => answer);
    });

    it('have the chip last, and only the one higher in TODO.md has the line', async () => {
        await show();
        expect(chips()).toEqual(['HIGH feature Auto', 'LOW bug', 'HIGH feature Auto']);
        expect(line()).toEqual(['Top', 'Starts by itself at ' + clock('13:17:00') + ' or later.']);
        const row = lineEl().parentElement;
        expect(lineEl().previousElementSibling.className).toBe('pipelineRowTitle');
        expect(row.getAttribute('aria-describedby')).toBe('pipelineAutoLine');

        order = ['e-Low', 'e-Top'];
        await show();
        expect(line()[0]).toBe('Low');
        expect(row.hasAttribute('aria-describedby')).toBe(false);
        expect(view.el.querySelectorAll('.pipelineRowText[aria-describedby]')).toHaveLength(1);
    });

    it('get the chip with no priority or type too', async () => {
        ready = [{ tit: 'Bare', entryId: 'e-Top', desc: '- Unattended: yes' }];
        await show();
        expect(chips()).toEqual(['Auto']);
    });

    it('follow the clock with no tap, leaving the row and the focus alone', async () => {
        await show();
        const button = lineEl().parentElement;
        const element = lineEl();
        button.focus();
        const at = async (time) => {
            vi.setSystemTime(AT(time));
            await vi.advanceTimersByTimeAsync(30 * 1000);
            return text().match(/at (.*) or later/)[1];
        };
        expect(await at('13:16:29')).toBe(clock('13:17:00'));
        expect(await at('13:24:30')).toBe(clock('13:17:00'));
        expect(await at('13:31:20')).toBe(clock('13:17:00'));
        expect(await at('13:31:30')).toBe(clock('14:17:00'));
        expect(await at('13:32:30')).toBe(clock('14:17:00'));
        expect(lineEl()).toBe(element);
        expect(element.parentElement).toBe(button);
        expect(document.activeElement).toBe(button);
    });

    it('tick only while the line is on screen', async () => {
        expect(vi.getTimerCount()).toBe(0);
        await show();
        expect(vi.getTimerCount()).toBe(1 + STANDING_TICKER);
        answer = { ok: true, state: 'blocked' };
        setVisibility('hidden');
        expect(vi.getTimerCount()).toBe(0);
        setVisibility('visible');
        await flush();
        expect(lineEl()).toBeNull();
        expect(vi.getTimerCount()).toBe(STANDING_TICKER);
    });

    it.each(['off', 'missing'])('say so when the timer is %s, ahead of any other reason', async (state) => {
        answer = { ok: true, state };
        held = [entry('Parked', 'LOW', 'bug')];
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: Date.now() });
        await show();
        expect(line()).toEqual(['Top', 'Auto runs are off for this repo.']);
    });

    it('wait for a held pull request, then for the current run, then for the clock', async () => {
        held = [entry('Parked', 'LOW', 'bug')];
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: Date.now() });
        await show();
        expect(line()).toEqual(['Top', 'Starts by itself once pull request 76 is merged or closed.']);
        held = [];
        countListener(3);
        expect(text()).toBe('Starts by itself after the current run.');
        clearActiveRun('Alpha');
        expect(text()).toBe('Starts by itself at ' + clock('13:17:00') + ' or later.');
    });

    it('name no number when the held run left none', async () => {
        held = [entry('Parked', 'LOW', 'bug')];
        deps.heldInfo = () => ({ prUrl: 'https://github.com/me/r/pull/76', reason: '' });
        await show();
        expect(text()).toBe('Starts by itself once its open pull request is merged or closed.');
    });

    describe('after a marked entry\'s run has failed', () => {
        const STOPPED = 'Starts by itself once a later run has succeeded.';
        const TIME = () => 'Starts by itself at ' + clock('13:17:00') + ' or later.';
        let rows;
        let shipped;

        // A run of `item`. GitHub numbers its runs in the order they were made.
        const ran = (item, state, runId, over) => {
            rows[item.entryId] = Object.assign({ state, run_id: runId, created_at: '2026-12-24T09:00:00Z' }, over);
            started.push(item.entryId);
            return item;
        };
        const ship = (item, at) => Object.assign(item, { shippedAt: '2026-12-24T' + at + 'Z' });

        beforeEach(() => {
            rows = {};
            shipped = { Alpha: [], Beta: [] };
            stuck = [ran(auto('Broken'), 'failed', 20)];
            deps.getOpenEntries = (name) => (name === 'Alpha' ? stuck.concat(ready) : others[name] || []);
            deps.getEntryRow = (item) => rows[item.entryId] || null;
            deps.getShippedItems = (name) => shipped[name];
        });

        it('say the next one waits for a later run to succeed', async () => {
            await show();
            expect(line()).toEqual(['Top', STOPPED]);
        });

        it('say so for a failure in another project of the repo, and not in another repo', async () => {
            others = { Beta: stuck };
            stuck = [];
            await show();
            expect(text()).toBe(TIME());
            routes = { Alpha: 't1', Beta: 't1' };
            await show();
            expect(line()).toEqual(['Top', STOPPED]);
        });

        it('keep the time when the run ended without a change, or the failed entry is not marked', async () => {
            ran(stuck[0], 'no_change', 20);
            await show();
            expect(text()).toBe(TIME());
            stuck = [ran(entry('By hand', 'LOW', 'bug'), 'failed', 20)];
            await show();
            expect(text()).toBe(TIME());
        });

        it('name a held pull request first, then the current run', async () => {
            held = [entry('Parked', 'LOW', 'bug')];
            writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: Date.now() });
            await show();
            expect(text()).toBe('Starts by itself once pull request 76 is merged or closed.');
            held = [];
            countListener(3);
            expect(text()).toBe('Starts by itself after the current run.');
            clearActiveRun('Alpha');
            expect(text()).toBe(STOPPED);
        });

        it('have the time back once the stuck entry has shipped', async () => {
            await show();
            expect(text()).toBe(STOPPED);
            shipped.Alpha = [ship(ran(stuck[0], 'shipped', 21), '13:00:00')];
            stuck = [];
            queueListener();
            expect(text()).toBe(TIME());
        });

        it('have the time back once a later run has shipped, in any project of the repo', async () => {
            routes = { Alpha: 't1', Beta: 't1' };
            await show();
            shipped.Beta = [ship(ran(entry('Later', 'LOW', 'bug'), 'shipped', 21), '13:00:00')];
            queueListener();
            expect(text()).toBe(TIME());
            // One that fails after that stops the timer again.
            stuck.push(ran(auto('Broken too'), 'failed', 22));
            queueListener();
            expect(text()).toBe(STOPPED);
        });

        it('are not helped by a run that shipped before the failed one, though a retry kept the old row', async () => {
            // The failed row was made at 9:00 and retried after this one shipped.
            shipped.Alpha = [ship(ran(entry('Earlier', 'LOW', 'bug'), 'shipped', 19), '12:00:00')];
            await show();
            expect(text()).toBe(STOPPED);
        });

        it('go by the time for an entry that shipped with the whole backlog, which has no row', async () => {
            ran(stuck[0], 'failed', 20, { updated_at: '2026-12-24T12:00:00Z' });
            shipped.Alpha = [ship(entry('Backlog', 'LOW', 'bug'), '11:00:00')];
            await show();
            expect(text()).toBe(STOPPED);
            ship(shipped.Alpha[0], '12:30:00');
            await show();
            expect(text()).toBe(TIME());
        });
    });

    it.each([
        ['is blocked', { ok: true, state: 'blocked' }],
        ['is in a state the app does not know', { ok: true, state: 'new' }],
        ['could not be read', { ok: false, reason: 'HTTP 500' }],
    ])('show the chip alone when the timer %s', async (_, reply) => {
        answer = reply;
        await show();
        expect(chips()[2]).toBe('HIGH feature Auto');
        expect(lineEl()).toBeNull();
        expect(view.el.textContent).not.toContain('HTTP 500');
    });

    it('show the chip alone until the timer and TODO.md have been read', async () => {
        known = false;
        view.render();
        expect(lineEl()).toBeNull();
        await flush();
        expect(chips()[0]).toBe('HIGH feature Auto');
        expect(lineEl()).toBeNull();
        known = true;
        document.dispatchEvent(new Event(TODO_RUN_STATUS_EVENT));
        expect(line()[0]).toBe('Top');
    });

    it('leave the line out when another project of the repo has the next one', async () => {
        routes = { Alpha: 't1', Beta: 't1' };
        others = { Beta: [auto('Theirs')] };
        order = ['e-Theirs', 'e-Top', 'e-Low'];
        await show();
        expect(chips()[0]).toBe('HIGH feature Auto');
        expect(lineEl()).toBeNull();
        started = ['e-Theirs'];
        await show();
        expect(line()[0]).toBe('Top');
    });

    it('pass over an entry that was started before, which has no chip', async () => {
        started = ['e-Top'];
        await show();
        expect(chips()).toEqual(['HIGH feature Auto', 'LOW bug', 'HIGH feature']);
        expect(line()[0]).toBe('Low');
    });

    it('never have the chip while stuck or held', async () => {
        stuck = [auto('Broken')];
        held = [auto('Parked')];
        ready = [];
        await show();
        expect(chips()).toEqual(['HIGH feature Stuck', 'HIGH feature Held for review']);
        expect(asked()).toEqual([]);
    });

    it('still run by hand, and lose the chip and the line once they have', async () => {
        await show();
        runButtons()[2].click();
        expect(deps.runEntry.mock.calls[0][0]).toBe(ready[2]);
        started = ['e-Top'];
        ready = ready.slice(0, 2);
        deps.runEntry.mock.calls[0][1].onStarted();
        expect(chips()).toEqual(['HIGH feature Auto', 'LOW bug']);
        expect(line()[0]).toBe('Low');
    });

    it('ask for the timer once a visit for each repo with a chip, and again on coming back', async () => {
        await show();
        await show();
        expect(asked()).toEqual(['me/one']);
        selected = 'Beta';
        const mine = ready;
        ready = [entry('Plain', 'LOW', 'bug')];
        await show();
        expect(asked()).toEqual(['me/one']);
        expect(lineEl()).toBeNull();
        selected = 'Alpha';
        ready = mine;
        await show();
        expect(asked()).toEqual(['me/one']);

        active = false;
        await show();
        expect(lineEl()).toBeNull();
        expect(asked()).toHaveLength(1);
        active = true;
        await show();
        expect(asked()).toHaveLength(2);

        setVisibility('hidden');
        answer = { ok: true, state: 'off' };
        setVisibility('visible');
        // The last answer stays up until the new one is in.
        expect(text()).toContain('Starts by itself at');
        await flush();
        expect(asked()).toHaveLength(3);
        expect(text()).toBe('Auto runs are off for this repo.');
    });

    it('drop an answer that a newer question has overtaken', async () => {
        const replies = [];
        deps.fetchUnattended.mockImplementation(() => new Promise((done) => replies.push(done)));
        view.render();
        setVisibility('visible');
        expect(replies).toHaveLength(2);
        replies[1]({ ok: true, state: 'off' });
        await flush();
        replies[0]({ ok: true, state: 'on' });
        await flush();
        expect(text()).toBe('Auto runs are off for this repo.');
    });

    it('ask nothing for a repo that is switched off as a target', async () => {
        targets[0].enabled = false;
        await show();
        expect(chips()[0]).toBe('HIGH feature Auto');
        expect(lineEl()).toBeNull();
        expect(asked()).toEqual([]);
    });
});

describe('the Needs you section', () => {
    const section = () => $('.pipelineWaiting');
    const rows = () => Array.from(section().querySelectorAll('.pipelineRow'));
    const listed = () => rows().map((r) => r.querySelector('.pipelineRowTitle').textContent);
    const chipsOf = (row) => Array.from(row.querySelectorAll('.runDeckChip'), (c) => c.textContent);
    const reasonsOf = (row) => Array.from(row.querySelectorAll('.pipelineRowReason'), (n) => n.textContent);
    const texts = () => rows().map((r) => r.querySelector('.pipelineRowText'));
    const retries = () => Array.from(section().querySelectorAll('.pipelineBtn--retry'));
    const more = () => section().querySelector(':scope > .pipelineBtn');
    const hooks = () => deps.runEntry.mock.lastCall[1];

    const PR = { prUrl: 'https://github.com/me/two/pull/12', prNumber: 12, reason: 'Left the PR open.' };
    const heldIn = (project, title, over) =>
        Object.assign({ item: entry(title, 'LOW', 'feature'), project, phase: 'held' }, PR, over);
    const stuckIn = (project, title, over) =>
        Object.assign({ item: entry(title, 'HIGH', 'bug'), project, phase: 'stuck', prUrl: null, prNumber: null, reason: 'Tests failed.' }, over);

    function show(list) {
        waiting = list;
        queueListener();
    }

    beforeEach(() => {
        targets = [{ id: 't1', repo: 'me/one' }, { id: 't2', repo: 'me/two' }, { id: 't3', repo: 'me/three' }];
        storedTargets = targets;
        routes = { Alpha: 't1', Beta: 't2', Gamma: 't3' };
    });

    it('sits between Running and Ready, and is hidden with nothing to show', () => {
        expect(section().previousElementSibling).toBe($('.pipelineRunning'));
        expect(section().nextElementSibling).toBe($('.pipelineReview'));
        expect(section().hidden).toBe(true);
        expect(section().querySelector('button')).toBeNull(); // nothing for the arrow keys to land on
        show([stuckIn('Beta', 'b1')]);
        expect(section().hidden).toBe(false);
        show([]);
        expect(section().hidden).toBe(true);
        expect(rows()).toEqual([]);
    });

    it('lists held rows first, then stuck ones, each group in the order given, apart from Ready', () => {
        show([stuckIn('Beta', 'b1'), heldIn('Beta', 'b2'), stuckIn('Gamma', 'g1'), heldIn('Gamma', 'g2')]);
        expect(listed()).toEqual(['b2', 'g2', 'b1', 'g1']);
        expect(rows().map((r) => r.className)).toEqual([
            'pipelineRow pipelineRow--held', 'pipelineRow pipelineRow--held',
            'pipelineRow pipelineRow--stuck', 'pipelineRow pipelineRow--stuck',
        ]);
        expect($('#pipelineWaitingTitle').textContent).toBe('Needs you 4 in other repos');
        expect($('#pipelineWaitingTitle .pipelineTitleCount').textContent).toBe('4');
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 2');
    });

    it('gives a held row its chips, its line and the link, and a stuck row its reason and Retry', () => {
        show([heldIn('Beta', 'b1'), stuckIn('Gamma', 'g1')]);
        const [heldRow, stuckRow] = rows();
        expect(chipsOf(heldRow)).toEqual(['Beta', 'LOW', 'feature', 'Held for review']);
        expect(reasonsOf(heldRow)).toEqual(['Pull request 12 is open. It ships when you merge it.']);
        const link = heldRow.querySelector('a');
        expect([link.textContent, link.getAttribute('href'), link.target]).toEqual(['Open PR ↗', PR.prUrl, '_blank']);
        expect(heldRow.querySelector('.pipelineBtn--retry')).toBeNull();

        expect(chipsOf(stuckRow)).toEqual(['Gamma', 'HIGH', 'bug', 'Stuck']);
        expect(reasonsOf(stuckRow)).toEqual(['Tests failed.']);
        expect(retries()[0].textContent).toBe('Retry');
        expect(retries()[0].getAttribute('aria-label')).toBe('Retry g1');
        expect(stuckRow.querySelector('a')).toBeNull();
    });

    it('shows five rows until Show all, and folds back, also on another project', () => {
        const seven = Array.from({ length: 7 }, (_, i) => stuckIn('Beta', 'b' + i));
        show(seven.slice(0, 5));
        expect(more()).toBeNull();
        show(seven);
        expect(rows()).toHaveLength(5);
        expect($('#pipelineWaitingTitle .pipelineTitleCount').textContent).toBe('7');
        expect(more().textContent).toBe('Show all 7');
        expect(more().getAttribute('aria-expanded')).toBe('false');
        const button = more();
        button.focus();
        button.click();
        expect(listed()).toHaveLength(7);
        expect(more().textContent).toBe('Show fewer');
        expect(more().getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(button);
        button.click();
        expect(rows()).toHaveLength(5);

        button.click();
        selected = 'Gamma';
        view.render();
        expect(rows()).toHaveLength(5);
    });

    it('selects its project from a row\'s text, which moves the entry to Ready', () => {
        const mine = stuckIn('Beta', 'b1');
        show([mine, stuckIn('Gamma', 'g1')]);
        deps.switchProject.mockImplementation((name) => {
            selected = name;
            ready = [];
            stuck = [mine.item];
            reasons = { b1: 'Tests failed.' };
            view.render();
        });
        expect(texts()[0].title).toBe('Switch to Beta');
        texts()[0].click();
        expect(deps.switchProject.mock.calls).toEqual([['Beta']]);
        expect(deps.openRunDeck).not.toHaveBeenCalled();
        expect(listed()).toEqual(['g1']);
        expect(titles()).toEqual(['g1', 'b1']);
    });

    it('retries in the row\'s own project, disabling both lists until UNDO', () => {
        show([stuckIn('Beta', 'b1'), stuckIn('Gamma', 'g1')]);
        const button = retries()[1];
        button.click();
        expect(deps.runEntry.mock.calls.map((c) => [c[0], c[2]])).toEqual([[waiting[1].item, 'Gamma']]);
        expect(selected).toBe('Alpha');
        expect(retries().map((b) => b.textContent)).toEqual(['Retry', 'Starting…']);
        expect(button.getAttribute('aria-label')).toBe('Starting g1');
        expect(retries().concat(runButtons()).map((b) => b.disabled)).toEqual([true, true, true, true]);
        hooks().onUndo();
        expect(retries().map((b) => b.textContent)).toEqual(['Retry', 'Retry']);
        expect(retries().concat(runButtons()).map((b) => b.disabled)).toEqual([false, false, false, false]);
        expect(document.activeElement).toBe(button);
    });

    it('is disabled by a start in Ready, which keeps to the selected project', () => {
        show([stuckIn('Beta', 'b1')]);
        runButtons()[0].click();
        expect(deps.runEntry.mock.lastCall[2]).toBeUndefined();
        expect(retries()[0].disabled).toBe(true);
        expect(retries()[0].textContent).toBe('Retry');
        hooks().onFailed();
        expect(retries()[0].disabled).toBe(false);
    });

    it('hands focus to the entry in Ready when its project was selected during the countdown', () => {
        const mine = stuckIn('Beta', 'b1');
        show([mine]);
        retries()[0].click();
        selected = 'Beta';
        stuck = [mine.item];
        view.render();
        const moved = $('.pipelineColumns .pipelineBtn--retry');
        expect(moved.textContent).toBe('Starting…');
        hooks().onUndo();
        expect(document.activeElement).toBe(moved);
    });

    it('is locked by a redeploy in its own project only, and unlocks when that expires', () => {
        vi.useFakeTimers();
        show([stuckIn('Beta', 'b1'), stuckIn('Gamma', 'g1')]);
        writeActiveRun('Beta', { correlationId: 'c1', dispatchedAt: Date.now() });
        expect(retries().map((b) => b.disabled)).toEqual([false, false]);
        writeActiveRedeploy('Beta', { startedAt: Date.now() });
        expect(retries().map((b) => b.disabled)).toEqual([true, false]);
        expect(runButtons().map((b) => b.disabled)).toEqual([false, false]);
        vi.advanceTimersByTime(REDEPLOY_GIVE_UP_MS + 30 * 1000);
        expect(retries().map((b) => b.disabled)).toEqual([false, false]);
        expect(vi.getTimerCount()).toBe(STANDING_TICKER);
    });

    it('keeps unchanged rows, and focus on them, while the rows around them come and go', () => {
        show([stuckIn('Beta', 'b1'), stuckIn('Gamma', 'g1')]);
        const [, kept] = rows();
        const button = retries()[1];
        button.focus();
        const again = stuckIn('Gamma', 'g1'); // a sync swaps the item objects
        show([heldIn('Beta', 'b2'), again]);
        expect(listed()).toEqual(['b2', 'g1']);
        expect(rows()[1]).toBe(kept);
        expect(document.activeElement).toBe(button);
        show([again]);
        expect(document.activeElement).toBe(button);
        button.click();
        expect(deps.runEntry.mock.lastCall[0]).toBe(again.item);
        show([stuckIn('Gamma', 'g1', { reason: 'It timed out.' })]);
        expect(reasonsOf(rows()[0])).toEqual(['It timed out.']);
    });

    it.each([
        ['a filter pass', () => countListener()],
        ['a queue change', () => queueListener()],
        ['a run starting on this device', () => writeActiveRun('Beta', { correlationId: 'c1', dispatchedAt: Date.now() })],
        ['a marker read landing', () => document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT))],
        ['coming back to the app', () => document.dispatchEvent(new Event('visibilitychange'))],
        ['injectTargetsLoaded', () => document.dispatchEvent(new CustomEvent('injectTargetsLoaded'))],
    ])('repaints on %s', (_, signal) => {
        waiting = [stuckIn('Beta', 'b1')];
        signal();
        expect(listed()).toEqual(['b1']);
    });

    it('drops the rows of a repo switched off in settings once the targets are read again', async () => {
        show([stuckIn('Beta', 'b1')]);
        deps.reloadTargets = async () => { waiting = []; };
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        await Promise.resolve();
        await Promise.resolve();
        expect(section().hidden).toBe(true);
    });

});

describe('the merged, not reviewed section', () => {
    const section = () => $('.pipelineReview');
    const line = () => section().querySelector('.pipelineReviewLine');
    const body = () => section().querySelector('#pipelineReviewBody');
    const rows = () => Array.from(section().querySelectorAll('.pipelineRow'));
    const listed = () => rows().map((r) => r.querySelector('.pipelineRowTitle').textContent);
    const texts = () => rows().map((r) => r.querySelector('.pipelineRowText'));
    const accepts = () => rows().map((r) => r.querySelector('.pipelineBtn'));
    const more = () => section().querySelector('.pipelineReviewActions > :first-child');
    const acceptAll = () => section().querySelector('.pipelineReviewActions > :last-child');
    const asked = () => deps.refreshTargetMarkers.mock.calls.map(([t]) => t.repo);

    const PR = { prUrl: 'https://github.com/me/two/pull/12', prNumber: 12 };
    const mergedIn = (project, title, minutesAgo, over) => Object.assign({
        item: Object.assign(entry(title, 'LOW', 'feature'), {
            id: 'i-' + title,
            shippedAt: minutesAgo == null ? null : new Date(NOW - minutesAgo * MINUTE).toISOString(),
        }),
        project,
    }, PR, over);
    const several = (n) => Array.from({ length: n }, (_, i) => mergedIn('Beta', 'b' + i, i));

    function show(list) {
        merged = list;
        queueListener();
    }

    // The view hears an accept the way the app tells it, before acceptItems returns.
    beforeEach(() => {
        deps.acceptItems.mockImplementation((items) => {
            merged = merged.filter((e) => !items.includes(e.item));
            document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));
        });
    });

    it('is one closed line right above Ready, and is gone at zero', () => {
        expect(section().nextElementSibling).toBe($('.pipelineColumns'));
        expect(section().hidden).toBe(true);
        expect(section().querySelector('button')).toBeNull(); // nothing for the arrow keys to land on
        show([mergedIn('Alpha', 'a1', 1), mergedIn('Beta', 'b1', 2), mergedIn('Gamma', 'g1', 3)]);
        expect(section().hidden).toBe(false);
        expect(line().textContent).toBe('3 merged, not reviewed');
        expect(line().getAttribute('aria-expanded')).toBe('false');
        expect(line().getAttribute('aria-controls')).toBe(body().id);
        expect(body().hidden).toBe(true);
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 2');
        show([]);
        expect(section().hidden).toBe(true);
        expect(section().querySelector('button')).toBeNull();
    });

    it('says under it how many changes are in Testing instead, and opens that view', () => {
        const testing = () => $('.pipelineTestingLine');
        expect(testing()).toBeNull();
        inTesting = 3;
        show([mergedIn('Alpha', 'a1', 1)]);
        expect(section().nextElementSibling).toBe(testing());
        expect(testing().textContent).toBe('3 more in Testing');
        expect(line().textContent).toBe('1 merged, not reviewed');
        const before = testing();
        before.focus();
        inTesting = 2;
        show([]);
        expect(section().hidden).toBe(true);
        expect(testing().textContent).toBe('2 more in Testing');
        expect(document.activeElement).toBe(before);
        testing().click();
        expect(deps.openTesting).toHaveBeenCalledTimes(1);
        inTesting = 0;
        show([]);
        expect(testing()).toBeNull();
    });

    it('opens and closes on a tap, and is closed again on the next visit but not on another project', () => {
        show([mergedIn('Beta', 'b1', 1)]);
        line().click();
        expect(line().getAttribute('aria-expanded')).toBe('true');
        expect(body().hidden).toBe(false);
        expect(listed()).toEqual(['b1']);
        line().click();
        expect(body().hidden).toBe(true);

        line().click();
        selected = 'Gamma';
        view.render();
        document.dispatchEvent(new Event('visibilitychange'));
        expect(body().hidden).toBe(false);
        active = false;
        view.render();
        active = true;
        view.render();
        expect(line().getAttribute('aria-expanded')).toBe('false');
        expect(body().hidden).toBe(true);
        expect(deps.acceptItems).not.toHaveBeenCalled();
    });

    it('lists the newest first and those with no time last, each with its project, link and Accept', () => {
        show([
            mergedIn('Alpha', 'undated', null),
            mergedIn('Alpha', 'old', 90),
            mergedIn('Beta', 'new', 1),
            mergedIn('Gamma', 'middle', 30, { prUrl: undefined, prNumber: undefined }),
            mergedIn('Gamma', 'unnumbered', 95, { prNumber: null }),
        ]);
        line().click();
        expect(listed()).toEqual(['new', 'middle', 'old', 'unnumbered', 'undated']);
        expect(rows().map((r) => r.querySelector('.pipelineProjectChip').textContent))
            .toEqual(['Beta', 'Gamma', 'Alpha', 'Gamma', 'Alpha']);
        const links = rows().map((r) => r.querySelector('a'));
        expect(links.map((a) => a && a.textContent)).toEqual(['PR 12 ↗', null, 'PR 12 ↗', 'PR ↗', 'PR 12 ↗']);
        expect([links[0].getAttribute('href'), links[0].target]).toEqual([PR.prUrl, '_blank']);
        expect(links[0].getAttribute('aria-label')).toBe('PR 12 for new');
        expect(accepts().map((b) => b.textContent)).toEqual(Array(5).fill('Accept'));
        expect(accepts()[0].getAttribute('aria-label')).toBe('Accept new');
    });

    it('shows five rows until Show all, and folds back', () => {
        show(several(5));
        line().click();
        expect(more().hidden).toBe(true);
        show(several(7));
        expect(rows()).toHaveLength(5);
        expect(more().textContent).toBe('Show all 7');
        expect(more().getAttribute('aria-expanded')).toBe('false');
        more().focus();
        more().click();
        expect(rows()).toHaveLength(7);
        expect(more().textContent).toBe('Show fewer');
        expect(more().getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(more());
        more().click();
        expect(rows()).toHaveLength(5);
    });

    it('accepts one entry, and focus goes to the next row, then the previous, then the Ready heading', () => {
        show(several(3));
        line().click();
        const [first, middle, last] = merged.map((e) => e.item);
        accepts()[1].click();
        expect(deps.acceptItems.mock.lastCall).toEqual([[middle]]);
        expect(line().textContent).toBe('2 merged, not reviewed');
        expect(listed()).toEqual(['b0', 'b2']);
        expect(document.activeElement).toBe(accepts()[1]);
        accepts()[1].click();
        expect(deps.acceptItems.mock.lastCall).toEqual([[last]]);
        expect(document.activeElement).toBe(accepts()[0]);
        accepts()[0].click();
        expect(deps.acceptItems.mock.lastCall).toEqual([[first]]);
        expect(section().hidden).toBe(true);
        expect(document.activeElement).toBe($('#pipelineReadyTitle'));
        expect($('#pipelineReadyTitle').getAttribute('tabindex')).toBe('-1');
    });

    it('moves focus to the row that takes the fifth place', () => {
        show(several(7));
        line().click();
        accepts()[4].click();
        expect(listed()).toEqual(['b0', 'b1', 'b2', 'b3', 'b5']);
        expect(document.activeElement).toBe(accepts()[4]);
    });

    it('accepts every counted entry, also those not on screen, and UNDO brings the line back', () => {
        const all = several(7);
        show(all);
        line().click();
        expect(acceptAll().textContent).toBe('Accept all 7');
        acceptAll().click();
        expect(deps.acceptItems.mock.calls).toEqual([[all.map((e) => e.item)]]);
        expect(section().hidden).toBe(true);
        expect(document.activeElement).toBe($('#pipelineReadyTitle'));
        show(all);
        expect(line().textContent).toBe('7 merged, not reviewed');
    });

    it('selects a row\'s project from its text, and leaves the selected one alone', () => {
        show([mergedIn('Beta', 'b1', 1), mergedIn('Alpha', 'a1', 2)]);
        line().click();
        texts()[0].click();
        expect(deps.switchProject.mock.calls).toEqual([['Beta']]);
        // The app's own handler would open the name of the selected project for editing.
        texts()[1].click();
        expect(deps.switchProject).toHaveBeenCalledTimes(1);
        rows()[0].querySelector('a').addEventListener('click', (e) => e.preventDefault());
        rows()[0].querySelector('a').click();
        expect(deps.acceptItems).not.toHaveBeenCalled();
    });

    it('keeps unchanged rows, and focus on them, while the rows around them come and go', () => {
        show([mergedIn('Beta', 'b1', 5)]);
        line().click();
        const [kept] = rows();
        const button = accepts()[0];
        button.focus();
        const again = mergedIn('Beta', 'b1', 5); // a sync swaps the item objects
        show([again, mergedIn('Gamma', 'g1', 1)]);
        expect(listed()).toEqual(['g1', 'b1']);
        expect(rows()[1]).toBe(kept);
        expect(document.activeElement).toBe(button);
        button.click();
        expect(deps.acceptItems.mock.lastCall[0][0]).toBe(again.item);
        show([mergedIn('Gamma', 'g1', 1, { prUrl: 'https://github.com/me/three/pull/4', prNumber: 4 })]);
        expect(rows()[0].querySelector('a').textContent).toBe('PR 4 ↗');
    });

    it.each([
        ['a filter pass', () => countListener()],
        ['a queue change', () => queueListener()],
        ['a run starting on this device', () => writeActiveRun('Beta', { correlationId: 'c1', dispatchedAt: Date.now() })],
        ['a marker read landing', () => document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT))],
        ['coming back to the app', () => document.dispatchEvent(new Event('visibilitychange'))],
        ['injectTargetsLoaded', () => document.dispatchEvent(new CustomEvent('injectTargetsLoaded'))],
    ])('repaints on %s', (_, signal) => {
        merged = [mergedIn('Beta', 'b1', 1)];
        signal();
        expect(line().textContent).toBe('1 merged, not reviewed');
    });

    it('drops the entries of a repo switched off in settings once the targets are read again', async () => {
        show([mergedIn('Beta', 'b1', 1)]);
        deps.reloadTargets = async () => { merged = []; };
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        await Promise.resolve();
        await Promise.resolve();
        expect(section().hidden).toBe(true);
    });

    it('re-reads each enabled repo with a project once a visit and on coming back', () => {
        targets = [{ id: 't1', repo: 'me/one' }, { id: 't2', repo: 'me/two' }, { id: 't3', repo: 'me/three' },
            { id: 't4', repo: 'me/off', enabled: false }];
        routes = { Alpha: 't1', Beta: 't2', Delta: 't2', Off: 't4' };
        queueListener();
        view.render();
        expect(asked()).toEqual(['me/one', 'me/two']);

        document.dispatchEvent(new Event('visibilitychange'));
        expect(asked()).toHaveLength(4);

        active = false;
        view.render();
        queueListener();
        document.dispatchEvent(new Event('visibilitychange'));
        expect(asked()).toHaveLength(4);
        active = true;
        view.render();
        expect(asked()).toHaveLength(6);
        routes.Gamma = 't3'; // one linked during the visit
        queueListener();
        expect(asked().slice(4)).toEqual(['me/one', 'me/two', 'me/three']);
    });
});

describe('the Finished section', () => {
    const rows = () => Array.from(view.el.querySelectorAll('.claudeRunRow'));
    const lines = () => rows().map((r) => r.textContent);
    const section = () => $('[aria-labelledby="pipelineFinishedTitle"]');
    const empty = () => section().querySelector('.pipelineEmpty');
    const more = () => section().querySelector(':scope > .pipelineBtn');

    function record(title, status, over) {
        return Object.assign({ entryId: 'e-' + title, correlationId: 'c-' + title, title, status }, over);
    }

    function show(list) {
        records = list;
        runsListener();
    }

    const eight = () => Array.from({ length: 8 }, (_, i) => record('r' + i, 'SHIPPED'));

    it('sits after Ready and lists every run that is over, in the order given', () => {
        expect($('.pipelineColumns').children[1]).toBe(section());
        show([
            record('queued', 'QUEUED'),
            record('going', 'RUNNING'),
            record('new', undefined),
            record('a', 'SHIPPED'),
            record('b', 'FAILED'),
            record('c', 'NOCHANGE'),
            record('d', 'AWAITING'),
            record('lost', 'RUNNING', { unconfirmed: true }),
        ]);
        expect(lines()).toEqual(['a SHIPPED', 'b FAILED', 'c NOCHANGE', 'd AWAITING', 'lost RUNNING']);
        expect($('#pipelineFinishedTitle').textContent).toBe('Finished 5');
        expect(empty().hidden).toBe(true);
        expect(more().hidden).toBe(true);
    });

    it('says so when nothing has run', () => {
        show([record('going', 'RUNNING')]);
        expect($('#pipelineFinishedTitle').textContent).toBe('Finished 0');
        expect(empty().hidden).toBe(false);
        expect(empty().textContent).toBe('No runs yet. Entries you run show up here.');
        expect(more().hidden).toBe(true);
    });

    // jsdom has no matchMedia, so a test names the width it renders at.
    function stubWidth(desktop) {
        const heard = [];
        const query = {
            matches: desktop,
            addEventListener: (_, fn) => { heard.push(fn); },
            change: () => { heard.forEach((fn) => fn()); },
        };
        vi.stubGlobal('matchMedia', vi.fn(() => query));
        view = createPipelineView(deps);
        document.body.replaceChildren(view.el);
        expect(window.matchMedia).toHaveBeenCalledWith('(min-width: 1024px)');
        return query;
    }

    afterEach(() => vi.unstubAllGlobals());

    it('caps the list at five rows until Show all, and folds back', () => {
        stubWidth(false);
        show(eight());
        expect(rows()).toHaveLength(5);
        expect($('#pipelineFinishedTitle').textContent).toBe('Finished 8');
        expect(more().textContent).toBe('Show all 8');
        more().click();
        expect(lines()).toEqual(eight().map((r) => r.title + ' SHIPPED'));
        expect(more().textContent).toBe('Show fewer');
        expect(more().getAttribute('aria-expanded')).toBe('true');
        more().click();
        expect(rows()).toHaveLength(5);

        more().click();
        selected = 'Beta';
        view.render();
        expect(rows()).toHaveLength(5);
    });

    it('lists every run on desktop, and follows a window dragged across 1024px', () => {
        const query = stubWidth(true);
        show(eight());
        expect(lines()).toEqual(eight().map((r) => r.title + ' SHIPPED'));
        expect($('#pipelineFinishedTitle').textContent).toBe('Finished 8');
        expect(more().hidden).toBe(true);

        const first = rows()[0];
        query.matches = false;
        query.change();
        expect(rows()).toHaveLength(5);
        expect(rows()[0]).toBe(first);
        expect(more().hidden).toBe(false);
        expect(more().textContent).toBe('Show all 8');

        query.matches = true;
        query.change();
        expect(rows()).toHaveLength(8);
        expect(more().hidden).toBe(true);
    });

    it('keeps the panels where they are scrolled until the project changes', () => {
        stubWidth(true);
        show(eight());
        const panels = [$('.pipelineSectionBody'), $('.pipelineFinishedList')];
        const scrolled = () => panels.map((p) => p.scrollTop);
        panels.forEach((p) => { p.scrollTop = 40; });
        show(eight());
        expect(scrolled()).toEqual([40, 40]);
        selected = 'Beta';
        view.render();
        expect(scrolled()).toEqual([0, 0]);
    });

    it('takes a run that ships from Running to the top, leaving the other rows alone', () => {
        runs = [run()];
        queueListener();
        show([record('new', 'RUNNING'), record('old', 'NOCHANGE')]);
        const old = rows()[0];
        old.focus();
        runs = [];
        queueListener();
        show([record('new', 'SHIPPED'), record('old', 'NOCHANGE')]);
        expect(view.el.querySelectorAll('.pipelineRun')).toHaveLength(0);
        expect(lines()).toEqual(['new SHIPPED', 'old NOCHANGE']);
        expect(rows()[1]).toBe(old);
    });

    it('keeps a row, and focus on it, while nothing it shows has changed', () => {
        show([record('a', 'NOCHANGE')]);
        const row = rows()[0];
        row.focus();
        // An opened row caches the summary it fetched on its record.
        show([record('a', 'NOCHANGE', { result: 'Nothing to do.' })]);
        expect(rows()[0]).toBe(row);
        expect(document.activeElement).toBe(row);
        show([record('a', 'SHIPPED')]);
        expect(rows()[0]).not.toBe(row);
        const shipped = rows()[0];
        show([record('a', 'SHIPPED', { reverted: true })]);
        expect(rows()[0]).not.toBe(shipped);
    });

    it('rebuilds a row whose record gains its pull request', () => {
        show([record('a', 'SHIPPED'), record('b', 'SHIPPED')]);
        const [a, b] = rows();
        const found = record('a', 'SHIPPED', { pr_number: 1274, pr_url: 'https://github.com/o/r/pull/1274' });
        show([found, record('b', 'SHIPPED')]);
        expect(rows()[0]).not.toBe(a);
        expect(deps.buildFinishedRow).toHaveBeenLastCalledWith(found);
        expect(rows()[1]).toBe(b);
    });

    it('waits while hidden and catches up on the way in', () => {
        active = false;
        show([record('a', 'SHIPPED')]);
        expect(rows()).toHaveLength(0);
        active = true;
        view.render();
        expect(lines()).toEqual(['a SHIPPED']);
    });

    it('re-reads the shipped entries once per visit, project and target change', () => {
        const calls = () => deps.refreshShippedMarkers.mock.calls.map((c) => c[0]);
        expect(calls()).toEqual(['Alpha']);
        view.render();
        expect(calls()).toEqual(['Alpha']);
        selected = 'Beta';
        view.render();
        expect(calls()).toEqual(['Alpha', 'Beta']);
        active = false;
        view.render();
        expect(calls()).toHaveLength(2);
        active = true;
        view.render();
        expect(calls()).toEqual(['Alpha', 'Beta', 'Beta']);
        document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
        expect(calls()).toEqual(['Alpha', 'Beta', 'Beta', 'Beta']);
    });
});

describe('the Assistant button', () => {
    const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');

    it('sits in the Finished heading and opens the assistant', () => {
        const btn = $('#pipelineAssistantBtn');
        expect(btn.parentElement).toBe($('#pipelineFinishedTitle').parentElement);
        expect(btn.textContent).toBe('Assistant');
        expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
        expect(btn.getAttribute('aria-expanded')).toBe('false');
        btn.click();
        expect(deps.openAssistant).toHaveBeenCalledTimes(1);
        expect(deps.showAssistantUnavailable).not.toHaveBeenCalled();
    });

    it('opens nothing and says why while the assistant is unavailable', () => {
        unavailable = true;
        $('#pipelineAssistantBtn').click();
        expect(deps.openAssistant).not.toHaveBeenCalled();
        expect(deps.showAssistantUnavailable).toHaveBeenCalledWith($('#pipelineAssistantBtn'));
    });

    it('is phone only, and dimmed while unavailable', () => {
        const wide = css.slice(css.lastIndexOf('@media', css.indexOf('  #pipelineAssistantBtn { display: none; }')));
        expect(wide).toMatch(/^@media \(min-width: 1024px\) \{/);
        expect(css).toMatch(/body\.claudeUnavailable #pipelineAssistantBtn \{[^}]*opacity: 0\.45;/);
    });
});

describe('the Repos panel', () => {
    const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');
    const chips = () => Array.from(view.el.querySelectorAll('.pipelineRepoChip'));
    const names = () => chips().map((c) => c.querySelector('.pipelineRepoName').textContent);
    const current = () => chips().map((c) => c.getAttribute('aria-current'));
    const dotted = () => chips().map((c) => c.classList.contains('pipelineRepoChip--running'));
    const heading = () => $('#pipelineReposTitle').textContent;
    const manage = () => $('.pipelineManageBtn');
    const target = (id, repo, over) => Object.assign({ id, repo }, over);

    beforeEach(() => {
        targets = [target('t1', 'me/one'), target('t2', 'me/two', { enabled: true }), target('t3', 'org/three')];
        storedTargets = targets;
        routes = { Alpha: 't1', Beta: 't2', Gamma: 't3' };
        view.render();
    });

    it('comes last, with a row for each enabled target in the cache order, and Manage beside its heading', () => {
        targets = targets.concat(target('t4', 'me/off', { enabled: false }));
        view.render();
        expect($('.pipelineViewColumn').lastElementChild).toBe($('.pipelineColumns'));
        expect($('.pipelineColumns').lastElementChild).toBe($('.pipelineRepos'));
        expect(heading()).toBe('Repos 3');
        expect(names()).toEqual(['one', 'two', 'three']);
        expect(chips()[2].title).toBe('org/three');
        expect(manage().textContent).toBe('Manage');
        expect(manage().previousElementSibling).toBe($('#pipelineReposTitle'));
        manage().click();
        expect(deps.openInjectSettings).toHaveBeenCalledTimes(1);
    });

    it('marks the repo of the selected project, and none when it has no repo', () => {
        expect(current()).toEqual(['true', null, null]);
        selected = 'Gamma';
        view.render();
        expect(current()).toEqual([null, null, 'true']);
        selected = 'Unlinked';
        view.render();
        expect(current()).toEqual([null, null, null]);
    });

    it('selects the first project routed to the tapped repo, and keeps focus on the chip', () => {
        routes = { Alpha: 't1', Zeta: 't2', Beta: 't2' };
        deps.switchProject.mockImplementation((name) => { selected = name; view.render(); });
        const chip = chips()[1];
        chip.focus();
        chip.click();
        expect(deps.switchProject.mock.calls).toEqual([['Zeta']]);
        expect(deps.openInjectSettings).not.toHaveBeenCalled();
        expect(current()).toEqual([null, 'true', null]);
        expect(document.activeElement).toBe(chip);
    });

    it('stays put on the current chip, also from the second project routed to it', () => {
        routes = { Alpha: 't1', Beta: 't1' };
        selected = 'Beta';
        view.render();
        expect(current()).toEqual(['true', null, null]);
        chips()[0].click();
        expect(deps.switchProject).not.toHaveBeenCalled();
        expect(deps.openInjectSettings).not.toHaveBeenCalled();
    });

    it('opens Inject settings for a repo no project is routed to', () => {
        routes = { Alpha: 't1' };
        chips()[1].click();
        expect(deps.switchProject).not.toHaveBeenCalled();
        expect(deps.openInjectSettings).toHaveBeenCalledTimes(1);
    });

    it('shows the dot on a repo while a project routed to it has a run in flight', () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        routes = { Alpha: 't1', Beta: 't2', Delta: 't2' };
        expect(dotted()).toEqual([false, false, false]);
        runs = [run({ projectName: 'Delta', state: 'dispatched' })];
        queueListener();
        expect(dotted()).toEqual([false, true, false]);
        expect(chips()[1].querySelector('.agentWorkingMarker')).not.toBeNull();
        expect(chips().map((c) => c.getAttribute('aria-label'))).toEqual(
            ['one, 0 ready', 'two, 0 ready, running', 'three']);
        runs = [];
        queueListener();
        expect(dotted()).toEqual([false, false, false]);
        expect(chips()[1].getAttribute('aria-label')).toBe('two, 0 ready');

        writeActiveRun('Alpha', { correlationId: 'backlog', dispatchedAt: NOW });
        expect(dotted()).toEqual([true, false, false]);
    });

    it('fills in once the targets have loaded', () => {
        targets = targets.slice(0, 2);
        document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
        expect(names()).toEqual(['one', 'two']);
    });

    it('repaints after a target change, once the targets are read again', async () => {
        storedTargets = [target('t1', 'me/one'), target('t2', 'me/two', { enabled: false }), target('t5', 'me/five')];
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        expect(names()).toEqual(['one', 'two', 'three']);
        await Promise.resolve();
        await Promise.resolve();
        expect(heading()).toBe('Repos 2');
        expect(names()).toEqual(['one', 'five']);

        storedTargets = [];
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        await Promise.resolve();
        await Promise.resolve();
        expect(heading()).toBe('Repos 0');
        expect($('.pipelineRepoRow').children).toHaveLength(0);
    });

    it('keeps Manage in the heading from 1280px, and last in the list below that', async () => {
        const queries = {};
        vi.stubGlobal('matchMedia', (text) => {
            queries[text] = queries[text]
                || { matches: true, addEventListener: (_, fn) => { queries[text].change = fn; } };
            return queries[text];
        });
        view = createPipelineView(deps);
        vi.unstubAllGlobals();
        document.body.replaceChildren(view.el);
        const button = $('.pipelineManageBtn');
        const head = $('#pipelineReposTitle').parentElement;
        const inHeading = () => head.lastElementChild === button && !$('.pipelineRepoRow').contains(button);
        const inRow = () => $('.pipelineRepoRow').lastElementChild === button && !head.contains(button);
        const wide = queries['(min-width: 1280px)'];
        const change = async (list) => {
            storedTargets = list;
            document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
            await Promise.resolve();
            await Promise.resolve();
        };

        expect(inHeading()).toBe(true);
        await change(targets.slice(0, 2));
        expect(names()).toEqual(['one', 'two']);
        expect(inHeading()).toBe(true);

        const chip = chips()[0];
        wide.matches = false;
        wide.change();
        expect(inRow()).toBe(true);
        expect(chips()[0]).toBe(chip);
        await change(targets.slice(0, 1));
        expect(names()).toEqual(['one']);
        expect(inRow()).toBe(true);
        expect($('.pipelineRepoFold')).toBeNull();

        wide.matches = true;
        wide.change();
        expect(inHeading()).toBe(true);
        button.click();
        expect(deps.openInjectSettings).toHaveBeenCalledTimes(1);
    });

    it('gives the current row the accent stripe', () => {
        expect(css).toMatch(/\.pipelineRepoChip\[aria-current="true"\] \{[^}]*box-shadow: inset 3px 0 0 var\(--accent\);/);
        expect(css).toMatch(/\.pipelineRepoChip--running \.agentWorkingMarker,[^{]*\{\s*display: inline-block;/);
    });
});

describe('the line about the read of the repos', () => {
    const FAILED_WITH_LIST = 'Couldn\'t reach your account. These are the last repos saved on this device.';
    const FAILED_WITHOUT = 'Couldn\'t reach your account, so your repos can\'t be shown yet.';
    let state;
    let known;
    let endRead;
    const line = () => $('.pipelineRepos [role="status"]');
    const button = () => $('.targetsReadNote button');
    const heading = () => $('#pipelineReposTitle').textContent;
    const chips = () => view.el.querySelectorAll('.pipelineRepoChip');

    function mount(firstState, firstKnown, list) {
        documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
        state = firstState;
        known = firstKnown;
        targets = list || [];
        deps.targetsReadState = () => state;
        deps.targetsLoaded = () => known;
        deps.reloadTargets = vi.fn(() => new Promise((r) => { endRead = r; }));
        view = createPipelineView(deps);
        document.body.replaceChildren(view.el);
    }

    function change(nextState, nextKnown, list) {
        state = nextState;
        known = nextKnown;
        if (list) targets = list;
        document.dispatchEvent(new CustomEvent('injectTargetsReadChanged'));
    }

    it('says each state, right under the chips, and nothing once the list was read', () => {
        mount('reading', false);
        expect(line().textContent).toBe('Loading your repos…');
        expect(button()).toBeNull();
        expect(heading()).toBe('Repos');
        expect($('.pipelineRepoRow').nextElementSibling).toBe($('.targetsReadNote'));

        change('failed', false);
        expect(line().textContent).toBe(FAILED_WITHOUT);
        expect(button().textContent).toBe('Try again');
        expect(heading()).toBe('Repos');
        expect(chips()).toHaveLength(0);

        change('failed', true, [{ id: 't1', repo: 'me/one' }]);
        expect(line().textContent).toBe(FAILED_WITH_LIST);
        expect(button()).toBeTruthy();
        expect(heading()).toBe('Repos 1');
        expect(chips()).toHaveLength(1);

        change('read', true);
        expect(line().textContent).toBe('');
        expect(button()).toBeNull();

        change('read', true, []);
        expect(heading()).toBe('Repos 0');
    });

    it('stays away when the deps are left out', () => {
        expect(line().textContent).toBe('');
        expect(button()).toBeNull();
        expect(heading()).toBe('Repos 0');
    });

    it('leaves the chips and their focus alone when a later read fails', () => {
        mount('read', true, [{ id: 't1', repo: 'me/one' }]);
        const chip = chips()[0];
        chip.focus();
        change('failed', true);
        expect(chips()[0]).toBe(chip);
        expect(document.activeElement).toBe(chip);
        change('read', true);
        expect(document.activeElement).toBe(chip);
    });

    it('reads at once on Try again, and keeps the focus when that failed too', async () => {
        mount('failed', false);
        const status = line().firstChild;
        const btn = button();
        btn.focus();
        btn.click();
        expect(deps.reloadTargets).toHaveBeenCalledTimes(1);
        expect(btn.disabled).toBe(true);
        expect(btn.textContent).toBe('Trying…');
        btn.blur(); // as a browser does with a disabled button
        endRead();
        await new Promise((r) => setTimeout(r));
        expect(btn.disabled).toBe(false);
        expect(btn.textContent).toBe('Try again');
        expect(document.activeElement).toBe(btn);
        // The same text node, so a screen reader has nothing new to say.
        expect(line().firstChild).toBe(status);
    });

    it('does not take the focus back from where it went, and goes once the read is good', async () => {
        mount('failed', true, [{ id: 't1', repo: 'me/one' }]);
        button().focus();
        button().click();
        chips()[0].focus();
        endRead();
        await new Promise((r) => setTimeout(r));
        expect(document.activeElement).toBe(chips()[0]);

        button().click();
        change('read', true);
        endRead();
        await new Promise((r) => setTimeout(r));
        expect($('.targetsReadNote').children).toHaveLength(1);
        expect(line().textContent).toBe('');
        change('failed', true);
        expect(button().textContent).toBe('Try again');
        expect(button().disabled).toBe(false);
    });
});

// The view at a width, which `resize` changes. The one the outer beforeEach built must not
// answer the same events.
function mountAt(width) {
    const queries = {};
    vi.stubGlobal('matchMedia', (text) => {
        const min = Number(text.match(/\d+/)[0]);
        queries[text] = queries[text] || {
            matches: width >= min,
            heard: [],
            addEventListener(_, fn) { this.heard.push(fn); },
        };
        queries[text].min = min;
        return queries[text];
    });
    documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
    view = createPipelineView(deps);
    vi.unstubAllGlobals();
    document.body.replaceChildren(view.el);
    return function resize(to) {
        Object.values(queries).filter((query) => query.matches !== (to >= query.min)).forEach((query) => {
            query.matches = to >= query.min;
            query.heard.forEach((fn) => fn());
        });
    };
}

describe('the rows of repos below 1280px', () => {
    const DAY = 24 * 60 * MINUTE;
    const list = () => Array.from($('.pipelineRepoRow').children, (n) => (
        n.classList.contains('pipelineRepoChip') ? n.querySelector('.pipelineRepoName').textContent : n.textContent));
    const row = (name) => Array.from(view.el.querySelectorAll('.pipelineRepoChip'))
        .find((chip) => chip.querySelector('.pipelineRepoName').textContent === name);
    const fold = () => $('.pipelineRepoFold');
    const order = () => Array.from($('.pipelineViewColumn').children, (n) => n.className);
    let counts;
    let waitingIn;
    let shippedIn;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        targets = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((name) => ({ id: name, repo: 'me/' + name }));
        storedTargets = targets;
        routes = { Alpha: 'one', Beta: 'two', Gamma: 'three', Delta: 'four', Eta: 'five', Zeta: 'six', Theta: 'seven' };
        counts = { Gamma: 2 };
        waitingIn = {};
        shippedIn = {};
        deps.countReady = (name) => counts[name] || 0;
        deps.listWaiting = (name) => waitingIn[name] || [];
        deps.getShippedItems = (name) => shippedIn[name] || [];
        runs = [run({ projectName: 'Eta' })];
    });

    it('are the top of the view, above the standing, and the third panel from 1280px, keeping focus', () => {
        const resize = mountAt(390);
        expect(order().slice(0, 3)).toEqual(['pipelineRepos', 'pipelineStanding', 'pipelineRunning']);
        const chip = row('three');
        chip.focus();
        resize(1300);
        expect(order()[0]).toBe('pipelineStanding');
        expect($('.pipelineColumns').lastElementChild).toBe($('.pipelineRepos'));
        expect(document.activeElement).toBe(chip);
        resize(1279);
        expect(order()[0]).toBe('pipelineRepos');
        expect(document.activeElement).toBe(chip);
        expect(row('three')).toBe(chip);
    });

    it('show the active repos, and fold the others behind one last row', () => {
        mountAt(1024);
        expect(list()).toEqual(['one', 'three', 'five', '4 more repos', 'Manage']);
        expect($('#pipelineReposTitle').textContent).toBe('Repos 7');
        expect(row('five').getAttribute('aria-label')).toBe('five, 0 ready, running');
    });

    it('count a held or stuck entry and a merge of the last 7 days as active', () => {
        waitingIn = { Beta: [{ phase: 'held' }], Delta: [{ phase: 'stuck' }] };
        shippedIn = {
            Zeta: [{ shippedAt: new Date(NOW - 7 * DAY).toISOString() }],
            Theta: [{ shippedAt: new Date(NOW - 7 * DAY - MINUTE).toISOString() }],
        };
        mountAt(390);
        expect(list()).toEqual(['one', 'two', 'three', 'four', 'five', 'six', '1 more repo', 'Manage']);
    });

    it('unfold below the others until the view is left, with the focus on the first', () => {
        mountAt(390);
        expect(fold().getAttribute('aria-expanded')).toBe('false');
        fold().click();
        const all = ['one', 'three', 'five', 'two', 'four', 'six', 'seven', 'Manage'];
        expect(list()).toEqual(all);
        expect(document.activeElement).toBe(row('two'));

        // A repo that turns active meanwhile stays where it is.
        deps.switchProject.mockImplementation((name) => { selected = name; view.render(); });
        row('six').click();
        expect(list()).toEqual(all);
        expect(row('six').getAttribute('aria-current')).toBe('true');

        active = false;
        view.render();
        active = true;
        view.render();
        expect(list()).toEqual(['three', 'five', 'six', '4 more repos', 'Manage']);
    });

    it('are all listed in the panel, in their own order', () => {
        const resize = mountAt(390);
        fold().click();
        resize(1300);
        expect(list()).toEqual(['one', 'two', 'three', 'four', 'five', 'six', 'seven']);
    });

    it('have no fold with every repo active, and follow one that turns quiet', () => {
        targets = storedTargets = targets.slice(0, 1);
        mountAt(390);
        expect(list()).toEqual(['one', 'Manage']);
        targets = storedTargets = targets.concat({ id: 'five', repo: 'me/five' });
        document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
        expect(list()).toEqual(['one', 'five', 'Manage']);
        runs = [];
        queueListener();
        expect(list()).toEqual(['one', '1 more repo', 'Manage']);
    });
});

describe('where the picked repo stands', () => {
    const fact = (i) => view.el.querySelectorAll('.pipelineFactMain')[i];
    const facts = () => Array.from(view.el.querySelectorAll('.pipelineFactMain'), (n) => n.textContent);
    const minutesAgo = (n) => new Date(NOW - n * MINUTE).toISOString();
    const clock = (n) => new Date(NOW - n * MINUTE).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const shippedAt = (n, tit) => ({ tit, entryId: 'e-' + tit, shippedAt: minutesAgo(n) });
    let counts;
    let waitingIn;
    let shippedIn;
    let builds;
    let checks;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        targets = [{ id: 't1', repo: 'me/Anchor_Habits' }, { id: 't2', repo: 'me/site', shape: 'build-pipeline' }];
        storedTargets = targets;
        routes = { Alpha: 't1', Beta: 't1', Gamma: 't2' };
        counts = { Alpha: 1, Beta: 2, Gamma: 5 };
        waitingIn = {};
        shippedIn = { Alpha: [shippedAt(30, 'Newest'), shippedAt(40, 'Second')], Beta: [shippedAt(50, 'Third')] };
        builds = { 'me/Anchor_Habits': [{ build: '68', committed_at: minutesAgo(20), uploaded_at: minutesAgo(10), entry_ids: [] }] };
        checks = { 'me/Anchor_Habits': [{ result: 'works', testedOn: 'simulator' }, { result: null }] };
        deps.countReady = (name) => counts[name] || 0;
        deps.listWaiting = (name) => waitingIn[name] || [];
        deps.getShippedItems = (name) => shippedIn[name] || [];
        deps.listRepoBuilds = (repo) => builds[repo] || [];
        deps.listRepoChecks = (repo) => checks[repo] || [];
        runs = [run()];
        view.render();
    });

    it('is the first thing in the view, with five facts over every project of the repo', () => {
        expect($('.pipelineViewColumn').firstElementChild).toBe($('.pipelineStanding'));
        expect($('#pipelineStandingTitle').textContent).toBe('Anchor_Habits where it stands');
        expect(facts()).toEqual([
            'Now Running Fix the header · 4m · 3 ready',
            'Held 0 held',
            'Merged 3 in 24 h · last ' + clock(30),
            'Build 68 ' + clock(10) + ' · holds every merge',
            'Tested 0 phone · 1 simulator · 1 not tried',
        ]);
        expect(fact(0).title).toBe('Fix the header');
        expect(fact(2).title).toBe('Newest');
        expect(fact(0).querySelector('.pipelineRunState').textContent).toBe('Running');
        expect(fact(0).parentElement.classList.contains('pipelineFact--running')).toBe(true);
    });

    it('follows the selected project to its repo, and is gone with its button on one with none', () => {
        selected = 'Gamma';
        view.render();
        expect($('#pipelineStandingTitle').textContent).toBe('site where it stands');
        expect(facts()).toEqual([
            'Now Nothing running · 5 ready', 'Held 0 held', 'Merged None yet', 'Live Live after each merge', 'Tested Nothing to test',
        ]);
        selected = 'Unlinked';
        view.render();
        expect($('.pipelineStanding').hidden).toBe(true);
        expect($('.pipelineStanding').children).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(1); // the Running strip's
        selected = 'Alpha';
        view.render();
        expect(facts()[1]).toBe('Held 0 held');
    });

    it('marks what is held, stuck or not in the build, and counts the repo\'s own unreviewed merges', () => {
        waitingIn = { Alpha: [{ phase: 'stuck' }], Beta: [{ phase: 'held', endedAt: minutesAgo(185) }] };
        builds['me/Anchor_Habits'][0].committed_at = minutesAgo(45);
        checks = {};
        merged = [{ item: entry('M1', 'LOW', 'bug'), project: 'Beta' }, { item: entry('M2', 'LOW', 'bug'), project: 'Gamma' }];
        queueListener();
        expect(facts().slice(1)).toEqual([
            'Held 1 held · oldest 3 h · 1 stuck',
            'Merged 3 in 24 h · last ' + clock(30),
            'Build 68 ' + clock(10) + ' · 2 merged after it',
            'Tested 1 merged, not reviewed',
        ]);
        expect(fact(1).querySelector('.pipelineFactWords').dataset.tone).toBe('amber');
        expect(fact(3).querySelector('.pipelineFactTail').dataset.tone).toBe('amber');
        expect($('.pipelineFactMeter').hidden).toBe(true);
    });

    it('leaves the ready count out until the repo has been read', () => {
        deps.hasMarkersForRepo = () => false;
        view.render();
        expect(facts()[0]).toBe('Now Running Fix the header · 4m');
    });

    it('opens Testing from the last fact, whose bar shows the shares', () => {
        const button = fact(4);
        expect(Array.from(view.el.querySelectorAll('.pipelineStanding button'))).toEqual([fact(1), button]);
        expect(button.getAttribute('aria-label')).toBe('Tested: 0 phone · 1 simulator · 1 not tried, open Testing');
        button.click();
        expect(deps.openTesting).toHaveBeenCalledTimes(1);
        const segments = () => Array.from($('.pipelineFactMeter').children, (n) => [n.className, n.style.flexGrow]);
        expect(segments()).toEqual([['pipelineFactMeter--simulator', '1'], ['pipelineFactMeter--untried', '1']]);
    });

    it('repaints in place on a new mark, keeping the focus', () => {
        const button = fact(4);
        button.focus();
        checks = { 'me/Anchor_Habits': [{ result: 'works', testedOn: 'simulator' }, { result: 'works', testedOn: 'phone' }] };
        checksListener();
        expect(facts()[4]).toBe('Tested 1 phone · 1 simulator · 0 not tried');
        expect(fact(4)).toBe(button);
        expect(document.activeElement).toBe(button);
    });

    it.each([
        ['a filter pass', () => countListener()],
        ['a queue change', () => queueListener()],
        ['a marker read landing', () => document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT))],
        ['listLogicRemoteChange', () => document.dispatchEvent(new CustomEvent('listLogicRemoteChange'))],
    ])('repaints on %s', (_, signal) => {
        shippedIn.Alpha = [shippedAt(1, 'Just now')].concat(shippedIn.Alpha);
        signal();
        expect(facts()[2]).toBe('Merged 4 in 24 h · last ' + clock(1));
    });

    it('moves its times once a minute, only while the view is on screen and visible', () => {
        runs = [];
        waitingIn = { Alpha: [{ phase: 'held', endedAt: minutesAgo(10) }] };
        view.render();
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(MINUTE);
        expect(facts()[1]).toBe('Held 1 held · oldest 11 min');

        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        expect(vi.getTimerCount()).toBe(0);
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
        active = false;
        view.render();
        vi.advanceTimersByTime(2 * MINUTE);
        expect(facts()[1]).toBe('Held 1 held · oldest 11 min');
        active = true;
        view.render();
        expect(facts()[1]).toBe('Held 1 held · oldest 13 min');
    });

    it('takes names as text', () => {
        runs = [run({ draft: '<img src=x>' })];
        targets[0].repo = 'me/<b>bold</b>';
        view.render();
        expect($('.pipelineStanding').querySelector('img, b')).toBeNull();
        expect(facts()[0]).toContain('Running <img src=x>');
    });
});

describe('how many runs were held first', () => {
    const DAY = 24 * 60 * MINUTE;
    const iso = (ms) => new Date(ms).toISOString();
    const held = () => view.el.querySelectorAll('.pipelineFactMain')[1];
    const facts = () => Array.from(view.el.querySelectorAll('.pipelineFactMain'), (n) => n.textContent);
    const sum = () => ($('.pipelineWeekSum').hidden ? null : $('.pipelineWeekSum').textContent);
    const row = (name) => Array.from(view.el.querySelectorAll('.pipelineRepoChip'))
        .find((chip) => chip.querySelector('.pipelineRepoName').textContent === name);
    const bar = (name) => Array.from(row(name).querySelectorAll('.pipelineRepoWeekBar > span'), (n) => [n.className, n.style.flexGrow]);
    const asked = () => deps.readHistory.mock.calls.map(([t, days]) => t.repo + ' ' + days);
    let waitingIn;
    let out; // the reads on their way, as { repo, resolve }

    function pastRun(endedAt, mergedAt, over) {
        const pull = { number: 1, state: mergedAt === null ? 'open' : 'closed', merged_at: mergedAt === null ? null : iso(mergedAt) };
        return Object.assign({ status: 'completed', conclusion: 'success', ended_at: iso(endedAt), pulls: [pull] }, over);
    }
    // `merged` runs that merged by themselves and one held for each of `waits`, in minutes.
    function answer(merged, waits) {
        const at = NOW - DAY;
        return {
            ok: true,
            runs: Array.from({ length: merged }, () => pastRun(at, at))
                .concat(waits.map((wait) => pastRun(at, wait === null ? null : at + wait * MINUTE))),
        };
    }
    const WEEK = answer(13, [1, 1, 2, 2, 2, 3, 3, 3, 4, 5, 8, 10, 20, 40, 60]);

    async function settle(value) {
        out.shift().resolve(value);
        await vi.advanceTimersByTimeAsync(0);
    }

    function setVisibility(state) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
        document.dispatchEvent(new Event('visibilitychange'));
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        // The view the outer beforeEach built would ask as well on coming back to the window.
        windowListeners.mock.calls.forEach(([type, fn]) => window.removeEventListener(type, fn));
        out = [];
        waitingIn = {};
        targets = ['one', 'two', 'three', 'quiet'].map((name) => ({ id: name, repo: 'me/' + name }));
        storedTargets = targets;
        routes = { Alpha: 'one', Beta: 'two', Gamma: 'three', Delta: 'quiet' };
        deps.countReady = (name) => ({ Beta: 2, Gamma: 1 })[name] || 0;
        deps.listWaiting = (name) => waitingIn[name] || [];
        deps.openResults = vi.fn();
        deps.readHistory = vi.fn((target) => new Promise((resolve) => { out.push({ repo: target.repo, resolve }); }));
    });

    it('is absent while it is being read, and the facts are all there', async () => {
        mountAt(390);
        const before = ['Now Nothing running · 0 ready', 'Held 0 held', 'Merged None yet', 'Build No build recorded', 'Tested Nothing to test'];
        expect(facts()).toEqual(before);
        expect($('.pipelineWeek')).toBeNull();
        expect($('.pipelineRepoWeek')).toBeNull();
        expect(sum()).toBeNull();
        await settle({ ok: false, reason: 'No' });
        expect(facts()).toEqual(before);
        expect(sum()).toBeNull();
        expect(view.el.textContent).not.toContain('No runs this week');
    });

    it('is on the Held fact, with how long they waited and a column a day', async () => {
        mountAt(1300);
        await settle(WEEK);
        expect(held().textContent).toBe('Held 0 held · 54% held first 15 of 28 runs waited 3 min, longest 1 h');
        expect(held().querySelector('.pipelineWeekShare').textContent).toBe('54% held first');
        const days = Array.from(held().querySelectorAll('.pipelineWeekDay'), (day) => (
            Array.from(day.children, (n) => [n.className, parseFloat(n.style.height).toFixed(1)])));
        expect(days).toHaveLength(7);
        expect(days[5]).toEqual([['pipelineWeek--held', '53.6'], ['pipelineWeek--merged', '46.4']]);
        expect(days.filter((day) => !day.length)).toHaveLength(6);
        expect(held().querySelector('.pipelineWeekDays').getAttribute('aria-hidden')).toBe('true');
    });

    it('takes what is held now from the entries, not from the history', async () => {
        waitingIn = { Alpha: [{ phase: 'held', endedAt: iso(NOW - 185 * MINUTE) }, { phase: 'stuck' }] };
        mountAt(390);
        await settle(answer(1, [null, null, null]));
        expect(held().textContent).toBe('Held 1 held · oldest 3 h · 1 stuck · 75% held first 3 of 4 runs');
        expect(sum()).toBe('7 days: 75% held first · 1 held now');
    });

    it('counts a held pull request from the end of the last run on it, not from its row', async () => {
        const on = (number, hoursAgo, over) => (
            pastRun(NOW - hoursAgo * 60 * MINUTE, null, { pulls: [{ number, state: 'open', merged_at: null }], ...over }));
        waitingIn = { Alpha: [{ phase: 'held', prNumber: 7, endedAt: iso(NOW - MINUTE) }] };
        mountAt(390);
        expect(held().textContent).toBe('Held 1 held · oldest 1 min');
        await settle({
            ok: true,
            runs: [on(8, 40), on(7, 9), on(7, 5), on(7, 20), on(7, 1, { status: 'in_progress' }), on(7, 1, { ended_at: null })],
        });
        expect(held().textContent).toContain('Held 1 held · oldest 5 h');

        waitingIn.Alpha[0].endedAt = iso(NOW); // the row was written again
        queueListener();
        expect(held().textContent).toContain('Held 1 held · oldest 5 h');
    });

    it.each([['another pull request', 9], ['no pull request', null], ['no number at all', undefined]])(
        'keeps the time of a held row whose run is not in the history: %s', async (_, prNumber) => {
            waitingIn = { Alpha: [{ phase: 'held', prNumber, endedAt: iso(NOW - 185 * MINUTE) }] };
            mountAt(390);
            await settle({ ok: true, runs: [pastRun(NOW - DAY, null), pastRun(NOW - DAY, null, { pulls: undefined })] });
            expect(held().textContent).toContain('Held 1 held · oldest 3 h');
        },
    );

    it('says so for a repo with no run in 7 days, whose row shows nothing', async () => {
        mountAt(390);
        await settle({ ok: true, runs: [] });
        expect(held().textContent).toBe('Held 0 held · No runs this week');
        expect(held().querySelector('.pipelineWeekDays')).toBeNull();
        expect(row('one').querySelector('.pipelineRepoWeek')).toBeNull();
        expect(row('one').getAttribute('aria-label')).toBe('one, 0 ready');
        expect(sum()).toBeNull();
    });

    it('is on each row after the ready count, and sums the repos read so far', async () => {
        waitingIn = { Beta: [{ phase: 'held' }] };
        mountAt(390);
        await settle(WEEK);
        expect(bar('one')).toEqual([['pipelineWeek--merged', '13'], ['pipelineWeek--held', '15']]);
        expect(row('one').getAttribute('aria-label')).toBe('one, 0 ready, 54% held first');
        expect(row('two').querySelector('.pipelineRepoWeek')).toBeNull();
        expect(sum()).toBe('7 days: 54% held first · 0 held now');

        await settle(answer(54, Array(10).fill(5)));
        await settle(answer(22, Array(6).fill(5)));
        expect(row('two').lastElementChild.textContent.trim()).toBe('16% held first');
        expect(row('two').lastElementChild.previousElementSibling.textContent).toBe('2 ready');
        expect(sum()).toBe('7 days: 26% held first · 1 held now');
    });

    it('has its sum beside the Repos heading, and beside the standing\'s from 1280px', async () => {
        const resize = mountAt(1279);
        await settle(WEEK);
        expect($('#pipelineReposTitle').nextElementSibling).toBe($('.pipelineWeekSum'));
        resize(1280);
        expect($('#pipelineStandingTitle').nextElementSibling).toBe($('.pipelineWeekSum'));
        expect($('#pipelineStandingTitle').textContent).toBe('one where it stands');
    });

    it('opens Results, and keeps the focus when the answer lands', async () => {
        mountAt(390);
        const button = held();
        button.focus();
        await settle(WEEK);
        expect(held()).toBe(button);
        expect(document.activeElement).toBe(button);
        expect(button.getAttribute('aria-label')).toBe('Held pull requests, open Results');
        expect(document.getElementById(button.getAttribute('aria-describedby')).textContent).toContain('54% held first');
        button.click();
        expect(deps.openResults).toHaveBeenCalledTimes(1);
    });

    it('reads the selected repo first and then the active ones, one at a time and once a visit', async () => {
        selected = 'Beta';
        mountAt(390);
        expect(asked()).toEqual(['me/two 7']);
        queueListener();
        view.render();
        expect(asked()).toHaveLength(1);
        await settle(WEEK);
        expect(asked()).toEqual(['me/two 7', 'me/three 7']); // nothing goes on in "one" now
        await settle({ ok: false });
        queueListener();
        expect(asked()).toHaveLength(2);

        // A repo that is picked is read, here one that had nothing going on.
        selected = 'Delta';
        view.render();
        expect(asked().slice(2)).toEqual(['me/quiet 7']);
        await settle(WEEK);
        expect(asked()).toHaveLength(3);
    });

    it('goes to the repo picked meanwhile once the read on its way is in', async () => {
        mountAt(390);
        selected = 'Delta';
        view.render();
        expect(asked()).toEqual(['me/one 7']);
        await settle(WEEK);
        expect(asked()).toEqual(['me/one 7', 'me/quiet 7']);
    });

    it('asks nothing while another view is on screen, and tries a failed read again on the next visit', async () => {
        targets = storedTargets = targets.slice(0, 1);
        active = false;
        mountAt(390);
        expect(asked()).toEqual([]);
        active = true;
        view.render();
        await settle({ ok: false });
        expect(asked()).toHaveLength(1);
        active = false;
        view.render();
        expect(asked()).toHaveLength(1);
        active = true;
        view.render();
        expect(asked()).toHaveLength(2);
        await settle(WEEK);
        expect(held().textContent).toContain('54% held first');
    });

    it('tries a failed read again on coming back to the app, at most once a minute for a window', async () => {
        targets = storedTargets = targets.slice(0, 1);
        mountAt(390);
        await settle({ ok: false });
        setVisibility('hidden');
        expect(asked()).toHaveLength(1);
        setVisibility('visible');
        expect(asked()).toHaveLength(2);
        await settle({ ok: false });

        const comeBack = () => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); };
        comeBack();
        expect(asked()).toHaveLength(2);
        vi.advanceTimersByTime(MINUTE);
        comeBack();
        expect(asked()).toHaveLength(3);
    });
});

describe('the ready count on each repo row', () => {
    let queries;
    let ready;
    let known;
    const chips = () => Array.from(view.el.querySelectorAll('.pipelineRepoChip'));
    const badge = (chip) => chip.querySelector('.pipelineRepoCount');
    const badges = () => chips().map((c) => (badge(c).hidden ? null : badge(c).textContent));
    const amber = () => chips().map((c) => badge(c).classList.contains('pipelineRepoCount--ready'));
    const labels = () => chips().map((c) => c.getAttribute('aria-label'));
    const asked = () => deps.refreshTargetMarkers.mock.calls.map(([t]) => t.repo);
    const fire = (type) => document.dispatchEvent(new CustomEvent(type));

    // `wide` is whether the 1280px query matches.
    function mount(wide) {
        queries = {};
        vi.stubGlobal('matchMedia', (text) => {
            queries[text] = queries[text] || {
                matches: !text.includes('1280') || wide,
                addEventListener: (_, fn) => { queries[text].change = fn; },
            };
            return queries[text];
        });
        view = createPipelineView(deps);
        vi.unstubAllGlobals();
        document.body.replaceChildren(view.el);
    }

    function resize(wide) {
        const query = queries['(min-width: 1280px)'];
        query.matches = wide;
        query.change();
    }

    beforeEach(() => {
        // The view the outer beforeEach built must not answer the same events.
        documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
        targets = [
            { id: 't1', repo: 'me/one' }, { id: 't2', repo: 'me/two' },
            { id: 't3', repo: 'me/three' }, { id: 't4', repo: 'me/off', enabled: false },
        ];
        storedTargets = targets;
        routes = { Alpha: 't1', Beta: 't2', Off: 't4' };
        ready = { Alpha: 2, Beta: 0 };
        known = new Set(['me/one', 'me/two', 'me/three']);
        deps.countReady = (name) => ready[name] || 0;
        deps.hasMarkersForRepo = (repo) => known.has(repo);
    });

    it('says how many are ready, in amber above zero, and nothing with no project routed', () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        mount(true);
        expect(badges()).toEqual(['2 ready', '0 ready', null]);
        expect(amber()).toEqual([true, false, false]);
        expect(chips()[0].lastElementChild).toBe(badge(chips()[0]));
        expect(badge(chips()[0]).getAttribute('aria-hidden')).toBe('true');
        runs = [run()];
        queueListener();
        expect(labels()).toEqual(['one, 2 ready, running', 'two, 0 ready', 'three']);
    });

    it('sums the projects that share a repo', () => {
        routes = { Alpha: 't1', Beta: 't1' };
        ready = { Alpha: 2, Beta: 3 };
        mount(true);
        expect(badges()).toEqual(['5 ready', null, null]);
    });

    it('shows no count until the repo\'s markers are known', () => {
        known.delete('me/two');
        mount(true);
        expect(badges()).toEqual(['2 ready', null, null]);
        expect(labels()[1]).toBe('two');
        known.add('me/two');
        fire(TODO_RUN_STATUS_EVENT);
        expect(badges()).toEqual(['2 ready', '0 ready', null]);
    });

    it.each([
        ['a filter pass', () => countListener()],
        ['a queue change', () => queueListener()],
        ['injectTargetsChanged', () => fire('injectTargetsChanged')],
        ['injectTargetsLoaded', () => fire('injectTargetsLoaded')],
        ['listLogicHydrated', () => fire('listLogicHydrated')],
        ['a marker read landing', () => fire(TODO_RUN_STATUS_EVENT)],
        ['listLogicRemoteChange', () => fire('listLogicRemoteChange')],
    ])('repaints in place on %s, keeping focus on the row', (_, signal) => {
        vi.useFakeTimers();
        mount(true);
        const chip = chips()[1];
        chip.focus();
        ready = { Alpha: 1, Beta: 4 };
        signal();
        expect(badges()).toEqual(['1 ready', '4 ready', null]);
        expect(chips()[1]).toBe(chip);
        expect(document.activeElement).toBe(chip);
    });

    it('reads each routed, enabled repo once on entering, and again on the next visit', () => {
        active = false;
        mount(true);
        expect(asked()).toEqual([]);
        active = true;
        view.render();
        expect(asked()).toEqual(['me/one', 'me/two']);
        queueListener();
        fire(TODO_RUN_STATUS_EVENT);
        view.render();
        expect(asked()).toHaveLength(2);
        active = false;
        view.render();
        active = true;
        view.render();
        expect(asked()).toEqual(['me/one', 'me/two', 'me/one', 'me/two']);
    });

    it('reads a repo whose project only lands once the view is open', () => {
        routes = {};
        mount(true);
        expect(asked()).toEqual([]);
        routes = { Alpha: 't1' };
        fire('listLogicHydrated');
        expect(asked()).toEqual(['me/one']);
    });

    it('shows the counts below 1280px too, and reads each repo once for all widths', () => {
        mount(false);
        expect(asked()).toEqual(['me/one', 'me/two']);
        expect(badges()).toEqual(['2 ready']); // the others have nothing going on
        $('.pipelineRepoFold').click();
        expect(badges()).toEqual(['2 ready', '0 ready', null]);
        expect(amber()).toEqual([true, false, false]);
        expect(labels()).toEqual(['one, 2 ready', 'two, 0 ready', 'three']);
        resize(true);
        resize(false);
        queueListener();
        expect(asked()).toEqual(['me/one', 'me/two']);
        expect(badges()).toEqual(['2 ready', '0 ready', null]);
    });

    it('asks again when another device adds a row, and once more when the markers have aged', () => {
        vi.useFakeTimers();
        mount(true);
        deps.refreshTargetMarkers.mockClear();
        fire('listLogicRemoteChange');
        expect(asked()).toEqual(['me/one', 'me/two']);
        vi.advanceTimersByTime(MINUTE - 1);
        expect(asked()).toHaveLength(2);
        vi.advanceTimersByTime(1);
        expect(asked()).toHaveLength(4);
        vi.advanceTimersByTime(10 * MINUTE);
        expect(asked()).toHaveLength(4);
    });
});

// Real marker reads over a mocked fetch, so their one-minute limit is the app's own.
describe('coming back to the app soon after a repo was read', () => {
    const SECOND = 1000;
    const realFetch = globalThis.fetch;
    let repoSeq = 0; // a new repo for each case, since the marker cache outlives a test
    let target;
    const reads = () => globalThis.fetch.mock.calls.length;
    const asks = () => deps.refreshTargetMarkers.mock.calls.length;
    const pass = (ms) => vi.advanceTimersByTimeAsync(ms);

    function setVisibility(value) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
    }
    const fireWindow = (type) => window.dispatchEvent(new Event(type));
    const hide = () => setVisibility('hidden');
    const show = () => setVisibility('visible');
    const blur = () => fireWindow('blur');
    const focus = () => fireWindow('focus');

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
        localStorage.setItem('todoapp_injectSharedSecret', 'secret');
        initInjectConfig();
        globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ content: '' }) }));
        repoSeq += 1;
        target = { id: 't1', repo: 'me/back-' + repoSeq, file_path: 'TODO.md' };
        targets = [target];
        routes = { Beta: 't1' };
        deps.refreshTargetMarkers.mockImplementation((t) => { refreshShippedMarkers(t); });
        queueListener();
        await pass(0);
        expect(reads()).toBe(1);
    });

    afterEach(() => {
        globalThis.fetch = realFetch;
    });

    it.each([
        ['a hidden page', hide, show],
        ['a window that was never hidden', blur, focus],
        ['a tab, which tells both', () => { blur(); hide(); }, () => { show(); focus(); }],
    ])('reads it once more a minute later, from %s', async (_, leave, comeBack) => {
        leave();
        await pass(45 * SECOND);
        comeBack();
        const before = asks();
        await pass(MINUTE - 1);
        expect([asks() - before, reads()]).toEqual([0, 1]);
        await pass(1);
        expect([asks() - before, reads()]).toEqual([1, 2]);
        await pass(10 * MINUTE);
        expect([asks() - before, reads()]).toEqual([1, 2]);
    });

    it.each([
        ['a hidden page', hide, show],
        ['a window that was never hidden', blur, focus],
    ])('reads it at once when the minute is over, and leaves nothing waiting, from %s', async (_, leave, comeBack) => {
        leave();
        await pass(MINUTE);
        comeBack();
        await pass(0);
        expect([asks(), reads()]).toEqual([2, 2]);
        await pass(10 * MINUTE);
        expect([asks(), reads()]).toEqual([2, 2]);
    });

    it('shows a merge made in between', async () => {
        waiting = [{
            item: entry('Merged elsewhere', 'LOW', 'bug'), project: 'Beta', phase: 'held',
            prUrl: 'https://github.com/me/two/pull/12', prNumber: 12,
        }];
        queueListener();
        expect($('.pipelineWaiting').hidden).toBe(false);
        hide();
        await pass(45 * SECOND);
        globalThis.fetch.mockImplementation(async () => {
            waiting = [];
            return { ok: true, status: 200, json: async () => ({ content: '' }) };
        });
        show();
        await pass(MINUTE - 1);
        expect($('.pipelineWaiting').hidden).toBe(false);
        await pass(1);
        expect($('.pipelineWaiting').hidden).toBe(true);
    });

    it.each([
        ['Pipeline', () => { active = false; view.render(); }],
        ['the app', hide],
        ['the window', blur],
    ])('reads nothing extra once %s is left', async (_, leave) => {
        hide();
        await pass(45 * SECOND);
        show();
        await pass(10 * SECOND);
        leave();
        await pass(10 * MINUTE);
        expect([asks(), reads()]).toEqual([2, 1]);
    });

    it.each([
        ['good', true],
        ['failed', false],
    ])('never reads it twice within a minute, however often the window is left and entered, with %s reads', async (_, ok) => {
        const times = [];
        globalThis.fetch.mockImplementation(async () => {
            times.push(Date.now());
            return { ok, status: ok ? 200 : 500, json: async () => ({ content: '' }) };
        });
        for (let i = 0; i < 60; i += 1) {
            await pass(7 * SECOND);
            blur();
            await pass(2 * SECOND);
            focus();
        }
        await pass(10 * MINUTE);
        expect(times.length).toBeGreaterThan(5);
        times.slice(1).forEach((t, i) => expect(t - times[i]).toBeGreaterThanOrEqual(MINUTE));
    });
});

describe('empty states', () => {
    it('says nothing is waiting, with the deck button disabled', () => {
        ready = [];
        view.render();
        expect($('.pipelineEmpty').textContent).toBe('Nothing waiting. Injected entries show up here.');
        expect($('.pipelineRunDeckBtn').disabled).toBe(true);
        expect(view.el.textContent).not.toContain('Link a repo');
    });

    it('puts the first sentence on a line of its own', () => {
        ready = [];
        view.render();
        expect(Array.from($('.pipelineEmpty').children, (n) => [n.className, n.textContent])).toEqual([
            ['pipelineEmptyTitle', 'Nothing waiting.'],
            ['pipelineEmptyHint', 'Injected entries show up here.'],
        ]);
    });

    it('offers Inject settings on a project with no repo, and clears once one is linked', () => {
        ready = [];
        linked = false;
        view.render();
        expect($('.pipelineEmpty').textContent).toBe('This project has no repo linked.');
        const link = Array.from(view.el.querySelectorAll('button')).find((b) => b.textContent === 'Link a repo');
        link.click();
        expect(deps.openInjectSettings).toHaveBeenCalledTimes(1);

        linked = true;
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        expect($('.pipelineEmpty').textContent).toBe('Nothing waiting. Injected entries show up here.');
    });
});

describe('Ready while TODO.md is unread', () => {
    let state;
    const body = () => $('.pipelineSectionBody');
    const heading = () => $('#pipelineReadyTitle').textContent;
    const line = () => body().querySelector('.pipelineEmpty');
    const tryAgain = () => Array.from(body().querySelectorAll('.pipelineBtn')).find((b) => b.textContent === 'Try again');
    const retries = () => deps.retryMarkers.mock.calls.length;
    const asks = () => deps.refreshShippedMarkers.mock.calls.length;
    const landed = () => document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));

    function setVisibility(value) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
    }

    function mount(first) {
        state = first;
        view = createPipelineView(deps);
        document.body.replaceChildren(view.el);
    }

    // Every read fails: the retry ends at once, with the state it had.
    function exhaust() {
        vi.advanceTimersByTime(2000);
        vi.advanceTimersByTime(5000);
        vi.advanceTimersByTime(15000);
    }

    beforeEach(() => {
        documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        ready = [];
        deps.readyState = () => state;
        deps.retryMarkers = vi.fn();
        deps.refreshShippedMarkers.mockClear();
    });

    it('says it is checking, with no count, and asks for the read', () => {
        mount('loading');
        expect(body().children).toHaveLength(1);
        expect(line().textContent).toBe('Checking TODO.md…');
        expect(line().getAttribute('role')).toBe('status');
        expect(heading()).toBe('Ready');
        expect($('#pipelineReadyTitle .pipelineTitleCount').hidden).toBe(true);
        expect($('.pipelineRunDeckBtn').disabled).toBe(true);
        expect(deps.refreshShippedMarkers).toHaveBeenCalledWith('Alpha');
        expect(retries()).toBe(0);
    });

    it('lists the entries, or says nothing waits, when the read lands', () => {
        mount('loading');
        state = 'known';
        landed();
        expect(line().textContent).toContain('Nothing waiting.');
        expect(line().hasAttribute('role')).toBe(false);
        expect(heading()).toBe('Ready 0');

        ready = [entry('First thing', 'HIGH', 'feature')];
        landed();
        expect(titles()).toEqual(['First thing']);
        expect(heading()).toBe('Ready 1');
        expect($('#pipelineReadyTitle .pipelineTitleCount').hidden).toBe(false);
    });

    it('paints entries as usual while the read is out, and keeps their rows when it lands', () => {
        stuck = [entry('Broken thing', 'HIGH', 'bug')];
        mount('loading');
        expect(titles()).toEqual(['Broken thing']);
        expect(line()).toBeNull();
        expect(heading()).toBe('Ready 0 · 1 stuck');
        const row = textButtons()[0];
        row.focus();
        state = 'known';
        landed();
        expect(document.activeElement).toBe(row);
    });

    it('sends an unlinked project to the settings at once', () => {
        linked = false;
        mount('known');
        expect(line().textContent).toBe('This project has no repo linked.');
        expect(body().querySelector('.pipelineBtn').textContent).toBe('Link a repo');
        expect(heading()).toBe('Ready 0');
    });

    it('retries a failed read after 2, 5 and 15 seconds, then offers a button', () => {
        mount('failed');
        [[2000, 1], [5000, 2], [15000, 3]].forEach(([delay, count]) => {
            expect(line().textContent).toBe('Checking TODO.md…');
            landed(); // another pass must not start a second timer
            vi.advanceTimersByTime(delay - 1);
            expect(retries()).toBe(count - 1);
            vi.advanceTimersByTime(1);
            expect(retries()).toBe(count);
        });
        expect(deps.retryMarkers).toHaveBeenCalledWith('Alpha');
        expect(line().textContent).toBe('Couldn\'t read TODO.md.');
        expect(tryAgain()).toBeTruthy();
        expect(heading()).toBe('Ready');
        expect($('.pipelineRunDeckBtn').disabled).toBe(true);
        vi.advanceTimersByTime(MINUTE);
        expect(retries()).toBe(3);
    });

    it('waits for the read it asked for before counting down to the next', () => {
        deps.retryMarkers.mockImplementation(() => { state = 'loading'; });
        mount('failed');
        vi.advanceTimersByTime(2000);
        expect(retries()).toBe(1);
        vi.advanceTimersByTime(20000);
        expect(retries()).toBe(1);
        expect(line().textContent).toBe('Checking TODO.md…');
        state = 'failed';
        landed();
        vi.advanceTimersByTime(4999);
        expect(retries()).toBe(1);
        vi.advanceTimersByTime(1);
        expect(retries()).toBe(2);
    });

    it('starts over on Try again', () => {
        mount('failed');
        exhaust();
        tryAgain().click();
        expect(retries()).toBe(4);
        expect(line().textContent).toBe('Checking TODO.md…');
        vi.advanceTimersByTime(2000);
        expect(retries()).toBe(5);
    });

    it('starts over on another project and after a good read', () => {
        mount('failed');
        exhaust();
        selected = 'Beta';
        view.render();
        expect(line().textContent).toBe('Checking TODO.md…');
        vi.advanceTimersByTime(1000);
        selected = 'Gamma';
        view.render();
        vi.advanceTimersByTime(1999);
        expect(retries()).toBe(3);
        vi.advanceTimersByTime(1);
        expect(deps.retryMarkers.mock.calls.map(([p]) => p)).toEqual(['Alpha', 'Alpha', 'Alpha', 'Gamma']);

        state = 'known';
        landed();
        state = 'failed';
        landed();
        vi.advanceTimersByTime(2000);
        expect(retries()).toBe(5);
    });

    it('retries behind listed entries too, and leaves them as they are', () => {
        ready = [entry('First thing', 'HIGH', 'feature')];
        mount('failed');
        const row = textButtons()[0];
        exhaust();
        expect(retries()).toBe(3);
        expect(textButtons()[0]).toBe(row);
        expect(tryAgain()).toBeUndefined();
        expect(heading()).toBe('Ready 1');
    });

    it('runs no timer and asks for nothing while the view is not the active one', () => {
        active = false;
        mount('loading');
        expect(asks()).toBe(0);
        state = 'failed';
        landed();
        vi.advanceTimersByTime(MINUTE);
        expect(retries()).toBe(0);

        active = true;
        view.render();
        active = false;
        view.render();
        vi.advanceTimersByTime(MINUTE);
        expect(retries()).toBe(0);
    });

    it('stops while the document is hidden, and reads again and starts over on the way back', () => {
        mount('failed');
        exhaust();
        setVisibility('hidden');
        vi.advanceTimersByTime(MINUTE);
        expect(retries()).toBe(3);
        const asked = asks();

        setVisibility('visible');
        expect(asks()).toBe(asked + 1);
        expect(retries()).toBe(4);
        expect(line().textContent).toBe('Checking TODO.md…');
        setVisibility('hidden');
        vi.advanceTimersByTime(MINUTE);
        expect(retries()).toBe(4);
    });

    it('coming back with a good read only asks, and does not force', () => {
        mount('known');
        const asked = asks();
        setVisibility('hidden');
        setVisibility('visible');
        expect(asks()).toBe(asked + 1);
        expect(retries()).toBe(0);
    });
});
