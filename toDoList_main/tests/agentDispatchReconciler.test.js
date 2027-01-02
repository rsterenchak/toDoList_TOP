import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import { answerInParts } from './answerInParts.js';

// Regression coverage for the persistent, mount-INDEPENDENT dispatch reconciler
// that now lives in the agent-queue store. It was extracted out of agentView.js,
// whose per-row pollers only ran while the Agent board was mounted — so a run
// dispatched from the task row or the detail pane (the normal path) never settled.
// These tests drive the store's reconcile units directly with injected Worker-call
// spies (the same setDispatchReconcilerDeps seam inject.js registers in
// production), so no board and no network is involved.

// Rows the stubbed all-projects select returns — empty by default; the
// give-up-window tests seed it so the interval's in-flight read sees a row.
const mockDb = vi.hoisted(() => ({ rows: [] }));

vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        from: () => ({
            select: () => {
                const result = answerInParts(Promise.resolve({ data: mockDb.rows, error: null }));
                result.eq = () => answerInParts(Promise.resolve({ data: [], error: null }));
                return result;
            },
        }),
        channel: () => ({ on() { return this; }, subscribe() { return this; } }),
        removeChannel: () => {},
    },
}));

import { listLogic } from '../src/listLogic.js';
import {
    setDispatchReconcilerDeps,
    reconcileDispatchRow,
    reconcileShippedStamps,
    settleShippedRows,
    promoteMergedRows,
    recheckSettledRows,
    evaluateReconciler,
    isReconcilePollerActive,
    loadAllQueueRows,
    getInFlightRuns,
    noteRunDispatched,
    onQueueChange,
    startDispatchReconciler,
    stopDispatchReconciler,
} from '../src/agentQueueStore.js';
import { isRunWaiting } from '../src/inject.js';
import { selectShownRuns } from '../src/runBanner.js';

// The injected Worker-call bundle. Each test scripts the relevant spy; defaults
// keep a run un-shipped and un-resolved so a test only sets what it exercises.
let deps;
let setStateSpy;

function shippedCalls(rowId) {
    return setStateSpy.mock.calls.filter(function (c) {
        return c[0] === rowId && c[1] && c[1].state === 'shipped';
    });
}
function findCall(rowId, state) {
    return setStateSpy.mock.calls.find(function (c) {
        return c[0] === rowId && c[1] && c[1].state === state;
    });
}

beforeEach(() => {
    listLogic._reset();
    setStateSpy = vi.spyOn(listLogic, 'setAgentRunState').mockResolvedValue({ ok: true });
    deps = {
        pollRunStatus: vi.fn(() => Promise.resolve({ ok: true, found: false })),
        isRunWaiting,
        fetchRunResult: vi.fn(() => Promise.resolve({ ok: true, result: '' })),
        resolveEntryByMarker: vi.fn(() => Promise.resolve({ ok: true, found: false })),
        findTargetById: vi.fn(() => null),
        refreshShippedMarkersForProject: vi.fn(() => Promise.resolve()),
        resolveEntryRunState: vi.fn(() => 'none'),
    };
    setDispatchReconcilerDeps(deps);
});

afterEach(() => {
    vi.useRealTimers();
    mockDb.rows = [];
    stopDispatchReconciler();
    setDispatchReconcilerDeps(null);
    vi.restoreAllMocks();
});

