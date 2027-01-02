import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';

// The mockup flow, the assignment / coverage subsystem, and the triage-sweep /
// derive run trackers are configured by injected board-side callbacks. That
// injection used to run as a module-load side effect of the Agent board
// (agentView.js). Since main.js was severed from the board, the board no longer
// loads in the app, so the wiring moved to agentWiring.js — a leaf main.js imports
// on boot.
//
// This test asserts the run trackers are wired THROUGH THE NEW PATH — importing
// agentWiring.js, NOT the view. It is the assertion that would have caught the
// regression: five other test files import agentView.js purely for these side
// effects, so they keep passing whether or not the app is wired. Here the board is
// never imported; if agentWiring failed to configure the trackers, seedSweepState()
// would be an unconfigured no-op and the Worker probe below would never fire.

// ── supabase stub ────────────────────────────────────────────────────
// Rows the all-projects select returns.
const mockDb = vi.hoisted(() => ({ rows: [] }));
vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        from: () => ({
            select: () => Object.assign(answerInParts(Promise.resolve({ data: mockDb.rows, error: null })), {
                eq: () => answerInParts(Promise.resolve({ data: [], error: null })),
            }),
            update: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }),
            insert: (row) => Promise.resolve({ data: [row], error: null }),
            delete: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }),
        }),
        channel: () => ({ on() { return this; }, subscribe() { return this; } }),
        removeChannel: () => {},
    },
}));

// ── inject.js stub ───────────────────────────────────────────────────
// The wiring forwards the Worker probes from inject.js; stub them so the probe is
// observable and never touches the network. fetchActiveRuns reports a run in flight
// so seedSweepState begins tracking.
const fetchActiveRuns = vi.fn(() => Promise.resolve({ ok: true, active: true }));
const pollRunStatus = vi.fn(() => Promise.resolve({ ok: true, found: false }));
const dispatchDerive = vi.fn(() => Promise.resolve({ ok: true }));
const dispatchTriage = vi.fn(() => Promise.resolve({ ok: true, dispatched: true }));
// The mockup flow's "use this" path round-trips through chatWithWorker to turn a
// variant into a finished TODO.md entry; a non-empty reply is what carries it
// through to the save + queue-refresh the wiring test below asserts on.
const chatWithWorker = vi.fn(() => Promise.resolve({ reply: '- [ ] **[LOW]** Mockup entry' }));
vi.mock('../src/inject.js', () => ({
    fetchActiveRuns: (...a) => fetchActiveRuns(...a),
    pollRunStatus: (...a) => pollRunStatus(...a),
    dispatchDerive: (...a) => dispatchDerive(...a),
    dispatchTriage: (...a) => dispatchTriage(...a),
    showInjectToast: vi.fn(),
    mintEntryId: () => 'corr-test',
    findTargetById: () => null,
    TODO_RUN_STATUS_EVENT: 'todoapp:todoRunStatusChange',
    readAssignmentFromWorker: () => Promise.resolve({ ok: false }),
    readRepoFile: () => Promise.resolve({ ok: false }),
    chatWithWorker: (...a) => chatWithWorker(...a),
}));

import { listLogic } from '../src/listLogic.js';
// Importing agentWiring.js runs the three configure* calls as a load side effect —
// the same thing that must happen on app boot.
import '../src/agentWiring.js';
import { renderMockupPreviews } from '../src/mockupFlow.js';
import {
    onQueueChange,
    getLoadedProjectName,
    loadAllQueueRows,
    setDispatchReconcilerDeps,
    stopDispatchReconciler,
    seedSweepState,
    isSweepActive,
    stopSweepTracking,
    startDeriveTracking,
    isDeriveActive,
    stopDeriveTracking,
    fireTriageSweep,
    isTriageInFlight,
    setTriageInFlight,
} from '../src/agentQueueStore.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
async function flush(n = 8) {
    for (let i = 0; i < n; i++) await tick();
}
function setSelected(name) {
    document.body.innerHTML =
        '<div class="selectedProject"><input id="projInput" value="' + name + '"></div>';
}

