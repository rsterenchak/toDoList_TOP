// The phone's running banner: one line above the bottom bar naming the run in flight, its project and how long it has been going.
//
// createRunBanner() builds the #runBanner button and keeps it painted from the
// all-projects queue cache. It shows only while a row is queued or running, and
// a tap opens the Pipeline view. That view lists the same runs, so
// style.css hides the banner there. Whatever it needs from the app arrives as
// deps (main.js wires them), so this module imports neither main.js nor
// claudeSheet.js. style.css also keeps it off screen at 1024px and wider.
import { ACTIVE_RUN_CHANGE_EVENT } from './runState.js';

const REPAINT_MS = 30 * 1000;

// A row that was never settled would otherwise pin the banner forever. Counted from the
// run's start, or from when it was last seen waiting or going when that is later.
const MAX_IN_FLIGHT_MS = 90 * 60 * 1000;

// On <body> while the banner shows: it sets --run-banner-h, which every phone
// rule that clears the tab bar adds to its offset.
const SHOWING_CLASS = 'runBannerShowing';

export function formatElapsed(ms) {
    const minutes = Math.floor(ms / 60000);
    if (minutes < 1) return '<1m';
    if (minutes < 60) return minutes + 'm';
    return Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2, '0') + 'm';
}

// The device that started a run knows exactly when, and the store learns
// GitHub's own start a poll or so later. Until then the row's creation stands
// in, which reads too long when the row is older than the run.
function runStartedAt(run, readActiveRun) {
    const local = readActiveRun(run.projectName);
    if (local && local.correlationId === run.correlationId
        && typeof local.dispatchedAt === 'number') {
        return local.dispatchedAt;
    }
    if (typeof run.startedAt === 'number') return run.startedAt;
    return run.createdAt;
}

function isWorthShowing(entry, now) {
    return now - Math.max(entry.startedAt, entry.run.aliveAt || 0) <= MAX_IN_FLIGHT_MS;
}

// The in-flight runs worth showing, oldest first, each as { run, startedAt }.
// The Pipeline view's Running strip shows these too, so both list the same runs.
export function selectShownRuns(runs, readActiveRun, now) {
    return runs
        .map(function(run) { return { run: run, startedAt: runStartedAt(run, readActiveRun) }; })
        .filter(function(entry) { return isWorthShowing(entry, now); })
        .sort(function(a, b) { return a.startedAt - b.startedAt; });
}

// How one of those reads on a line of its own.
export function describeRun(entry, title, now) {
    const running = entry.run.state === 'running';
    const elapsed = formatElapsed(now - entry.startedAt);
    return {
        running: running,
        text: title ? entry.run.projectName + ' · ' + title : entry.run.projectName,
        time: running ? elapsed : 'queued ' + elapsed,
    };
}

// deps:
//   getInFlightRuns()         — agentQueueStore's plain in-flight run objects
//   onQueueChange(fn)         — the store's change listener
//   resolveRunTitle(run)      — the run's title, '' when it has none
//   readActiveRun(project)    — runState's record of the run this device started
//   getSelectedProjectName()
//   switchProject(name)       — select a project; false when it has no row
//   openPipeline()            — show the Pipeline view
export function createRunBanner(deps) {
    const el = document.createElement('button');
    el.id = 'runBanner';
    el.type = 'button';
    el.hidden = true;

    const dot = document.createElement('span');
    dot.className = 'runBannerDot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'runBannerText';
    const time = document.createElement('span');
    time.className = 'runBannerTime';
    el.append(dot, text, time);

    // The runs on screen, oldest first.
    let shown = [];
    let ticker = null;

    // The project a tap would switch to, or '' when it switches nothing. Two or
    // more runs never switch: the banner can't know which one was meant.
    function switchTarget() {
        if (shown.length !== 1) return '';
        const projectName = shown[0].run.projectName;
        return projectName === deps.getSelectedProjectName() ? '' : projectName;
    }

    function paint(now) {
        const anyRunning = shown.some(function(entry) { return entry.run.state === 'running'; });
        dot.classList.toggle('runBannerDot--running', anyRunning);

        if (shown.length === 1) {
            const line = describeRun(shown[0], deps.resolveRunTitle(shown[0].run), now);
            text.textContent = line.text;
            time.textContent = line.time;
        } else {
            text.textContent = [shown.length + ' running'].concat(shown.map(function(entry) {
                return entry.run.projectName + ' ' + formatElapsed(now - entry.startedAt);
            })).join(' · ');
            time.textContent = '';
        }

        // The time stays out of the name, so the ticking is never read out.
        const count = shown.length + (shown.length === 1 ? ' run' : ' runs') + ' in progress';
        const target = switchTarget();
        el.setAttribute('aria-label', count + (target ? ' in ' + target : '') + ', open Pipeline');
    }

    function syncTicker() {
        const wanted = shown.length > 0 && document.visibilityState === 'visible';
        if (wanted && !ticker) {
            ticker = setInterval(refresh, REPAINT_MS);
        } else if (!wanted && ticker) {
            clearInterval(ticker);
            ticker = null;
        }
    }

    function refresh() {
        const now = Date.now();
        shown = selectShownRuns(deps.getInFlightRuns(), deps.readActiveRun, now);
        if (shown.length) paint(now);
        el.hidden = shown.length === 0;
        document.body.classList.toggle(SHOWING_CLASS, shown.length > 0);
        syncTicker();
    }

    el.addEventListener('click', function() {
        // Most of the Pipeline view is about the selected project, so go to the
        // named run's project first. A failed switch still opens the view.
        const target = switchTarget();
        if (target) deps.switchProject(target);
        deps.openPipeline();
    });

    deps.onQueueChange(refresh);
    document.addEventListener(ACTIVE_RUN_CHANGE_EVENT, refresh);
    document.addEventListener('visibilitychange', refresh);
    // On a cold start the rows can land before the projects they belong to do.
    document.addEventListener('listLogicHydrated', refresh);

    return { el, refresh };
}