describe('reconcileDispatchRow — completed run outcomes', () => {
    it('settles a checked box to shipped with a PR link', async () => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: 'success', runId: 7 });
        deps.resolveEntryRunState.mockReturnValue('shipped');
        deps.resolveEntryByMarker.mockResolvedValue({ ok: true, found: true, pr_url: 'https://x/pull/9', pr_number: 9 });

        await reconcileDispatchRow({ id: 'r1', state: 'dispatched', entry_id: 'e1', correlation_id: 'c1' });

        const shipped = findCall('r1', 'shipped');
        expect(shipped).toBeTruthy();
        expect(shipped[1].pr_url).toBe('https://x/pull/9');
        expect(shipped[1].pr_number).toBe(9);
        expect(shipped[1].run_id).toBe(7);
        expect(findCall('r1', 'no_change')).toBeFalsy();
    });

    it('settles an unchecked box to no_change with the closing summary', async () => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: 'success', runId: 7 });
        deps.resolveEntryRunState.mockReturnValue('pending');
        deps.fetchRunResult.mockResolvedValue({ ok: true, result: 'Entry was ineligible; nothing to do.' });

        await reconcileDispatchRow({ id: 'r1', state: 'dispatched', entry_id: 'e1', correlation_id: 'c1' });

        const noChange = findCall('r1', 'no_change');
        expect(noChange).toBeTruthy();
        expect(noChange[1].failure_reason).toBe('Entry was ineligible; nothing to do.');
        expect(findCall('r1', 'shipped')).toBeFalsy();
    });

    it('ships from the merged-PR search when the marker cache has no box', async () => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: 'success', runId: 7 });
        deps.resolveEntryRunState.mockReturnValue('none');
        deps.resolveEntryByMarker.mockResolvedValue({ ok: true, found: true, merge_commit_sha: 'abc', pr_url: 'https://x/pull/3', pr_number: 3 });

        await reconcileDispatchRow({ id: 'r1', state: 'dispatched', entry_id: 'e1', correlation_id: 'c1' });

        const shipped = findCall('r1', 'shipped');
        expect(shipped).toBeTruthy();
        expect(shipped[1].pr_number).toBe(3);
    });

    it('settles to failed with the closing summary on a recognized failure conclusion', async () => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: 'failure', runId: 7 });
        deps.fetchRunResult.mockResolvedValue({ ok: true, result: 'Tests failed after three iterations.' });

        await reconcileDispatchRow({ id: 'r1', state: 'dispatched', entry_id: 'e1', correlation_id: 'c1' });

        const failed = findCall('r1', 'failed');
        expect(failed).toBeTruthy();
        expect(failed[1].failure_reason).toBe('Tests failed after three iterations.');
        expect(findCall('r1', 'shipped')).toBeFalsy();
    });

    it('leaves an unregistered / still-running row untouched', async () => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: false });
        await reconcileDispatchRow({ id: 'r1', state: 'dispatched', entry_id: 'e1', correlation_id: 'c1' });
        expect(setStateSpy).not.toHaveBeenCalled();

        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: 'neutral', runId: 7 });
        await reconcileDispatchRow({ id: 'r1', state: 'dispatched', entry_id: 'e1', correlation_id: 'c1' });
        // A neutral conclusion is not a positive failure — the row stays in flight.
        expect(findCall('r1', 'failed')).toBeFalsy();
        expect(findCall('r1', 'no_change')).toBeFalsy();
    });
});

describe('reconcileDispatchRow — a run GitHub has not started', () => {
    const poll = (status, state) => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status, runId: 7 });
        return reconcileDispatchRow({ id: 'r1', state, entry_id: 'e1', correlation_id: 'c1' });
    };

    it.each(['queued', 'pending', 'waiting'])('keeps a row dispatched on "%s"', async (status) => {
        await poll(status, 'dispatched');
        expect(setStateSpy).not.toHaveBeenCalled();
        await poll(status, 'running');
        expect(setStateSpy.mock.calls).toEqual([['r1', { state: 'dispatched' }]]);
    });

    it('makes it running on "in_progress"', async () => {
        await poll('in_progress', 'dispatched');
        expect(setStateSpy.mock.calls).toEqual([['r1', { state: 'running' }]]);
    });
});