beforeEach(() => {
    listLogic._reset();
    fetchActiveRuns.mockClear();
    pollRunStatus.mockClear();
    dispatchDerive.mockClear();
    dispatchTriage.mockClear();
    chatWithWorker.mockClear();
    setTriageInFlight(false);
    document.body.innerHTML = '';
});

afterEach(() => {
    stopSweepTracking();
    stopDeriveTracking(true);
    setTriageInFlight(false);
});

describe('agentWiring — boot wiring for the extracted agent subsystems', () => {
    it('configures the run trackers via the new path: seedSweepState probes triage without the board', async () => {
        listLogic.addProject('Alpha');
        setSelected('Alpha');

        seedSweepState();
        await flush();

        // The store's tracker reached the injected Worker probe — proof the wiring
        // ran. Unconfigured (the bug), this call would never happen.
        expect(fetchActiveRuns.mock.calls.some((c) => c[1] === 'triage')).toBe(true);
        expect(isSweepActive()).toBe(true);
    });

    it('configures the derive tracker via the new path: startDeriveTracking probes derive', async () => {
        listLogic.addProject('Alpha');
        setSelected('Alpha');

        startDeriveTracking();
        await flush();

        expect(isDeriveActive()).toBe(true);
        expect(fetchActiveRuns.mock.calls.some((c) => c[1] === 'derive')).toBe(true);
    });

    it('omits the board-only pill/repaint callbacks without throwing (no board is mounted)', async () => {
        listLogic.addProject('Alpha');
        setSelected('Alpha');

        // startDeriveTracking → stopDeriveTracking exercises the paint() call site,
        // and the sweep path exercises refreshStatusPill — both guarded, so a wiring
        // that omits them must not throw.
        expect(() => {
            startDeriveTracking();
            stopDeriveTracking();
            seedSweepState();
        }).not.toThrow();
        await flush();
    });
});

describe('agentWiring — boardless triage dispatcher registered through the boot path', () => {
    it('registers the triage dispatcher so fireTriageSweep dispatches a real run without the board', async () => {
        listLogic.addProject('Alpha');
        setSelected('Alpha');

        // fireTriageSweep resolves to the store's registered dispatcher. Before the
        // fix only the severed board registered one, so this call was a null-
        // dispatcher no-op (resolved null, nothing dispatched). With agentWiring
        // registering it on boot — the board never imported here — a real
        // claude-triage.yml dispatch fires for the selected project.
        const res = await fireTriageSweep('Alpha');
        await flush();

        expect(dispatchTriage).toHaveBeenCalledTimes(1);
        expect(dispatchTriage.mock.calls[0][0]).toBe(listLogic.getProjectId('Alpha'));
        expect(res).toEqual({ ok: true, dispatched: true });
        // The sweep tracker started, so the header pill / nav dot read Working.
        expect(isSweepActive()).toBe(true);
    });

    it('coalesces a rapid double-fire into one dispatch via the shared in-flight guard', async () => {
        listLogic.addProject('Beta');
        setSelected('Beta');

        // Two calls before the first settles: the shared guard drops the second.
        fireTriageSweep('Beta');
        fireTriageSweep('Beta');
        await flush();

        expect(dispatchTriage).toHaveBeenCalledTimes(1);
    });

    it('clears the optimistic Working state when the triage dispatch fails', async () => {
        listLogic.addProject('Gamma');
        setSelected('Gamma');
        dispatchTriage.mockImplementationOnce(() => Promise.resolve({ ok: false, reason: 'boom' }));

        await fireTriageSweep('Gamma');
        await flush();

        // A failed dispatch must not leave the sweep tracker (pill/nav dot) stuck
        // Working, and it releases the in-flight guard for a retry.
        expect(isSweepActive()).toBe(false);
        expect(isTriageInFlight()).toBe(false);
    });

    it('swallows the call with no dispatch when no project id resolves', async () => {
        // No project added → getProjectId returns null, so nothing dispatches.
        setSelected('Ghost');

        const res = await fireTriageSweep('Ghost');
        await flush();

        expect(res).toBe(null);
        expect(dispatchTriage).not.toHaveBeenCalled();
    });
});

