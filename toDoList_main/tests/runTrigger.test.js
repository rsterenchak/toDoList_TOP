// .github/scripts/run-trigger.cjs — the script claude-run-trigger.yml runs to
// start a Claude run for an entry a commit named. The pure half is tested
// directly; the job itself (`run`) takes its network, clock and file reads as
// deps, so it is driven here against fakes and never touches GitHub or Supabase.
import { vi } from 'vitest';
import trigger from '../../.github/scripts/run-trigger.cjs';

const {
    parseRunTrailers,
    isBotCommit,
    readPushRequest,
    findOpenEntry,
    unfinishedRuns,
    resolveRunModel,
    isThirdPartyModel,
    normalizeGate,
    buildDispatchInputs,
    buildQueueRow,
    buildQueuePatch,
    run,
} = trigger;

const OPEN_ID = 'bbbbbbbb-0000-4000-8000-000000000002';
const DONE_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const REPO = 'someone/some_repo';
const TRAILER = 'Run-Entry: ' + OPEN_ID;

const TODO_FILE = [
    '# TODO LIST',
    '',
    '- [x] **[MEDIUM]** Already shipped — Completed: 2026-12-20',
    '  - Type: feature',
    '  <!-- id: ' + DONE_ID + ' -->',
    '',
    '- [ ] **[HIGH]** Fix the drawer count',
    '  - Type: bug',
    '  - Description: The count is off by one.',
    '  <!-- id: ' + OPEN_ID + ' -->',
    '',
].join('\n');

const PERSON = { name: 'Claude', email: 'noreply@anthropic.com', username: '' };
const BOT = { name: 'claude[bot]', email: '41898282+claude[bot]@users.noreply.github.com', username: 'claude[bot]' };

function commit(message, author, committer) {
    return { id: 'abc', message: message, author: author || PERSON, committer: committer || author || PERSON };
}

describe('run-trigger trailers', () => {
    test('reads the entry id from a line of its own', () => {
        expect(parseRunTrailers('Add TODO entry: x\n\nTodo-Sync: create\n' + TRAILER))
            .toEqual({ entryIds: [OPEN_ID], hold: false });
    });

    test('reads the auto-merge switch only when it says false', () => {
        expect(parseRunTrailers(TRAILER + '\nRun-Auto-Merge: false').hold).toBe(true);
        expect(parseRunTrailers(TRAILER + '\nRun-Auto-Merge: FALSE').hold).toBe(true);
        expect(parseRunTrailers(TRAILER + '\nRun-Auto-Merge: true').hold).toBe(false);
    });

    test('reads the merge gate trailer, and a value it does not know as report', () => {
        expect(parseRunTrailers(TRAILER + '\nRun-Gate: merge').gate).toBe('merge');
        expect(parseRunTrailers(TRAILER + '\nRun-Gate: Report').gate).toBe('report');
        expect(parseRunTrailers(TRAILER + '\nRun-Gate: merg').gate).toBe('report');
        expect(parseRunTrailers(TRAILER + '\nRun-Gate: off').gate).toBeUndefined();
        expect(parseRunTrailers(TRAILER).gate).toBeUndefined();
        expect(parseRunTrailers(TRAILER + '\n  Run-Gate: merge').gate).toBeUndefined();
    });

    test('of two gate trailers in one push, the one that never merges wins', () => {
        expect(readPushRequest([commit(TRAILER + '\nRun-Gate: merge'), commit(TRAILER + '\nRun-Gate: report')]).gate).toBe('report');
        expect(readPushRequest([commit(TRAILER + '\nRun-Gate: merge')]).gate).toBe('merge');
        expect(readPushRequest([commit(TRAILER + '\nRun-Gate: merge', BOT)]).gate).toBeUndefined();
    });

    test('a gate value is merge, report or nothing', () => {
        expect(normalizeGate('MERGE')).toBe('merge');
        expect(normalizeGate('report')).toBe('report');
        expect(normalizeGate('anything')).toBe('report');
        expect(normalizeGate('off')).toBe('');
        expect(normalizeGate('')).toBe('');
        expect(normalizeGate(undefined)).toBe('');
    });

    test('ignores the words inside prose, indented or mid-line', () => {
        expect(parseRunTrailers('Document the trailer `' + TRAILER + '` in CLAUDE.md').entryIds).toEqual([]);
        expect(parseRunTrailers('  ' + TRAILER).entryIds).toEqual([]);
        expect(parseRunTrailers('* ' + TRAILER).entryIds).toEqual([]);
        expect(parseRunTrailers(TRAILER + ' and more words').entryIds).toEqual([]);
        expect(parseRunTrailers('run-entry: ' + OPEN_ID).entryIds).toEqual([]);
    });

    test('keeps each id once', () => {
        expect(parseRunTrailers(TRAILER + '\n' + TRAILER + '\nRun-Entry: other-id').entryIds)
            .toEqual([OPEN_ID, 'other-id']);
    });
});

