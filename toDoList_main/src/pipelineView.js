// The Pipeline view: every run in flight on top, then the selected project's entries that are ready to run beside its finished runs.
//
// createPipelineView() builds #pipelineView. The Running strip follows the queue
// store and shows the same runs as the phone's running banner. The Ready section
// repaints on every pass of the task filter, which is the one place that knows the
// unrun entries. Each has a Run button that starts its run after the run deck's own
// five-second countdown, and a tap on its text opens the deck on it. Entries whose
// last run failed or merged nothing come first, with the reason and a Retry button
// that starts the run the same way. Entries whose run left its pull request open come
// next, each with a link to it. A run started while another is going waits its turn on
// GitHub, and one line under the heading says so. Only a redeploy disables every Run and
// Retry button, and the same line then says why.
// A thin bar above that line shows how the entries split between stuck, held and ready.
// Which entries wait is known only once the project's TODO.md has been read, so until
// then an empty Ready says it is checking. A failed read is tried again three times
// before Ready says so and offers a button.
// The Finished section lists the assistant's Runs tab rows, built by its own row
// builder, and repaints on the same signal as that tab. On a phone its heading also
// holds the button that opens the assistant sheet. On desktop Ready and Finished are
// panels that fill the window and scroll inside, so Finished lists every run there;
// below that it stops at five rows behind "Show all". The Repos section at the end has
// a button for each linked repo that selects its project: a row in a third panel on a
// wide desktop, a chip below that. A row also shows how many entries its repo has
// ready. Whatever the view needs from the app arrives as deps (main.js wires them), so
// this module imports none of main.js, toDoRow.js, listLogic.js, claudeSheet.js and
// phase.js.
import { countEnabledRepos, enabledTargets } from './pipelineBar.js';
import { parseDeckCard, buildEntryChips, EMPTY_TEXT, HINT_LOCKED } from './runDeck.js';
import { describeRun, formatElapsed, selectShownRuns } from './runBanner.js';
import { ACTIVE_RUN_CHANGE_EVENT } from './runState.js';
import { SHIPPED_MARKERS_TTL_MS, TODO_RUN_STATUS_EVENT } from './inject.js';

