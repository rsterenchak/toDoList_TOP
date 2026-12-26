// .github/scripts/unattended.cjs — the script claude-unattended.yml runs on a
// timer to start the next entry marked `Unattended: yes`. The pure half is
// tested directly; the tick itself (`run`) takes its network, clock, file reads
// and the start as deps, so it is driven here against fakes and never touches
// GitHub or Supabase.
import unattended from '../../.github/scripts/unattended.cjs';
import trigger from '../../.github/scripts/run-trigger.cjs';

const {
    markedEntries,
    readCap,
    readGate,
    startOfDay,
    startedByWorkflow,
    readRuns,
    waitingPulls,
    run,
} = unattended;

const REPO = 'someone/some_repo';
const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const C = 'cccccccc-0000-4000-8000-00000000000c';
const D = 'dddddddd-0000-4000-8000-00000000000d';

function entry(box, title, id, extra) {
    return ['- [' + box + '] **[LOW]** ' + title, '  - Type: bug', '  - File: `toDoList_main/src/a.js`']
        .concat(extra || [])
        .concat(['  <!-- id: ' + id + ' -->'])
        .join('\n');
}
const MARK = '  - Unattended: yes';
const BACKLOG = [
    '# TODO LIST',
    '',
    entry('x', 'Done and marked', D, [MARK]),
    '',
    entry(' ', 'Not marked', C),
    '',
    entry(' ', 'First marked', A, [MARK]),
    '',
    entry(' ', 'Second marked', B, [MARK]),
    '',
].join('\n');

// 2026-12-26 13:00 UTC is 05:00 that day in Los Angeles, whose day began 08:00 UTC.
const NOW = Date.parse('2026-12-26T13:00:00Z');
const BOT = { login: 'github-actions[bot]', type: 'Bot' };
const PERSON = { login: 'someone', type: 'User' };
function claudeRun(over) {
    return Object.assign({ id: 1, status: 'completed', conclusion: 'success', created_at: '2026-12-26T09:00:00Z', actor: BOT, triggering_actor: BOT }, over || {});
}

describe('the mark', () => {
    it('picks open entries that carry it, in file order', () => {
        expect(markedEntries(BACKLOG).map((e) => e.id)).toEqual([A, B]);
    });
    it('reads only the exact value yes, on a line of its own', () => {
        const no = entry(' ', 'x', A, ['  - Unattended: no']);
        const later = entry(' ', 'x', A, ['  - Unattended: yes, later']);
        const prose = entry(' ', 'x', A, ['  - Description: set Unattended: yes on it']);
        const upper = entry(' ', 'x', A, ['  - Unattended: YES']);
        expect(markedEntries(no)).toEqual([]);
        expect(markedEntries(later)).toEqual([]);
        expect(markedEntries(prose)).toEqual([]);
        expect(markedEntries(upper).length).toBe(1);
    });
    it('ignores an entry with no id marker', () => {
        expect(markedEntries('- [ ] **[LOW]** x\n  - Type: bug\n' + MARK)).toEqual([]);
    });
});

describe('the variables', () => {
    it('reads the cap as a whole number, else 10', () => {
        expect(readCap('5')).toBe(5);
        expect(readCap(' 25 ')).toBe(25);
        expect(readCap('0')).toBe(0);
        expect(readCap('')).toBe(10);
        expect(readCap(undefined)).toBe(10);
        expect(readCap(null)).toBe(10);
        expect(readCap('lots')).toBe(10);
        expect(readCap('-2')).toBe(10);
        expect(readCap('3.5')).toBe(10);
    });
    it('reads the gate as merge only for the exact word', () => {
        expect(readGate('merge')).toBe('merge');
        expect(readGate(' MERGE ')).toBe('merge');
        expect(readGate('')).toBe('report');
        expect(readGate('off')).toBe('report');
        expect(readGate('merg')).toBe('report');
    });
});

describe('startOfDay', () => {
    it('finds midnight in the time zone', () => {
        expect(new Date(startOfDay(NOW, 'America/Los_Angeles')).toISOString()).toBe('2026-12-26T08:00:00.000Z');
        expect(new Date(startOfDay(NOW, 'UTC')).toISOString()).toBe('2026-12-26T00:00:00.000Z');
    });
    it('follows the clock change', () => {
        const july = Date.parse('2026-07-04T03:00:00Z');
        expect(new Date(startOfDay(july, 'America/Los_Angeles')).toISOString()).toBe('2026-07-03T07:00:00.000Z');
    });
    it('falls back to UTC for a zone it does not know', () => {
        expect(new Date(startOfDay(NOW, 'Not/AZone')).toISOString()).toBe('2026-12-26T00:00:00.000Z');
        expect(new Date(startOfDay(NOW, '')).toISOString()).toBe('2026-12-26T00:00:00.000Z');
    });
});

