import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { serveRows } from './answerInParts.js';

// The shared agent-queue store owns the project-scoped `agent_queue` cache, the
// realtime channel, the unsent-answer draft map, and the triage in-flight guard —
// so the Agent board and the task-row layer read one store rather than two. These
// tests drive its public surface against a controllable fake Supabase client.

let queueRows = [];
let allRows = [];
let queueFetches = 0;
// While set, every read gets this answer instead: () => the promise it resolves to.
let outage = null;
let reads = 0;
let session; // () => the promise getSession resolves to

vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        auth: { getSession: () => session() },
        from: () => ({
            select: () => (outage ? {
                eq() { return this; },
                order() { return this; },
                range: () => { reads += 1; return outage(); },
            } : Object.assign(serveRows(allRows), { // the unfiltered read, which feeds the all-projects cache
                eq: () => {
                    queueFetches += 1;
                    return serveRows(queueRows);
                },
            })),
        }),
        channel: () => ({
            on() { return this; },
            subscribe() { return this; },
        }),
        removeChannel: () => {},
    },
}));

import { listLogic } from '../src/listLogic.js';
import {
    getQueueRows,
    getLoadedProjectName,
    setQueueRows,
    getQueueRowForTodo,
    loadQueueRows,
    loadAllQueueRows,
    getAllQueueRows,
    getInFlightRuns,
    fetchQueueRows,
    fetchAllQueueRows,
    pendingAnswers,
    isTriageInFlight,
    setTriageInFlight,
    onQueueChange,
    notifyQueueChange,
    setTriageDispatcher,
    fireTriageSweep,
    isGeneratingState,
    setDispatchReconcilerDeps,
    reconcileDispatchRow,
    promoteMergedRows,
    recheckSettledRows,
    evaluateReconciler,
    isReconcilePollerActive,
    stopDispatchReconciler,
} from '../src/agentQueueStore.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    listLogic._reset();
    queueRows = [];
    allRows = [];
    queueFetches = 0;
    outage = null;
    reads = 0;
    session = () => Promise.resolve({ data: { session: null }, error: null });
    setQueueRows([]);
    pendingAnswers.clear();
    setTriageInFlight(false);
    setTriageDispatcher(null);
});

afterEach(() => {
    setTriageDispatcher(null);
});

describe('isGeneratingState', () => {
    it('treats triaging and escalated as in flight', () => {
        expect(isGeneratingState('triaging')).toBe(true);
        // The sweep's hand-off to the escalation pass is still in flight — the
        // row must not drop out of Generating… while it sits there.
        expect(isGeneratingState('escalated')).toBe(true);
    });

    it('is false for every settled or post-triage state', () => {
        ['drafted', 'dispatched', 'running', 'shipped', 'failed', 'no_change',
            'needs_words', 'needs_mockup', 'proposed', null, undefined, ''].forEach((s) => {
            expect(isGeneratingState(s)).toBe(false);
        });
    });
});

