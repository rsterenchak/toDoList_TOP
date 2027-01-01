// How a repo's Claude runs have gone: reads them through the Worker, sorts each into merged, waited, stopped by a rule or failed, and counts them.
//
// `readRunHistory` asks for a repo's runs and keeps the answer for a few minutes.
// `runOutcome` decides one run, `summarizeHistory` adds up any number of answers, and
// `summarizeHeld` measures one answer's held runs. Nothing here touches the page.

import { fetchRunHistory } from './inject.js';

const KEEP_MS = 5 * 60 * 1000;


// ── READING ──

// Good answers by repo and range, each `{ at, answer }`, and the requests still out.
const answers = new Map();
const inFlight = new Map();

// The runs of `target`'s repo over the last `days` days, as fetchRunHistory answers
// them. `force` asks again even when a kept answer is still fresh, but joins a
// request that is already out.
export function readRunHistory(target, days, force) {
    const key = String((target && target.repo) || '').toLowerCase() + '|' + days;
    if (inFlight.has(key)) return inFlight.get(key);
    const kept = answers.get(key);
    if (!force && kept && Date.now() - kept.at < KEEP_MS) return Promise.resolve(kept.answer);
    const request = fetchRunHistory(target, days).then(function(answer) {
        // An answer with no list of runs would otherwise count as a repo with no runs.
        if (answer.ok && !Array.isArray(answer.runs)) {
            return { ok: false, reason: 'The answer held no runs' };
        }
        if (answer.ok) answers.set(key, { at: Date.now(), answer: answer });
        return answer;
    }).finally(function() {
        inFlight.delete(key);
    });
    inFlight.set(key, request);
    return request;
}


// ── REASONS ──

const FAILED_LABELS = {
    'nothing': 'Merged nothing',
    'error': 'Ended in an error',
    'cancelled': 'Was cancelled',
    'timed_out': 'Ran out of time',
};

// In the order they are tried: the gate's own `why` first, then what is known
// without a verdict.
const WAITED_LABELS = {
    'report': 'The gate was only reporting',
    'first-runs': 'One of the first gated runs, which all wait',
    'held-run': 'Started with its pull request held',
    'unread': "The gate's verdict couldn't be read",
    'asked-hold': 'The entry asked to be held',
    'none': 'Left open, no reason given',
};

// The merge gate's rules, found in the sentences its verdict lists: the
// `reasons.push` lines of `.github/scripts/merge-gate.cjs`, with a capital and a full
// stop. "makes something", "reads or writes" and "talks to a server" are not in this
// repo's gate: they are the `content_holds` reasons of a linked repo's rules file.
const RULES = [
    { key: 'visual', label: 'Changes something you look at',
        match: /^The entry has a Verify line\b|^`.*` is a file you look at\.?$|^`.*` makes something you see\b/ },
    { key: 'never', label: 'A file on the never list', match: /^`.*` is on the never list\.?$/ },
    { key: 'stored', label: 'Reads or writes stored data', match: /^`.*` reads or writes\b/ },
    { key: 'server', label: 'Talks to a server, signs in or sells', match: /^`.*` talks to a server\b/ },
    { key: 'unnamed', label: "A file the entry didn't name", match: /^`.*` is not a file the entry named\.?$/ },
    { key: 'outside', label: 'A file outside the allowed folders', match: /^`.*` is outside the folders\b/ },
    { key: 'moved', label: 'Deletes or moves a file', match: /^`.*` is (deleted|moved or copied)\.?$/ },
    { key: 'size', label: 'Over the size limit',
        match: /^\d+ (source files change|lines change outside tests), and the limit is \d+/ },
    { key: 'tests', label: "Tests failed or didn't finish", match: /^A check failed: |^Its checks had not finished\b/ },
    { key: 'conflict', label: "Couldn't merge cleanly", match: /^GitHub (says it cannot merge cleanly|refused the merge)\b/ },
];
const OTHER_RULE = { key: 'other', label: 'Another merge rule' };