describe('a run that left its pull request open', () => {
    const PR = { number: 76, url: 'https://github.com/me/app/pull/76' };
    const TARGET = { id: 'tg', repo: 'me/app', file_path: 'TODO.md' };
    const inFlight = { id: 'r1', state: 'running', entry_id: 'e1', correlation_id: 'c1' };
    const settled = (over) => ({
        id: 'r1', project_id: listLogic.getProjectId('Alpha'), state: 'no_change', entry_id: 'e1',
        failure_reason: 'Left the PR open.', run_id: 7, pr_url: null, pr_number: null, ...over,
    });
    const held = (over) => settled({ pr_url: PR.url, pr_number: PR.number, ...over });
    const patches = () => setStateSpy.mock.calls.map((c) => c[1]);

    async function load(...rows) {
        mockDb.rows = rows;
        await loadAllQueueRows();
    }

    beforeEach(() => {
        listLogic.addProject('Alpha');
        vi.spyOn(listLogic, 'getProjectTargetId').mockReturnValue('tg');
        deps.findTargetById.mockReturnValue(TARGET);
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: 'success', runId: 7 });
        deps.resolveEntryRunState.mockReturnValue('pending');
        deps.fetchRunResult.mockResolvedValue({ ok: true, result: 'Left the PR open.' });
        // A written patch is what the next read returns.
        setStateSpy.mockImplementation(async (id, patch) => {
            mockDb.rows = mockDb.rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
            return { ok: true };
        });
    });

    describe('settling', () => {
        it('keeps the link and the summary, looked up in the row\'s own repo', async () => {
            deps.resolveEntryByMarker.mockResolvedValue({ ok: true, found: false, open_pr: PR });
            await reconcileDispatchRow({ ...inFlight, project_id: listLogic.getProjectId('Alpha') });
            expect(patches()).toEqual([{
                state: 'no_change', failure_reason: 'Left the PR open.', run_id: 7, pr_url: PR.url, pr_number: 76,
            }]);
            expect(deps.resolveEntryByMarker.mock.calls).toEqual([['e1', TARGET]]);
        });

        it.each([
            ['no open_pr in the answer', () => Promise.resolve({ ok: true, found: false })],
            ['a url on another host', () => Promise.resolve({ ok: true, found: false, open_pr: { number: 1, url: 'https://github.com.evil.test/pull/1' } })],
            ['a url that is not a string', () => Promise.resolve({ ok: true, found: false, open_pr: { number: 1 } })],
            ['a refused lookup', () => Promise.resolve({ ok: false, reason: 'offline', open_pr: PR })],
            ['a lookup that rejects', () => Promise.reject(new Error('boom'))],
        ])('settles as before and clears an older link after %s', async (_, reply) => {
            deps.resolveEntryByMarker.mockImplementation(reply);
            await reconcileDispatchRow({ ...inFlight, pr_url: 'https://github.com/me/app/pull/3', pr_number: 3 });
            expect(patches()).toEqual([{
                state: 'no_change', failure_reason: 'Left the PR open.', run_id: 7, pr_url: null, pr_number: null,
            }]);
        });
    });

    describe('recheckSettledRows', () => {
        it('settles a row whose entry is now ticked, without asking for its pull request first', async () => {
            await load(held(), settled({ id: 'r2', entry_id: 'e2' }));
            deps.resolveEntryRunState.mockImplementation((id) => (id === 'e1' ? 'shipped' : 'pending'));
            expect(await recheckSettledRows()).toBe(1);
            expect(shippedCalls('r1')).toHaveLength(1);
            expect(shippedCalls('r2')).toHaveLength(0);
            expect(deps.refreshShippedMarkersForProject.mock.calls).toEqual([['Alpha', true]]);
        });

        it('stamps an open pull request on a row that lacks it, and repaints once', async () => {
            await load(settled());
            deps.resolveEntryByMarker.mockResolvedValue({ ok: true, found: false, open_pr: PR });
            const notified = vi.fn();
            const unsubscribe = onQueueChange(notified);
            expect(await recheckSettledRows()).toBe(1);
            unsubscribe();
            expect(patches()).toEqual([{ pr_url: PR.url, pr_number: 76 }]);
            expect(deps.resolveEntryByMarker).toHaveBeenCalledWith('e1', TARGET);
            expect(notified).toHaveBeenCalledTimes(1);
        });

        it('writes and repaints nothing when a held row is still open', async () => {
            await load(held());
            deps.resolveEntryByMarker.mockResolvedValue({ ok: true, found: false, open_pr: PR });
            const notified = vi.fn();
            const unsubscribe = onQueueChange(notified);
            expect(await recheckSettledRows()).toBe(0);
            unsubscribe();
            expect(setStateSpy).not.toHaveBeenCalled();
            expect(notified).not.toHaveBeenCalled();
        });

        it('makes a row stuck again once its pull request is closed, and held again when it is reopened', async () => {
            await load(held());
            await recheckSettledRows();
            expect(patches()).toEqual([{
                pr_url: null, pr_number: null, failure_reason: 'Its pull request was closed without merging. Left the PR open.',
            }]);

            stopDispatchReconciler(); // the next page load
            deps.resolveEntryByMarker.mockResolvedValue({ ok: true, found: false, open_pr: PR });
            await recheckSettledRows();
            expect(patches()[1]).toEqual({ pr_url: PR.url, pr_number: 76, failure_reason: 'Left the PR open.' });
        });

        it('leaves a held row alone when the lookup fails', async () => {
            await load(held(), held({ id: 'r2', entry_id: 'e2' }));
            deps.resolveEntryByMarker
                .mockResolvedValueOnce({ ok: false, reason: 'offline' })
                .mockRejectedValueOnce(new Error('boom'));
            expect(await recheckSettledRows()).toBe(0);
            expect(setStateSpy).not.toHaveBeenCalled();
        });

        it('settles a row whose pull request merged, but not one whose older, rolled back one did', async () => {
            await load(
                held(),
                settled({ id: 'r2', entry_id: 'e2' }),
                settled({ id: 'r3', entry_id: 'e3' }),
            );
            deps.resolveEntryRunState.mockImplementation((id) => (id === 'e3' ? 'none' : 'pending'));
            deps.resolveEntryByMarker.mockResolvedValue({ ok: true, found: true, merge_commit_sha: 'abc', pr_number: 76, pr_url: PR.url });
            expect(await recheckSettledRows()).toBe(2);
            expect(setStateSpy.mock.calls.map((c) => [c[0], c[1].state])).toEqual([['r1', 'shipped'], ['r3', 'shipped']]);
        });

        it('asks each row once per page load', async () => {
            await load(settled(), settled({ id: 'r2', entry_id: 'e2' }));
            await recheckSettledRows();
            await recheckSettledRows();
            expect(deps.resolveEntryByMarker.mock.calls.map((c) => c[0])).toEqual(['e1', 'e2']);
        });

        it('waits with a routed row until its target has loaded', async () => {
            await load(settled());
            deps.findTargetById.mockReturnValue(null);
            await recheckSettledRows();
            expect(deps.resolveEntryByMarker).not.toHaveBeenCalled();
            deps.findTargetById.mockReturnValue(TARGET);
            await recheckSettledRows();
            expect(deps.resolveEntryByMarker.mock.calls).toEqual([['e1', TARGET]]);
        });

        it('leaves a row alone that a retry took back while the lookup was out', async () => {
            await load(held());
            deps.resolveEntryByMarker.mockImplementation(async () => {
                await load(held({ state: 'dispatched' }));
                return { ok: true, found: false };
            });
            expect(await recheckSettledRows()).toBe(0);
            expect(setStateSpy).not.toHaveBeenCalled();
        });

        it('does nothing without a settled row that has an entry', async () => {
            await load(settled({ entry_id: null }), settled({ id: 'r2', state: 'failed', entry_id: null }));
            expect(await recheckSettledRows()).toBe(0);
            expect(deps.refreshShippedMarkersForProject).not.toHaveBeenCalled();
        });
    });

    it('promoteMergedRows settles from the marker cache alone', async () => {
        await load(held());
        expect(await promoteMergedRows()).toBe(0);
        expect(deps.resolveEntryByMarker).not.toHaveBeenCalled();
        expect(deps.refreshShippedMarkersForProject).not.toHaveBeenCalled();
        deps.resolveEntryRunState.mockReturnValue('shipped');
        expect(await promoteMergedRows()).toBe(1);
        expect(shippedCalls('r1')).toHaveLength(1);
        expect(deps.refreshShippedMarkersForProject).not.toHaveBeenCalled();
        expect(await promoteMergedRows()).toBe(0);
    });
});