describe('cache accessors', () => {
    it('setQueueRows / getQueueRows round-trips and coerces non-arrays to []', () => {
        setQueueRows([{ id: 'a', todo_id: 't1' }], 'Proj');
        expect(getQueueRows()).toHaveLength(1);
        expect(getLoadedProjectName()).toBe('Proj');
        setQueueRows(null);
        expect(getQueueRows()).toEqual([]);
    });

    it('getQueueRowForTodo finds the row linked by todo_id, else null', () => {
        setQueueRows([
            { id: 'q1', todo_id: 't1', state: 'needs_words' },
            { id: 'q2', todo_id: 't2', state: 'triaging' },
        ]);
        expect(getQueueRowForTodo('t2').id).toBe('q2');
        expect(getQueueRowForTodo('nope')).toBeNull();
        expect(getQueueRowForTodo('')).toBeNull();
        expect(getQueueRowForTodo(undefined)).toBeNull();
    });

    it('getQueueRowForTodo prefers the most recent row when a todo links more than one', () => {
        // A stale needs_mockup row plus a newer direct-inject dispatch row for the
        // same todo: the newer row must win, or the stale one pins the phase.
        setQueueRows([
            { id: 'stale', todo_id: 't1', state: 'needs_mockup', created_at: '2026-07-01T00:00:00Z' },
            { id: 'fresh', todo_id: 't1', state: 'dispatched', created_at: '2026-07-02T00:00:00Z' },
        ]);
        expect(getQueueRowForTodo('t1').id).toBe('fresh');
        // Order in the cache must not change the outcome — recency decides.
        setQueueRows([
            { id: 'fresh', todo_id: 't1', state: 'dispatched', created_at: '2026-07-02T00:00:00Z' },
            { id: 'stale', todo_id: 't1', state: 'needs_mockup', created_at: '2026-07-01T00:00:00Z' },
        ]);
        expect(getQueueRowForTodo('t1').id).toBe('fresh');
    });

    it('getQueueRowForTodo falls back to updated_at, then first-match on a tie', () => {
        // No created_at: updated_at breaks the tie.
        setQueueRows([
            { id: 'older', todo_id: 't1', state: 'needs_mockup', updated_at: '2026-07-01T00:00:00Z' },
            { id: 'newer', todo_id: 't1', state: 'dispatched', updated_at: '2026-07-03T00:00:00Z' },
        ]);
        expect(getQueueRowForTodo('t1').id).toBe('newer');
        // Neither row carries a timestamp → first-encountered wins (unchanged behavior).
        setQueueRows([
            { id: 'q1', todo_id: 't1', state: 'needs_mockup' },
            { id: 'q2', todo_id: 't1', state: 'dispatched' },
        ]);
        expect(getQueueRowForTodo('t1').id).toBe('q1');
        // A row WITH a timestamp outranks a timestamp-less one regardless of order.
        setQueueRows([
            { id: 'q1', todo_id: 't1', state: 'needs_mockup' },
            { id: 'q2', todo_id: 't1', state: 'dispatched', created_at: '2026-07-02T00:00:00Z' },
        ]);
        expect(getQueueRowForTodo('t1').id).toBe('q2');
    });
});

describe('getInFlightRuns', () => {
    it('maps only the dispatched and running rows, across projects', async () => {
        listLogic.addProject('Alpha');
        listLogic.addProject('Beta');
        const alpha = listLogic.getProjectId('Alpha');
        const beta = listLogic.getProjectId('Beta');
        allRows = [
            {
                id: 'q1', project_id: alpha, state: 'running', created_at: '2026-12-24T10:00:00Z',
                correlation_id: 'c1', todo_id: 't1', draft: 'Fix it', run_url: 'https://x/1',
            },
            { id: 'q2', project_id: beta, state: 'dispatched', created_at: null },
            { id: 'q3', project_id: alpha, state: 'shipped', created_at: '2026-12-24T10:00:00Z' },
            { id: 'q4', project_id: alpha, state: 'needs_words' },
            { id: 'q5', project_id: 'gone', state: 'running' },
        ];
        await loadAllQueueRows();
        expect(getInFlightRuns()).toEqual([
            {
                id: 'q1', projectName: 'Alpha', state: 'running',
                createdAt: Date.parse('2026-12-24T10:00:00Z'), startedAt: null, aliveAt: null,
                correlationId: 'c1', todoId: 't1', draft: 'Fix it', runUrl: 'https://x/1',
            },
            {
                id: 'q2', projectName: 'Beta', state: 'dispatched', createdAt: 0, startedAt: null, aliveAt: null,
                correlationId: null, todoId: null, draft: '', runUrl: '',
            },
        ]);
    });

    it('is empty with nothing loaded', async () => {
        await loadAllQueueRows();
        expect(getInFlightRuns()).toEqual([]);
    });

    describe('startedAt and aliveAt', () => {
        const STARTED = '2026-12-24T12:00:00Z';
        let row;

        async function learnStart(status = 'in_progress') {
            listLogic.addProject('Alpha');
            row = {
                id: 'q1', project_id: listLogic.getProjectId('Alpha'), state: 'running',
                created_at: '2026-12-24T09:00:00Z', entry_id: 'e1', correlation_id: 'c1',
            };
            allRows = [row];
            await loadAllQueueRows();
            setDispatchReconcilerDeps({
                pollRunStatus: () => Promise.resolve({ ok: true, found: true, status, runId: 7 }),
                isRunWaiting: (s) => s === 'queued',
                fetchActiveRuns: () => Promise.resolve({ ok: true, active: true, newest: { run_id: 7, created_at: STARTED } }),
                findTargetById: () => null,
            });
            await reconcileDispatchRow(row);
            await tick();
        }

        async function reload(rows) {
            allRows = rows;
            await loadAllQueueRows();
            evaluateReconciler();
        }

        afterEach(() => {
            stopDispatchReconciler();
            setDispatchReconcilerDeps(null);
        });

        it('carries the run\'s real start once it is known', async () => {
            await learnStart();
            expect(getInFlightRuns()[0].startedAt).toBe(Date.parse(STARTED));
            expect(getInFlightRuns()[0].createdAt).toBe(Date.parse('2026-12-24T09:00:00Z'));
        });

        it.each(['queued', 'in_progress'])('carries when a poll last saw the run %s', async (status) => {
            const before = Date.now();
            await learnStart(status);
            expect(getInFlightRuns()[0].aliveAt).toBeGreaterThanOrEqual(before);
            expect(getInFlightRuns()[0].aliveAt).toBeLessThanOrEqual(Date.now());
        });

        it('is forgotten once the row leaves flight', async () => {
            await learnStart();
            await reload([{ ...row, state: 'failed' }]);
            await reload([row]);
            expect(getInFlightRuns()[0]).toMatchObject({ startedAt: null, aliveAt: null });
        });

        it('is not carried over to the row\'s next run', async () => {
            await learnStart();
            await reload([{ ...row, correlation_id: 'c2' }]);
            expect(getInFlightRuns()[0]).toMatchObject({ startedAt: null, aliveAt: null });
        });

        // A failed fetch reads as an empty table, and the start is asked for only once.
        it('survives a queue fetch that came back empty', async () => {
            await learnStart();
            await reload([]);
            await reload([row]);
            expect(getInFlightRuns()[0].startedAt).toBe(Date.parse(STARTED));
        });
    });
});