const LABEL_ORDER = {
    rule: RULES.concat(OTHER_RULE).map(function(r) { return r.key; }),
    waited: Object.keys(WAITED_LABELS),
    failed: Object.keys(FAILED_LABELS),
};

function ruleOf(sentence) {
    return RULES.find(function(r) { return r.match.test(sentence); }) || OTHER_RULE;
}

function verdictOf(pull) {
    return pull.gate ? pull.gate.verdict : '';
}

// One reason per rule the held pull requests broke. Two sentences on the same rule
// (two files on the never list) share it, and its text holds both.
function ruleReasons(held) {
    const found = new Map();
    held.forEach(function(pull) {
        const sentences = pull.gate.reasons && pull.gate.reasons.length ? pull.gate.reasons : [''];
        sentences.forEach(function(sentence) {
            const rule = ruleOf(sentence);
            const seen = found.get(rule.key);
            if (!seen) found.set(rule.key, { key: rule.key, label: rule.label, text: sentence });
            else seen.text = (seen.text + ' ' + sentence).trim();
        });
    });
    return Array.from(found.values());
}

function waitedKey(open) {
    return Object.keys(WAITED_LABELS).find(function(key) {
        return open.some(function(pull) {
            if (key === 'unread') return pull.gated && !pull.gate;
            if (key === 'asked-hold') return pull.asked_hold;
            return !!pull.gate && pull.gate.why === key;
        });
    }) || 'none';
}


// ── OUTCOME ──

// How one run went: `{ kind, reasons, pulls }`. `kind` is 'running', 'merged',
// 'failed', 'rule' or 'waited'; `reasons` are `{ key, label, text }`, where `text` is
// the gate's own sentence and empty for every other kind; `pulls` are the pull
// requests it left open. What counts is where they stood when the run ended, so one
// that a person merged an hour later still waited.
export function runOutcome(run) {
    if (run.status !== 'completed') return { kind: 'running', reasons: [], pulls: [] };
    const pulls = run.pulls || [];
    const ended = Date.parse(run.ended_at);
    const open = pulls.filter(function(pull) {
        return !(Date.parse(pull.merged_at) <= ended);
    });
    if (pulls.length && !open.length) return { kind: 'merged', reasons: [], pulls: [] };

    if (run.conclusion !== 'success' || !pulls.length) {
        let key = 'nothing';
        if (run.conclusion === 'cancelled' || run.conclusion === 'timed_out') key = run.conclusion;
        else if (run.conclusion !== 'success') key = 'error';
        return { kind: 'failed', reasons: [{ key: key, label: FAILED_LABELS[key], text: '' }], pulls: open };
    }

    const held = open.filter(function(pull) { return verdictOf(pull) === 'held'; });
    if (held.length) return { kind: 'rule', reasons: ruleReasons(held), pulls: open };

    const key = waitedKey(open);
    return { kind: 'waited', reasons: [{ key: key, label: WAITED_LABELS[key], text: '' }], pulls: open };
}


// ── COUNTING ──

const KINDS = ['merged', 'waited', 'rule', 'failed', 'running'];

function emptyCounts() {
    return { total: 0, merged: 0, waited: 0, rule: 0, failed: 0, running: 0 };
}

function countGate(gate, pull) {
    if (!pull.gated && !pull.gate) return;
    const verdict = verdictOf(pull);
    gate.checked += 1;
    if (verdict === 'merged') gate.merged += 1;
    if (verdict === 'merged' || verdict === 'would-merge') gate.passed += 1;
    else if (verdict === 'held') gate.stopped += 1;
    else gate.unread += 1;
}

