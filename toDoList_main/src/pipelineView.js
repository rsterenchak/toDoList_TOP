// The Pipeline view: the linked repos and where the picked one stands on top, then every run in flight, then what waits on you in other repos, then every repo's merged work to accept, then the selected project's entries that are ready to run beside its finished runs.
//
// createPipelineView() builds #pipelineView. The standing is five facts about the repo of
// the selected project, which repoStanding.js works out, and is gone when it has none. It
// repaints with the Repos rows, on a new mark or build, and once a minute for its times.
// How many of the last 7 days' runs were held first is on the Held fact, which opens the
// Results view, and on each repo's row, and one line sums the repos. It comes from the run
// history, which is read for the selected repo and then for the other active ones.
// The Running strip follows the queue
// store and shows the same runs as the phone's running banner. The Needs you section
// lists the held and stuck entries of the other linked projects, held first, and is gone
// when there are none. Each has the link or the Retry button it would have in Ready, and
// a tap on its text selects its project. The merged section is one line that counts the
// shipped entries nobody has accepted yet, in every linked project, and opens into a list
// of them with Accept on each. The merged changes that have checks to try by hand are
// left out of it, and a line under it says how many and opens the Testing view. The Ready section
// repaints on every pass of the task filter, which is the one place that knows the
// unrun entries. Each has a Run button that starts its run after the run deck's own
// five-second countdown, and a tap on its text opens the deck on it. Entries whose
// last run failed or merged nothing come first, with the reason and a Retry button
// that starts the run the same way. Entries whose run left its pull request open come
// next, each with a link to it. A run started while another is going waits its turn on
// GitHub, and one line under the heading says so. Only a redeploy disables every Run and
// Retry button, and the same line then says why.
// An entry that the repo's hourly timer starts by itself has an "Auto" chip, and the one
// that is next says when.
// A thin bar above that line shows how the entries split between stuck, held and ready.
// Which entries wait is known only once the project's TODO.md has been read, so until
// then an empty Ready says it is checking. A failed read is tried again three times
// before Ready says so and offers a button.
// The Finished section lists the assistant's Runs tab rows, built by its own row
// builder, and repaints on the same signal as that tab. On a phone its heading also
// holds the button that opens the assistant sheet. On desktop Ready and Finished are
// panels that fill the window and scroll inside, so Finished lists every run there;
// below that it stops at five rows behind "Show all". The Repos section has a row for
// each linked repo that selects its project and shows how many entries the repo has
// ready. On a wide desktop it is a third panel. Below that it is the top of the view, and
// the repos where nothing goes on are folded behind a last row until it is tapped.
// When the list of repos could not be read, a line under it says so.
// Whatever the view needs from the app arrives as deps (main.js wires them), so
// this module imports none of main.js, toDoRow.js, listLogic.js, claudeSheet.js and
// phase.js.
import { countEnabledRepos, enabledTargets } from './pipelineBar.js';
import { parseDeckCard, buildEntryChips, EMPTY_TEXT, HINT_LOCKED } from './runDeck.js';
import { describeRun, formatElapsed, selectShownRuns } from './runBanner.js';
import { formatShare, readStanding } from './repoStanding.js';
import { summarizeHeld } from './runHistory.js';
import { ACTIVE_RUN_CHANGE_EVENT } from './runState.js';
import { createTargetsReadNote, markerReadState, SHIPPED_MARKERS_TTL_MS, TODO_RUN_STATUS_EVENT } from './inject.js';

const REPAINT_MS = 30 * 1000;
const STANDING_REPAINT_MS = 60 * 1000;
// A repo that shipped something within this time still has a row of its own.
const ACTIVE_REPO_MS = 7 * 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 7;
const NOTHING_RUNNING_TEXT = 'Nothing running';
const UNLINKED_TEXT = 'This project has no repo linked.';
const NO_RUNS_TEXT = 'No runs yet. Entries you run show up here.';
const WAITS_TEXT = 'A run is going. The next one you start waits its turn.';
const CHECKING_TEXT = 'Checking TODO.md…';
const READ_FAILED_TEXT = 'Couldn\'t read TODO.md.';
// How long after each failed read of TODO.md the view asks for the next one.
const RETRY_DELAYS_MS = [2000, 5000, 15000];
const FINISHED_LIMIT = 5;
const WAITING_LIMIT = 5;
const REVIEW_LIMIT = 5;
const AUTO_OFF_TEXT = 'Auto runs are off for this repo.';
const AUTO_AFTER_RUN_TEXT = 'Starts by itself after the current run.';
const AUTO_AFTER_FAILURE_TEXT = 'Starts by itself once a later run has succeeded.';
// The repo's timer (claude-unattended.yml) goes at 17 past each hour, UTC. GitHub can be
// late, so that time still counts as the next one for a while after it.
const HOUR_MS = 60 * 60 * 1000;
const TIMER_OFFSET_MS = 17 * 60 * 1000;
const TIMER_GRACE_MS = 15 * 60 * 1000;
// Where style.css turns Ready and Finished into panels that scroll inside.
const PANELS_QUERY = '(min-width: 1024px)';
// Where style.css makes Repos a third panel. Below it the repos are on top of the view.
const REPOS_PANEL_QUERY = '(min-width: 1280px)';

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

// style.css shows the count first and large. The text keeps the order a screen reader reads.
// A null count is one not known yet: the label then stands alone.
function setHeading(title, label, count) {
    const countEl = el('span', 'pipelineTitleCount', count);
    countEl.hidden = count === null;
    title.replaceChildren(el('span', 'pipelineTitleLabel', label), count === null ? '' : ' ', countEl);
}

// A run whose outcome could not be confirmed keeps its last status, but is over.
function isFinished(record) {
    return !!record.unconfirmed || !['QUEUED', 'RUNNING'].includes(record.status || 'QUEUED');
}

// Leaves the node alone when it says so already.
function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
}