describe('loadQueueRows', () => {
    it('fetches a project id and caches the rows', async () => {
        listLogic.addProject('Alpha');
        queueRows = [{ id: 'q1', todo_id: 't1', state: 'needs_words' }];
        const rows = await loadQueueRows('Alpha');
        expect(rows).toHaveLength(1);
        expect(getLoadedProjectName()).toBe('Alpha');
        expect(getQueueRowForTodo('t1').state).toBe('needs_words');
    });

    it('drops the last project\'s rows at once, showing the new one\'s from the all-projects cache', async () => {
        listLogic.addProject('Alpha');
        listLogic.addProject('Beta');
        const own = { id: 'b1', project_id: listLogic.getProjectId('Beta'), state: 'shipped' };
        allRows = [{ id: 'a1', project_id: listLogic.getProjectId('Alpha'), state: 'shipped' }, own];
        await loadAllQueueRows();
        setQueueRows([allRows[0]], 'Alpha');
        queueRows = [Object.assign({}, own, { state: 'failed' })];
        const load = loadQueueRows('Beta');
        expect(getQueueRows()).toEqual([own]);
        await load;
        expect(getQueueRows()).toEqual(queueRows);
    });

    it('clears the cache and never fetches when the project has no id', async () => {
        setQueueRows([{ id: 'stale', todo_id: 'x' }], 'Old');
        const before = queueFetches;
        const rows = await loadQueueRows('Unknown-project');
        expect(rows).toEqual([]);
        expect(queueFetches).toBe(before);
    });
});

describe('fetchQueueRows', () => {
    it('resolves to the row data and never throws on the query', async () => {
        queueRows = [{ id: 'z' }];
        const rows = await fetchQueueRows('pid');
        expect(rows).toEqual([{ id: 'z' }]);
    });
});

describe('more than 1,000 rows', () => {
    const many = (count) => Array.from({ length: count }, (_, i) => ({ id: 'q' + i, todo_id: 't' + i, state: 'shipped' }));

    it('loads the last rows of every project, so a run past the first 1,000 keeps its state', async () => {
        listLogic.addProject('Alpha');
        allRows = many(1200).concat({ id: 'late', project_id: listLogic.getProjectId('Alpha'), todo_id: 't-late', state: 'running' });
        await loadAllQueueRows();
        expect(getAllQueueRows()).toHaveLength(1201);
        expect(getInFlightRuns().map((run) => run.todoId)).toEqual(['t-late']);
    });

    it('loads the last rows of one project', async () => {
        listLogic.addProject('Alpha');
        queueRows = many(1200).concat({ id: 'late', todo_id: 't-late', state: 'no_change' });
        await loadQueueRows('Alpha');
        expect(getQueueRows()).toHaveLength(1201);
        expect(getQueueRowForTodo('t-late').state).toBe('no_change');
    });
});