const REPAINT_MS = 30 * 1000;
const NOTHING_RUNNING_TEXT = 'Nothing running';
const UNLINKED_TEXT = 'This project has no repo linked.';
const NO_RUNS_TEXT = 'No runs yet. Entries you run show up here.';
const WAITS_TEXT = 'A run is going. The next one you start waits its turn.';
const CHECKING_TEXT = 'Checking TODO.md…';
const READ_FAILED_TEXT = 'Couldn\'t read TODO.md.';
// How long after each failed read of TODO.md the view asks for the next one.
const RETRY_DELAYS_MS = [2000, 5000, 15000];
const FINISHED_LIMIT = 5;
// Where style.css turns Ready and Finished into panels that scroll inside.
const PANELS_QUERY = '(min-width: 1024px)';
// Where style.css makes Repos a third panel, with a row and a ready count for each repo.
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
//   onReadyCount(fn)     — register for every pass of the filter that counts them
//   openRunDeck(item)    — open the run deck, with `item` on top when one is given
//   runEntry(item, hooks) — start its run behind the countdown toast; ends in one of
//                          hooks.onUndo, onStarted and onFailed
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
//   reloadTargets()      — read them again; resolves once the cache is fresh
//   projectsForTarget(id) — names of the projects routed to a target, in sidebar order
//   countReady(project)  — how many of its entries are ready to run
//   hasMarkersForRepo(repo) — true once its TODO.md has been read, which that count needs
//   refreshTargetMarkers(target) — read it, at most once a minute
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
    // The projects those rows belong to, which the Repos chips mark.
    let runningProjects = [];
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
            queuedRuns.add(run.correlationId);
            return Object.assign(describeRun(entry, deps.resolveRunTitle(run), now), {
                project: run.projectName,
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
        const wanted = (runTimes.length > 0 || locked || runGoing) && deps.isActive() && document.visibilityState === 'visible';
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
        const next = JSON.stringify(rows.map(function(row) { return Object.assign({}, row, { time: '' }); }));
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
        // The chips' dots follow the strip, so the two never disagree.
        runningProjects = rows.map(function(row) { return row.project; });
        renderRepos();
    }

    // ── ready ──

    const ready = el('section', 'pipelineSection');
    ready.setAttribute('aria-labelledby', 'pipelineReadyTitle');
    const readyHead = el('div', 'pipelineSectionHead');
    const readyTitle = el('h2', 'pipelineSectionTitle');
    readyTitle.id = 'pipelineReadyTitle';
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
    // The entry id a tap on Run or Retry is starting, until it is undone, started or refused.
    let startingId = null;

    function settleStart() {
        startingId = null;
        renderReady();
    }

    function startEntry(item) {
        startingId = item.entryId;
        renderReady();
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
        });
    }

    function focusRunButton(item) {
        const at = items.findIndex(function(other) { return other.entryId === item.entryId; });
        if (at !== -1 && runButtons[at]) runButtons[at].focus();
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
        const chips = buildEntryChips(card);
        if (chips) text.append(chips);
        text.append(el('span', 'pipelineRowTitle', title));
        return text;
    }

    // A tap unfolds what style.css hides or cuts short until then.
    function buildFoldingText(card, chipClass, chipText) {
        const text = buildButton('pipelineRowText', null, function() {
            text.setAttribute('aria-expanded', String(text.getAttribute('aria-expanded') !== 'true'));
        });
        text.setAttribute('aria-expanded', 'false');
        const chips = buildEntryChips(card) || el('div', 'runDeckChips');
        chips.append(el('span', 'runDeckChip ' + chipClass, chipText));
        text.append(chips, el('span', 'pipelineRowTitle', card.title || 'Untitled entry'));
        return text;
    }

    function buildStuckText(card) {
        const text = buildFoldingText(card, 'pipelineStuckChip', 'Stuck');
        text.append(el('span', 'pipelineRowReason', card.reason));
        return text;
    }

    function buildHeldText(card) {
        const text = buildFoldingText(card, 'pipelineHeldChip', 'Held for review');
        const pr = card.prNumber != null ? 'Pull request ' + card.prNumber : 'Its pull request';
        text.append(
            el('span', 'pipelineRowReason', pr + ' is open. It ships when you merge it.'),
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
            const starting = startingId !== null && items[i].entryId === startingId;
            const idle = cards[i].stuck ? 'Retry' : 'Run';
            const word = starting ? 'Starting…' : idle;
            btn.disabled = locked || startingId !== null;
            if (btn.textContent === word) return;
            btn.textContent = word;
            btn.setAttribute('aria-label', (starting ? 'Starting' : idle) + ' ' + (cards[i].title || 'Untitled entry'));
        });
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

    function renderReady() {
        const project = deps.getSelectedProjectName();
        locked = deps.isRunLocked(project);
        runGoing = deps.isRunGoing(project);
        syncTicker();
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
        }), readyItems.map(parseDeckCard));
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
    repos.append(reposHead, reposRow);

    const reposPanelMq = window.matchMedia ? window.matchMedia(REPOS_PANEL_QUERY) : null;

    // Beside the heading in the panel, where it stays in view while the rows scroll.
    // Otherwise the last item of the chip row.
    function placeManageBtn() {
        const home = reposPanelMq && reposPanelMq.matches ? reposHead : reposRow;
        if (manageBtn.parentElement !== home) home.append(manageBtn);
    }
    if (reposPanelMq) {
        reposPanelMq.addEventListener('change', function() {
            placeManageBtn();
            renderRepos();
        });
    }

    // The chips on screen as { id, repo, name, chip, count }, and the targets they
    // were built from.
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

    function buildRepoChip(target) {
        const name = String(target.repo || '').split('/').pop();
        const chip = buildButton('pipelineBtn pipelineRepoChip', null, function() { openRepo(target.id); });
        chip.title = target.repo || '';
        const count = el('span', 'pipelineRepoCount');
        count.setAttribute('aria-hidden', 'true'); // the chip's label says it
        chip.append(el('span', 'pipelineRepoName', name), el('span', 'agentWorkingMarker'), count);
        return { id: target.id, repo: target.repo, name: name, chip: chip, count: count };
    }

    function countsShown() {
        return deps.isActive() && !!reposPanelMq && reposPanelMq.matches;
    }

    // The targets whose markers were asked for since the counts came on screen. Each
    // is asked for once, also when it or its project only lands during the visit.
    const askedFor = new Set();

    function refreshRepoMarkers(targets) {
        if (!countsShown()) {
            askedFor.clear();
            return;
        }
        targets.forEach(function(target) {
            const key = JSON.stringify([target.id, target.repo]);
            if (askedFor.has(key) || !deps.projectsForTarget(target.id).length) return;
            askedFor.add(key);
            deps.refreshTargetMarkers(target);
        });
    }

    function renderAskingAgain() {
        askedFor.clear();
        renderRepos();
    }

    // A row pushed from another device can be an entry whose marker is not in the
    // cache yet. Markers read less than a minute ago are not read again right away,
    // so ask once more when they no longer count as fresh.
    let recheck = null;
    function followRemoteChange() {
        renderAskingAgain();
        if (recheck || !countsShown()) return;
        recheck = setTimeout(function() {
            recheck = null;
            renderAskingAgain();
        }, SHIPPED_MARKERS_TTL_MS);
    }

    // null while there is nothing to say, which is not the same as none ready.
    function readyCount(entry, projects) {
        if (!countsShown() || !projects.length || !deps.hasMarkersForRepo(entry.repo)) return null;
        return projects.reduce(function(sum, name) { return sum + deps.countReady(name); }, 0);
    }

    function renderRepos() {
        const targets = enabledTargets(deps);
        refreshRepoMarkers(targets);
        // The marks change on the chips in place, so a tapped chip keeps focus.
        const next = JSON.stringify(targets.map(function(t) { return [t.id, t.repo]; }));
        if (next !== paintedTargets) {
            paintedTargets = next;
            repoChips = targets.map(buildRepoChip);
            setHeading(reposTitle, 'Repos', countEnabledRepos(deps));
            reposRow.replaceChildren(...repoChips.map(function(entry) { return entry.chip; }));
            placeManageBtn();
        }
        const selected = deps.getSelectedProjectName();
        repoChips.forEach(function(entry) {
            const projects = deps.projectsForTarget(entry.id);
            const isRunning = projects.some(function(name) { return runningProjects.includes(name); });
            entry.chip.classList.toggle('pipelineRepoChip--running', isRunning);
            const count = readyCount(entry, projects);
            const countText = count === null ? '' : count + ' ready';
            entry.count.textContent = countText;
            entry.count.hidden = count === null;
            entry.count.classList.toggle('pipelineRepoCount--ready', count > 0);
            entry.chip.setAttribute('aria-label',
                [entry.name, countText, isRunning ? 'running' : ''].filter(Boolean).join(', '));
            if (projects.includes(selected)) entry.chip.setAttribute('aria-current', 'true');
            else entry.chip.removeAttribute('aria-current');
        });
    }

    const columns = el('div', 'pipelineColumns');
    columns.append(ready, finished, repos);
    const column = el('div', 'pipelineViewColumn');
    column.append(running, columns);
    root.append(column);

    function renderRuns() {
        renderRunning();
        renderReady();
    }

    // main.js also calls this on leaving the view, which stops the ticker. Repos
    // repaints with the Running strip.
    function render() {
        renderRuns();
        renderFinished();
        syncShippedMarkers();
    }

    // Coming back to the app asks for TODO.md again, as a new visit does.
    function onVisibilityChange() {
        renderRunning();
        if (deps.isActive() && document.visibilityState === 'visible') {
            retriesUsed = 0;
            markersProject = '';
            syncShippedMarkers();
            // A failed read counts as fresh for a minute, so that ask can be a no-op.
            if (readState() === 'failed') deps.retryMarkers(deps.getSelectedProjectName());
        }
        renderReady();
    }

    function renderForTargets() {
        markersProject = '';
        askedFor.clear();
        render();
    }

    deps.onReadyCount(renderRuns);
    deps.onRunsChange(renderFinished);
    if (panelsMq) panelsMq.addEventListener('change', renderFinished);
    deps.onQueueChange(renderRuns);
    document.addEventListener(ACTIVE_RUN_CHANGE_EVENT, renderRuns);
    document.addEventListener('visibilitychange', onVisibilityChange);
    // On a cold start the rows can land before the projects they belong to do.
    document.addEventListener('listLogicHydrated', renderRunning);
    // Fires when a read of a repo's markers ends, well or badly.
    document.addEventListener(TODO_RUN_STATUS_EVENT, function() {
        renderReady();
        renderRepos();
    });
    document.addEventListener('listLogicRemoteChange', followRemoteChange);
    // Linking or unlinking a repo leaves the task list, and so the filter, alone.
    // That event comes before the target cache is read again, so the chips wait for it.
    document.addEventListener('injectTargetsChanged', function() {
        renderForTargets();
        deps.reloadTargets().then(renderRepos);
    });
    // On a cold start the shipped entries can only be read once the targets are in.
    document.addEventListener('injectTargetsLoaded', renderForTargets);
    render();

    return { el: root, render };
}