// When the hourly timer goes next, in the device's own time zone and clock style.
function nextTimerTime(now) {
    const hours = Math.floor((now - TIMER_GRACE_MS - TIMER_OFFSET_MS) / HOUR_MS) + 1;
    return new Date(hours * HOUR_MS + TIMER_OFFSET_MS)
        .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Put `nodes` in `list`, in order. Those that stay are never taken out of the page, which
// would drop their focus.
function placeRows(list, nodes) {
    Array.from(list.children).forEach(function(node) {
        if (!nodes.includes(node)) node.remove();
    });
    nodes.forEach(function(node, i) {
        if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
    });
}

// Everything a finished row shows or acts on. The summary is left out: an open row
// fetches its own, and saving it must not rebuild that row closed.
function rowKey(record) {
    return JSON.stringify(Object.assign({}, record, { result: undefined }));
}

// deps:
//   getReadyItems()      — the selected project's unrun entries, in list order
//   getStuckItems()      — its entries whose last run failed or merged nothing, in list order
//   stuckReason(item)    — why, in the words of the task's own Stuck note
//   getHeldItems()       — its entries whose last run left its pull request open, in list order
//   heldInfo(item)       — that pull request and the run's closing summary, as
//                          { prUrl, prNumber, reason }
//   getWaitingItems()    — the held and stuck entries of every other project routed to an
//                          enabled target, in sidebar order, as { item, project, phase,
//                          prUrl, prNumber, reason }, `phase` being 'held' or 'stuck'.
//                          None when this dep is left out
//   getReviewItems()     — the shipped entries not accepted yet, of every project routed to an
//                          enabled target, as { item, project, prUrl, prNumber }, the last
//                          two only when known. None when this dep is left out
//   countInTesting()     — how many merged changes have checks to try by hand. Those are in
//                          the Testing view and not among the review items. None when this
//                          dep is left out
//   openTesting()        — open that view
//   openResults()        — open the Results view
//   readHistory(target, days) — readRunHistory in runHistory.js. No run history is shown when
//                          this dep is left out
//   acceptItems(items)   — accept them, with the undo toast of Stream's Accept all
//   onReadyCount(fn)     — register for every pass of the filter that counts them
//   openRunDeck(item)    — open the run deck, with `item` on top when one is given
//   runEntry(item, hooks, project) — start its run behind the countdown toast; ends in one
//                          of hooks.onUndo, onStarted and onFailed. The selected project's
//                          entry when no project is given
//   isRunLocked(project) — true while none of its entries can be started, during a redeploy
//   isRunGoing(project)  — true while it has a run, from any device, or a redeploy in flight
//   hasLinkedRepo()      — true when the selected project has a routed inject target
//   openInjectSettings()
//   getInFlightRuns()    — agentQueueStore's plain in-flight run objects
//   onQueueChange(fn)    — the store's change listener
//   resolveRunTitle(run) — the run's title, '' when it has none
//   readActiveRun(project) — runState's record of the run this device started
//   getSelectedProjectName()
//   switchProject(name)  — select a project, staying on this view
//   isActive()           — true while this is the view on screen
//   onRunningChange(any) — told whether the Running strip lists a run, in every view
//   getRunRecords()      — the selected project's runs, newest first, as the Runs tab lists them
//   buildFinishedRow(record) — the Runs tab's row for one of those
//   onRunsChange(fn)     — register for every change the Runs tab repaints on
//   refreshShippedMarkers(project) — re-read which of its entries have shipped
//   readyState()         — whether the selected project's TODO.md has been read: 'loading',
//                          'failed' or 'known'. 'known' when there is nothing to read, and
//                          when this dep is left out
//   retryMarkers(project) — read it now, however fresh the last read is
//   openAssistant()      — open the assistant sheet on the tab it was last on
//   isAssistantUnavailable() — true on a project with no routed repo
//   showAssistantUnavailable(anchorEl)
//   getTargets()         — the cached inject targets
//   reloadTargets()      — read them again; resolves once that read has ended
//   targetsReadState()   — how the latest read of them ended: 'reading' until the first one
//                          has, then 'read' or 'failed'. 'read' when this dep is left out
//   targetsLoaded()      — whether the list is known, read or saved on this device. true
//                          when this dep is left out
//   projectsForTarget(id) — names of the projects routed to a target, in sidebar order
//   countReady(project)  — how many of its entries are ready to run
//   hasMarkersForRepo(repo) — true once its TODO.md has been read, which that count needs
//   refreshTargetMarkers(target) — read it, at most once a minute
//   getPresentMarkersForRepo(repo) — the ids of the entries in it, in file order
//   getOpenEntries(project) — its items whose entry is still unchecked there, also those
//                          that are not on the list
//   wasNeverStarted(item) — true when no run was ever recorded for its entry
//   getEntryRow(item)    — the agent_queue row of its entry's last run, null when it has none.
//                          Without this dep no failed run is known
//   getShippedItems(project) — its items that have shipped, accepted or not
//   listWaiting(project) — its held and stuck entries, as { phase, prNumber, endedAt }, the
//                          last time the entry's row was written
//   listRepoBuilds(repo) — the builds known of a repo
//   listRepoChecks(repo) — the checks Testing lists for it
//   onTestChecksChange(fn) — register for every change of those two. They never change
//                          when this dep is left out
//   fetchUnattended(target) — ask for its repo's hourly timer. Resolves to { ok, state }
export function createPipelineView(deps) {
    const root = el('div');
    root.id = 'pipelineView';

    // ── running ──

    // No heading: with nothing in flight the section is one quiet line.
    const running = el('section', 'pipelineRunning');
    running.setAttribute('aria-label', 'Running');

    // The time element of each row on screen, and what those rows were built from.
    let runTimes = [];
    let paintedRuns = null;
    let ticker = null;
    // Whether the selected project has a redeploy in flight, and whether it has a run
    // or a redeploy, as Ready last painted them. The ticker runs for them too: a flag
    // left behind by a closed tab expires on its own, and only a read notices.
    let locked = false;
    let runGoing = false;
    // The same for a redeploy in the project of a stuck row in Needs you.
    let waitingLocked = false;
    // Those rows, which also mark the repos and say what the standing's repo is running.
    let shownRuns = [];
    // Runs that have had a queue row. This device's own record of a run can outlive
    // its row by a poll, and must not bring a settled run back as a backlog run.
    const queuedRuns = new Set();

    // A Run backlog run has no queue row, so only this device's record of it, in
    // the selected project, says it is going. null when there is none to add.
    function backlogRow(shown, selected, now) {
        const record = deps.readActiveRun(selected);
        if (!record || queuedRuns.has(record.correlationId)) return null;
        if (shown.some(function(entry) { return entry.run.projectName === selected; })) return null;
        return {
            project: selected,
            title: 'Run in progress',
            startedAt: record.dispatchedAt,
            running: true,
            text: selected + ' · Run in progress',
            time: typeof record.dispatchedAt === 'number' ? formatElapsed(now - record.dispatchedAt) : '',
            url: '',
            switchTo: '',
        };
    }

    function collectRunRows(now) {
        const selected = deps.getSelectedProjectName();
        const shown = selectShownRuns(deps.getInFlightRuns(), deps.readActiveRun, now);
        const rows = shown.map(function(entry) {
            const run = entry.run;
            const title = deps.resolveRunTitle(run);
            queuedRuns.add(run.correlationId);
            return Object.assign(describeRun(entry, title, now), {
                project: run.projectName,
                title: title,
                startedAt: entry.startedAt,
                url: run.runUrl,
                switchTo: run.projectName === selected ? '' : run.projectName,
            });
        });
        const backlog = backlogRow(shown, selected, now);
        return backlog ? rows.concat(backlog) : rows;
    }

    // The dot, text and time are the running banner's own. style.css hides the dot
    // here, since the label says the same.
    function buildRunRow(row) {
        const item = el('li', 'pipelineRun' + (row.running ? ' pipelineRun--running' : ''));
        let main = el('div', 'pipelineRunMain');
        if (row.switchTo) {
            main = buildButton('pipelineRunMain', null, function() { deps.switchProject(row.switchTo); });
            main.title = 'Switch to ' + row.switchTo;
        }
        const dot = el('span', 'runBannerDot' + (row.running ? ' runBannerDot--running' : ''));
        dot.setAttribute('aria-hidden', 'true');
        main.append(
            dot,
            el('span', 'pipelineRunState', row.running ? 'Running' : 'Queued'),
            el('span', 'runBannerText', row.text),
            el('span', 'runBannerTime')
        );
        item.append(main);
        if (row.url) {
            const link = el('a', 'pipelineRunLink', 'GitHub ↗');
            link.href = row.url;
            link.target = '_blank';
            link.rel = 'noopener';
            link.setAttribute('aria-label', 'GitHub run for ' + row.text);
            item.append(link);
        }
        return item;
    }

    function syncTicker() {
        const hasNews = runTimes.length > 0 || locked || runGoing || waitingLocked || !!autoLine.parentElement;
        const wanted = hasNews && deps.isActive() && document.visibilityState === 'visible';
        if (wanted && !ticker) {
            ticker = setInterval(renderRuns, REPAINT_MS);
        } else if (!wanted && ticker) {
            clearInterval(ticker);
            ticker = null;
        }
    }

    function renderRunning() {
        const rows = collectRunRows(Date.now());
        // The times change on their own, so a tick leaves the rows, and focus, alone.
        const next = JSON.stringify(rows.map(function(row) { return Object.assign({}, row, { time: '', startedAt: 0 }); }));
        if (next !== paintedRuns) {
            paintedRuns = next;
            if (rows.length) {
                const list = el('ul', 'pipelineRows');
                list.append(...rows.map(buildRunRow));
                running.replaceChildren(list);
            } else {
                running.replaceChildren(el('p', 'pipelineIdle', NOTHING_RUNNING_TEXT));
            }
            runTimes = Array.from(running.querySelectorAll('.runBannerTime'));
            deps.onRunningChange(rows.length > 0);
        }
        rows.forEach(function(row, i) { runTimes[i].textContent = row.time; });
        syncTicker();
        // The repos' dots and the standing follow the strip, so they never disagree.
        shownRuns = rows;
        renderRepos();
    }

    // ── standing ──

    const standing = el('section', 'pipelineStanding');
    standing.setAttribute('aria-labelledby', 'pipelineStandingTitle');
    standing.hidden = true;
    const standingTitle = el('h2', 'pipelineSectionTitle pipelineStandingTitle');
    standingTitle.id = 'pipelineStandingTitle';
    const standingRepo = el('span', 'pipelineStandingRepo');
    standingTitle.append(standingRepo, ' ', el('span', 'pipelineStandingNote', 'where it stands'));
    const standingHead = el('div', 'pipelineStandingHead');
    standingHead.append(standingTitle);
    const standingFacts = {
        now: buildFact(),
        held: buildFact(function() { deps.openResults(); }),
        merged: buildFact(),
        build: buildFact(),
        tested: buildFact(function() { deps.openTesting(); }),
    };
    const standingList = el('ul', 'pipelineFacts');
    standingList.append(...Object.values(standingFacts).map(function(parts) { return parts.el; }));
    const testedMeter = el('span', 'pipelineFactMeter');
    testedMeter.setAttribute('aria-hidden', 'true'); // the words say it
    standingFacts.tested.main.append(testedMeter);
    standingFacts.held.main.setAttribute('aria-label', 'Held pull requests, open Results');
    standingFacts.held.words.id = 'pipelineHeldWords';
    standingFacts.held.main.setAttribute('aria-describedby', 'pipelineHeldWords'); // the label hides them
    let standingTicker = null;

    // One fact, painted in place by paintFact. A button when a tap on it does something.
    function buildFact(onTap) {
        const parts = {
            el: el('li', 'pipelineFact'),
            main: onTap ? buildButton('pipelineFactMain', null, onTap) : el('div', 'pipelineFactMain'),
            label: el('span', 'pipelineFactLabel'),
            words: el('span', 'pipelineFactWords'),
            figure: el('span'),
            detail: el('span', 'pipelineFactDetail'),
            dot: el('span', 'pipelineFactDot'),
            tail: el('span', 'pipelineFactTail'),
        };
        parts.words.append(parts.figure, parts.detail, parts.dot, parts.tail);
        parts.main.append(parts.label, ' ', parts.words);
        parts.el.append(parts.main);
        return parts;
    }

    function paintFact(parts, fact) {
        setText(parts.label, fact.label);
        setText(parts.figure, fact.figure);
        setText(parts.detail, fact.detail && ' ' + fact.detail);
        setText(parts.dot, fact.tail ? ' · ' : '');
        setText(parts.tail, fact.tail);
        // A word is set smaller than a number.
        const look = /^\d/.test(fact.figure) ? 'pipelineFactFigure pipelineFactFigure--number' : 'pipelineFactFigure';
        parts.figure.className = fact.state ? 'pipelineRunState' : look;
        parts.el.classList.toggle('pipelineFact--running', fact.state === 'running');
        parts.words.dataset.tone = fact.tone;
        parts.tail.dataset.tone = fact.tailTone;
        parts.main.title = fact.title;
    }

    // What the Held fact says of the last 7 days, after its own words. style.css puts it on
    // top in a tile, and keeps only the share and the columns on a line. In the page only
    // once the history is in.
    const heldWeek = el('span', 'pipelineWeek');
    let paintedWeek = null;

    function paintHeldWeek(week) {
        const words = standingFacts.held.words;
        words.classList.toggle('pipelineFactWords--week', !!week);
        const next = JSON.stringify(week);
        if (next === paintedWeek) return;
        paintedWeek = next;
        if (!week) {
            heldWeek.remove();
            return;
        }
        const share = el('span', 'pipelineWeekShare');
        share.append(el('span', week.unit ? 'pipelineFactFigure pipelineFactFigure--number' : 'pipelineFactFigure', week.figure));
        if (week.unit) share.append(' ' + week.unit);
        heldWeek.replaceChildren(el('span', 'pipelineFactDot', ' · '), share);
        if (week.runs) heldWeek.append(' ', el('span', 'pipelineWeekRuns', week.runs));
        if (week.days.length) heldWeek.append(buildDayColumns(week.days));
        if (week.waits) heldWeek.append(' ', el('span', 'pipelineWeekWaits', week.waits));
        words.append(heldWeek);
    }

    // One column a day, held on merged, as high as its share of the busiest day.
    function buildDayColumns(days) {
        const columns = el('span', 'pipelineWeekDays');
        columns.setAttribute('aria-hidden', 'true'); // the words give the sum
        const most = Math.max(...days.map(function(day) { return day.merged + day.held; }));
        columns.append(...days.map(function(day) {
            const column = el('span', 'pipelineWeekDay');
            ['held', 'merged'].forEach(function(kind) {
                if (!day[kind]) return;
                const part = el('span', 'pipelineWeek--' + kind);
                part.style.height = (100 * day[kind] / most) + '%';
                column.append(part);
            });
            return column;
        }));
        return columns;
    }

    // One segment for each state that has checks, as wide as its share of them.
    function paintTestedMeter(shares) {
        const states = Object.keys(shares).filter(function(state) { return shares[state] > 0; });
        testedMeter.replaceChildren(...states.map(function(state) {
            const segment = el('span', 'pipelineFactMeter--' + state);
            segment.style.flexGrow = shares[state];
            return segment;
        }));
        testedMeter.hidden = states.length === 0;
    }

    function enabledProjectsForRepo(repo) {
        return enabledTargets(deps).filter(function(t) { return historyKey(t.repo) === historyKey(repo); })
            .flatMap(function(t) { return deps.projectsForTarget(t.id); });
    }

    // What repoStanding.js reads, over every project routed to the target's repo.
    function collectStanding(target) {
        const projects = enabledProjectsForRepo(target.repo);
        const reviewItems = deps.getReviewItems ? deps.getReviewItems() : [];
        return {
            runs: shownRuns.filter(function(row) { return projects.includes(row.project); }),
            ready: readyCount(target, projects),
            waiting: projects.flatMap(deps.listWaiting).map(function(entry) {
                return Object.assign({}, entry, { endedAt: readRunEnd(target.repo, entry.prNumber) || entry.endedAt });
            }),
            heldWeek: readHeldWeek(target.repo),
            shipped: projects.flatMap(deps.getShippedItems),
            builds: deps.listRepoBuilds(target.repo),
            checks: deps.listRepoChecks(target.repo),
            reviewCount: reviewItems.filter(function(entry) { return projects.includes(entry.project); }).length,
            shape: target.shape,
        };
    }

    function syncStandingTicker(isShown) {
        const wanted = isShown && document.visibilityState === 'visible';
        if (wanted && !standingTicker) {
            standingTicker = setInterval(renderStanding, STANDING_REPAINT_MS);
        } else if (!wanted && standingTicker) {
            clearInterval(standingTicker);
            standingTicker = null;
        }
    }

    function selectedTarget() {
        const project = deps.getSelectedProjectName();
        return enabledTargets(deps).find(function(t) { return deps.projectsForTarget(t.id).includes(project); });
    }

    // Hidden, it waits: main.js renders the view on the way in.
    function renderStanding() {
        const target = deps.isActive() && selectedTarget();
        syncStandingTicker(!!target);
        if (!deps.isActive()) return;
        standing.hidden = !target;
        // Out of the page with nothing to show, so the arrow keys never aim at it hidden.
        if (!target) {
            standing.replaceChildren();
            return;
        }
        if (!standingList.parentElement) standing.append(standingHead, standingList);
        setText(standingRepo, repoName(target));
        const facts = readStanding(collectStanding(target), Date.now());
        Object.keys(facts).forEach(function(name) { paintFact(standingFacts[name], facts[name]); });
        paintTestedMeter(facts.tested.shares);
        paintHeldWeek(facts.held.week);
        const tested = standingFacts.tested;
        tested.main.setAttribute('aria-label',
            facts.tested.label + ': ' + tested.words.textContent + ', open Testing');
    }

    // ── run history ──

    // The last good answer of each repo, and when each was asked for this visit. A failed
    // read is not asked for again before the next visit or coming back to the app.
    const histories = new Map();
    const historyAskedAt = new Map();
    let historyOut = false;
    let historyRepo = null; // the selected repo when this last looked

    function historyKey(repo) {
        return String(repo || '').toLowerCase();
    }

    // null until the repo's runs have been read.
    function readHeldWeek(repo) {
        const answer = histories.get(historyKey(repo));
        return answer ? summarizeHeld(answer, Date.now()) : null;
    }

    // When the last finished run on the repo's pull request ended, null when the history
    // holds none. The entry's own row can't say: it is written again on later checks.
    function readRunEnd(repo, prNumber) {
        const answer = histories.get(historyKey(repo));
        if (!answer || prNumber == null) return null;
        return answer.runs.filter(function(run) {
            return run.status === 'completed' && Number.isFinite(Date.parse(run.ended_at))
                && (run.pulls || []).some(function(pull) { return pull.number === prNumber; });
        }).reduce(function(latest, run) {
            return latest && Date.parse(latest) >= Date.parse(run.ended_at) ? latest : run.ended_at;
        }, null);
    }

    // One read at a time, since each costs the Worker many pages of GitHub: the selected
    // repo first, then the other ones where something goes on. readRunHistory keeps an
    // answer for five minutes, so picking a repo again costs nothing.
    function readNextHistory() {
        if (!deps.readHistory) return;
        if (!deps.isActive()) {
            historyAskedAt.clear();
            historyRepo = null;
            return;
        }
        const selected = selectedTarget();
        const repo = selected ? historyKey(selected.repo) : '';
        if (repo !== historyRepo) {
            historyRepo = repo;
            historyAskedAt.delete(repo);
        }
        if (historyOut) return;
        const active = enabledTargets(deps).filter(function(target) {
            return repoChips.some(function(entry) { return entry.id === target.id && !entry.isQuiet; });
        });
        const next = (selected ? [selected] : []).concat(active).find(function(target) {
            return !historyAskedAt.has(historyKey(target.repo));
        });
        if (!next) return;
        historyOut = true;
        historyAskedAt.set(historyKey(next.repo), Date.now());
        deps.readHistory(next, HISTORY_DAYS).then(function(answer) {
            historyOut = false;
            if (answer.ok) histories.set(historyKey(next.repo), answer);
            renderRepos();
        });
    }

    // Coming back to the app asks again, but not for a repo asked for within the minute when
    // `sparesRecent`, since a window can be entered every few seconds.
    function askHistoriesAgain(sparesRecent) {
        historyAskedAt.forEach(function(at, key) {
            if (!sparesRecent || Date.now() - at >= SHIPPED_MARKERS_TTL_MS) historyAskedAt.delete(key);
        });
    }

    // The repos read so far, in one line. placeRepos puts it beside a heading.
    const weekSum = el('p', 'pipelineWeekSum');
    weekSum.hidden = true;

    function paintWeekSum() {
        const repoKeys = new Set(enabledTargets(deps).map(function(t) { return historyKey(t.repo); }));
        const read = Array.from(repoKeys).filter(function(key) { return histories.has(key); });
        const weeks = read.map(readHeldWeek);
        const heldRuns = weeks.reduce(function(sum, week) { return sum + week.held; }, 0);
        const judged = weeks.reduce(function(sum, week) { return sum + week.held + week.merged; }, 0);
        weekSum.hidden = judged === 0;
        if (!judged) return;
        const heldNow = read.flatMap(enabledProjectsForRepo).flatMap(deps.listWaiting)
            .filter(function(entry) { return entry.phase === 'held'; }).length;
        setText(weekSum, '7 days: ' + formatShare(heldRuns / judged) + ' held first · ' + heldNow + ' held now');
    }

    // ── ready ──

    const ready = el('section', 'pipelineSection');
    ready.setAttribute('aria-labelledby', 'pipelineReadyTitle');
    const readyHead = el('div', 'pipelineSectionHead');
    const readyTitle = el('h2', 'pipelineSectionTitle');
    readyTitle.id = 'pipelineReadyTitle';
    readyTitle.tabIndex = -1; // takes the focus once the last merged entry is accepted
    const deckBtn = buildButton('pipelineBtn pipelineRunDeckBtn', 'Run deck', function() {
        deps.openRunDeck();
    });
    deckBtn.setAttribute('aria-haspopup', 'dialog');
    const meter = el('div', 'pipelineReadyMeter');
    meter.setAttribute('aria-hidden', 'true'); // the heading says it
    readyHead.append(readyTitle, deckBtn, meter);
    const lockLine = el('p', 'pipelineLocked');
    const readyBody = el('div', 'pipelineSectionBody');
    ready.append(readyHead, lockLine, readyBody);

    // The items behind the rows on screen, stuck ones first and held ones next, their
    // Run and Retry buttons (none on a held row), and what those rows were built from.
    let items = [];
    let runButtons = [];
    let painted = null;
    // The entry id a tap on Run or Retry is starting, here or in Needs you, until it is
    // undone, started or refused.
    let startingId = null;

    function settleStart() {
        startingId = null;
        renderEntries();
    }

    function startEntry(item, project) {
        startingId = item.entryId;
        renderEntries();
        deps.runEntry(item, {
            onUndo: function() {
                settleStart();
                // The deck can be open over the view by now, and keeps focus then.
                if (!document.getElementById('runDeckBackdrop')) focusRunButton(item);
            },
            onStarted: settleStart,
            onFailed: function() {
                settleStart();
                // Disabling the button dropped its focus. Whatever took it since keeps it.
                if (document.activeElement === document.body) focusRunButton(item);
            },
        }, project);
    }

    // Wherever the entry is listed by now: selecting its project moves it to Ready.
    function focusRunButton(item) {
        const at = items.findIndex(function(other) { return other.entryId === item.entryId; });
        const waitingRow = waitingRows.find(function(row) { return row.item.entryId === item.entryId; });
        const button = runButtons[at] || (waitingRow && waitingRow.retryBtn);
        if (button) button.focus();
    }

    // A row finds its item by position, since a sync can replace the item objects
    // under rows that otherwise stay as they are.
    function buildRow(card, index) {
        if (card.held) {
            const heldRow = el('li', 'pipelineRow pipelineRow--held');
            heldRow.append(buildHeldText(card), buildPrLink(card));
            return heldRow;
        }
        const row = el('li', 'pipelineRow' + (card.stuck ? ' pipelineRow--stuck' : ''));
        const text = card.stuck ? buildStuckText(card) : buildReadyText(card, index);
        const modifier = card.stuck ? 'pipelineBtn--retry' : 'pipelineBtn--run';
        const runBtn = buildButton('pipelineBtn ' + modifier, null, function() { startEntry(items[index]); });
        runButtons[index] = runBtn;
        row.append(text, runBtn);
        return row;
    }

    function buildReadyText(card, index) {
        const title = card.title || 'Untitled entry';
        const text = buildButton('pipelineRowText', null, function() { deps.openRunDeck(items[index]); });
        text.setAttribute('aria-label', 'Open ' + title + ' in the run deck');
        text.setAttribute('aria-haspopup', 'dialog');
        const chips = buildEntryChips(card) || (card.auto ? el('div', 'runDeckChips') : null);
        if (card.auto) chips.append(el('span', 'runDeckChip pipelineAutoChip', 'Auto'));
        if (chips) text.append(chips);
        text.append(el('span', 'pipelineRowTitle', title));
        return text;
    }

    // A tap unfolds what style.css hides or cuts short until then.
    function buildFoldingText(card) {
        const text = buildButton('pipelineRowText', null, function() {
            text.setAttribute('aria-expanded', String(text.getAttribute('aria-expanded') !== 'true'));
        });
        text.setAttribute('aria-expanded', 'false');
        text.append(buildStateChips(card), el('span', 'pipelineRowTitle', card.title || 'Untitled entry'));
        return text;
    }

    // The chips of a held or stuck entry, which end in its state.
    function buildStateChips(card) {
        const chips = buildEntryChips(card) || el('div', 'runDeckChips');
        chips.append(card.held
            ? el('span', 'runDeckChip pipelineHeldChip', 'Held for review')
            : el('span', 'runDeckChip pipelineStuckChip', 'Stuck'));
        return chips;
    }

    function openPrLine(card) {
        const pr = card.prNumber != null ? 'Pull request ' + card.prNumber : 'Its pull request';
        return pr + ' is open. It ships when you merge it.';
    }

    function buildStuckText(card) {
        const text = buildFoldingText(card);
        text.append(el('span', 'pipelineRowReason', card.reason));
        return text;
    }

    function buildHeldText(card) {
        const text = buildFoldingText(card);
        text.append(
            el('span', 'pipelineRowReason', openPrLine(card)),
            el('span', 'pipelineRowReason pipelineRowSummary', card.reason)
        );
        return text;
    }

    function buildPrLink(card) {
        const link = el('a', 'pipelineBtn pipelineBtn--pr', 'Open PR ↗');
        link.href = card.prUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.setAttribute('aria-label', 'Open PR for ' + (card.title || 'Untitled entry'));
        return link;
    }

    // EMPTY_TEXT with its first sentence as a title over the rest.
    function buildEmptyLine() {
        const split = EMPTY_TEXT.indexOf('.') + 1;
        const line = el('p', 'pipelineEmpty');
        line.append(
            el('span', 'pipelineEmptyTitle', EMPTY_TEXT.slice(0, split)),
            ' ',
            el('span', 'pipelineEmptyHint', EMPTY_TEXT.slice(split).trim())
        );
        return line;
    }

    function buildBody(cards, linked) {
        if (cards.length) {
            const list = el('ul', 'pipelineRows');
            list.append(...cards.map(buildRow));
            return [list];
        }
        if (linked) return [buildEmptyLine()];
        return [
            el('p', 'pipelineEmpty', UNLINKED_TEXT),
            buildButton('pipelineBtn', 'Link a repo', function() { deps.openInjectSettings(); }),
        ];
    }

    // The retries of a failed read: how many this project has had since its last good
    // one, and the timer of the next.
    let retriesUsed = 0;
    let retryTimer = null;
    let retryProject = null;

    // What an empty Ready says while the project's TODO.md is unread.
    function buildUnreadBody(unread) {
        if (unread === 'checking') {
            const line = el('p', 'pipelineEmpty', CHECKING_TEXT);
            line.setAttribute('role', 'status');
            return [line];
        }
        return [
            el('p', 'pipelineEmpty', READ_FAILED_TEXT),
            buildButton('pipelineBtn', 'Try again', function() {
                retriesUsed = 0;
                deps.retryMarkers(deps.getSelectedProjectName());
                renderReady();
            }),
        ];
    }

    function readState() {
        return deps.readyState ? deps.readyState() : 'known';
    }

    function syncRetries(project, state) {
        const moved = project !== retryProject;
        retryProject = project;
        if (moved || state === 'known') retriesUsed = 0;
        const wanted = state === 'failed' && retriesUsed < RETRY_DELAYS_MS.length
            && deps.isActive() && document.visibilityState === 'visible';
        if (retryTimer && (moved || !wanted)) {
            clearTimeout(retryTimer);
            retryTimer = null;
        }
        if (!wanted || retryTimer) return;
        retryTimer = setTimeout(function() {
            retryTimer = null;
            retriesUsed += 1;
            deps.retryMarkers(project);
            renderReady();
        }, RETRY_DELAYS_MS[retriesUsed]);
    }

    // In place, so a row's text button keeps focus while a run starts or lands.
    function paintRunButtons(cards) {
        lockLine.hidden = !(locked || runGoing) || !runButtons.some(Boolean);
        lockLine.textContent = locked ? HINT_LOCKED : WAITS_TEXT;
        runButtons.forEach(function(btn, i) {
            if (!btn) return; // a held row's link starts nothing
            paintStartButton(btn, items[i], cards[i].stuck ? 'Retry' : 'Run', cards[i].title, locked);
        });
    }

    function paintStartButton(btn, item, idle, title, isLocked) {
        const starting = startingId !== null && item.entryId === startingId;
        const word = starting ? 'Starting…' : idle;
        btn.disabled = isLocked || startingId !== null;
        if (btn.textContent === word) return;
        btn.textContent = word;
        btn.setAttribute('aria-label', (starting ? 'Starting' : idle) + ' ' + (title || 'Untitled entry'));
    }

    // One segment for each state that has entries, as wide as its share of them.
    function paintMeter(stuckCount, heldCount, readyCount) {
        const parts = [['stuck', stuckCount], ['held', heldCount], ['ready', readyCount]]
            .filter(function(part) { return part[1] > 0; });
        meter.replaceChildren(...parts.map(function(part) {
            const segment = el('span', 'pipelineMeter--' + part[0]);
            segment.style.flexGrow = part[1];
            return segment;
        }));
        meter.hidden = parts.length === 0;
    }

    // Says when the next marked entry starts by itself, under that entry's title. One
    // element that moves between rows, so its text can change with the row left alone.
    const autoLine = el('span', 'pipelineRowReason');
    autoLine.id = 'pipelineAutoLine';

    // What each repo's timer answered this visit, by repo: { state, asked }. The state is
    // '' until it is known.
    const timers = new Map();

    function readTimer(target) {
        let timer = timers.get(target.repo);
        if (!timer) {
            timer = { state: '', asked: false };
            timers.set(target.repo, timer);
        }
        if (!timer.asked) {
            timer.asked = true;
            deps.fetchUnattended(target).then(function(answer) {
                // Asked again since, or the view was left.
                if (timers.get(target.repo) !== timer) return;
                timer.state = answer.ok ? answer.state : '';
                renderReady();
            });
        }
        return timer.state;
    }

    // What is known stays up until the new answer is in.
    function askTimersAgain() {
        timers.forEach(function(timer, repo) { timers.set(repo, { state: timer.state, asked: false }); });
    }

    function projectsForRepo(repo) {
        return deps.getTargets().filter(function(target) {
            return target && target.repo === repo;
        }).flatMap(function(target) {
            return deps.projectsForTarget(target.id);
        });
    }

    // The entry the timer starts next, over every project routed to the repo: the first
    // marked one in TODO.md that was never started.
    function nextAutoEntryId(repo) {
        if (!deps.hasMarkersForRepo(repo)) return null;
        const marked = projectsForRepo(repo).flatMap(deps.getOpenEntries)
            .filter(isAuto).map(function(item) { return item.entryId; });
        return deps.getPresentMarkersForRepo(repo).find(function(id) { return marked.includes(id); }) || null;
    }

    function isAuto(item) {
        return parseDeckCard(item).unattended && deps.wasNeverStarted(item);
    }

    // After a run of its own has failed, the timer starts nothing until a later run has
    // succeeded (`lastFailed` in unattended.cjs). The app can't see who started a run, so
    // a marked entry that failed after a start by hand counts too.
    function isStoppedByFailure(repo) {
        if (!deps.getEntryRow) return false;
        const projects = projectsForRepo(repo);
        const failedRows = projects.flatMap(deps.getOpenEntries).filter(function(item) {
            return parseDeckCard(item).unattended;
        }).map(deps.getEntryRow).filter(function(row) { return row && row.state === 'failed'; });
        if (!failedRows.length) return false;
        const shippedItems = projects.flatMap(deps.getShippedItems);
        return failedRows.some(function(row) {
            return !shippedItems.some(function(item) { return hasShippedAfter(item, row); });
        });
    }

    // GitHub's run ids only go up, so they tell the later run even when a retry reused an
    // old row. Without both ids, as after a backlog run, which has no row, the times decide.
    function hasShippedAfter(item, failedRow) {
        const row = deps.getEntryRow(item);
        if (row && row.state !== 'shipped') return false;
        if (row && row.run_id != null && failedRow.run_id != null) {
            return Number(row.run_id) > Number(failedRow.run_id);
        }
        return Date.parse(item.shippedAt) > Date.parse(failedRow.updated_at || failedRow.created_at);
    }

    // '' while the timer is unread, and for a state this line has no words for.
    function autoLineText(repo, state, cards) {
        if (state === 'off' || state === 'missing') return AUTO_OFF_TEXT;
        if (state !== 'on') return '';
        const held = cards.find(function(card) { return card.held; });
        if (held) {
            const pr = held.prNumber != null ? 'pull request ' + held.prNumber : 'its open pull request';
            return 'Starts by itself once ' + pr + ' is merged or closed.';
        }
        if (runGoing) return AUTO_AFTER_RUN_TEXT;
        if (isStoppedByFailure(repo)) return AUTO_AFTER_FAILURE_TEXT;
        return 'Starts by itself at ' + nextTimerTime(Date.now()) + ' or later.';
    }

    function paintAutoLine(project, cards) {
        let row = null;
        let text = '';
        const target = cards.some(function(card) { return card.auto; }) && deps.isActive()
            && enabledTargets(deps).find(function(t) { return deps.projectsForTarget(t.id).includes(project); });
        if (target) {
            text = autoLineText(target.repo, readTimer(target), cards);
            const nextId = nextAutoEntryId(target.repo);
            const at = cards.findIndex(function(card, i) { return card.auto && items[i].entryId === nextId; });
            row = readyBody.querySelectorAll('.pipelineRowText')[at];
        }
        const home = text && row ? row : null;
        if (autoLine.parentElement !== home) {
            if (autoLine.parentElement) autoLine.parentElement.removeAttribute('aria-describedby');
            autoLine.remove();
            if (home) {
                home.append(autoLine);
                home.setAttribute('aria-describedby', autoLine.id); // the row's label hides its text
            }
        }
        if (autoLine.textContent !== text) autoLine.textContent = text;
    }

    function renderReady() {
        const project = deps.getSelectedProjectName();
        locked = deps.isRunLocked(project);
        runGoing = deps.isRunGoing(project);
        if (!deps.isActive()) timers.clear();
        const state = readState();
        syncRetries(project, state);
        const stuckItems = deps.getStuckItems();
        const heldItems = deps.getHeldItems();
        const readyItems = deps.getReadyItems();
        items = stuckItems.concat(heldItems, readyItems);
        const cards = stuckItems.map(function(item) {
            return Object.assign(parseDeckCard(item), { stuck: true, reason: deps.stuckReason(item) });
        }).concat(heldItems.map(function(item) {
            return Object.assign(parseDeckCard(item), { held: true }, deps.heldInfo(item));
        }), readyItems.map(function(item) {
            return Object.assign(parseDeckCard(item), { auto: isAuto(item) });
        }));
        const linked = deps.hasLinkedRepo();
        // '' once TODO.md has been read, and whenever there are entries to list anyway.
        let unread = '';
        if (linked && !cards.length && state !== 'known') {
            unread = state === 'failed' && retriesUsed === RETRY_DELAYS_MS.length ? 'failed' : 'checking';
            // Joins a read already out, so asking on every pass costs nothing.
            if (state === 'loading' && deps.isActive()) deps.refreshShippedMarkers(project);
        }
        // Filter passes are frequent and mostly change nothing. Leaving the rows
        // alone then keeps focus on a Run button, a reason open and a tap in progress alive.
        const next = JSON.stringify([linked, unread, cards]);
        if (next !== painted) {
            painted = next;
            setHeading(readyTitle, 'Ready', unread ? null : readyItems.length);
            if (stuckItems.length) {
                readyTitle.append(el('span', 'pipelineStuckCount', ' · ' + stuckItems.length + ' stuck'));
            }
            if (heldItems.length) {
                readyTitle.append(el('span', 'pipelineHeldCount', ' · ' + heldItems.length + ' held'));
            }
            paintMeter(stuckItems.length, heldItems.length, readyItems.length);
            deckBtn.disabled = readyItems.length === 0;
            runButtons = [];
            readyBody.replaceChildren(...(unread ? buildUnreadBody(unread) : buildBody(cards, linked)));
        }
        paintRunButtons(cards);
        paintAutoLine(project, cards);
        syncTicker();
    }

    // ── needs you ──

    const waiting = el('section', 'pipelineWaiting');
    waiting.setAttribute('aria-labelledby', 'pipelineWaitingTitle');
    waiting.hidden = true;
    const waitingHead = el('div', 'pipelineSectionHead');
    const waitingTitle = el('h2', 'pipelineSectionTitle');
    waitingTitle.id = 'pipelineWaitingTitle';
    waitingHead.append(waitingTitle);
    const waitingList = el('ul', 'pipelineRows');
    // In the page only when there is more to show, so the arrow keys never aim at it hidden.
    const waitingMoreBtn = buildButton('pipelineBtn pipelineWaitingMore', null, function() {
        waitingExpanded = !waitingExpanded;
        renderWaiting();
    });
    waiting.append(waitingHead, waitingList);

    // The rows on screen as { key, el, item, project, title, retryBtn }, no retryBtn on
    // a held one. `item` is the latest object of the entry, which a sync can replace.
    let waitingRows = [];
    let waitingCount = null;
    let waitingExpanded = false;
    let waitingProject = null;

    function buildWaitingRow(key, entry, card) {
        const row = { key: key, project: entry.project, title: card.title, item: entry.item };
        const text = buildButton('pipelineRowText', null, function() { deps.switchProject(entry.project); });
        text.title = 'Switch to ' + entry.project;
        const chips = buildStateChips(card);
        chips.prepend(el('span', 'runDeckChip pipelineProjectChip', entry.project));
        text.append(
            chips,
            el('span', 'pipelineRowTitle', card.title || 'Untitled entry'),
            el('span', 'pipelineRowReason', card.held ? openPrLine(card) : card.reason)
        );
        if (!card.held) {
            row.retryBtn = buildButton('pipelineBtn pipelineBtn--retry', null, function() {
                startEntry(row.item, row.project);
            });
        }
        row.el = el('li', 'pipelineRow ' + (card.held ? 'pipelineRow--held' : 'pipelineRow--stuck'));
        row.el.append(text, row.retryBtn || buildPrLink(card));
        return row;
    }

    // Hidden, it waits: main.js renders the view on the way in.
    function renderWaiting() {
        if (!deps.isActive()) return;
        const selected = deps.getSelectedProjectName();
        if (selected !== waitingProject) {
            waitingProject = selected;
            waitingExpanded = false;
        }
        const found = deps.getWaitingItems ? deps.getWaitingItems() : [];
        const heldEntries = found.filter(function(entry) { return entry.phase === 'held'; });
        const entries = heldEntries.concat(found.filter(function(entry) { return entry.phase !== 'held'; }));

        const before = waitingRows;
        waitingRows = entries.slice(0, waitingExpanded ? entries.length : WAITING_LIMIT).map(function(entry) {
            const card = Object.assign(parseDeckCard(entry.item), {
                held: entry.phase === 'held',
                prUrl: entry.prUrl,
                prNumber: entry.prNumber,
                reason: entry.reason,
            });
            const key = JSON.stringify([entry.project, entry.item.entryId, card]);
            const row = before.find(function(old) { return old.key === key; }) || buildWaitingRow(key, entry, card);
            row.item = entry.item;
            return row;
        });
        placeRows(waitingList, waitingRows.map(function(row) { return row.el; }));

        waiting.hidden = entries.length === 0;
        if (entries.length !== waitingCount) {
            waitingCount = entries.length;
            setHeading(waitingTitle, 'Needs you', waitingCount);
            waitingTitle.append(' ', el('span', 'pipelineWaitingNote', 'in other repos'));
        }
        waitingMoreBtn.textContent = waitingExpanded ? 'Show fewer' : 'Show all ' + entries.length;
        waitingMoreBtn.setAttribute('aria-expanded', String(waitingExpanded));
        if (entries.length <= WAITING_LIMIT) waitingMoreBtn.remove();
        else if (!waitingMoreBtn.parentElement) waiting.append(waitingMoreBtn);

        waitingLocked = false;
        waitingRows.forEach(function(row) {
            if (!row.retryBtn) return;
            const isLocked = deps.isRunLocked(row.project);
            waitingLocked = waitingLocked || isLocked;
            paintStartButton(row.retryBtn, row.item, 'Retry', row.title, isLocked);
        });
        syncTicker();
    }

    // ── merged, not reviewed ──

    const review = el('section', 'pipelineReview');
    review.setAttribute('aria-label', 'Merged, not reviewed');
    review.hidden = true;
    const reviewLine = buildButton('pipelineReviewLine', null, function() {
        reviewOpen = !reviewOpen;
        renderReview();
    });
    reviewLine.setAttribute('aria-controls', 'pipelineReviewBody');
    const reviewBody = el('div');
    reviewBody.id = 'pipelineReviewBody';
    const reviewList = el('ul', 'pipelineRows');
    const reviewActions = el('div', 'pipelineReviewActions');
    const reviewMoreBtn = buildButton('pipelineBtn', null, function() {
        reviewExpanded = !reviewExpanded;
        renderReview();
    });
    const acceptAllBtn = buildButton('pipelineBtn', null, function() {
        accept(reviewEntries.map(function(entry) { return entry.item; }), 0);
    });
    reviewActions.append(reviewMoreBtn, acceptAllBtn);
    reviewBody.append(reviewList, reviewActions);

    // In the page only while a change is in Testing, right under the merged section.
    const testingLine = buildButton('pipelineTestingLine', null, function() { deps.openTesting(); });

    function renderTestingLine() {
        const count = deps.countInTesting ? deps.countInTesting() : 0;
        if (!count) testingLine.remove();
        else if (!testingLine.parentElement) review.after(testingLine);
        testingLine.textContent = count + ' more in Testing';
    }

    // Every counted entry, newest first, and the rows on screen as { key, el, item,
    // project, acceptBtn }. `item` is the latest object of the entry, which a sync can
    // replace.
    let reviewEntries = [];
    let reviewRows = [];
    let reviewOpen = false;
    let reviewExpanded = false;

    // The accepted rows are gone once this returns, and with them the focus. It goes to the
    // row now at the place `at`, or to what comes closest.
    function accept(items, at) {
        deps.acceptItems(items);
        const row = reviewRows[at] || reviewRows[at - 1];
        if (row) row.acceptBtn.focus();
        else if (reviewEntries.length) reviewLine.focus();
        else readyTitle.focus();
    }

    function buildReviewRow(key, entry) {
        const title = parseDeckCard(entry.item).title || 'Untitled entry';
        const row = { key: key, item: entry.item, project: entry.project };
        const text = buildButton('pipelineRowText', null, function() {
            // Selecting the selected project again would open its name for editing.
            if (row.project !== deps.getSelectedProjectName()) deps.switchProject(row.project);
        });
        text.append(
            el('span', 'runDeckChip pipelineProjectChip', entry.project),
            el('span', 'pipelineRowTitle', title)
        );
        row.acceptBtn = buildButton('pipelineBtn', 'Accept', function() {
            accept([row.item], reviewRows.indexOf(row));
        });
        row.acceptBtn.setAttribute('aria-label', 'Accept ' + title);
        row.el = el('li', 'pipelineRow pipelineRow--merged');
        row.el.append(text);
        if (entry.prUrl) {
            const pr = entry.prNumber != null ? 'PR ' + entry.prNumber : 'PR';
            const link = el('a', 'pipelineRunLink', pr + ' ↗');
            link.href = entry.prUrl;
            link.target = '_blank';
            link.rel = 'noopener';
            link.setAttribute('aria-label', pr + ' for ' + title);
            row.el.append(link);
        }
        row.el.append(row.acceptBtn);
        return row;
    }

    // Leaving the view folds it, so the next visit starts with the line alone.
    function renderReview() {
        if (!deps.isActive()) {
            reviewOpen = false;
            reviewExpanded = false;
            return;
        }
        const shippedAt = function(entry) { return Date.parse(entry.item.shippedAt) || 0; };
        reviewEntries = (deps.getReviewItems ? deps.getReviewItems() : [])
            .sort(function(a, b) { return shippedAt(b) - shippedAt(a); });
        const count = reviewEntries.length;

        const before = reviewRows;
        const limit = !reviewOpen ? 0 : reviewExpanded ? count : REVIEW_LIMIT;
        reviewRows = reviewEntries.slice(0, limit).map(function(entry) {
            const key = JSON.stringify([entry.project, entry.item.id, entry.item.entryId, entry.item.tit, entry.prUrl, entry.prNumber]);
            const row = before.find(function(old) { return old.key === key; }) || buildReviewRow(key, entry);
            row.item = entry.item;
            return row;
        });
        placeRows(reviewList, reviewRows.map(function(row) { return row.el; }));

        review.hidden = count === 0;
        // Out of the page with nothing to show, so the arrow keys never aim at it hidden.
        if (!count) review.replaceChildren();
        else if (!reviewLine.parentElement) review.append(reviewLine, reviewBody);
        reviewLine.textContent = count + ' merged, not reviewed';
        reviewLine.setAttribute('aria-expanded', String(reviewOpen));
        reviewBody.hidden = !reviewOpen;
        reviewMoreBtn.hidden = count <= REVIEW_LIMIT;
        reviewMoreBtn.textContent = reviewExpanded ? 'Show fewer' : 'Show all ' + count;
        reviewMoreBtn.setAttribute('aria-expanded', String(reviewExpanded));
        acceptAllBtn.textContent = 'Accept all ' + count;
        renderTestingLine();
    }

    function renderEntries() {
        renderReady();
        renderWaiting();
        renderReview();
    }

    // ── finished ──

    const finished = el('section', 'pipelineSection');
    finished.setAttribute('aria-labelledby', 'pipelineFinishedTitle');
    const finishedHead = el('div', 'pipelineSectionHead');
    const finishedTitle = el('h2', 'pipelineSectionTitle');
    finishedTitle.id = 'pipelineFinishedTitle';
    // The phone's door to the assistant. claudeSheet.js keeps its aria-expanded and
    // unavailable state current, and style.css hides it at 1024px and wider.
    const assistantBtn = buildButton('pipelineBtn', 'Assistant', function() {
        if (deps.isAssistantUnavailable()) deps.showAssistantUnavailable(assistantBtn);
        else deps.openAssistant();
    });
    assistantBtn.id = 'pipelineAssistantBtn';
    assistantBtn.setAttribute('aria-haspopup', 'dialog');
    assistantBtn.setAttribute('aria-expanded', 'false');
    finishedHead.append(finishedTitle, assistantBtn);
    const finishedList = el('div', 'pipelineFinishedList');
    const finishedEmpty = el('p', 'pipelineEmpty', NO_RUNS_TEXT);
    const moreBtn = buildButton('pipelineBtn', null, function() {
        expanded = !expanded;
        renderFinished();
    });
    finished.append(finishedHead, finishedList, finishedEmpty, moreBtn);

    // The rows on screen by what they show, so an unchanged row stays the same
    // element, with its open panel, when the runs around it change.
    let finishedRows = new Map();
    let finishedProject = null;
    let expanded = false;
    const panelsMq = window.matchMedia ? window.matchMedia(PANELS_QUERY) : null;

    // Hidden, it waits: main.js renders the view on the way in.
    function renderFinished() {
        if (!deps.isActive()) return;
        const project = deps.getSelectedProjectName();
        if (project !== finishedProject) {
            finishedProject = project;
            expanded = false;
            // The panels scroll on their own, so another project starts at its top.
            readyBody.scrollTop = 0;
            finishedList.scrollTop = 0;
        }
        const records = deps.getRunRecords().filter(isFinished);
        const panels = !!panelsMq && panelsMq.matches;
        const rows = new Map();
        records.slice(0, panels || expanded ? records.length : FINISHED_LIMIT).forEach(function(record) {
            const key = rowKey(record);
            rows.set(key, finishedRows.get(key) || deps.buildFinishedRow(record));
        });
        finishedRows = rows;

        // Putting the same rows back would drop focus from the one that has it.
        const next = Array.from(rows.values());
        const current = Array.from(finishedList.children);
        if (next.length !== current.length || next.some(function(row, i) { return row !== current[i]; })) {
            finishedList.replaceChildren(...next);
        }
        setHeading(finishedTitle, 'Finished', records.length);
        finishedEmpty.hidden = records.length > 0;
        moreBtn.hidden = panels || records.length <= FINISHED_LIMIT;
        moreBtn.textContent = expanded ? 'Show fewer' : 'Show all ' + records.length;
        moreBtn.setAttribute('aria-expanded', String(expanded));
    }

    // The project whose shipped entries were last re-read, '' while hidden. Once
    // for each visit, as entering the Runs tab does.
    let markersProject = '';

    function syncShippedMarkers() {
        const project = deps.isActive() ? deps.getSelectedProjectName() : '';
        if (project === markersProject) return;
        markersProject = project;
        if (project) deps.refreshShippedMarkers(project);
    }

    // ── repos ──

    const repos = el('section', 'pipelineRepos');
    repos.setAttribute('aria-labelledby', 'pipelineReposTitle');
    const reposHead = el('div', 'pipelineSectionHead');
    const reposTitle = el('h2', 'pipelineSectionTitle');
    reposTitle.id = 'pipelineReposTitle';
    reposHead.append(reposTitle);
    const reposRow = el('div', 'pipelineRepoRow');
    const manageBtn = buildButton('pipelineBtn pipelineManageBtn', 'Manage', function() { deps.openInjectSettings(); });
    manageBtn.setAttribute('aria-haspopup', 'dialog');
    const isTargetListKnown = deps.targetsLoaded || function() { return true; };
    const reposNote = createTargetsReadNote({
        readState: deps.targetsReadState || function() { return 'read'; },
        isListKnown: isTargetListKnown,
        reload: function() { return deps.reloadTargets(); },
        buttonClass: 'pipelineBtn',
    });
    repos.append(reposHead, reposRow, reposNote.el);

    const reposPanelMq = window.matchMedia ? window.matchMedia(REPOS_PANEL_QUERY) : null;

    function isReposPanel() {
        return !reposPanelMq || reposPanelMq.matches;
    }

    // In the page where it is on screen, so reading and tabbing follow what is seen: the
    // third panel, or the top of the view. Manage is beside the heading in the panel, where
    // it stays in view while the rows scroll, and otherwise the last item of the list.
    function placeRepos() {
        const focused = repos.contains(document.activeElement) ? document.activeElement : null;
        if (isReposPanel()) {
            columns.append(repos);
            reposHead.append(manageBtn);
            standingHead.append(weekSum);
        } else {
            column.prepend(repos);
            reposHead.append(weekSum);
        }
        placeRepoRows();
        if (focused) focused.focus({ preventScroll: true }); // the move drops it
    }

    // The repos behind "N more repos", by target id, once a tap has unfolded them. They
    // stay below the others until the view is left, so no row moves under a finger.
    let unfoldedIds = null;
    const foldBtn = buildButton('pipelineBtn pipelineRepoFold', null, function() {
        const folded = repoChips.filter(function(entry) { return entry.isQuiet; });
        unfoldedIds = folded.map(function(entry) { return entry.id; });
        placeRepoRows();
        folded[0].chip.focus();
    });
    foldBtn.setAttribute('aria-expanded', 'false');

    function placeRepoRows() {
        const isPanel = isReposPanel();
        const isLast = function(entry) {
            if (isPanel) return false;
            return unfoldedIds ? unfoldedIds.includes(entry.id) : entry.isQuiet;
        };
        const last = repoChips.filter(isLast);
        const rows = repoChips.filter(function(entry) { return !isLast(entry); })
            .concat(unfoldedIds ? last : []).map(function(entry) { return entry.chip; });
        if (last.length && !unfoldedIds) rows.push(foldBtn);
        foldBtn.textContent = last.length + ' more ' + (last.length === 1 ? 'repo' : 'repos');
        placeRows(reposRow, isPanel ? rows : rows.concat(manageBtn));
    }

    // Whether anything goes on in the project: an entry waits on the user, or one shipped lately.
    function hasNews(name) {
        return deps.listWaiting(name).length > 0 || deps.getShippedItems(name).some(function(item) {
            return Date.now() - Date.parse(item.shippedAt) <= ACTIVE_REPO_MS;
        });
    }

    // The chips as { id, repo, name, chip, count, week, isQuiet }, and the targets they
    // were built from. A quiet one is a repo where nothing goes on.
    let repoChips = [];
    let paintedTargets = null;

    // The projects are looked up on the tap, since a reorder repaints nothing here.
    function openRepo(targetId) {
        const projects = deps.projectsForTarget(targetId);
        if (!projects.length) deps.openInjectSettings();
        // On the current chip, stay with the selected project even when another one
        // is routed to the same repo.
        else if (!projects.includes(deps.getSelectedProjectName())) deps.switchProject(projects[0]);
    }

    function repoName(target) {
        return String(target.repo || '').split('/').pop();
    }

    function buildRepoChip(target) {
        const name = repoName(target);
        const chip = buildButton('pipelineBtn pipelineRepoChip', null, function() { openRepo(target.id); });
        chip.title = target.repo || '';
        const count = el('span', 'pipelineRepoCount');
        count.setAttribute('aria-hidden', 'true'); // the chip's label says it
        chip.append(el('span', 'pipelineRepoName', name), el('span', 'agentWorkingMarker'), count);
        const week = el('span', 'pipelineRepoWeek');
        week.setAttribute('aria-hidden', 'true'); // and this
        return { id: target.id, repo: target.repo, name: name, chip: chip, count: count, week: week, isQuiet: false };
    }

    // The bar and words of a repo's last 7 days, in the row only once it has runs to count.
    // Returns the words.
    function paintRepoWeek(entry) {
        const held = readHeldWeek(entry.repo);
        if (!held || held.share === null) {
            entry.week.remove();
            return '';
        }
        const words = formatShare(held.share) + ' held first';
        const bar = el('span', 'pipelineRepoWeekBar');
        ['merged', 'held'].forEach(function(kind) {
            if (!held[kind]) return;
            const part = el('span', 'pipelineWeek--' + kind);
            part.style.flexGrow = held[kind];
            bar.append(part);
        });
        entry.week.replaceChildren(bar, ' ', el('span', '', words));
        if (!entry.week.parentElement) entry.chip.append(entry.week);
        return words;
    }

    // The targets whose markers were asked for since the view was entered. Each is asked
    // for once, also when it or its project only lands during the visit. The counts need
    // them, and so does noticing a merge made elsewhere, in the merged list and Needs you.
    const askedFor = new Set();
    // When an ask for each of them last started a read, and whether one was dropped since
    // coming back to the app, because the last read was too fresh.
    const readAt = new Map();
    let wasAskDropped = false;

    function refreshRepoMarkers(targets) {
        if (!deps.isActive()) {
            askedFor.clear();
            return;
        }
        targets.forEach(function(target) {
            const key = JSON.stringify([target.id, target.repo]);
            if (askedFor.has(key) || !deps.projectsForTarget(target.id).length) return;
            askedFor.add(key);
            deps.refreshTargetMarkers(target);
            // An ask that is let through has its read out by now. 'none' is a repo that
            // can't be read at all.
            const state = markerReadState(target.repo);
            if (state === 'reading') readAt.set(key, Date.now());
            else if (state !== 'none') wasAskDropped = true;
        });
    }

    function renderAskingAgain() {
        if (deps.isActive()) askedFor.clear();
        renderRepos();
    }

    // A row pushed from another device can be an entry whose marker is not in the
    // cache yet. Markers read less than a minute ago are not read again right away,
    // so ask once more when they no longer count as fresh.
    let recheck = null;
    function followRemoteChange() {
        renderAskingAgain();
        if (recheck || !deps.isActive()) return;
        recheck = setTimeout(function() {
            recheck = null;
            renderAskingAgain();
        }, SHIPPED_MARKERS_TTL_MS);
    }

    // The same for coming back to the app, since a pull request may have been merged
    // meanwhile. Only when an ask was dropped as fresh, and not while the app is left.
    let isAway = false;
    let returnRecheck = null;
    function askOnReturn(paint, sparesRecent) {
        clearTimeout(returnRecheck);
        returnRecheck = null;
        wasAskDropped = false;
        askHistoriesAgain(sparesRecent);
        askedFor.forEach(function(key) {
            if (sparesRecent && Date.now() - readAt.get(key) < SHIPPED_MARKERS_TTL_MS) wasAskDropped = true;
            else askedFor.delete(key);
        });
        paint();
        if (!wasAskDropped) return;
        returnRecheck = setTimeout(function() {
            returnRecheck = null;
            if (!isAway) renderAskingAgain();
        }, SHIPPED_MARKERS_TTL_MS);
    }

    // With GitHub in a window beside it the page is never hidden, so only the focus tells.
    // After a hidden page the visibility change has asked already. A window can be entered
    // every few seconds and a failed read need not count as fresh, so a repo read within
    // the minute is left for the recheck.
    function onWindowFocus() {
        if (!isAway || document.visibilityState !== 'visible') return;
        isAway = false;
        if (deps.isActive()) askOnReturn(renderRepos, true);
    }

    // null while there is nothing to say, which is not the same as none ready.
    function readyCount(entry, projects) {
        if (!deps.isActive() || !projects.length || !deps.hasMarkersForRepo(entry.repo)) return null;
        return projects.reduce(function(sum, name) { return sum + deps.countReady(name); }, 0);
    }

    function renderRepos() {
        const targets = enabledTargets(deps);
        refreshRepoMarkers(targets);
        // The marks change on the chips in place, so a tapped chip keeps focus.
        const known = isTargetListKnown();
        const next = JSON.stringify([known, targets.map(function(t) { return [t.id, t.repo]; })]);
        if (next !== paintedTargets) {
            paintedTargets = next;
            repoChips = targets.map(buildRepoChip);
            setHeading(reposTitle, 'Repos', known ? countEnabledRepos(deps) : null);
        }
        const selected = deps.getSelectedProjectName();
        repoChips.forEach(function(entry) {
            const projects = deps.projectsForTarget(entry.id);
            const isRunning = shownRuns.some(function(row) { return projects.includes(row.project); });
            entry.chip.classList.toggle('pipelineRepoChip--running', isRunning);
            const count = readyCount(entry, projects);
            const countText = count === null ? '' : count + ' ready';
            entry.count.textContent = countText;
            entry.count.hidden = count === null;
            entry.count.classList.toggle('pipelineRepoCount--ready', count > 0);
            entry.chip.setAttribute('aria-label',
                [entry.name, countText, paintRepoWeek(entry), isRunning ? 'running' : ''].filter(Boolean).join(', '));
            const isSelected = projects.includes(selected);
            if (isSelected) entry.chip.setAttribute('aria-current', 'true');
            else entry.chip.removeAttribute('aria-current');
            entry.isQuiet = !isSelected && !isRunning && !count && !projects.some(hasNews);
        });
        if (!deps.isActive()) unfoldedIds = null;
        placeRepoRows();
        paintWeekSum();
        renderStanding();
        readNextHistory();
    }

    const columns = el('div', 'pipelineColumns');
    columns.append(ready, finished);
    const column = el('div', 'pipelineViewColumn');
    column.append(standing, running, waiting, review, columns);
    placeRepos();
    root.append(column);

    function renderRuns() {
        renderRunning();
        renderEntries();
    }

    // main.js also calls this on leaving the view, which stops the tickers. Repos and the
    // standing repaint with the Running strip.
    function render() {
        renderRuns();
        renderFinished();
        syncShippedMarkers();
    }

    // Coming back to the app asks for TODO.md again, as a new visit does.
    function onVisibilityChange() {
        isAway = document.visibilityState !== 'visible';
        const isBack = deps.isActive() && !isAway;
        if (isBack) {
            askTimersAgain();
            askOnReturn(renderRunning, false);
        } else {
            renderRunning();
        }
        if (isBack) {
            retriesUsed = 0;
            markersProject = '';
            syncShippedMarkers();
            // A failed read counts as fresh for a minute, so that ask can be a no-op.
            if (readState() === 'failed') deps.retryMarkers(deps.getSelectedProjectName());
        }
        renderEntries();
    }

    function renderForTargets() {
        markersProject = '';
        askedFor.clear();
        render();
    }

    deps.onReadyCount(renderRuns);
    deps.onRunsChange(renderFinished);
    if (deps.onTestChecksChange) deps.onTestChecksChange(renderStanding);
    if (panelsMq) panelsMq.addEventListener('change', renderFinished);
    if (reposPanelMq) reposPanelMq.addEventListener('change', placeRepos);
    deps.onQueueChange(renderRuns);
    document.addEventListener(ACTIVE_RUN_CHANGE_EVENT, renderRuns);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', function() { isAway = true; });
    window.addEventListener('focus', onWindowFocus);
    // On a cold start the rows can land before the projects they belong to do.
    document.addEventListener('listLogicHydrated', renderRunning);
    // Fires when a read of a repo's markers ends, well or badly.
    document.addEventListener(TODO_RUN_STATUS_EVENT, function() {
        renderEntries();
        renderRepos();
    });
    document.addEventListener('listLogicRemoteChange', followRemoteChange);
    // Linking or unlinking a repo leaves the task list, and so the filter, alone.
    // That event comes before the target cache is read again, so the chips and the other
    // repos' entries wait for it.
    document.addEventListener('injectTargetsChanged', function() {
        renderForTargets();
        deps.reloadTargets().then(function() {
            renderRepos();
            renderWaiting();
            renderReview();
        });
    });
    document.addEventListener('injectTargetsReadChanged', function() {
        reposNote.paint();
        renderRepos();
    });
    // On a cold start the shipped entries can only be read once the targets are in.
    document.addEventListener('injectTargetsLoaded', renderForTargets);
    render();

    return { el: root, render };
}