describe('a failed read', () => {
    const SECOND = 1000;
    const refused = () => Promise.resolve({ data: null, error: { message: 'Failed to fetch' } });
    const empty = () => Promise.resolve({ data: [], error: null });
    const wait = (ms) => vi.advanceTimersByTimeAsync(ms);
    let alphaRow;
    let betaRow;
    let heard;
    let stopListening;

    function setVisibility(value) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
    }

    beforeEach(() => {
        vi.useFakeTimers();
        listLogic.addProject('Alpha');
        listLogic.addProject('Beta');
        alphaRow = { id: 'a1', project_id: listLogic.getProjectId('Alpha'), todo_id: 'ta', state: 'drafted' };
        betaRow = { id: 'b1', project_id: listLogic.getProjectId('Beta'), todo_id: 'tb', state: 'no_change', pr_url: 'https://github.com/me/b/pull/1' };
        queueRows = [alphaRow];
        allRows = [alphaRow, betaRow];
        document.body.innerHTML = '<div class="selectedProject"><input id="projInput" value="Alpha"></div>';
        heard = 0;
        stopListening = onQueueChange(() => { heard += 1; });
    });

    // The store lives as long as the page, so each test ends with a good load.
    afterEach(async () => {
        outage = null;
        setVisibility('visible');
        await loadAllQueueRows();
        await wait(0);
        stopListening();
        stopDispatchReconciler();
        setDispatchReconcilerDeps(null);
        delete document.visibilityState;
        document.body.innerHTML = '';
        vi.useRealTimers();
    });

    async function loadBoth() {
        await Promise.all([loadQueueRows('Alpha'), loadAllQueueRows()]);
    }

    it.each([
        ['an error', refused],
        ['a throw', () => Promise.reject(new Error('offline'))],
        ['a throw before the request', () => { throw new Error('no such chain'); }],
    ])('resolves both fetches to null (%s)', async (_, answer) => {
        outage = answer;
        expect(await fetchQueueRows('pid')).toBeNull();
        expect(await fetchAllQueueRows()).toBeNull();
    });

    it('counts no answer within 8 seconds as failed', async () => {
        outage = () => new Promise(() => {});
        let rows = 'waiting';
        fetchQueueRows('pid').then((r) => { rows = r; });
        await wait(8 * SECOND - 1);
        expect(rows).toBe('waiting');
        await wait(1);
        expect(rows).toBeNull();
    });

    it('takes an empty answer only while the session can be read', async () => {
        outage = empty;
        expect(await fetchQueueRows('pid')).toEqual([]);
        session = () => Promise.resolve({ data: { session: null }, error: { message: 'Failed to fetch' } });
        expect(await fetchQueueRows('pid')).toBeNull();
        expect(await fetchAllQueueRows()).toBeNull();
        session = () => Promise.reject(new Error('offline'));
        expect(await fetchQueueRows('pid')).toBeNull();
    });

    it('keeps both lists', async () => {
        await loadBoth();
        outage = refused;
        await loadBoth();
        expect(getQueueRows()).toEqual([alphaRow]);
        expect(getAllQueueRows()).toEqual([alphaRow, betaRow]);
    });

    it('does not keep the rows of a deleted project for a new one of the same name', async () => {
        await loadBoth();
        listLogic._reset();
        listLogic.addProject('Alpha');
        outage = refused;
        await loadQueueRows('Alpha');
        expect(getQueueRows()).toEqual([]);
    });

    it('brings another project\'s held row back within a minute once reads work again', async () => {
        outage = refused;
        allRows = [];
        await loadBoth();
        await wait(5 * 60 * SECOND);
        outage = null;
        allRows = [alphaRow, betaRow];
        await wait(60 * SECOND);
        expect(getAllQueueRows()).toContainEqual(betaRow);
        expect(getQueueRows()).toEqual([alphaRow]);
    });

    it('is tried again after 5, 15 and 30 seconds and then every minute, both lists on one timer', async () => {
        outage = refused;
        await loadBoth();
        for (const seconds of [5, 15, 30, 60, 60]) {
            reads = 0;
            await wait(seconds * SECOND - 1);
            expect(reads).toBe(0);
            await wait(1);
            expect(reads).toBe(2);
        }
    });

    it('tells the listeners once when a load works again, and stops', async () => {
        outage = refused;
        await loadBoth();
        await wait(5 * SECOND);
        expect(heard).toBe(0);
        outage = null;
        await wait(15 * SECOND);
        expect(heard).toBe(1);
        queueFetches = 0;
        await wait(10 * 60 * SECOND);
        expect(queueFetches).toBe(0);
        expect(heard).toBe(1);
    });

    it('is over at the first good load, whoever asked for it', async () => {
        outage = refused;
        await loadBoth();
        outage = null;
        await loadQueueRows('Alpha');
        await wait(0);
        expect(getAllQueueRows()).toEqual([alphaRow, betaRow]);
        expect(heard).toBe(1);
        queueFetches = 0;
        await wait(60 * SECOND);
        expect(queueFetches).toBe(0);
    });

    it('waits while the page is hidden and loads at once on coming back', async () => {
        outage = refused;
        await loadBoth();
        setVisibility('hidden');
        reads = 0;
        await wait(10 * 60 * SECOND);
        expect(reads).toBe(0);
        outage = null;
        setVisibility('visible');
        await wait(0);
        expect(getAllQueueRows()).toEqual([alphaRow, betaRow]);
        expect(heard).toBe(1);
    });

    it('follows a run that was missed at boot', async () => {
        const pollRunStatus = vi.fn(() => Promise.resolve({ ok: true, found: false }));
        setDispatchReconcilerDeps({
            pollRunStatus,
            findTargetById: () => null,
            refreshShippedMarkersForProject: () => Promise.resolve(),
            resolveEntryRunState: () => 'pending',
        });
        outage = refused;
        await loadBoth();
        allRows = [{ ...betaRow, state: 'running', entry_id: 'e1', correlation_id: 'c1' }];
        outage = null;
        await wait(5 * SECOND);
        expect(isReconcilePollerActive()).toBe(true);
        expect(pollRunStatus).toHaveBeenCalledWith({ correlationId: 'c1', target: null });
    });

    it('asks again about a run given up on during the outage', async () => {
        const pollRunStatus = vi.fn(() => Promise.resolve({ ok: false }));
        setDispatchReconcilerDeps({
            pollRunStatus,
            findTargetById: () => null,
            refreshShippedMarkersForProject: () => Promise.resolve(),
            resolveEntryRunState: () => 'pending',
        });
        allRows = [{ ...betaRow, state: 'running', entry_id: 'e1', correlation_id: 'c1' }];
        await loadAllQueueRows();
        evaluateReconciler();
        outage = refused;
        await loadBoth();
        await wait(16 * 60 * SECOND);
        pollRunStatus.mockClear();
        await wait(60 * SECOND);
        expect(pollRunStatus).not.toHaveBeenCalled();
        outage = null;
        await wait(60 * SECOND);
        expect(pollRunStatus).toHaveBeenCalled();
    });
});