describe('readRuns', () => {
    const dayStart = Date.parse('2026-12-26T08:00:00Z');
    it('tells a workflow\'s start from a person\'s', () => {
        expect(startedByWorkflow(claudeRun())).toBe(true);
        expect(startedByWorkflow(claudeRun({ actor: PERSON, triggering_actor: PERSON }))).toBe(false);
        expect(startedByWorkflow({ actor: { login: 'claude[bot]' } })).toBe(true);
    });
    it('counts only today\'s runs a workflow started', () => {
        const out = readRuns([
            claudeRun({ id: 4, created_at: '2026-12-26T12:00:00Z' }),
            claudeRun({ id: 3, created_at: '2026-12-26T09:00:00Z', actor: PERSON, triggering_actor: PERSON }),
            claudeRun({ id: 2, created_at: '2026-12-26T08:00:00Z' }),
            claudeRun({ id: 1, created_at: '2026-12-26T07:59:59Z' }),
        ], dayStart);
        expect(out.startedToday).toBe(2);
        expect(out.inFlight).toBe(null);
        expect(out.lastFailed).toBe(null);
    });
    it('sees a run that is queued or going', () => {
        expect(readRuns([claudeRun({ status: 'queued', conclusion: null })], dayStart).inFlight.status).toBe('queued');
        expect(readRuns([claudeRun({ status: 'pending', conclusion: null })], dayStart).inFlight.status).toBe('pending');
    });
    it('flags the newest finished run only when a workflow started it and it did not succeed', () => {
        expect(readRuns([claudeRun({ conclusion: 'failure' })], dayStart).lastFailed.conclusion).toBe('failure');
        expect(readRuns([claudeRun({ conclusion: 'cancelled' })], dayStart).lastFailed.conclusion).toBe('cancelled');
        expect(readRuns([claudeRun({ conclusion: 'failure', actor: PERSON, triggering_actor: PERSON })], dayStart).lastFailed).toBe(null);
        expect(readRuns([claudeRun({ id: 2 }), claudeRun({ id: 1, conclusion: 'failure' })], dayStart).lastFailed).toBe(null);
    });
});

describe('waitingPulls', () => {
    const labelled = { number: 7, labels: [{ name: 'merge-gate' }], user: PERSON, head: { ref: 'feature/x' } };
    const botBranch = { number: 8, labels: [], user: { login: 'claude[bot]', type: 'Bot' }, head: { ref: 'claude/fix-x' } };
    const mine = { number: 9, labels: [], user: PERSON, head: { ref: 'claude/merge-gate' } };
    it('counts a pull request the gate labelled and a run\'s own, not a person\'s', () => {
        expect(waitingPulls([labelled, botBranch, mine], 'merge-gate', 'claude/').map((p) => p.number)).toEqual([7, 8]);
        expect(waitingPulls([mine], 'merge-gate', 'claude/')).toEqual([]);
        expect(waitingPulls(undefined, 'merge-gate', 'claude/')).toEqual([]);
    });
});

// ── The tick, against fakes ──────────────────────────────────────────

function world(over) {
    const o = over || {};
    const calls = [];
    const started = [];
    function answer(status, data) {
        return { status: status, text: async () => (data === undefined ? '' : JSON.stringify(data)) };
    }
    async function fetchFake(url) {
        calls.push(url);
        if (url.indexOf('/actions/workflows/claude-run.yml/runs') !== -1) {
            return answer(o.runsStatus || 200, { workflow_runs: o.runs || [] });
        }
        if (url.indexOf('/pulls?state=open') !== -1) return answer(200, o.pulls || []);
        if (url.indexOf('/rest/v1/agent_queue') !== -1) {
            if (o.queueDown) return answer(500, 'down');
            const id = decodeURIComponent(/entry_id=eq\.([^&]+)/.exec(url)[1]);
            return answer(200, (o.queued || []).indexOf(id) !== -1 ? [{ id: 'row' }] : []);
        }
        if (url.indexOf('/search/issues') !== -1) {
            const hit = (o.withPull || []).some((id) => decodeURIComponent(url).indexOf('"' + id + '"') !== -1);
            return answer(200, { total_count: hit ? 1 : 0 });
        }
        return answer(404, 'unexpected');
    }
    const files = Object.assign({ 'TODO.md': BACKLOG, '.github/merge-gate.json': '{"backlog":"TODO.md","label":"merge-gate","branch_prefix":"claude/"}' }, o.files || {});
    const deps = {
        env: Object.assign({
            GITHUB_REPOSITORY: REPO,
            GH_TOKEN: 't',
            SUPABASE_URL: 'https://db.example.test',
            SUPABASE_SERVICE_ROLE_KEY: 'k',
            UNATTENDED_RUNS: 'on',
            TZ_NAME: 'America/Los_Angeles',
            DRY_RUN: 'false',
        }, o.env || {}),
        fetch: fetchFake,
        sleep: async () => {},
        now: () => NOW,
        readFile: (p) => {
            if (files[p] === undefined || files[p] === null) throw new Error('no such file ' + p);
            return files[p];
        },
        newId: () => 'corr-1',
        start: async (d) => { started.push(d.env); return o.startCode || 0; },
    };
    return { deps: deps, calls: calls, started: started };
}

