// The Results view: how the Claude runs of every linked repo went over the last 7, 30 or 90 days, as four totals, the merge gate's own counts, one row per repo and the reasons runs did not merge on their own.
//
// createResultsView() builds #resultsView. It asks for every enabled repo's run
// history on the way in and on each new range, and counts whatever has arrived so far
// with summarizeHistory. It belongs to no project, so selecting another one leaves it
// alone. A reason opens on the runs behind it. Whatever it needs from the app arrives as deps (main.js wires them), and
// runHistory.js does the caching and the sorting.
import { enabledTargets } from './pipelineBar.js';
import { summarizeHistory } from './runHistory.js';

const RANGES = [7, 30, 90];
const RUNS_SHOWN = 10; // under an open reason, before its "Show all"

// The four ways a run can end, in the order the tiles, the bar and the words use.
// style.css gives each its colour by the kind.
const OUTCOMES = [
    { kind: 'merged', tile: 'Merged on its own', word: 'merged' },
    { kind: 'waited', tile: 'Waited for you', word: 'waited' },
    { kind: 'rule', tile: 'Stopped by a rule', word: 'stopped by a rule' },
    { kind: 'failed', tile: 'Failed', word: 'failed' },
];

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function buildButton(className, text, onClick) {
    const btn = el('button', className, text);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
}

function repoKey(target) {
    return String(target.repo || '').toLowerCase();
}

function shortName(target) {
    return String(target.repo || '').split('/').pop();
}

// Makes `nodes` the children of `parent`, in that order. The ones already in it are
// moved only when they have to be, and keep the focus when they are.
function place(parent, nodes) {
    const focused = document.activeElement;
    Array.from(parent.children).forEach(function(child) {
        if (!nodes.includes(child)) child.remove();
    });
    nodes.forEach(function(node, i) {
        if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
    });
    if (document.activeElement !== focused && parent.contains(focused)) focused.focus({ preventScroll: true });
}

// A link out to GitHub, or null for an address anywhere else.
function buildGithubLink(url, text) {
    if (typeof url !== 'string' || !url.startsWith('https://github.com/')) return null;
    const link = el('a', 'resultsRunLink', text);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
}

function pullTitle(pull) {
    return String(pull.title || '').replace(/^\[Claude\] \w+: /, '');
}

