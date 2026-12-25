import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';

// The shared agent-queue store owns the project-scoped `agent_queue` cache, the
// realtime channel, the unsent-answer draft map, and the triage in-flight guard —
// so the Agent board and the task-row layer read one store rather than two. These
// tests drive its public surface against a controllable fake Supabase client.

let queueRows = [];
let allRows = [];
let queueFetches = 0;

vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        from: () => ({
            select: () => ({
                // The unfiltered read, which feeds the all-projects cache.
                data: allRows,
                error: null,
                eq: () => {
                    queueFetches += 1;
                    return Promise.resolve({ data: queueRows, error: null });
                },
            }),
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
    getInFlightRuns,
    fetchQueueRows,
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
    evaluateReconciler,
    stopDispatchReconciler,
} from '../src/agentQueueStore.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    listLogic._reset();
    queueRows = [];
    allRows = [];
    queueFetches = 0;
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
                createdAt: Date.parse('2026-12-24T10:00:00Z'), startedAt: null,
                correlationId: 'c1', todoId: 't1', draft: 'Fix it', runUrl: 'https://x/1',
            },
            {
                id: 'q2', projectName: 'Beta', state: 'dispatched', createdAt: 0, startedAt: null,
                correlationId: null, todoId: null, draft: '', runUrl: '',
            },
        ]);
    });

    it('is empty with nothing loaded', async () => {
        await loadAllQueueRows();
        expect(getInFlightRuns()).toEqual([]);
    });

    describe('startedAt', () => {
        const STARTED = '2026-12-24T12:00:00Z';
        let row;

        async function learnStart() {
            listLogic.addProject('Alpha');
            row = {
                id: 'q1', project_id: listLogic.getProjectId('Alpha'), state: 'running',
                created_at: '2026-12-24T09:00:00Z', entry_id: 'e1', correlation_id: 'c1',
            };
            allRows = [row];
            await loadAllQueueRows();
            setDispatchReconcilerDeps({
                pollRunStatus: () => Promise.resolve({ ok: true, found: true, status: 'in_progress', runId: 7 }),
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

        it('is forgotten once the row leaves flight', async () => {
            await learnStart();
            await reload([{ ...row, state: 'failed' }]);
            await reload([row]);
            expect(getInFlightRuns()[0].startedAt).toBeNull();
        });

        it('is not carried over to the row\'s next run', async () => {
            await learnStart();
            await reload([{ ...row, correlation_id: 'c2' }]);
            expect(getInFlightRuns()[0].startedAt).toBeNull();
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
