// src/runHistory.js: reading a repo's run history through the Worker, sorting each
// run into merged, waited, stopped by a rule or failed, and adding the answers up.
// The rule names are matched on the merge gate's own sentences, so those cases take
// their sentences from the gate this repo ships rather than from copies of them.
import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import gate from '../../.github/scripts/merge-gate.cjs';

vi.mock('../src/supabaseClient.js', () => ({
    supabase: { auth: { getSession: () => Promise.resolve({ data: { session: null }, error: null }) } },
}));

import { fetchRunHistory, initInjectConfig } from '../src/inject.js';
import { readRunHistory, runOutcome, summarizeHeld, summarizeHistory } from '../src/runHistory.js';

const ENDED = '2026-12-26T12:30:00Z';
const IN_TIME = '2026-12-26T12:29:00Z';
const LATER = '2026-12-26T15:00:00Z';

let nextId = 1;

function pull(over) {
    const n = nextId++;
    return Object.assign({
        number: n, url: 'https://github.com/o/r/pull/' + n, title: '[Claude] fix: thing ' + n,
        state: 'open', created_at: '2026-12-26T12:20:00Z', merged_at: null,
        asked_hold: false, gated: false, gate: null,
    }, over || {});
}
const mergedPull = (over) => pull(Object.assign({ state: 'closed', merged_at: IN_TIME }, over || {}));
const judged = (verdict, why, reasons) => ({ gated: true, gate: { verdict: verdict, why: why || '', reasons: reasons || [] } });
const heldPull = (...sentences) => pull(judged('held', '', sentences));

function run(pulls, over) {
    const n = nextId++;
    return Object.assign({
        run_id: n, url: 'https://github.com/o/r/actions/runs/' + n, status: 'completed', conclusion: 'success',
        started_at: '2026-12-26T12:00:00Z', ended_at: ENDED, pulls: pulls || [],
    }, over || {});
}
const history = (repo, runs) => ({ ok: true, repo: repo, days: 7, verdicts_read: true, truncated: false, runs: runs });
const times = (n, make) => Array.from({ length: n }, make);


describe('runOutcome: the kind', () => {
    it('is running until the run has completed, whatever it has opened', () => {
        ['queued', 'in_progress'].forEach((status) => {
            expect(runOutcome(run([mergedPull()], { status: status, conclusion: null, ended_at: null })))
                .toEqual({ kind: 'running', reasons: [], pulls: [] });
        });
    });

    it('is merged when every pull request was merged by the time the run ended', () => {
        expect(runOutcome(run([mergedPull(), mergedPull({ merged_at: ENDED })])))
            .toEqual({ kind: 'merged', reasons: [], pulls: [] });
    });

    it('is merged for a run that failed after its pull request was merged', () => {
        expect(runOutcome(run([mergedPull()], { conclusion: 'failure' })).kind).toBe('merged');
        expect(runOutcome(run([mergedPull()], { conclusion: 'cancelled' })).kind).toBe('merged');
    });

    it('is waited when the pull request was merged, or closed, after the run ended', () => {
        const later = pull({ state: 'closed', merged_at: LATER });
        const out = runOutcome(run([later]));
        expect(out.kind).toBe('waited');
        expect(out.pulls).toEqual([later]);
        expect(runOutcome(run([pull({ state: 'closed' })])).kind).toBe('waited');
    });

    it('is waited with one merged and one open pull request, and holds the open one', () => {
        const open = pull();
        const out = runOutcome(run([mergedPull(), open]));
        expect(out.kind).toBe('waited');
        expect(out.pulls).toEqual([open]);
    });

    it('is failed before it is stopped by a rule', () => {
        const held = heldPull('`CLAUDE.md` is on the never list.');
        const out = runOutcome(run([held], { conclusion: 'failure' }));
        expect(out.kind).toBe('failed');
        expect(out.pulls).toEqual([held]);
    });

    it('is rule when one it left open was held, also when a person merged it later', () => {
        const held = Object.assign(heldPull('`CLAUDE.md` is on the never list.'), { state: 'closed', merged_at: LATER });
        expect(runOutcome(run([pull(judged('would-merge', 'report')), held])).kind).toBe('rule');
    });
});