describe('settleShippedRows — stranded-backlog reconcile', () => {
    it('settles a checked stranded row to shipped and leaves an unchecked one running', async () => {
        deps.resolveEntryRunState.mockImplementation(function (id) {
            return id === 'shipEnt' ? 'shipped' : 'pending';
        });

        await settleShippedRows([
            { id: 'a', state: 'dispatched', entry_id: 'shipEnt' },
            { id: 'b', state: 'running', entry_id: 'runEnt' },
        ]);

        expect(findCall('a', 'shipped')).toBeTruthy();
        expect(setStateSpy.mock.calls.some(function (c) { return c[0] === 'b'; })).toBe(false);
    });

    it('does no work when nothing is in flight', async () => {
        await settleShippedRows([{ id: 's1', state: 'shipped', entry_id: 'e' }]);
        expect(deps.refreshShippedMarkersForProject).not.toHaveBeenCalled();
        expect(setStateSpy).not.toHaveBeenCalled();
    });

    it('does not double-settle a row already being settled', async () => {
        // Hang the PR-link resolve so the first settle stays in flight while a
        // second pass runs — the guard must skip the row the second time.
        let release;
        deps.resolveEntryRunState.mockReturnValue('shipped');
        deps.resolveEntryByMarker.mockImplementation(function () {
            return new Promise(function (r) { release = r; });
        });

        const p1 = settleShippedRows([{ id: 'a', state: 'dispatched', entry_id: 'e' }]);
        await Promise.resolve(); await Promise.resolve();
        const p2 = settleShippedRows([{ id: 'a', state: 'dispatched', entry_id: 'e' }]);
        await Promise.resolve(); await Promise.resolve();
        release({ ok: false });
        await p1; await p2;

        expect(shippedCalls('a').length).toBe(1);
    });
});