function shortDate(iso) {
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// One run under an open reason. `item` is one of the reason's `runs`, as
// summarizeHistory gives them.
function buildRun(item) {
    const words = el('div', 'resultsRunWords');
    const links = el('div', 'resultsRunLinks');
    item.pulls.forEach(function(pull) {
        words.append(el('p', 'resultsRunTitle', pullTitle(pull)));
        links.append(buildGithubLink(pull.url, 'PR ' + pull.number + ' ↗') || '');
    });
    if (!item.pulls.length) {
        words.append(el('p', 'resultsRunTitle', 'No pull request'));
        links.append(buildGithubLink(item.run.url, 'Run ↗') || '');
    }
    words.append(el('p', 'resultsRowLine', shortName(item) + ' · ' + shortDate(item.run.ended_at)));
    if (item.text) words.append(el('p', 'resultsRunRule', item.text));
    const node = el('li', 'resultsRun');
    node.append(words, links);
    return node;
}

// "Alpha 4 · Beta 1": how many of `runs` each repo had, the most first.
function describeWhere(runs) {
    const counts = new Map();
    runs.forEach(function(item) {
        const name = shortName(item);
        counts.set(name, (counts.get(name) || 0) + 1);
    });
    return Array.from(counts)
        .sort(function(a, b) { return b[1] - a[1]; })
        .map(function(entry) { return entry.join(' '); })
        .join(' · ');
}

// The row of one reason: a button over the runs behind it, closed at first. `update`
// takes each new version of the reason, and leaves an open row open.
function createReasonRow(kind) {
    let runs = [];
    let isOpen = false;
    let showsAll = false;
    const built = new Map(); // run → its element, so a new answer adds to the open list

    const count = el('span', 'resultsReasonCount');
    const label = el('span', 'resultsReasonLabel');
    const where = el('span', 'resultsReasonWhere');
    const words = el('span', 'resultsReasonWords');
    words.append(label, ' ', where);
    const button = buildButton('resultsReasonBtn', '', function() {
        isOpen = !isOpen;
        paintRuns();
    });
    button.append(count, ' ', words);

    const list = el('ul', 'resultsRuns');
    const allBtn = buildButton('pipelineBtn', '', function() {
        showsAll = true;
        paintRuns();
        // The button is gone, so the focus goes to the first run it added.
        const link = list.children[RUNS_SHOWN].querySelector('a');
        if (link) link.focus();
    });
    const body = el('div', 'resultsReasonBody');
    body.append(list, allBtn);
    const node = el('li', 'resultsReason resultsOutcome--' + kind);
    node.append(button, body);

    function paintRuns() {
        button.setAttribute('aria-expanded', String(isOpen));
        body.hidden = !isOpen;
        if (!isOpen) return;
        place(list, runs.slice(0, showsAll ? runs.length : RUNS_SHOWN).map(function(item) {
            if (!built.has(item.run)) built.set(item.run, buildRun(item));
            return built.get(item.run);
        }));
        allBtn.hidden = showsAll || runs.length <= RUNS_SHOWN;
        allBtn.textContent = 'Show all ' + runs.length;
    }

    function update(reason) {
        runs = reason.runs.slice().sort(function(a, b) {
            return Date.parse(b.run.ended_at) - Date.parse(a.run.ended_at);
        });
        count.textContent = String(reason.count);
        label.textContent = reason.label;
        where.textContent = describeWhere(runs);
        paintRuns();
    }

    return { node: node, update: update };
}

// deps:
//   getTargets()         — the cached inject targets
//   targetsLoaded()      — false until they have been read once, when none means nothing yet
//   reloadTargets()      — read them again; resolves once the cache is fresh
//   readHistory(target, days) — readRunHistory in runHistory.js
//   isActive()           — true while this is the view on screen
//   openInjectSettings()
//   openPipeline()       — go to the Pipeline view, whose Held fact opens this one
export function createResultsView(deps) {
    const root = el('div');
    root.id = 'resultsView';

    // ── heading ──

    let days = RANGES[0];
    const head = el('div', 'resultsHead');
    const range = el('div', 'resultsRange');
    range.setAttribute('role', 'group');
    range.setAttribute('aria-label', 'Range');
    const rangeButtons = RANGES.map(function(choice) {
        return buildButton('resultsRangeBtn', choice + ' days', function() {
            if (choice === days) return;
            days = choice;
            render();
        });
    });
    range.append(...rangeButtons);
    head.append(
        buildButton('pipelineBtn', 'Pipeline', function() { deps.openPipeline(); }),
        el('h2', 'resultsTitle', 'Results'),
        range
    );

    // ── totals ──

    const totals = el('section', 'resultsTiles');
    totals.setAttribute('aria-label', 'Totals');
    const tileNumbers = {};
    OUTCOMES.forEach(function(outcome) {
        const tile = el('div', 'resultsTile resultsOutcome--' + outcome.kind);
        const number = el('span', 'resultsTileNumber', '0');
        tileNumbers[outcome.kind] = number;
        tile.append(number, ' ', el('span', 'resultsTileLabel', outcome.tile));
        totals.append(tile);
    });

    // ── merge gate ──

    const gateLine = el('p', 'resultsGate');
    const gateUnread = el('p', 'resultsNote');
    const gateBox = el('div', 'resultsGateBox');
    gateBox.append(gateLine, gateUnread);

    // ── by repo ──

    const byRepo = el('section', 'resultsRepos');
    byRepo.setAttribute('aria-labelledby', 'resultsReposTitle');
    const reposHead = el('div', 'resultsSectionHead');
    const reposTitle = el('h3', 'resultsSectionTitle', 'By repo');
    reposTitle.id = 'resultsReposTitle';
    const progress = el('span', 'resultsProgress');
    progress.setAttribute('role', 'status');
    reposHead.append(reposTitle, progress);
    const list = el('ul', 'resultsRows');
    const truncatedLine = el('p', 'resultsNote', 'Only the newest 500 runs of each repo are counted.');
    const quietLine = el('p', 'resultsNote');
    byRepo.append(reposHead, list, truncatedLine, quietLine);

    // ── reasons ──

    const reasons = el('section', 'resultsReasons');
    reasons.setAttribute('aria-labelledby', 'resultsReasonsTitle');
    const reasonsHead = el('div', 'resultsSectionHead');
    const reasonsTitle = el('h3', 'resultsSectionTitle', "Why runs didn't merge on their own");
    reasonsTitle.id = 'resultsReasonsTitle';
    reasonsHead.append(reasonsTitle);
    const reasonList = el('ul', 'resultsRows');
    const noReasons = el('p', 'resultsRowLine');
    reasons.append(reasonsHead, reasonList, noReasons);

    const panels = el('div', 'resultsPanels');
    panels.append(byRepo, reasons);

    // ── no repo linked ──

    const empty = el('div', 'resultsEmpty');
    empty.append(
        el('p', 'pipelineEmpty', 'No repo is linked yet.'),
        buildButton('pipelineBtn', 'Link a repo', function() { deps.openInjectSettings(); })
    );

    const column = el('div', 'resultsColumn');
    column.append(head, totals, gateBox, panels, empty);
    root.append(column);

    // ── reading ──

    // What has been asked for in this range, by repo: `{ state, answer }`, where state
    // is 'reading', 'read' or 'failed'. An answer whose entry is no longer the one in
    // here belongs to an earlier range or visit, and is dropped.
    let reads = new Map();

    // A repo can have more than one target, and its runs are the same for each.
    function listRepos() {
        const seen = new Set();
        return enabledTargets(deps).filter(function(target) {
            const key = repoKey(target);
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    function ask(target) {
        const key = repoKey(target);
        const read = { state: 'reading', answer: null };
        reads.set(key, read);
        return deps.readHistory(target, days).then(function(answer) {
            if (reads.get(key) !== read) return;
            read.state = answer.ok ? 'read' : 'failed';
            read.answer = answer;
            paint();
        });
    }

    function askAgain(target) {
        const again = ask(target);
        paint();
        again.then(function() {
            // The tapped button is gone. When the read failed once more, hand focus to
            // the new one, unless something else has taken it since.
            const row = rows.get(repoKey(target));
            const btn = row && row.node.querySelector('button');
            if (btn && document.activeElement === document.body) btn.focus();
        });
    }

    // Asks for the repos this range has not asked for yet, so a repo linked during a
    // visit is read without reading the others again.
    function follow() {
        if (!deps.isActive()) return;
        listRepos().forEach(function(target) {
            if (!reads.has(repoKey(target))) ask(target);
        });
        paint();
    }

    // ── painting ──

    // The rows on screen as `{ shows, node }`, so one that did not change stays the same
    // element, with the focus on its button, while the others arrive.
    let rows = new Map();

    function buildBar(counts) {
        const bar = el('div', 'resultsBar');
        bar.setAttribute('aria-hidden', 'true'); // the words under it say the same
        OUTCOMES.forEach(function(outcome) {
            if (!counts || !counts[outcome.kind]) return;
            const segment = el('span', 'resultsOutcome--' + outcome.kind);
            segment.style.flexGrow = counts[outcome.kind];
            bar.append(segment);
        });
        return bar;
    }

    function buildWords(counts) {
        const words = el('ul', 'resultsWords');
        OUTCOMES.forEach(function(outcome) {
            if (!counts[outcome.kind]) return;
            words.append(el('li', 'resultsOutcome--' + outcome.kind, counts[outcome.kind] + ' ' + outcome.word));
        });
        return words;
    }

    function buildRow(target, state, counts) {
        const row = el('li', 'resultsRow');
        const rowHead = el('div', 'resultsRowHead');
        const name = el('span', 'resultsRowName', shortName(target));
        name.title = target.repo;
        rowHead.append(name);
        row.append(rowHead);
        if (state === 'failed') {
            const retry = buildButton('pipelineBtn', 'Try again', function() { askAgain(target); });
            retry.setAttribute('aria-label', 'Try again for ' + shortName(target));
            rowHead.append(retry);
            row.append(el('p', 'resultsRowLine', "Couldn't read its runs."));
        } else if (state === 'reading') {
            row.append(buildBar(null), el('p', 'resultsRowLine', 'Reading runs…'));
        } else {
            rowHead.append(el('span', 'resultsRowTotal', counts.total + (counts.total === 1 ? ' run' : ' runs')));
            row.append(buildBar(counts), buildWords(counts));
        }
        return row;
    }

    function paintRows(shown) {
        const next = new Map();
        shown.forEach(function(entry) {
            const key = repoKey(entry.target);
            const shows = JSON.stringify([entry.target.repo, entry.state, entry.counts]);
            const old = rows.get(key);
            next.set(key, old && old.shows === shows
                ? old
                : { shows: shows, node: buildRow(entry.target, entry.state, entry.counts) });
        });
        rows = next;
        const nodes = Array.from(rows.values(), function(row) { return row.node; });
        // Putting the same rows back would drop focus from the one that has it.
        if (nodes.length !== list.children.length || nodes.some(function(node, i) { return node !== list.children[i]; })) {
            list.replaceChildren(...nodes);
        }
        list.hidden = nodes.length === 0;
    }

    function paintGate(gate, answers) {
        const parts = [gate.checked + ' checked', gate.passed + ' passed', gate.merged + ' merged by it', gate.stopped + ' stopped'];
        if (gate.unread) parts.push(gate.unread + ' unread');
        gateLine.replaceChildren(el('strong', '', 'Merge gate'));
        // Each part keeps the dot after it, so a wrapped line never starts with one.
        parts.forEach(function(part, i) {
            gateLine.append(' ', el('span', '', part + (i < parts.length - 1 ? ' ·' : '')));
        });
        gateLine.hidden = gate.checked === 0;

        const unread = answers.filter(function(answer) { return answer.verdicts_read === false; }).map(shortName);
        gateUnread.textContent = "Couldn't read the gate's reasons for " + unread.join(', ') + '.';
        gateUnread.hidden = unread.length === 0;
        gateBox.hidden = gateLine.hidden && gateUnread.hidden;
    }

    // The reasons on screen by kind and key. A new range starts them over, all closed.
    let reasonRows = new Map();

    function paintReasons(summary, isReading) {
        const next = new Map();
        summary.reasons.forEach(function(reason) {
            const id = reason.kind + '|' + reason.key;
            const row = reasonRows.get(id) || createReasonRow(reason.kind);
            row.update(reason);
            next.set(id, row);
        });
        reasonRows = next;
        place(reasonList, Array.from(reasonRows.values(), function(row) { return row.node; }));
        reasonList.hidden = reasonRows.size === 0;

        // Nothing here means every run merged only once there are runs, and all are in.
        let text = 'No runs to show.';
        if (isReading) text = 'Reading runs…';
        else if (summary.totals.total) text = 'Every run merged on its own.';
        noReasons.textContent = text;
        noReasons.hidden = reasonRows.size > 0;
    }

    function paint() {
        rangeButtons.forEach(function(btn, i) { btn.setAttribute('aria-pressed', String(RANGES[i] === days)); });
        const repos = listRepos();
        const waiting = repos.length === 0 && !deps.targetsLoaded();
        const unlinked = repos.length === 0 && !waiting;
        [range, totals, byRepo, reasons].forEach(function(part) { part.hidden = unlinked; });
        empty.hidden = !unlinked;

        const entries = repos.map(function(target) {
            const read = reads.get(repoKey(target)) || { state: 'reading' };
            return { target: target, state: read.state, answer: read.answer, counts: null };
        });
        const read = entries.filter(function(entry) { return entry.state === 'read'; });
        const summary = summarizeHistory(read.map(function(entry) { return entry.answer; }));
        read.forEach(function(entry, i) { entry.counts = summary.repos[i]; });
        OUTCOMES.forEach(function(outcome) {
            tileNumbers[outcome.kind].textContent = String(summary.totals[outcome.kind]);
        });

        paintGate(summary.gate, read.map(function(entry) { return entry.answer; }));

        const isQuiet = function(entry) { return entry.state === 'read' && entry.counts.total === 0; };
        paintRows(entries.filter(function(entry) { return !isQuiet(entry); }));
        const quiet = entries.filter(isQuiet).map(function(entry) { return shortName(entry.target); });
        quietLine.textContent = 'No runs: ' + quiet.join(', ');
        quietLine.hidden = quiet.length === 0;
        truncatedLine.hidden = !read.some(function(entry) { return entry.answer.truncated; });

        const settled = entries.filter(function(entry) { return entry.state !== 'reading'; }).length;
        paintReasons(summary, waiting || settled < repos.length);
        // Before the targets are in, how many repos there are is not known either.
        let progressText = waiting ? 'Reading runs…' : '';
        if (settled < repos.length) progressText = 'Reading ' + settled + ' of ' + repos.length + ' repos';
        progress.textContent = progressText;
        progress.hidden = progressText === '';
    }

    // A visit or a range from its start. main.js also calls this on leaving the view,
    // which drops the answers still on their way.
    function render() {
        reads = new Map();
        reasonRows = new Map();
        follow();
    }

    // On a cold start the targets can land after the view is on screen.
    document.addEventListener('injectTargetsLoaded', follow);
    // Comes before the target cache is read again, so read it first.
    document.addEventListener('injectTargetsChanged', function() {
        if (deps.isActive()) deps.reloadTargets().then(follow);
    });
    paint();

    return { el: root, render };
}
