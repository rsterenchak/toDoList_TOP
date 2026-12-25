import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// A run started from the run deck, "Run this entry" or the post-inject prompt was
// recorded only in this browser, so the Worker had no agent_queue row to hang the
// run's screenshots on. dispatchEntryRun now records the dispatch on a queue row.
// These tests run it against an in-memory agent_queue table; only the Worker calls
// are stubbed, so the Runs tab, the run guard and the reconciler are the real ones.

const db = vi.hoisted(() => ({ rows: [], inserts: [], updates: [], failWrites: false }));

vi.mock('../src/supabaseClient.js', () => {
    const ok = (data) => Promise.resolve({ data: data === undefined ? null : data, error: null });
    const failure = () => Promise.resolve({ data: null, error: { message: 'offline' } });
    function queueTable() {
        return {
            select: () => {
                const all = ok(db.rows.map((r) => ({ ...r })));
                all.eq = (col, val) => ok(db.rows.filter((r) => r[col] === val).map((r) => ({ ...r })));
                return all;
            },
            insert: (row) => {
                db.inserts.push(row);
                if (db.failWrites) return failure();
                db.rows.push({ id: 'q' + (db.rows.length + 1), created_at: new Date().toISOString(), ...row });
                return ok();
            },
            update: (patch) => ({
                eq: (col, id) => {
                    db.updates.push({ id, patch });
                    if (db.failWrites) return failure();
                    db.rows.filter((r) => r.id === id).forEach((r) => Object.assign(r, patch));
                    return ok();
                },
            }),
        };
    }
    function otherTable() {
        const q = {
            select: () => q, order: () => ok([]), insert: () => ok(), upsert: () => ok(),
            update: () => q, delete: () => q, eq: () => ok(),
        };
        return q;
    }
    return {
        supabase: {
            auth: {
                getSession: () => ok({ session: null }),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
            },
            from: (table) => (table === 'agent_queue' ? queueTable() : otherTable()),
            channel: () => ({ on() { return this; }, subscribe() { return this; }, unsubscribe() {} }),
            removeChannel: () => {},
        },
    };
});

const worker = vi.hoisted(() => ({}));

vi.mock('../src/inject.js', async (importOriginal) => ({
    ...(await importOriginal()),
    dispatchRun: (...a) => worker.dispatchRun(...a),
    withRunSlot: (target, work) => work(),
    injectEntry: (...a) => worker.injectEntry(...a),
    pollRunStatus: (...a) => worker.pollRunStatus(...a),
    readTodoMdFromWorker: (...a) => worker.readTodoMdFromWorker(...a),
    showInjectToast: (...a) => worker.showInjectToast(...a),
    refreshShippedMarkers: () => Promise.resolve(),
}));

// The real reconciler, unless a test makes its kick fail.
const kick = vi.hoisted(() => ({ fails: false }));

vi.mock('../src/agentQueueStore.js', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        kickDispatchReconciler: () => (kick.fails
            ? Promise.reject(new Error('kick failed'))
            : actual.kickDispatchReconciler()),
    };
});

const { listLogic } = await import('../src/listLogic.js');
const { dispatchEntryRun } = await import('../src/todoMdViewer.js');
const { getDisplayRunRecords, mountClaudeSheet } = await import('../src/claudeSheet.js');
const { buildDispatchBlock } = await import('../src/toDoRow.js');
const store = await import('../src/agentQueueStore.js');
const { readActiveRun, clearActiveRun, writeActiveRun, writeActiveRedeploy, clearActiveRedeploy } =
    await import('../src/runState.js');

const PROJECT = 'Deck Project';
const TARGET = { repo: 'owner/name', file_path: 'TODO.md' };
const ENTRY = 'entry-abc';
let todoId;
let todoText;

function run(over) {
    return dispatchEntryRun({
        entryId: ENTRY, projectName: PROJECT, target: TARGET, title: 'Do the thing', ...over,
    });
}

const ROW_WRITE_FAILED = "Run started, but its screenshots won't show here: ";

function errorToasts() {
    return worker.showInjectToast.mock.calls.filter((c) => c[1] === 'error').map((c) => c[0]);
}

// Let the un-awaited row write and the reconciler kick behind it finish.
async function settle() {
    await vi.advanceTimersByTimeAsync(0);
}

// The reload a realtime push triggers for the on-screen project.
async function loadRows() {
    await Promise.all([store.loadQueueRows(PROJECT), store.loadAllQueueRows()]);
    store.notifyQueueChange();
}