// Add up any number of answers: `{ repos, totals, gate, reasons }`. A run still going
// is counted under `running` and nowhere else, since its pull request may not have
// been judged yet. Each of a reason's `runs` is `{ repo, run, pulls, text }`, with the
// pull requests and the text runOutcome gave for it.
export function summarizeHistory(histories) {
    const totals = emptyCounts();
    const gate = { checked: 0, passed: 0, merged: 0, stopped: 0, unread: 0 };
    const reasons = new Map();

    const repos = histories.map(function(history) {
        const counts = emptyCounts();
        (history.runs || []).forEach(function(run) {
            const outcome = runOutcome(run);
            counts[outcome.kind] += 1;
            if (outcome.kind === 'running') return;
            counts.total += 1;
            (run.pulls || []).forEach(function(pull) { countGate(gate, pull); });
            outcome.reasons.forEach(function(reason) {
                const id = outcome.kind + '|' + reason.key;
                if (!reasons.has(id)) {
                    reasons.set(id, { kind: outcome.kind, key: reason.key, label: reason.label, count: 0, runs: [] });
                }
                const row = reasons.get(id);
                row.count += 1;
                row.runs.push({ repo: history.repo, run: run, pulls: outcome.pulls, text: reason.text });
            });
        });
        KINDS.concat('total').forEach(function(k) { totals[k] += counts[k]; });
        return Object.assign({ repo: history.repo }, counts);
    });

    const kindOrder = Object.keys(LABEL_ORDER);
    const sorted = Array.from(reasons.values()).sort(function(a, b) {
        const order = LABEL_ORDER[a.kind];
        return kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind)
            || b.count - a.count
            || order.indexOf(a.key) - order.indexOf(b.key);
    });
    return { repos: repos, totals: totals, gate: gate, reasons: sorted };
}


// ── HELD FIRST ──

const HELD_DAYS = 7;

// How long a held run's pull requests waited for a person after it ended, null when none
// was merged after the run.
function heldWait(run) {
    const merges = run.pulls.map(function(pull) { return Date.parse(pull.merged_at); }).filter(Number.isFinite);
    const wait = Math.max(...merges) - Date.parse(run.ended_at);
    return wait > 0 ? wait : null;
}

function median(sorted) {
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// How many of one answer's finished runs had their pull request held first, and for how
// long: `{ merged, held, failed, share, days, openNow, medianWaitMs, longestWaitMs }`.
// `share` is held over merged plus held, null with neither, and the waits are null with
// none. `days` is the last seven local days, oldest first, as `{ merged, held }`. An
// answer reaches back seven times 24 hours, so a run from before the first of them is in
// the totals and in no day.
export function summarizeHeld(history, now) {
    const counts = { merged: 0, held: 0, failed: 0 };
    const today = new Date(now);
    const dayKeys = Array.from({ length: HELD_DAYS }, function(_, i) {
        return new Date(today.getFullYear(), today.getMonth(), today.getDate() - HELD_DAYS + 1 + i).toDateString();
    });
    const days = dayKeys.map(function() { return { merged: 0, held: 0 }; });
    const waits = [];
    let openNow = 0;

    (history.runs || []).forEach(function(run) {
        const outcome = runOutcome(run).kind;
        if (outcome === 'running') return;
        const kind = outcome === 'rule' || outcome === 'waited' ? 'held' : outcome;
        counts[kind] += 1;
        if (kind === 'failed') return;
        const day = days[dayKeys.indexOf(new Date(run.ended_at).toDateString())];
        if (day) day[kind] += 1;
        if (kind !== 'held') return;
        if (run.pulls.some(function(pull) { return pull.state === 'open'; })) {
            openNow += 1;
            return;
        }
        const wait = heldWait(run);
        if (wait !== null) waits.push(wait);
    });

    waits.sort(function(a, b) { return a - b; });
    const judged = counts.merged + counts.held;
    return Object.assign(counts, {
        share: judged ? counts.held / judged : null,
        days: days,
        openNow: openNow,
        medianWaitMs: median(waits),
        longestWaitMs: waits.length ? waits[waits.length - 1] : null,
    });
}