describe('a run that ended red', () => {
    const REASON = 'A later step failed.';
    let ticked; // entry ids ticked on main
    let deps;
    let patched;
    let failedRow;

    beforeEach(() => {
        listLogic.addProject('Alpha');
        listLogic.addProject('Beta');
        failedRow = {
            id: 'r1', project_id: listLogic.getProjectId('Beta'), state: 'failed',
            entry_id: 'e1', correlation_id: 'c1', run_id: 7, failure_reason: REASON,
        };
        ticked = [];
        deps = {
            pollRunStatus: vi.fn(async () => ({ ok: true, found: true, status: 'completed', conclusion: 'failure', runId: 7 })),
            fetchRunResult: vi.fn(async () => ({ ok: true, result: REASON })),
            resolveEntryByMarker: vi.fn(async () => ({ ok: true, found: true, pr_url: 'https://github.com/me/b/pull/5', pr_number: 5 })),
            findTargetById: () => null,
            refreshShippedMarkersForProject: vi.fn(async () => {}),
            resolveEntryRunState: (id) => (ticked.includes(id) ? 'shipped' : 'pending'),
        };
        setDispatchReconcilerDeps(deps);
        // A written patch is what the next read returns.
        patched = vi.spyOn(listLogic, 'setAgentRunState').mockImplementation(async (id, patch) => {
            allRows = allRows.map((r) => (r.id === id ? { ...r, ...patch } : r));
            return { ok: true };
        });
    });

    afterEach(() => {
        stopDispatchReconciler();
        setDispatchReconcilerDeps(null);
        patched.mockRestore();
    });

    async function load(...rows) {
        allRows = rows;
        await loadAllQueueRows();
    }

    it.each(['failure', 'cancelled', 'timed_out'])('settles as shipped when its entry is ticked (%s)', async (conclusion) => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion, runId: 7 });
        // The tick is only known once main has been read again.
        deps.refreshShippedMarkersForProject.mockImplementation(async () => { ticked = ['e1']; });
        await reconcileDispatchRow({ ...failedRow, state: 'running' });
        expect(patched.mock.calls).toEqual([['r1', {
            state: 'shipped', run_id: 7, pr_url: 'https://github.com/me/b/pull/5', pr_number: 5,
        }]]);
        expect(deps.fetchRunResult).not.toHaveBeenCalled();
    });

    it.each([
        ['an entry that is not ticked', 'e1'],
        ['no entry', null],
    ])('settles as failed with its reason (%s)', async (_, entryId) => {
        await reconcileDispatchRow({ ...failedRow, state: 'running', entry_id: entryId });
        expect(patched.mock.calls).toEqual([['r1', { state: 'failed', failure_reason: REASON, run_id: 7 }]]);
        expect(deps.resolveEntryByMarker).not.toHaveBeenCalled();
    });

    it('moves a stored failed row on once its entry is ticked, on opening the app', async () => {
        await load(failedRow);
        deps.refreshShippedMarkersForProject.mockImplementation(async () => { ticked = ['e1']; });
        expect(await recheckSettledRows()).toBe(1);
        expect(deps.refreshShippedMarkersForProject.mock.calls).toEqual([['Beta', true]]);
        expect(getAllQueueRows()[0].state).toBe('shipped');
    });

    it('moves a stored failed row on when the ticks are read while the app is open', async () => {
        await load(failedRow);
        expect(await promoteMergedRows()).toBe(0);
        ticked = ['e1'];
        expect(await promoteMergedRows()).toBe(1);
        expect(getAllQueueRows()[0].state).toBe('shipped');
        expect(deps.refreshShippedMarkersForProject).not.toHaveBeenCalled();
    });

    it('leaves a stored failed row alone without a ticked entry, and looks up no pull request', async () => {
        await load(failedRow, { ...failedRow, id: 'r2', entry_id: null });
        ticked = [null];
        expect(await recheckSettledRows()).toBe(0);
        expect(await promoteMergedRows()).toBe(0);
        expect(patched).not.toHaveBeenCalled();
        expect(deps.resolveEntryByMarker).not.toHaveBeenCalled();
    });

    it.each(['dispatched', 'running'])('leaves a row alone that was retried and is %s', async (state) => {
        await load(failedRow);
        ticked = ['e1'];
        // The retry takes the row back while main is being read.
        deps.refreshShippedMarkersForProject.mockImplementation(() => load({ ...failedRow, state }));
        expect(await recheckSettledRows()).toBe(0);
        expect(await promoteMergedRows()).toBe(0);
        expect(patched).not.toHaveBeenCalled();
    });
});