describe('run-trigger push reading', () => {
    test('a bot is recognised by author or committer', () => {
        expect(isBotCommit(commit('x', BOT))).toBe(true);
        expect(isBotCommit(commit('x', PERSON, BOT))).toBe(true);
        expect(isBotCommit(commit('x', PERSON))).toBe(false);
        expect(isBotCommit({ message: 'x' })).toBe(false);
    });

    test('one named entry is the request', () => {
        expect(readPushRequest([commit('Add TODO entry\n\n' + TRAILER)]))
            .toEqual({ entryId: OPEN_ID, hold: false });
        expect(readPushRequest([commit(TRAILER + '\nRun-Auto-Merge: false')]))
            .toEqual({ entryId: OPEN_ID, hold: true });
    });

    test('a push with no trailer asks for nothing', () => {
        expect(readPushRequest([commit('Add TODO entry: x\n\nTodo-Sync: create')]))
            .toEqual({ entryId: '', hold: false });
        expect(readPushRequest(undefined)).toEqual({ entryId: '', hold: false });
    });

    test('a trailer in a bot commit is never read', () => {
        expect(readPushRequest([commit(TRAILER, BOT)])).toEqual({ entryId: '', hold: false });
        expect(readPushRequest([commit('Merge pull request #1\n\n' + TRAILER, PERSON, BOT)]))
            .toEqual({ entryId: '', hold: false });
    });

    test('two entries in one push are refused', () => {
        const asked = readPushRequest([commit(TRAILER), commit('Run-Entry: another-id')]);
        expect(asked.error).toMatch(/names 2 entries/);
        expect(asked.entryId).toBeUndefined();
    });

    test('the same entry named twice is one request', () => {
        expect(readPushRequest([commit(TRAILER), commit(TRAILER)]).entryId).toBe(OPEN_ID);
    });

    test('an id that is not safe to query with is refused', () => {
        expect(readPushRequest([commit('Run-Entry: a&b=c')]).error).toMatch(/characters an id never has/);
    });
});

describe('run-trigger entry and run checks', () => {
    test('findOpenEntry tells open, checked and missing apart', () => {
        expect(findOpenEntry(TODO_FILE, OPEN_ID).entry.title).toBe('Fix the drawer count');
        expect(findOpenEntry(TODO_FILE, DONE_ID)).toEqual({ reason: 'checked' });
        expect(findOpenEntry(TODO_FILE, 'nope')).toEqual({ reason: 'missing' });
    });

    test('unfinishedRuns keeps every status but completed', () => {
        const runs = [{ status: 'completed' }, { status: 'queued' }, { status: 'in_progress' }, { status: 'waiting' }, null];
        expect(unfinishedRuns(runs).map((r) => r.status)).toEqual(['queued', 'in_progress', 'waiting']);
        expect(unfinishedRuns(undefined)).toEqual([]);
    });
});