describe('summarizeHeld', () => {
    const MINUTE = 60 * 1000;
    const HOUR = 60 * MINUTE;
    // Local times, since the days are the device's own.
    const NOW = new Date(2026, 11, 26, 14, 0).getTime();
    const at = (day, hour, minute) => new Date(2026, 11, day, hour, minute || 0).getTime();
    const iso = (ms) => new Date(ms).toISOString();
    const mergedRun = (ended) => run([pull({ state: 'closed', merged_at: iso(ended) })], { ended_at: iso(ended) });
    const waitedRun = (ended, ...waits) => run(
        waits.map((wait) => pull({ state: 'closed', merged_at: iso(ended + wait) })), { ended_at: iso(ended) });
    const held = (runs) => summarizeHeld(history('o/r', runs), NOW);
    const NO_DAYS = times(7, () => ({ merged: 0, held: 0 }));

    it('counts each outcome, and leaves out a run still going', () => {
        const ruled = run([Object.assign(heldPull('`CLAUDE.md` is on the never list.'), { state: 'closed', merged_at: LATER })]);
        const out = held([
            run([mergedPull()]), ruled, run([pull()]), run([], { conclusion: 'failure' }), run([]),
            run([], { status: 'in_progress', conclusion: null, ended_at: null }),
        ]);
        expect(out).toMatchObject({ merged: 1, held: 2, failed: 2, openNow: 1 });
        expect(out.share).toBeCloseTo(2 / 3);
    });

    it('has no share and no waits without a run that merged or was held', () => {
        const nothing = { merged: 0, held: 0, share: null, days: NO_DAYS, openNow: 0, medianWaitMs: null, longestWaitMs: null };
        expect(held([])).toEqual(Object.assign({ failed: 0 }, nothing));
        expect(held([run([])])).toEqual(Object.assign({ failed: 1 }, nothing));
    });

    it('splits the days at local midnight, oldest first', () => {
        const { days, merged } = held([
            mergedRun(at(26, 0, 0)), mergedRun(at(25, 23, 59)), waitedRun(at(25, 12), HOUR),
            mergedRun(at(20, 0, 0)), mergedRun(at(19, 23, 59)),
        ]);
        expect(days).toEqual([
            { merged: 1, held: 0 }, ...NO_DAYS.slice(0, 4), { merged: 1, held: 1 }, { merged: 1, held: 0 },
        ]);
        expect(merged).toBe(4); // the run from before the first day still counts
    });

    it('takes a wait to the last of a run\'s merges, and the median and longest of them', () => {
        expect(held([waitedRun(at(25, 9), 2 * MINUTE, 9 * MINUTE)])).toMatchObject({ medianWaitMs: 9 * MINUTE, longestWaitMs: 9 * MINUTE });
        const odd = [60, 1, 3].map((n) => waitedRun(at(25, 9), n * MINUTE));
        expect(held(odd)).toMatchObject({ medianWaitMs: 3 * MINUTE, longestWaitMs: HOUR });
        expect(held(odd.concat(waitedRun(at(25, 9), 5 * MINUTE)))).toMatchObject({ medianWaitMs: 4 * MINUTE, longestWaitMs: HOUR });
    });

    it('has no wait for a pull request still open, or closed without a merge', () => {
        const ended = at(25, 9);
        const partly = run([pull({ state: 'closed', merged_at: iso(ended + HOUR) }), pull()], { ended_at: iso(ended) });
        const closed = run([pull({ state: 'closed' })], { ended_at: iso(ended) });
        const early = run([pull({ state: 'closed', merged_at: iso(ended - MINUTE) }), pull({ state: 'closed' })], { ended_at: iso(ended) });
        expect(held([partly, closed, early])).toMatchObject({ held: 3, openNow: 1, medianWaitMs: null, longestWaitMs: null });
    });
});