describe('triage in-flight guard', () => {
    it('toggles and coerces to a boolean', () => {
        expect(isTriageInFlight()).toBe(false);
        setTriageInFlight(1);
        expect(isTriageInFlight()).toBe(true);
        setTriageInFlight(0);
        expect(isTriageInFlight()).toBe(false);
    });
});

describe('triage dispatcher registration', () => {
    it('fireTriageSweep routes to the registered dispatcher, else resolves null', async () => {
        expect(await fireTriageSweep('Any')).toBeNull();
        const calls = [];
        setTriageDispatcher((name) => { calls.push(name); return { ok: true }; });
        const res = await fireTriageSweep('Beta');
        expect(calls).toEqual(['Beta']);
        expect(res).toEqual({ ok: true });
    });
});

describe('change notification', () => {
    it('notifies registered listeners and honours the unsubscribe thunk', () => {
        let hits = 0;
        const off = onQueueChange(() => { hits += 1; });
        notifyQueueChange();
        expect(hits).toBe(1);
        off();
        notifyQueueChange();
        expect(hits).toBe(1);
    });

    it('a throwing listener does not break the others', () => {
        let hits = 0;
        onQueueChange(() => { throw new Error('boom'); });
        onQueueChange(() => { hits += 1; });
        expect(() => notifyQueueChange()).not.toThrow();
        expect(hits).toBe(1);
    });
});