beforeEach(async () => {
    vi.useFakeTimers();
    localStorage.clear();
    document.body.innerHTML = '';
    db.rows = [];
    db.inserts = [];
    db.updates = [];
    db.failWrites = false;
    kick.fails = false;
    worker.dispatchRun = vi.fn(() => Promise.resolve({ ok: true }));
    worker.injectEntry = vi.fn(() => Promise.resolve({ ok: true }));
    worker.pollRunStatus = vi.fn(() => Promise.resolve({ ok: true, found: false }));
    worker.showInjectToast = vi.fn();
    worker.readTodoMdFromWorker = vi.fn(() => Promise.resolve({
        ok: true, content: '- [x] Do the thing\n  <!-- id: ' + ENTRY + ' -->\n',
    }));

    listLogic._reset();
    listLogic.addProject(PROJECT);
    todoText = '- [ ] Do the thing\n  - Type: bug\n  <!-- id: ' + ENTRY + ' -->';
    todoId = listLogic.addEntryTodo(PROJECT, 'Do the thing', todoText, ENTRY);
    store.setQueueRows([], PROJECT);
    await store.loadAllQueueRows();
    mountClaudeSheet(document.body);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
    // Drain the run pollers: past the give-up window each one stops itself.
    await vi.advanceTimersByTimeAsync(21 * 60 * 1000);
    store.stopDispatchReconciler();
    clearActiveRun(PROJECT);
    clearActiveRedeploy(PROJECT);
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('dispatchEntryRun — the queue row', () => {
    it('inserts one dispatched row for a todo that has none, after a single dispatch', async () => {
        const res = await run();
        await settle();

        expect(res.ok).toBe(true);
        expect(worker.dispatchRun).toHaveBeenCalledTimes(1);
        expect(db.updates).toEqual([]);
        expect(db.inserts).toEqual([{
            project_id: listLogic.getProjectId(PROJECT),
            todo_id: todoId,
            state: 'dispatched',
            auto: false,
            entry_id: ENTRY,
            correlation_id: res.correlationId,
            context: { title: 'Do the thing', description: todoText },
        }]);
        // Reconciling is armed, so the row settles without a reload.
        expect(store.isReconcilePollerActive()).toBe(true);
    });

    it('patches the todo\'s existing row instead of inserting a second', async () => {
        worker.dispatchRun.mockResolvedValue({ ok: true, runId: 99, model: 'claude-opus-5-5' });
        db.rows = [{ id: 'old', project_id: listLogic.getProjectId(PROJECT), todo_id: todoId, state: 'failed' }];
        await loadRows();

        const res = await run();
        await settle();

        expect(db.inserts).toEqual([]);
        expect(db.updates[0]).toEqual({
            id: 'old',
            patch: {
                state: 'dispatched', entry_id: ENTRY, correlation_id: res.correlationId,
                run_id: 99, model: 'claude-opus-5-5',
            },
        });
    });

    it('stays a tracked, successful dispatch and says why when the row write fails', async () => {
        db.failWrites = true;
        const res = await run();
        await settle();

        expect(res).toEqual({ ok: true, correlationId: expect.any(String) });
        expect(readActiveRun(PROJECT).correlationId).toBe(res.correlationId);
        expect(getDisplayRunRecords().map((r) => r.correlationId)).toEqual([res.correlationId]);
        expect(errorToasts()).toEqual([ROW_WRITE_FAILED + 'offline']);
        // Raised last, so it is the toast left on screen.
        expect(worker.showInjectToast.mock.lastCall[1]).toBe('error');
        expect(console.warn).toHaveBeenCalled();
    });

    it('says why when patching the existing row fails', async () => {
        db.rows = [{ id: 'old', project_id: listLogic.getProjectId(PROJECT), todo_id: todoId, state: 'failed' }];
        await loadRows();
        db.failWrites = true;

        expect((await run()).ok).toBe(true);
        await settle();
        expect(db.inserts).toEqual([]);
        expect(errorToasts()).toEqual([ROW_WRITE_FAILED + 'offline']);
    });

    it.each([
        ['rejects', () => Promise.reject(new Error('socket closed'))],
        ['throws before returning', () => { throw new Error('socket closed'); }],
    ])('says why when the write %s', async (_how, write) => {
        vi.spyOn(listLogic, 'insertDispatchedRun').mockImplementation(write);
        const res = await run();
        await settle();

        expect(res).toEqual({ ok: true, correlationId: expect.any(String) });
        expect(errorToasts()).toEqual([ROW_WRITE_FAILED + 'socket closed']);
        expect(worker.showInjectToast.mock.lastCall[1]).toBe('error');
    });

    it.each([
        ['cuts a long reason to 80 characters', { ok: false, error: 'x'.repeat(200) }, 'x'.repeat(80)],
        ['falls back when there is no reason', { ok: false }, 'unknown error'],
    ])('%s', async (_what, result, reason) => {
        vi.spyOn(listLogic, 'insertDispatchedRun').mockResolvedValue(result);
        await run();
        await settle();
        expect(errorToasts()).toEqual([ROW_WRITE_FAILED + reason]);
    });

    it('raises no error toast after a good write', async () => {
        await run();
        await settle();
        expect(db.rows).toHaveLength(1);
        expect(worker.showInjectToast.mock.calls).toEqual([['Entry run dispatched']]);
    });

    it('raises no error toast when only the reconciler kick fails', async () => {
        kick.fails = true;
        await run();
        await settle();
        expect(db.rows).toHaveLength(1);
        expect(worker.showInjectToast.mock.calls).toEqual([['Entry run dispatched']]);
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('reconciler'), expect.anything());
    });

    it('writes nothing, silently, for an entry that resolves to no todo', async () => {
        const res = await run({ entryId: 'someone-elses-entry' });
        await settle();
        expect(res.ok).toBe(true);
        expect(db.inserts).toEqual([]);
        expect(db.updates).toEqual([]);
        expect(errorToasts()).toEqual([]);
    });

    it('writes nothing when the dispatch fails or a guard refuses it', async () => {
        worker.dispatchRun.mockResolvedValue({ ok: false, reason: 'nope' });
        expect((await run()).ok).toBe(false);

        writeActiveRedeploy(PROJECT, { startedAt: Date.now() });
        expect((await run()).ok).toBe(false);
        clearActiveRedeploy(PROJECT);

        writeActiveRun(PROJECT, { correlationId: 'other', project: PROJECT, dispatchedAt: Date.now() });
        expect((await run()).ok).toBe(false);

        await settle();
        expect(worker.dispatchRun).toHaveBeenCalledTimes(1);
        expect(db.inserts).toEqual([]);
        expect(db.updates).toEqual([]);
    });
});

describe('dispatchEntryRun — the Runs tab and the run guard', () => {
    it('lists the run once when a queue row and a local record both exist', async () => {
        const res = await run();
        await settle();
        await loadRows();

        const shown = getDisplayRunRecords();
        expect(shown).toHaveLength(1);
        expect(shown[0]).toMatchObject({
            __fromQueue: true, entryId: ENTRY, correlationId: res.correlationId, title: 'Do the thing',
        });
    });

    it.each([
        ['shipped', 'success'],
        ['failed', 'failure'],
    ])('frees the guard when the run ends %s, though its row is already loaded', async (state, conclusion) => {
        await run();
        await settle();
        await loadRows();
        getDisplayRunRecords();
        expect(readActiveRun(PROJECT)).not.toBeNull();

        worker.pollRunStatus.mockResolvedValue({ ok: true, found: true, status: 'completed', conclusion: conclusion, runId: 7 });
        db.rows[0].state = state;
        await loadRows();
        await vi.advanceTimersByTimeAsync(15000);

        expect(readActiveRun(PROJECT)).toBeNull();
        expect(getDisplayRunRecords()).toHaveLength(1);
        // Settled, the local copy goes like any other record a queue row covers.
        expect(JSON.parse(localStorage.getItem('todoapp_claudeRuns'))).toEqual([]);
        expect((await run()).ok).toBe(true);
    });
});

describe('Retry on a row an entry run inserted', () => {
    it('dispatches the same entry id again and writes nothing to TODO.md', async () => {
        await run();
        await settle();
        db.rows[0].state = 'failed';
        await loadRows();
        const row = store.getQueueRowForTodo(todoId);
        expect(row.draft).toBeUndefined();

        const item = listLogic.listItems(PROJECT).find((i) => i.id === todoId);
        const block = buildDispatchBlock(item, row, 'retry', PROJECT);
        const btn = block.querySelector('.descDispatchButton');
        expect(btn.disabled).toBe(false);
        btn.click();
        await settle();

        expect(worker.injectEntry).not.toHaveBeenCalled();
        expect(worker.dispatchRun).toHaveBeenCalledTimes(2);
        expect(worker.dispatchRun.mock.calls[1][0]).toMatchObject({ mode: 'entry', entryId: ENTRY });
        expect(db.rows).toHaveLength(1);
        expect(db.rows[0].state).toBe('dispatched');
    });
});