describe('run', () => {
    it('starts the first marked entry never started, with the gate, as the run trigger\'s manual Run would', async () => {
        const w = world();
        expect(await run(w.deps)).toBe(0);
        expect(w.started.length).toBe(1);
        expect(w.started[0].ENTRY_ID).toBe(A);
        expect(w.started[0].GATE).toBe('report');
        expect(w.started[0].GITHUB_EVENT_NAME).toBe('workflow_dispatch');
        expect(w.started[0].HOLD).toBe('false');
        expect(w.started[0].DRY_RUN).toBe('false');
    });
    it('starts one entry a tick', async () => {
        const w = world();
        await run(w.deps);
        expect(w.started.map((e) => e.ENTRY_ID)).toEqual([A]);
    });
    it('passes merge only when the variable says merge', async () => {
        const w = world({ env: { UNATTENDED_GATE: 'merge' } });
        await run(w.deps);
        expect(w.started[0].GATE).toBe('merge');
    });
    it('does nothing, and asks nothing, while switched off', async () => {
        const w = world({ env: { UNATTENDED_RUNS: '' } });
        expect(await run(w.deps)).toBe(0);
        expect(w.started).toEqual([]);
        expect(w.calls).toEqual([]);
        const typo = world({ env: { UNATTENDED_RUNS: 'On' } });
        await run(typo.deps);
        expect(typo.started).toEqual([]);
        const yes = world({ env: { UNATTENDED_RUNS: 'true' } });
        await run(yes.deps);
        expect(yes.started).toEqual([]);
    });
    it('does nothing, and asks nothing, when no open entry is marked', async () => {
        const w = world({ files: { 'TODO.md': BACKLOG.split(MARK + '\n').join('') } });
        expect(await run(w.deps)).toBe(0);
        expect(w.started).toEqual([]);
        expect(w.calls).toEqual([]);
    });
    it('skips an entry the app has a run record for, or that has a pull request', async () => {
        const queued = world({ queued: [A] });
        await run(queued.deps);
        expect(queued.started[0].ENTRY_ID).toBe(B);
        const pulled = world({ withPull: [A] });
        await run(pulled.deps);
        expect(pulled.started[0].ENTRY_ID).toBe(B);
    });
    it('starts nothing once every marked entry has been started', async () => {
        const w = world({ queued: [A], withPull: [B] });
        expect(await run(w.deps)).toBe(0);
        expect(w.started).toEqual([]);
    });
    it('starts nothing while a Claude run is queued or going', async () => {
        const w = world({ runs: [claudeRun({ status: 'in_progress', conclusion: null, actor: PERSON, triggering_actor: PERSON })] });
        expect(await run(w.deps)).toBe(0);
        expect(w.started).toEqual([]);
    });
    it('starts nothing while a gate-labelled or a run\'s own pull request is open', async () => {
        const held = world({ pulls: [{ number: 12, labels: [{ name: 'merge-gate' }], user: { type: 'Bot' }, head: { ref: 'claude/fix-a' } }] });
        expect(await run(held.deps)).toBe(0);
        expect(held.started).toEqual([]);
        const mine = world({ pulls: [{ number: 13, labels: [], user: PERSON, head: { ref: 'claude/some-work' } }] });
        await run(mine.deps);
        expect(mine.started.length).toBe(1);
    });
    it('starts nothing after an unattended run that did not succeed, until a later run does', async () => {
        const failed = world({ runs: [claudeRun({ conclusion: 'failure', created_at: '2026-12-25T09:00:00Z' })] });
        expect(await run(failed.deps)).toBe(0);
        expect(failed.started).toEqual([]);
        const retried = world({ runs: [
            claudeRun({ id: 2, actor: PERSON, triggering_actor: PERSON, created_at: '2026-12-25T10:00:00Z' }),
            claudeRun({ id: 1, conclusion: 'failure', created_at: '2026-12-25T09:00:00Z' }),
        ] });
        await run(retried.deps);
        expect(retried.started.length).toBe(1);
    });
    it('stops at the day\'s cap, counting every run a workflow started today', async () => {
        // Ten runs a workflow started today, newest first, all after the day began.
        const ten = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => claudeRun({ id: n, created_at: '2026-12-26T12:' + (10 + n) + ':00Z' }));
        const full = world({ runs: ten });
        expect(await run(full.deps)).toBe(0);
        expect(full.started).toEqual([]);
        const room = world({ runs: ten.slice(1) });
        await run(room.deps);
        expect(room.started.length).toBe(1);
        const yesterday = world({ runs: ten.map((r) => Object.assign({}, r, { created_at: '2026-12-25T12:00:00Z' })) });
        await run(yesterday.deps);
        expect(yesterday.started.length).toBe(1);
        // The variable moves the cap either way, and a value that is not a number leaves it at 10.
        const lower = world({ runs: ten.slice(7), env: { UNATTENDED_DAILY_CAP: '3' } });
        await run(lower.deps);
        expect(lower.started).toEqual([]);
        const higher = world({ runs: ten, env: { UNATTENDED_DAILY_CAP: '11' } });
        await run(higher.deps);
        expect(higher.started.length).toBe(1);
        const junk = world({ runs: ten, env: { UNATTENDED_DAILY_CAP: 'ten' } });
        await run(junk.deps);
        expect(junk.started).toEqual([]);
        const zero = world({ env: { UNATTENDED_DAILY_CAP: '0' } });
        await run(zero.deps);
        expect(zero.started).toEqual([]);
    });
    it('starts nothing, with a red job, when it cannot tell', async () => {
        const noRuns = world({ runsStatus: 500 });
        expect(await run(noRuns.deps)).toBe(1);
        expect(noRuns.started).toEqual([]);
        const noQueue = world({ queueDown: true });
        expect(await run(noQueue.deps)).toBe(1);
        expect(noQueue.started).toEqual([]);
        const noSecrets = world({ env: { SUPABASE_URL: '' } });
        expect(await run(noSecrets.deps)).toBe(1);
        expect(noSecrets.started).toEqual([]);
    });
    it('a dry run says what it would start and starts nothing, even switched off', async () => {
        const w = world({ env: { DRY_RUN: 'true', UNATTENDED_RUNS: '' } });
        expect(await run(w.deps)).toBe(0);
        expect(w.started).toEqual([]);
        expect(w.calls.length > 0).toBe(true);
    });
    it('hands back the trigger\'s refusal', async () => {
        const w = world({ startCode: 1 });
        expect(await run(w.deps)).toBe(1);
    });
    it('the real run trigger accepts the start it is given', async () => {
        // The same env the tick builds, through run-trigger's own job against
        // its own fakes: the dispatch carries the entry and the gate.
        const sent = [];
        const reply = (status, data) => ({ status, ok: status < 300, text: async () => (data === undefined ? '' : JSON.stringify(data)) });
        let listings = 0;
        const code = await trigger.run({
            env: {
                GITHUB_REPOSITORY: REPO, GH_TOKEN: 't', SUPABASE_URL: 'https://db.example.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
                GITHUB_EVENT_NAME: 'workflow_dispatch', ENTRY_ID: A, GATE: 'report', HOLD: 'false', DRY_RUN: 'false', COMMITS: '',
            },
            fetch: async (url, init) => {
                if (url.indexOf('/rest/v1/inject_targets') !== -1) return reply(200, [{ repo: REPO, file_path: 'TODO.md', user_id: 'u', models: {}, auto_merge_3p: false }]);
                if (url.indexOf('/dispatches') !== -1) { sent.push(JSON.parse(init.body)); return reply(204); }
                if (url.indexOf('/actions/workflows/claude-run.yml/runs') !== -1) {
                    listings++;
                    return reply(200, { workflow_runs: listings === 1 ? [] : [{ id: 9, status: 'queued', name: 'Claude run corr-1 · entry · default' }] });
                }
                if (url.indexOf('/rest/v1/todos') !== -1) return reply(200, [{ id: 't1', project_id: 'p1', title: 'First marked', description: 'x' }]);
                if (url.indexOf('/rest/v1/agent_queue') !== -1) return reply((init && init.method) === 'GET' || !init || !init.method ? 200 : 201, []);
                return reply(404, 'unexpected');
            },
            sleep: async () => {},
            readFile: () => BACKLOG,
            newId: () => 'corr-1',
        });
        expect(code).toBe(0);
        expect(sent.length).toBe(1);
        expect(sent[0].inputs).toEqual({ mode: 'entry', entry_id: A, correlation_id: 'corr-1', gate: 'report' });
    });
});