describe('settleShipped — records the ship in the DB (shipped_at stamp)', () => {
    it('stamps shipped_at on the linked todo when a row settles to shipped', async () => {
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'Ship me');
        const todo = listLogic.listItems('Alpha').find((i) => i.tit === 'Ship me');
        deps.resolveEntryRunState.mockReturnValue('shipped');

        await settleShippedRows([
            { id: 'row1', todo_id: todo.id, state: 'dispatched', entry_id: 'e1' },
        ]);

        // The row reached shipped AND the linked todo carries a ship stamp.
        expect(findCall('row1', 'shipped')).toBeTruthy();
        const after = listLogic.listItems('Alpha').find((i) => i.id === todo.id);
        expect(typeof after.shippedAt).toBe('string');
        expect(after.shippedAt.length).toBeGreaterThan(0);
    });

    it('a second settle does not overwrite the earlier shipped_at', async () => {
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'Ship once');
        const todo = listLogic.listItems('Alpha').find((i) => i.tit === 'Ship once');
        deps.resolveEntryRunState.mockReturnValue('shipped');

        await settleShippedRows([{ id: 'row2', todo_id: todo.id, state: 'dispatched', entry_id: 'e1' }]);
        const firstStamp = listLogic.listItems('Alpha').find((i) => i.id === todo.id).shippedAt;
        expect(firstStamp).toBeTruthy();

        await settleShippedRows([{ id: 'row2', todo_id: todo.id, state: 'dispatched', entry_id: 'e1' }]);
        const secondStamp = listLogic.listItems('Alpha').find((i) => i.id === todo.id).shippedAt;
        expect(secondStamp).toBe(firstStamp);
    });

    it('still ships when the row carries no todo_id (stamp is best-effort, non-blocking)', async () => {
        deps.resolveEntryRunState.mockReturnValue('shipped');
        await settleShippedRows([{ id: 'row3', state: 'dispatched', entry_id: 'e1' }]);
        // A missing todo_id must not block the ship — the row still reaches shipped.
        expect(findCall('row3', 'shipped')).toBeTruthy();
    });
});

describe('reconcileShippedStamps — repairable shipped_at invariant', () => {
    it('stamps a shipped row whose linked todo has no shippedAt yet', () => {
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'Repair me');
        const todo = listLogic.listItems('Alpha').find((i) => i.tit === 'Repair me');
        expect(todo.shippedAt).toBeFalsy();

        reconcileShippedStamps([{ id: 'q1', state: 'shipped', todo_id: todo.id }]);

        const after = listLogic.listItems('Alpha').find((i) => i.id === todo.id);
        expect(typeof after.shippedAt).toBe('string');
        expect(after.shippedAt.length).toBeGreaterThan(0);
    });

    it('leaves an already-stamped todo untouched with its original timestamp', () => {
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'Already shipped');
        const todo = listLogic.listItems('Alpha').find((i) => i.tit === 'Already shipped');

        // First pass stamps it; a second pass must be idempotent.
        reconcileShippedStamps([{ id: 'q1', state: 'shipped', todo_id: todo.id }]);
        const firstStamp = listLogic.listItems('Alpha').find((i) => i.id === todo.id).shippedAt;
        expect(firstStamp).toBeTruthy();

        reconcileShippedStamps([{ id: 'q1', state: 'shipped', todo_id: todo.id }]);
        const secondStamp = listLogic.listItems('Alpha').find((i) => i.id === todo.id).shippedAt;
        expect(secondStamp).toBe(firstStamp);
    });

    it('skips a shipped row with a null todo_id without error', () => {
        listLogic.addProject('Alpha');
        const stampSpy = vi.spyOn(listLogic, 'stampEntryShipped');
        expect(() => reconcileShippedStamps([{ id: 'q1', state: 'shipped', todo_id: null }])).not.toThrow();
        expect(stampSpy).not.toHaveBeenCalled();
    });

    it('ignores rows that are not shipped', () => {
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'Still running');
        const todo = listLogic.listItems('Alpha').find((i) => i.tit === 'Still running');

        reconcileShippedStamps([{ id: 'q1', state: 'running', todo_id: todo.id }]);

        const after = listLogic.listItems('Alpha').find((i) => i.id === todo.id);
        expect(after.shippedAt).toBeFalsy();
    });

    it('is a no-op when todos are not yet hydrated, preserving its one chance', () => {
        // No project added → the local todo store is empty (pre-hydration). The
        // pass must skip entirely rather than fire a doomed lookup per row.
        expect(listLogic.hasHydratedTodos()).toBe(false);
        const stampSpy = vi.spyOn(listLogic, 'stampEntryShipped');

        reconcileShippedStamps([{ id: 'q1', state: 'shipped', todo_id: 'todo-on-server' }]);

        expect(stampSpy).not.toHaveBeenCalled();
    });
});

describe('evaluateReconciler — the interval follows what is in flight', () => {
    it('arms the poller while a pollable row is in flight and stops when none remain', () => {
        expect(isReconcilePollerActive()).toBe(false);
        evaluateReconciler([{ id: 'r1', state: 'dispatched', entry_id: 'e', correlation_id: 'c' }]);
        expect(isReconcilePollerActive()).toBe(true);
        // No in-flight rows left → the interval is cleared so an idle app polls nothing.
        evaluateReconciler([]);
        expect(isReconcilePollerActive()).toBe(false);
    });

    it('does not arm the poller for a row missing its dispatch ids', () => {
        evaluateReconciler([{ id: 'r1', state: 'dispatched' }]);
        expect(isReconcilePollerActive()).toBe(false);
    });
});