describe('runOutcome: the reasons', () => {
    const reason = (r) => runOutcome(r).reasons;

    it('says how a run failed', () => {
        expect(reason(run([]))).toEqual([{ key: 'nothing', label: 'Merged nothing', text: '' }]);
        expect(reason(run([], { conclusion: 'failure' }))).toEqual([{ key: 'error', label: 'Ended in an error', text: '' }]);
        expect(reason(run([], { conclusion: 'startup_failure' }))[0].key).toBe('error');
        expect(reason(run([], { conclusion: 'cancelled' }))).toEqual([{ key: 'cancelled', label: 'Was cancelled', text: '' }]);
        expect(reason(run([], { conclusion: 'timed_out' }))).toEqual([{ key: 'timed_out', label: 'Ran out of time', text: '' }]);
    });

    it('says why a run waited, by the first that fits', () => {
        const label = (over) => {
            const out = runOutcome(run([pull(over)]));
            expect(out.kind).toBe('waited');
            expect(out.reasons).toHaveLength(1);
            return out.reasons[0].label;
        };
        const held = { asked_hold: true };
        expect(label(Object.assign(judged('would-merge', 'report'), held))).toBe('The gate was only reporting');
        expect(label(judged('would-merge', 'first-runs'))).toBe('One of the first gated runs, which all wait');
        expect(label(Object.assign(judged('would-merge', 'held-run'), held))).toBe('Started with its pull request held');
        expect(label(Object.assign({ gated: true }, held))).toBe("The gate's verdict couldn't be read");
        expect(label(held)).toBe('The entry asked to be held');
        expect(label({})).toBe('Left open, no reason given');
    });

    it('reads an answer that carries no `gate` at all', () => {
        const bare = (over) => {
            const p = pull(over);
            delete p.gate;
            return runOutcome(run([p])).reasons[0].key;
        };
        expect(bare({ gated: true })).toBe('unread');
        expect(bare({ asked_hold: true })).toBe('asked-hold');
        expect(bare()).toBe('none');
    });

    it('gives one reason for each different rule, with the sentences as its text', () => {
        expect(reason(run([heldPull(
            '`CLAUDE.md` is on the never list.',
            '7 source files change, and the limit is 6.',
            '`.github/a.yml` is on the never list.',
        )]))).toEqual([
            { key: 'never', label: 'A file on the never list', text: '`CLAUDE.md` is on the never list. `.github/a.yml` is on the never list.' },
            { key: 'size', label: 'Over the size limit', text: '7 source files change, and the limit is 6.' },
        ]);
    });

    it('still gives a reason for a held pull request that lists none', () => {
        expect(reason(run([heldPull()]))).toEqual([{ key: 'other', label: 'Another merge rule', text: '' }]);
    });
});


describe('the gate\'s own sentences', () => {
    const ROOT = path.resolve(__dirname, '../../.github');
    // The shipped rules with the visual hold switched back on: this repo no longer uses
    // it, but older verdicts carry its sentences and the tab still names them.
    const SHIPPED = JSON.parse(fs.readFileSync(path.join(ROOT, 'merge-gate.json'), 'utf8'));
    const RULES = gate.normalizeRules(Object.assign({}, SHIPPED, { visual: { files: SHIPPED.visual.files } }));
    const GATE_SOURCE = fs.readFileSync(path.join(ROOT, 'scripts/merge-gate.cjs'), 'utf8');
    const TITLE = '- [ ] **[MEDIUM]** Fix the drawer count';
    const ENTRY = [TITLE, '  - Type: bug', '  - File: `toDoList_main/src/drawerRows.js`'].join('\n');
    const file = (name, over) => Object.assign({ filename: name, status: 'modified', additions: 10, deletions: 2 }, over || {});
    const TICK = file('TODO.md', { patch: '@@ -1 +1 @@\n-' + TITLE + '\n+' + TITLE.replace('[ ]', '[x]') });
    const SRC = 'toDoList_main/src/drawerRows.js';

    // The sentences as they stand on a pull request: the comment's own bullets.
    function sentences(reasons) {
        return gate.buildComment({ action: 'hold', reasons: reasons, facts: {}, checks: 'green' })
            .split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
    }
    function labels(reasons) {
        return runOutcome(run([heldPull(...sentences(reasons))])).reasons.map((r) => r.label);
    }
    const judge = (files, entry) => labels(gate.judgeChange(entry || ENTRY, files, RULES).reasons);

    it('names each rule judgeChange can break', () => {
        expect(judge([file(SRC), TICK], ENTRY + '\n  - Verify: 390x844 → /')).toEqual(['Changes something you look at']);
        expect(judge([file('toDoList_main/src/style.css'), TICK])).toEqual(['Changes something you look at']);
        expect(judge([file('CLAUDE.md'), TICK])).toEqual(['A file on the never list']);
        expect(judge([file('toDoList_main/src/other.js'), TICK])).toEqual(["A file the entry didn't name"]);
        expect(judge([file('onboarding.md'), TICK])).toEqual(['A file outside the allowed folders']);
        expect(judge([file('toDoList_main/src/other.js', { status: 'removed' }), TICK])).toEqual(['Deletes or moves a file']);
        expect(judge([file(SRC, { status: 'renamed', previous_filename: 'toDoList_main/src/old.js' }), TICK])).toEqual(['Deletes or moves a file']);
        expect(judge([file(SRC, { additions: 301 }), TICK])).toEqual(['Over the size limit']);
        const seven = times(7, (_, i) => 'toDoList_main/src/f' + i + '.js');
        expect(judge(seven.map((f) => file(f)).concat(TICK), TITLE + '\n  - File: ' + seven.map((f) => '`' + f + '`').join(', ')))
            .toEqual(['Over the size limit']);
    });

    it('leaves the backlog tick and an empty change on "Another merge rule"', () => {
        expect(judge([])).toEqual(['Another merge rule']);
        expect(judge([file(SRC)])).toEqual(['Another merge rule']);
        expect(judge([file(SRC), file('TODO.md', { patch: '@@ -1 +1,2 @@\n+one\n+two' })])).toEqual(['Another merge rule']);
    });

    // These are pushed by the gate's job rather than by judgeChange. The first half of
    // each is looked up in the script, so a reworded sentence fails here.
    it.each([
        ['a check failed: ', 'test', "Tests failed or didn't finish"],
        ['its checks had not finished after ', '20 minutes: test', "Tests failed or didn't finish"],
        ['GitHub says it cannot merge cleanly', '', "Couldn't merge cleanly"],
        ['GitHub refused the merge (', '405)', "Couldn't merge cleanly"],
        ['it is a draft', '', 'Another merge rule'],
        ['its branch changed while it was being judged', '', 'Another merge rule'],
    ])('names "%s"', (start, rest, label) => {
        expect(GATE_SOURCE).toContain("reasons.push('" + start);
        expect(labels([start + rest])).toEqual([label]);
    });

    it('names the rules a linked repo adds for what a file contains', () => {
        expect(labels(['`A/Chime.swift` makes something you see, hear or feel'])).toEqual(['Changes something you look at']);
        expect(labels(['`A/Store.swift` reads or writes what is stored on the phone'])).toEqual(['Reads or writes stored data']);
        expect(labels(['`A/Client.swift` talks to a server, signs in or sells'])).toEqual(['Talks to a server, signs in or sells']);
    });
});