describe('agentWiring — mockup flow queue refresh wired through the boot path', () => {
    // Regression: the wiring used to omit refreshAgentQueue from
    // configureMockupFlow on the assumption it was board-only "dead" code, leaving
    // mockupFlow's module-level binding as its inert no-op stub. Choosing a mockup
    // variant still drafted the row in Supabase, but nothing fired the store's
    // onQueueChange notification, so every live mockup host (detail pane, mobile
    // description-editor modal, assignment/coverage modal) kept showing the
    // pre-draft state until an unrelated reload — switching projects and back —
    // repainted it. The board is never imported here, exactly as in the app.
    async function clickUseThis() {
        const container = document.createElement('div');
        document.body.appendChild(container);
        renderMockupPreviews(container, { A: '<p>Alpha</p>' }, { id: 'row-1', context: {} });
        const useBtn = container.querySelector('.agentMockupUse');
        expect(useBtn).toBeTruthy();
        useBtn.click();
        await flush(20);
    }

    it('notifies queue listeners after a chosen mockup drafts its entry', async () => {
        listLogic.addProject('Alpha');
        setSelected('Alpha');

        let notified = 0;
        const off = onQueueChange(() => { notified += 1; });
        try {
            await clickUseThis();
        } finally {
            off();
        }

        // The entry was created (the Worker round-trip ran) AND the wiring's
        // refreshAgentQueue reloaded + notified. Unwired, notified stays 0.
        expect(chatWithWorker).toHaveBeenCalledTimes(1);
        expect(notified).toBeGreaterThan(0);
    });

    it('leaves the selected project loaded in the store after the refresh', async () => {
        listLogic.addProject('Alpha');
        setSelected('Alpha');

        await clickUseThis();

        // refreshAgentQueue re-scopes the cache to the selected project; the
        // no-op stub never touched it.
        expect(getLoadedProjectName()).toBe('Alpha');
    });
});

describe('agentWiring — settled rows follow their pull requests', () => {
    let state;
    let resolveEntryByMarker;
    let setState;

    beforeEach(async () => {
        listLogic.addProject('Alpha');
        state = 'pending';
        resolveEntryByMarker = vi.fn(() => Promise.resolve({ ok: true, found: false }));
        setDispatchReconcilerDeps({
            resolveEntryByMarker,
            findTargetById: () => null,
            refreshShippedMarkersForProject: () => Promise.resolve(),
            resolveEntryRunState: () => state,
        });
        setState = vi.spyOn(listLogic, 'setAgentRunState').mockResolvedValue({ ok: true });
        mockDb.rows = [{ id: 'r1', project_id: listLogic.getProjectId('Alpha'), state: 'no_change', entry_id: 'e1' }];
        await loadAllQueueRows();
    });

    afterEach(() => {
        mockDb.rows = [];
        setDispatchReconcilerDeps(null);
        stopDispatchReconciler();
        vi.restoreAllMocks();
    });

    it('ships a row on the marker read that shows its entry ticked', async () => {
        document.dispatchEvent(new CustomEvent('todoapp:todoRunStatusChange'));
        await flush();
        expect(setState).not.toHaveBeenCalled();
        mockDb.rows = [];
        state = 'shipped';
        document.dispatchEvent(new CustomEvent('todoapp:todoRunStatusChange'));
        await flush();
        expect(setState.mock.calls.map((c) => [c[0], c[1].state])).toEqual([['r1', 'shipped']]);
    });

    it('looks the pull requests up again once the inject targets are in', async () => {
        document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
        await flush();
        expect(resolveEntryByMarker.mock.calls.map((c) => c[0])).toEqual(['e1']);
    });
});