describe('run-trigger model and inputs', () => {
    const rows = [
        { repo: 'someone/Some_Repo', user_id: 'u1', models: { run: 'claude-fable-5-2' }, auto_merge_3p: false },
        { repo: '*', user_id: 'u1', models: { run: 'kimi-k2' }, auto_merge_3p: false },
        { repo: '*', user_id: 'u2', models: { run: 'deepseek-x' }, auto_merge_3p: true },
        { repo: 'someone/other', user_id: 'u1', models: {}, auto_merge_3p: false },
    ];

    test('the repo pick wins, matched without regard to case', () => {
        expect(resolveRunModel(rows, REPO)).toEqual({ model: 'claude-fable-5-2', source: 'repo', autoMerge3p: false });
    });

    test('the owner\'s global pick is next, never another user\'s', () => {
        expect(resolveRunModel(rows, 'someone/other')).toEqual({ model: 'kimi-k2', source: 'global', autoMerge3p: false });
    });

    test('nothing configured means the workflow default', () => {
        expect(resolveRunModel([{ repo: REPO, user_id: 'u9', models: null }], REPO))
            .toEqual({ model: '', source: 'default', autoMerge3p: false });
        expect(resolveRunModel([], REPO)).toEqual({ model: '', source: 'default', autoMerge3p: false });
    });

    test('trust at either scope counts', () => {
        const trusted = [
            { repo: REPO, user_id: 'u1', models: { run: 'kimi-k2' }, auto_merge_3p: false },
            { repo: '*', user_id: 'u1', models: {}, auto_merge_3p: true },
        ];
        expect(resolveRunModel(trusted, REPO).autoMerge3p).toBe(true);
    });

    test('only a non-claude model is third party', () => {
        expect(isThirdPartyModel('claude-opus-5-6')).toBe(false);
        expect(isThirdPartyModel('')).toBe(false);
        expect(isThirdPartyModel('kimi-k2')).toBe(true);
    });

    test('inputs carry only what differs from the workflow defaults', () => {
        expect(buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1' }))
            .toEqual({ mode: 'entry', entry_id: OPEN_ID, correlation_id: 'c1' });
        expect(buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', model: 'claude-fable-5-2' }))
            .toEqual({ mode: 'entry', entry_id: OPEN_ID, correlation_id: 'c1', model: 'claude-fable-5-2' });
    });

    test('auto-merge is switched off by the trailer or an untrusted third-party model', () => {
        expect(buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', hold: true }).auto_merge).toBe('false');
        expect(buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', model: 'kimi-k2' }).auto_merge).toBe('false');
        expect(buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', model: 'kimi-k2', autoMerge3p: true }).auto_merge)
            .toBeUndefined();
    });

    test('the gate is sent only when asked for, beside a hold when there is one', () => {
        expect(buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', gate: 'merge' }))
            .toEqual({ mode: 'entry', entry_id: OPEN_ID, correlation_id: 'c1', gate: 'merge' });
        expect(buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', gate: 'report', hold: true }))
            .toEqual({ mode: 'entry', entry_id: OPEN_ID, correlation_id: 'c1', auto_merge: 'false', gate: 'report' });
        expect('gate' in buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', gate: '' })).toBe(false);
        expect('gate' in buildDispatchInputs({ entryId: OPEN_ID, correlationId: 'c1', gate: 'yes' })).toBe(false);
    });
});

describe('run-trigger queue row', () => {
    const todo = { id: 't1', project_id: 'p1', title: 'Fix the drawer count', description: 'the entry' };

    test('a new row has the shape insertDispatchedRun writes', () => {
        expect(buildQueueRow(todo, { entryId: OPEN_ID, correlationId: 'c1', runId: 77, model: 'claude-fable-5-2' })).toEqual({
            project_id: 'p1',
            todo_id: 't1',
            state: 'dispatched',
            auto: false,
            entry_id: OPEN_ID,
            correlation_id: 'c1',
            context: { title: 'Fix the drawer count', description: 'the entry' },
            run_id: 77,
            model: 'claude-fable-5-2',
        });
    });

    test('run id and model are left out when unknown', () => {
        const row = buildQueueRow({ id: 't1', project_id: 'p1', title: 'x' }, { entryId: OPEN_ID, correlationId: 'c1', runId: null, model: '' });
        expect('run_id' in row).toBe(false);
        expect('model' in row).toBe(false);
        expect(row.context).toEqual({ title: 'x', description: null });
    });

    test('a patch moves the row to dispatched with the new ids', () => {
        expect(buildQueuePatch({ entryId: OPEN_ID, correlationId: 'c1', runId: null, model: '' }))
            .toEqual({ state: 'dispatched', entry_id: OPEN_ID, correlation_id: 'c1' });
    });
});

// ── The whole job, against fakes ─────────────────────────────────────

// A fake GitHub + Supabase. `opts` sets what each answers; every request made is
// kept in `calls` as { method, url, body }.
function fakeWorld(opts) {
    const o = opts || {};
    const calls = [];
    let listings = 0;
    function reply(status, data) {
        return {
            status: status,
            ok: status >= 200 && status < 300,
            text: async function () { return data === undefined ? '' : (typeof data === 'string' ? data : JSON.stringify(data)); },
        };
    }
    async function fetchFake(url, init) {
        const method = (init && init.method) || 'GET';
        const body = init && init.body ? JSON.parse(init.body) : null;
        calls.push({ method: method, url: url, body: body });
        if (url.indexOf('/rest/v1/inject_targets') !== -1) {
            if (o.registryDown) return reply(500, 'down');
            return reply(200, o.targets || [{ repo: REPO, file_path: 'TODO.md', user_id: 'u1', models: {}, auto_merge_3p: false }]);
        }
        if (url.indexOf('/actions/workflows/claude-run.yml/runs') !== -1) {
            listings++;
            if (listings === 1) return reply(200, { workflow_runs: o.runsBefore || [{ id: 1, status: 'completed', name: 'Claude run old' }] });
            return reply(200, { workflow_runs: [{ id: 4242, status: 'queued', name: 'Claude run corr-1 · entry · default', html_url: 'https://example.test/run/4242' }] });
        }
        if (url.indexOf('/actions/workflows/claude-run.yml/dispatches') !== -1) {
            return reply(o.dispatchStatus || 204);
        }
        if (url.indexOf('/rest/v1/todos') !== -1) {
            return reply(200, o.todo === null ? [] : [o.todo || { id: 't1', project_id: 'p1', title: 'Fix the drawer count', description: 'the entry' }]);
        }
        if (url.indexOf('/rest/v1/agent_queue') !== -1) {
            if (method === 'GET') {
                if (url.indexOf('todo_id=eq.') !== -1) return reply(200, o.existingRow ? [o.existingRow] : []);
                return reply(200, []);
            }
            if (o.queueWriteFails) return reply(400, 'refused');
            return reply(201);
        }
        return reply(404, 'unexpected ' + url);
    }
    const env = Object.assign({
        GITHUB_REPOSITORY: REPO,
        GITHUB_EVENT_NAME: 'push',
        GH_TOKEN: 'gh-token',
        SUPABASE_URL: 'https://db.example.test',
        SUPABASE_SERVICE_ROLE_KEY: 'service-key',
        DEFAULT_BRANCH: 'main',
        COMMITS: JSON.stringify(o.commits || [commit('Add TODO entry: x\n\n' + TRAILER)]),
    }, o.env || {});
    const deps = {
        env: env,
        fetch: fetchFake,
        sleep: async function () {},
        readFile: function (p) {
            if (p !== 'TODO.md') throw new Error('no such file');
            return o.file || TODO_FILE;
        },
        newId: function () { return 'corr-1'; },
    };
    return { deps: deps, calls: calls };
}

function dispatches(calls) {
    return calls.filter((c) => c.url.indexOf('/dispatches') !== -1);
}

function queueWrites(calls) {
    return calls.filter((c) => c.url.indexOf('/rest/v1/agent_queue') !== -1 && c.method !== 'GET');
}

describe('run-trigger job', () => {
    let logSpy;
    beforeEach(() => { logSpy = vi.spyOn(console, 'log').mockImplementation(() => {}); });
    afterEach(() => { logSpy.mockRestore(); });

    function logged() {
        return logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    }

    test('starts the named entry and records it for the app', async () => {
        const w = fakeWorld();
        expect(await run(w.deps)).toBe(0);
        const sent = dispatches(w.calls);
        expect(sent).toHaveLength(1);
        expect(sent[0].method).toBe('POST');
        expect(sent[0].url).toBe('https://api.github.com/repos/' + REPO + '/actions/workflows/claude-run.yml/dispatches');
        expect(sent[0].body).toEqual({ ref: 'main', inputs: { mode: 'entry', entry_id: OPEN_ID, correlation_id: 'corr-1' } });
        const writes = queueWrites(w.calls);
        expect(writes).toHaveLength(1);
        expect(writes[0].method).toBe('POST');
        expect(writes[0].body).toEqual({
            project_id: 'p1',
            todo_id: 't1',
            state: 'dispatched',
            auto: false,
            entry_id: OPEN_ID,
            correlation_id: 'corr-1',
            context: { title: 'Fix the drawer count', description: 'the entry' },
            run_id: 4242,
        });
    });

    test('patches the todo\'s existing queue row instead of adding a second', async () => {
        const w = fakeWorld({ existingRow: { id: 'row-9' } });
        expect(await run(w.deps)).toBe(0);
        const writes = queueWrites(w.calls);
        expect(writes).toHaveLength(1);
        expect(writes[0].method).toBe('PATCH');
        expect(writes[0].url).toContain('agent_queue?id=eq.row-9');
        expect(writes[0].body).toEqual({ state: 'dispatched', entry_id: OPEN_ID, correlation_id: 'corr-1', run_id: 4242 });
    });

    test('sends the registry\'s model, and holds the PR for an untrusted third-party one', async () => {
        const w = fakeWorld({ targets: [{ repo: REPO, file_path: 'TODO.md', user_id: 'u1', models: { run: 'kimi-k2' }, auto_merge_3p: false }] });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)[0].body.inputs).toEqual({
            mode: 'entry', entry_id: OPEN_ID, correlation_id: 'corr-1', model: 'kimi-k2', auto_merge: 'false',
        });
    });

    test('the auto-merge trailer leaves the PR open', async () => {
        const w = fakeWorld({ commits: [commit(TRAILER + '\nRun-Auto-Merge: false')] });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)[0].body.inputs.auto_merge).toBe('false');
    });

    test('the gate trailer starts the run with the merge gate', async () => {
        const w = fakeWorld({ commits: [commit(TRAILER + '\nRun-Gate: report')] });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)[0].body.inputs).toEqual({
            mode: 'entry', entry_id: OPEN_ID, correlation_id: 'corr-1', gate: 'report',
        });
        expect(logged()).toMatch('merge gate (report)');
    });

    test('a manual run takes the gate from its input', async () => {
        const w = fakeWorld({ env: { GITHUB_EVENT_NAME: 'workflow_dispatch', ENTRY_ID: OPEN_ID, GATE: 'merge' } });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)[0].body.inputs.gate).toBe('merge');
        const off = fakeWorld({ env: { GITHUB_EVENT_NAME: 'workflow_dispatch', ENTRY_ID: OPEN_ID, GATE: 'off' } });
        expect(await run(off.deps)).toBe(0);
        expect('gate' in dispatches(off.calls)[0].body.inputs).toBe(false);
    });

    test('a push with no trailer does nothing and makes no request', async () => {
        const w = fakeWorld({ commits: [commit('Add TODO entry: x\n\nTodo-Sync: create')] });
        expect(await run(w.deps)).toBe(0);
        expect(w.calls).toEqual([]);
    });

    test('a bot\'s trailer does nothing and makes no request', async () => {
        const w = fakeWorld({ commits: [commit(TRAILER, BOT)] });
        expect(await run(w.deps)).toBe(0);
        expect(w.calls).toEqual([]);
    });

    test('refuses an id that is not in the file', async () => {
        const w = fakeWorld({ commits: [commit('Run-Entry: not-in-the-file')] });
        expect(await run(w.deps)).toBe(1);
        expect(dispatches(w.calls)).toEqual([]);
        expect(logged()).toMatch(/No open entry with id not-in-the-file/);
    });

    test('refuses an entry that is already checked off', async () => {
        const w = fakeWorld({ commits: [commit('Run-Entry: ' + DONE_ID)] });
        expect(await run(w.deps)).toBe(1);
        expect(dispatches(w.calls)).toEqual([]);
        expect(logged()).toMatch(/already checked off/);
    });

    test('refuses two entries in one push before asking anyone anything', async () => {
        const w = fakeWorld({ commits: [commit(TRAILER), commit('Run-Entry: ' + DONE_ID)] });
        expect(await run(w.deps)).toBe(1);
        expect(w.calls).toEqual([]);
    });

    test('refuses while a Claude run is queued or in progress', async () => {
        const w = fakeWorld({ runsBefore: [{ id: 5, status: 'in_progress', html_url: 'https://example.test/run/5' }] });
        expect(await run(w.deps)).toBe(1);
        expect(dispatches(w.calls)).toEqual([]);
        expect(queueWrites(w.calls)).toEqual([]);
        expect(logged()).toMatch(/already queued or in progress/);
    });

    test('starts nothing when the registry cannot be read', async () => {
        const w = fakeWorld({ registryDown: true });
        expect(await run(w.deps)).toBe(1);
        expect(dispatches(w.calls)).toEqual([]);
    });

    test('starts nothing when the repo has no registry row', async () => {
        const w = fakeWorld({ targets: [{ repo: 'someone/else', file_path: 'TODO.md', user_id: 'u1' }] });
        expect(await run(w.deps)).toBe(1);
        expect(dispatches(w.calls)).toEqual([]);
    });

    test('fails, with no app record, when GitHub refuses the dispatch', async () => {
        const w = fakeWorld({ dispatchStatus: 403 });
        expect(await run(w.deps)).toBe(1);
        expect(queueWrites(w.calls)).toEqual([]);
        expect(logged()).toMatch(/GitHub refused to start the run \(403\)/);
    });

    test('a failed app record is a warning, not a failed job', async () => {
        const w = fakeWorld({ queueWriteFails: true });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)).toHaveLength(1);
        expect(logged()).toMatch(/::warning::The run started, but its record for the app was not written/);
    });

    test('an entry with no todo still starts, with a warning', async () => {
        const w = fakeWorld({ todo: null });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)).toHaveLength(1);
        expect(queueWrites(w.calls)).toEqual([]);
        expect(logged()).toMatch(/has no todo/);
    });

    test('waits for Todo sync\'s row when the same push asked for it', async () => {
        const w = fakeWorld({ commits: [commit('Add TODO entry: x\n\nTodo-Sync: create\n' + TRAILER)] });
        let looks = 0;
        const inner = w.deps.fetch;
        w.deps.fetch = async function (url, init) {
            if (url.indexOf('/rest/v1/todos') !== -1) {
                looks++;
                if (looks < 3) {
                    w.calls.push({ method: 'GET', url: url, body: null });
                    return { status: 200, ok: true, text: async () => '[]' };
                }
            }
            return inner(url, init);
        };
        expect(await run(w.deps)).toBe(0);
        expect(looks).toBe(3);
        expect(queueWrites(w.calls)).toHaveLength(1);
    });

    test('a dry run reports and starts nothing', async () => {
        const w = fakeWorld({ env: { GITHUB_EVENT_NAME: 'workflow_dispatch', ENTRY_ID: OPEN_ID, DRY_RUN: 'true', COMMITS: 'null' } });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)).toEqual([]);
        expect(queueWrites(w.calls)).toEqual([]);
        expect(logged()).toMatch(/Dry run, would start: Fix the drawer count/);
    });

    test('a manual run starts the entry it is given', async () => {
        const w = fakeWorld({ env: { GITHUB_EVENT_NAME: 'workflow_dispatch', ENTRY_ID: OPEN_ID, HOLD: 'true', COMMITS: 'null' } });
        expect(await run(w.deps)).toBe(0);
        expect(dispatches(w.calls)[0].body.inputs).toEqual({
            mode: 'entry', entry_id: OPEN_ID, correlation_id: 'corr-1', auto_merge: 'false',
        });
    });
});