describe('summarizeHistory', () => {
    const never = '`CLAUDE.md` is on the never list.';
    const size = '400 lines change outside tests, and the limit is 300.';
    const twoRules = run([heldPull(never, size)]);
    const summary = () => summarizeHistory([
        history('o/one', [
            run([mergedPull(judged('merged'))]),
            run([mergedPull()]),
            twoRules,
            run([heldPull(size)]),
            run([pull(judged('would-merge', 'report'))]),
            run([], { status: 'in_progress', conclusion: null, ended_at: null }),
            run([pull({ gated: true })], { status: 'in_progress', conclusion: null, ended_at: null }),
        ]),
        history('o/two', [
            run([pull({ asked_hold: true })]),
            run([pull({ asked_hold: true })]),
            run([pull({ gated: true })]),
            run([], { conclusion: 'timed_out' }),
            run([], { conclusion: 'cancelled' }),
            run([]),
            run([]),
        ]),
        history('o/three', []),
    ]);

    it('counts each repo in the order given, and adds them up', () => {
        const s = summary();
        expect(s.repos).toEqual([
            { repo: 'o/one', total: 5, merged: 2, waited: 1, rule: 2, failed: 0, running: 2 },
            { repo: 'o/two', total: 7, merged: 0, waited: 3, rule: 0, failed: 4, running: 0 },
            { repo: 'o/three', total: 0, merged: 0, waited: 0, rule: 0, failed: 0, running: 0 },
        ]);
        expect(s.totals).toEqual({ total: 12, merged: 2, waited: 4, rule: 2, failed: 4, running: 2 });
    });

    it('counts the gate per gated pull request, leaving out a run still going', () => {
        expect(summary().gate).toEqual({ checked: 5, passed: 2, merged: 1, stopped: 2, unread: 1 });
    });

    it('lists rules, then waited, then failed, the largest count first in each', () => {
        const s = summary();
        expect(s.reasons.map((r) => [r.kind, r.key, r.count])).toEqual([
            ['rule', 'size', 2],
            ['rule', 'never', 1],
            ['waited', 'asked-hold', 2],
            ['waited', 'report', 1],
            ['waited', 'unread', 1],
            ['failed', 'nothing', 2],
            ['failed', 'cancelled', 1],
            ['failed', 'timed_out', 1],
        ]);
        expect(s.reasons[0].label).toBe('Over the size limit');
    });

    it('keeps the runs behind each reason, one that broke two rules under both', () => {
        const [bySize, byNever] = summary().reasons;
        expect(byNever.runs).toEqual([{ repo: 'o/one', run: twoRules, pulls: twoRules.pulls, text: never }]);
        expect(bySize.runs.map((r) => r.run)).toContain(twoRules);
        expect(bySize.runs.map((r) => r.text)).toEqual([size, size]);
    });

    it('answers no histories with zeros', () => {
        expect(summarizeHistory([])).toEqual({
            repos: [],
            totals: { total: 0, merged: 0, waited: 0, rule: 0, failed: 0, running: 0 },
            gate: { checked: 0, passed: 0, merged: 0, stopped: 0, unread: 0 },
            reasons: [],
        });
    });
});