describe('reconcileDispatchRow — the run\'s real start', () => {
    const STARTED = '2026-12-24T12:00:00Z';
    const TARGET = { id: 'tg', repo: 'me/app', file_path: 'TODO.md' };
    let row;
    let notified;
    let unsubscribe;

    const flush = () => new Promise((r) => setTimeout(r, 0));
    const startedAt = () => getInFlightRuns()[0].startedAt;

    beforeEach(async () => {
        listLogic.addProject('Alpha');
        vi.spyOn(listLogic, 'getProjectTargetId').mockReturnValue('tg');
        row = {
            id: 'r1', project_id: listLogic.getProjectId('Alpha'), state: 'running',
            entry_id: 'e1', correlation_id: 'c1', created_at: '2026-12-24T09:00:00Z',
        };
        mockDb.rows = [row];
        await loadAllQueueRows();
        deps.findTargetById.mockReturnValue(TARGET);
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'in_progress', runId: 7 });
        deps.fetchActiveRuns = vi.fn(() => Promise.resolve({
            ok: true, active: true, count: 1, newest: { run_id: 7, created_at: STARTED },
        }));
        notified = vi.fn();
        unsubscribe = onQueueChange(notified);
    });

    afterEach(() => unsubscribe());

    it('asks for the start once per run and tells the listeners', async () => {
        await reconcileDispatchRow(row);
        await flush();
        expect(deps.fetchActiveRuns).toHaveBeenCalledWith(TARGET);
        expect(startedAt()).toBe(Date.parse(STARTED));
        expect(notified).toHaveBeenCalledTimes(1);

        await reconcileDispatchRow(row);
        await flush();
        expect(deps.fetchActiveRuns).toHaveBeenCalledTimes(1);
        expect(notified).toHaveBeenCalledTimes(1);
    });

    it('uses the time this page dispatched the run until GitHub\'s own is known', async () => {
        noteRunDispatched('c1', 1000);
        evaluateReconciler([]);
        expect(startedAt()).toBe(1000);
        await reconcileDispatchRow(row);
        await flush();
        expect(startedAt()).toBe(Date.parse(STARTED));
    });

    it('asks again for the row\'s next run', async () => {
        await reconcileDispatchRow(row);
        await reconcileDispatchRow({ ...row, correlation_id: 'c2' });
        await flush();
        expect(deps.fetchActiveRuns).toHaveBeenCalledTimes(2);
    });

    it('ignores a newest run that is not this one, and does not ask again', async () => {
        deps.fetchActiveRuns.mockResolvedValue({ ok: true, active: true, count: 2, newest: { run_id: 8, created_at: STARTED } });
        await reconcileDispatchRow(row);
        await flush();
        await reconcileDispatchRow(row);
        await flush();
        expect(startedAt()).toBeNull();
        expect(notified).not.toHaveBeenCalled();
        expect(deps.fetchActiveRuns).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['an ok:false reply', () => Promise.resolve({ ok: false, reason: 'offline' })],
        ['a rejected call', () => Promise.reject(new Error('boom'))],
        ['a call that throws', () => { throw new Error('boom'); }],
        ['a start that does not parse', () => Promise.resolve({ ok: true, newest: { run_id: 7, created_at: '' } })],
    ])('leaves the run as it was after %s', async (_name, reply) => {
        deps.fetchActiveRuns.mockImplementation(reply);
        await reconcileDispatchRow({ ...row, state: 'dispatched' });
        await flush();
        expect(findCall('r1', 'running')).toBeTruthy();
        expect(startedAt()).toBeNull();
        await reconcileDispatchRow(row);
        await flush();
        expect(deps.fetchActiveRuns).toHaveBeenCalledTimes(1);
    });

    it('never holds the reconcile up', async () => {
        deps.fetchActiveRuns.mockReturnValue(new Promise(() => {}));
        await reconcileDispatchRow({ ...row, state: 'dispatched' });
        expect(findCall('r1', 'running')).toBeTruthy();
    });

    it('does not ask until the poll says the run is alive and names it', async () => {
        for (const res of [
            { ok: false },
            { ok: true, found: false },
            { ok: true, found: true, status: 'completed', conclusion: 'neutral', runId: 7 },
            { ok: true, found: true, status: 'in_progress' },
        ]) {
            deps.pollRunStatus.mockResolvedValue(res);
            await reconcileDispatchRow(row);
        }
        await flush();
        expect(deps.fetchActiveRuns).not.toHaveBeenCalled();
    });
});

