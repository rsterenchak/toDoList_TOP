// The Pipeline view: every run in flight on top, then the selected project's entries that are ready to run, each with a Run button that opens the run deck on it.
//
// createPipelineView() builds #pipelineView. The Running strip follows the queue
// store and shows the same runs as the phone's running banner. The Ready section
// repaints on every pass of the task filter, which is the one place that knows the
// unrun entries. Nothing here starts a run: the deck keeps its countdown and its
// one-run-per-project lock. Whatever the view needs from the app arrives as deps
// (main.js wires them), so this module imports neither main.js, toDoRow.js nor
// claudeSheet.js.
import { parseDeckCard, buildEntryChips, EMPTY_TEXT } from './runDeck.js';
import { describeRun, formatElapsed, selectShownRuns } from './runBanner.js';
import { ACTIVE_RUN_CHANGE_EVENT } from './runState.js';

const REPAINT_MS = 30 * 1000;
const NOTHING_RUNNING_TEXT = 'Nothing running';
const UNLINKED_TEXT = 'This project has no repo linked.';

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

// deps:
//   getReadyItems()      — the selected project's unrun entries, in list order
//   onReadyCount(fn)     — register for every pass of the filter that counts them
//   openRunDeck(item)    — open the run deck, with `item` on top when one is given
//   hasLinkedRepo()      — true when the selected project has a routed inject target
//   openInjectSettings()
//   getInFlightRuns()    — agentQueueStore's plain in-flight run objects
//   onQueueChange(fn)    — the store's change listener
//   resolveRunTitle(run) — the run's title, '' when it has none
//   readActiveRun(project) — runState's record of the run this device started
//   getSelectedProjectName()
//   switchProject(name)  — select a project, staying on this view
//   isActive()           — true while this is the view on screen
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
                url: run.runUrl,
                switchTo: run.projectName === selected ? '' : run.projectName,
            });
        });
        const backlog = backlogRow(shown, selected, now);
        return backlog ? rows.concat(backlog) : rows;
    }

    // The dot, text and time are the running banner's own.
    function buildRunRow(row) {
        const item = el('li', 'pipelineRun');
        let main = el('div', 'pipelineRunMain');
        if (row.switchTo) {
            main = buildButton('pipelineRunMain', null, function() { deps.switchProject(row.switchTo); });
            main.title = 'Switch to ' + row.switchTo;
        }
        const dot = el('span', 'runBannerDot' + (row.running ? ' runBannerDot--running' : ''));
        dot.setAttribute('aria-hidden', 'true');
        main.append(dot, el('span', 'runBannerText', row.text), el('span', 'runBannerTime'));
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
        const wanted = runTimes.length > 0 && deps.isActive() && document.visibilityState === 'visible';
        if (wanted && !ticker) {
            ticker = setInterval(renderRunning, REPAINT_MS);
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
        }
        rows.forEach(function(row, i) { runTimes[i].textContent = row.time; });
        syncTicker();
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
    readyHead.append(readyTitle, deckBtn);
    const readyBody = el('div', 'pipelineSectionBody');
    ready.append(readyHead, readyBody);

    const column = el('div', 'pipelineViewColumn');
    column.append(running, ready);
    root.append(column);

    // The items behind the rows on screen, and what those rows were built from.
    let items = [];
    let painted = null;

    // A row finds its item by position, since a sync can replace the item objects
    // under rows that otherwise stay as they are.
    function buildRow(card, index) {
        const title = card.title || 'Untitled entry';
        const row = el('li', 'pipelineRow');
        const text = el('div', 'pipelineRowText');
        const chips = buildEntryChips(card);
        if (chips) text.append(chips);
        text.append(el('div', 'pipelineRowTitle', title));
        const runBtn = buildButton('pipelineBtn pipelineBtn--run', 'Run', function() {
            deps.openRunDeck(items[index]);
        });
        runBtn.setAttribute('aria-label', 'Run ' + title);
        runBtn.setAttribute('aria-haspopup', 'dialog');
        row.append(text, runBtn);
        return row;
    }

    function buildBody(cards, linked) {
        if (cards.length) {
            const list = el('ul', 'pipelineRows');
            list.append(...cards.map(buildRow));
            return [list];
        }
        if (linked) return [el('p', 'pipelineEmpty', EMPTY_TEXT)];
        return [
            el('p', 'pipelineEmpty', UNLINKED_TEXT),
            buildButton('pipelineBtn', 'Link a repo', function() { deps.openInjectSettings(); }),
        ];
    }

    function renderReady() {
        items = deps.getReadyItems();
        const cards = items.map(parseDeckCard);
        const linked = deps.hasLinkedRepo();
        // Filter passes are frequent and mostly change nothing. Leaving the rows
        // alone then keeps focus on a Run button, and a tap in progress alive.
        const next = JSON.stringify([linked, cards]);
        if (next === painted) return;
        painted = next;
        readyTitle.textContent = 'Ready ' + cards.length;
        deckBtn.disabled = cards.length === 0;
        readyBody.replaceChildren(...buildBody(cards, linked));
    }

    // main.js also calls this on leaving the view, which stops the ticker.
    function render() {
        renderRunning();
        renderReady();
    }

    deps.onReadyCount(render);
    deps.onQueueChange(renderRunning);
    document.addEventListener(ACTIVE_RUN_CHANGE_EVENT, renderRunning);
    document.addEventListener('visibilitychange', renderRunning);
    // On a cold start the rows can land before the projects they belong to do.
    document.addEventListener('listLogicHydrated', renderRunning);
    // Linking or unlinking a repo leaves the task list, and so the filter, alone.
    document.addEventListener('injectTargetsChanged', render);
    render();

    return { el: root, render };
}