describe('reading', () => {
    let realFetch;
    let respond;
    let sent;

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
        localStorage.setItem('todoapp_injectSharedSecret', 'secret');
        initInjectConfig();
        realFetch = globalThis.fetch;
        sent = [];
        respond = (body) => ({ ok: true, json: async () => ({ repo: body.repo, days: body.days, runs: [] }) });
        globalThis.fetch = vi.fn(async (url, init) => {
            const body = JSON.parse(init.body);
            sent.push(body);
            return respond(body, init);
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        globalThis.fetch = realFetch;
        localStorage.clear();
        initInjectConfig();
    });

    // Answers are kept for the module's life, so each case reads a repo of its own.
    const target = () => ({ repo: 'o/cache' + (nextId++), file_path: 'TODO.md' });

    it('fetchRunHistory posts the route and spreads the answer', async () => {
        const t = target();
        expect(await fetchRunHistory(t, 30)).toEqual({ ok: true, repo: t.repo, days: 30, runs: [] });
        expect(sent).toEqual([{ run_history: true, days: 30, repo: t.repo, filePath: 'TODO.md' }]);
    });

    it('fetchRunHistory gives the reason when the Worker refuses', async () => {
        respond = () => ({ ok: false, status: 502, json: async () => ({ error: 'GitHub did not answer' }) });
        expect(await fetchRunHistory(target(), 7)).toEqual({ ok: false, reason: 'GitHub did not answer (502)' });
    });

    it('fetchRunHistory gives up after 30 seconds', async () => {
        respond = (body, init) => new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
        const settled = vi.fn();
        fetchRunHistory(target(), 7).then(settled);
        await vi.advanceTimersByTimeAsync(29999);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toHaveBeenCalledWith({ ok: false, reason: 'Timed out after 30s' });
    });

    it('keeps a good answer for 5 minutes, per repo and range', async () => {
        const t = target();
        const first = await readRunHistory(t, 7);
        vi.advanceTimersByTime(5 * 60 * 1000 - 1);
        expect(await readRunHistory(t, 7)).toEqual(first);
        expect(sent).toHaveLength(1);
        await readRunHistory(t, 30);
        await readRunHistory(target(), 7);
        expect(sent).toHaveLength(3);
        vi.advanceTimersByTime(1);
        await readRunHistory(t, 7);
        expect(sent).toHaveLength(4);
    });

    it('asks again when forced', async () => {
        const t = target();
        await readRunHistory(t, 7);
        await readRunHistory(t, 7, true);
        expect(sent).toHaveLength(2);
    });

    it('makes one request for two callers at once', async () => {
        const t = target();
        const [a, b] = await Promise.all([readRunHistory(t, 7), readRunHistory(t, 7)]);
        expect(sent).toHaveLength(1);
        expect(a.ok).toBe(true);
        expect(b).toEqual(a);
    });

    it('never keeps a failed answer, or one with no list of runs', async () => {
        const t = target();
        const good = respond;
        respond = () => ({ ok: false, status: 500, json: async () => null });
        expect((await readRunHistory(t, 7)).ok).toBe(false);
        respond = () => ({ ok: true, json: async () => ({ repo: t.repo }) });
        expect(await readRunHistory(t, 7)).toEqual({ ok: false, reason: 'The answer held no runs' });
        respond = good;
        expect((await readRunHistory(t, 7)).ok).toBe(true);
        expect(sent).toHaveLength(3);
    });

    it('writes nothing to localStorage', async () => {
        const before = JSON.stringify(localStorage);
        await readRunHistory(target(), 7);
        expect(JSON.stringify(localStorage)).toBe(before);
    });
});