describe('reconcileTick — sliding give-up window', () => {
    const POLL_MS = 5000;
    const GIVE_UP_MS = 15 * 60 * 1000;
    const row = { id: 'r1', state: 'running', entry_id: 'e1', correlation_id: 'c1' };

    async function armWith(rows) {
        vi.useFakeTimers();
        mockDb.rows = rows;
        await loadAllQueueRows();
        evaluateReconciler();
    }

    it('keeps polling a run that reports in_progress past 15 minutes, then settles it to shipped', async () => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'in_progress' });
        await armWith([row]);
        expect(isReconcilePollerActive()).toBe(true);

        // A healthy build running well past the old fixed 15-minute window.
        await vi.advanceTimersByTimeAsync(GIVE_UP_MS + 5 * 60 * 1000);
        const callsAfterLongRun = deps.pollRunStatus.mock.calls.length;
        evaluateReconciler();
        expect(isReconcilePollerActive()).toBe(true);

        // Still polled on the next tick — not added to the given-up set.
        await vi.advanceTimersByTimeAsync(POLL_MS);
        expect(deps.pollRunStatus.mock.calls.length).toBeGreaterThan(callsAfterLongRun);

        // The run completes: it settles to shipped within one poll cycle, no reload.
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: 'success', runId: 42 });
        deps.resolveEntryRunState.mockReturnValue('shipped');
        await vi.advanceTimersByTimeAsync(POLL_MS);
        expect(shippedCalls('r1')).toHaveLength(1);
        expect(findCall('r1', 'shipped')[1].run_id).toBe(42);
    });

    it('still gives up on a row with no alive signal for 15 minutes', async () => {
        deps.pollRunStatus.mockResolvedValue({ ok: true, found: false });
        await armWith([row]);

        await vi.advanceTimersByTimeAsync(GIVE_UP_MS + POLL_MS);
        const callsAtGiveUp = deps.pollRunStatus.mock.calls.length;
        await vi.advanceTimersByTimeAsync(10 * POLL_MS);
        expect(deps.pollRunStatus.mock.calls.length).toBe(callsAtGiveUp);

        evaluateReconciler();
        expect(isReconcilePollerActive()).toBe(false);
        expect(shippedCalls('r1')).toHaveLength(0);
    });

    describe('after a sleep', () => {
        const MINUTE = 60 * 1000;
        const ALIVE = { ok: true, found: true, status: 'in_progress', runId: 7 };
        const NOT_FOUND = { ok: true, found: false };
        const NO_ANSWER = { ok: false, reason: 'offline' };
        const ended = (conclusion) => ({ ok: true, found: true, status: 'completed', conclusion, runId: 7 });
        const asks = () => deps.pollRunStatus.mock.calls.length;
        const nextTick = () => vi.advanceTimersByTimeAsync(POLL_MS);
        const isListed = () => selectShownRuns(getInFlightRuns(), () => null, Date.now()).length > 0;

        // The clock moves on while no timer fires.
        const sleep = (minutes) => vi.setSystemTime(Date.now() + minutes * MINUTE);

        function setVisibility(value) {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value });
            document.dispatchEvent(new Event('visibilitychange'));
        }

        async function startWatching() {
            vi.useFakeTimers();
            listLogic.addProject('Alpha');
            mockDb.rows = [{
                ...row, project_id: listLogic.getProjectId('Alpha'), created_at: new Date().toISOString(),
            }];
            // A written patch is what the next read returns.
            setStateSpy.mockImplementation(async (id, patch) => {
                mockDb.rows = mockDb.rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
                return { ok: true };
            });
            deps.pollRunStatus.mockResolvedValue(ALIVE);
            startDispatchReconciler();
            await vi.advanceTimersByTimeAsync(0);
        }

        afterEach(() => { delete document.visibilityState; });

        it.each([
            ['success', 'shipped'],
            ['failure', 'failed'],
        ])('settles a run that ended in %s meanwhile on the first tick', async (conclusion, state) => {
            await startWatching();
            sleep(25);
            deps.pollRunStatus.mockResolvedValue(ended(conclusion));
            deps.refreshShippedMarkersForProject.mockImplementation(async () => {
                if (conclusion === 'success') deps.resolveEntryRunState.mockReturnValue('shipped');
            });
            await nextTick();
            expect(findCall('r1', state)).toBeTruthy();
            expect(isListed()).toBe(false);
            expect(isReconcilePollerActive()).toBe(false);
        });

        it('keeps a run that is still going, and settles it when it ends', async () => {
            await startWatching();
            sleep(25);
            await nextTick();
            await vi.advanceTimersByTimeAsync(MINUTE);
            expect(setStateSpy).not.toHaveBeenCalled();
            expect(isListed()).toBe(true);
            deps.pollRunStatus.mockResolvedValue(ended('failure'));
            await nextTick();
            expect(findCall('r1', 'failed')).toBeTruthy();
        });

        it('gives up on a run that is not found after one ask', async () => {
            await startWatching();
            sleep(25);
            deps.pollRunStatus.mockResolvedValue(NOT_FOUND);
            const before = asks();
            await vi.advanceTimersByTimeAsync(MINUTE);
            expect(asks()).toBe(before + 1);
        });

        it('gives up on a run that completed without an outcome after one ask', async () => {
            await startWatching();
            sleep(25);
            deps.pollRunStatus.mockResolvedValue(ended('neutral'));
            const before = asks();
            await vi.advanceTimersByTimeAsync(MINUTE);
            expect(asks()).toBe(before + 1);
            expect(setStateSpy).not.toHaveBeenCalled();
        });

        it.each([
            ['refused', () => Promise.resolve(NO_ANSWER)],
            ['empty', () => Promise.resolve(null)],
        ])('gives up after three %s asks in a row', async (_, reply) => {
            await startWatching();
            sleep(25);
            deps.pollRunStatus.mockImplementation(reply);
            const before = asks();
            await vi.advanceTimersByTimeAsync(MINUTE);
            expect(asks()).toBe(before + 3);
        });

        it('starts the three asks over after an answer', async () => {
            await startWatching();
            sleep(25);
            deps.pollRunStatus.mockResolvedValue(NO_ANSWER);
            await nextTick();
            await nextTick();
            deps.pollRunStatus.mockResolvedValue(ALIVE);
            await nextTick();
            sleep(25);
            deps.pollRunStatus.mockResolvedValue(NO_ANSWER);
            const before = asks();
            await vi.advanceTimersByTimeAsync(MINUTE);
            expect(asks()).toBe(before + 3);
        });

        it('leaves unanswered asks within the 15 minutes uncounted', async () => {
            await startWatching();
            deps.pollRunStatus.mockResolvedValue(NO_ANSWER);
            await vi.advanceTimersByTimeAsync(10 * MINUTE);
            deps.pollRunStatus.mockResolvedValue(ended('failure'));
            await nextTick();
            expect(findCall('r1', 'failed')).toBeTruthy();
        });

        it('asks about a row it gave up on as soon as the app is back on screen', async () => {
            await startWatching();
            sleep(25);
            deps.pollRunStatus.mockResolvedValue(NOT_FOUND);
            await vi.advanceTimersByTimeAsync(MINUTE);
            deps.pollRunStatus.mockResolvedValue(ended('failure'));
            setVisibility('hidden');
            await vi.advanceTimersByTimeAsync(0);
            expect(findCall('r1', 'failed')).toBeFalsy();
            setVisibility('visible');
            await vi.advanceTimersByTimeAsync(0);
            expect(findCall('r1', 'failed')).toBeTruthy();
        });

        it('makes no request on coming back with nothing in flight', async () => {
            await startWatching();
            deps.pollRunStatus.mockResolvedValue(ended('failure'));
            await nextTick();
            deps.pollRunStatus.mockClear();
            deps.refreshShippedMarkersForProject.mockClear();
            setVisibility('visible');
            await vi.advanceTimersByTimeAsync(MINUTE);
            expect(deps.pollRunStatus).not.toHaveBeenCalled();
            expect(deps.refreshShippedMarkersForProject).not.toHaveBeenCalled();
        });

        it('does not let a slow answer write over the outcome', async () => {
            await startWatching();
            let answerLate;
            deps.pollRunStatus.mockReturnValueOnce(new Promise((resolve) => { answerLate = resolve; }));
            await nextTick();
            deps.pollRunStatus.mockResolvedValue(ended('failure'));
            await nextTick();
            answerLate({ ...ALIVE, status: 'queued' });
            await vi.advanceTimersByTimeAsync(0);
            expect(mockDb.rows[0].state).toBe('failed');
        });

        it('lists a run for as long as it is going, and 90 minutes past its last sign of life', async () => {
            await startWatching();
            await vi.advanceTimersByTimeAsync(95 * MINUTE);
            expect(isListed()).toBe(true);
            deps.pollRunStatus.mockResolvedValue(NOT_FOUND);
            await vi.advanceTimersByTimeAsync(89 * MINUTE);
            expect(isListed()).toBe(true);
            await vi.advanceTimersByTimeAsync(2 * MINUTE);
            expect(isListed()).toBe(false);
        });

        it('tells the listeners when a run they dropped turns out to be going, once', async () => {
            await startWatching();
            sleep(95);
            expect(isListed()).toBe(false);
            const listed = [];
            const unsubscribe = onQueueChange(() => { listed.push(isListed()); });
            await nextTick();
            await nextTick();
            unsubscribe();
            expect(listed).toEqual([true]);
        });
    });
});
