// Shared, project-scoped cache of `agent_queue` rows plus the live realtime
// subscription that keeps it current. Extracted out of agentView.js so BOTH the
// Agent board (agentView.js) and the task-row layer (toDoRow.js / phase.js) read
// ONE store rather than two.
//
// The task rows surface a `needs_words` triage question inline — an `⌁ ASKING`
// badge plus an answer field in the row's description panel — and that means the
// row layer has to resolve a todo's linked queue row SYNCHRONOUSLY on the render
// path (derivePhase can't await). The rows therefore have to be in memory before
// the Agent tab is ever opened, which the old board-only cache never guaranteed
// (it populated only on Agent mount). Owning the cache here — together with the
// realtime channel, the unsent-answer draft map, and the triage in-flight guard —
// lets the board and the rows read a single source and never drift.
//
// This module deliberately holds only DATA + the subscription. Rendering
// (paint/settle for the board; badge + description block for the row) stays in
// the consuming view: on a realtime push the store fetches ONCE and notifies its
// listeners, which repaint from cache.

import { supabase } from './supabaseClient.js';
import { listLogic } from './listLogic.js';

// The terminal `agent_queue` state that means a dispatched run merged. A row
// reaching it is the one event that guarantees the target repo's TODO.md just
// changed (the entry's checkbox flipped to `[x]`), so it is the trigger for a
// forced shipped-marker refresh — see refreshMarkersForShippedTransitions.
const SHIPPED_STATE = 'shipped';

// The `agent_queue` states that mean a triage pass is in flight for a row.
// `triaging` is the first sweep; `escalated` is the brief hand-off the sweep
// writes for rows it couldn't root-cause, before the escalation pass flips them
// back to `triaging` and re-dispatches on the `escalate` surface's model. Both
// read as Generating… on the row, and both count as in flight to the reapers.
const GENERATING_STATES = ['triaging', 'escalated'];

export function isGeneratingState(state) {
    return GENERATING_STATES.indexOf(state) !== -1;
}

// The rows last loaded for a project, and which project they belong to. The
// realtime channel is app-lifetime (see startAgentQueueSubscription) so the
// task-row badges stay live on the list view, not just while the Agent tab is
// mounted.
let _rows = [];
let _loadedProjectName = null;
// The project's id beside its name: a project deleted and made again under the same
// name is another one, and must not keep the old one's rows when its first read fails.
let _loadedProjectId = null;
let _channel = null;
// Whether the realtime channel has dropped since it last reported SUBSCRIBED, so a
// reconnect can be told apart from the first subscribe and replay the pushes the
// dead socket swallowed (see startAgentQueueSubscription).
let _channelDropped = false;

// The all-projects `agent_queue` cache — every one of the user's rows across ALL
// projects, held SEPARATELY from `_rows`. `_rows` stays scoped to the selected
// project so `getQueueRowForTodo` (the synchronous render-path lookup) keeps
// returning only the on-screen project's rows; re-scoping it would change what
// that returns for every task row. This second cache feeds the project
// switcher's per-project "triage question waiting" count, which has to reason
// over projects that are NOT currently on screen. RLS already scopes
// `agent_queue` to the user, so one select with no `project_id` filter returns
// every project's rows in a single round trip.
let _allRows = [];

// Short in-flight guard shared by every triage-sweep dispatcher — the Agent
// board's header Run button, the board's answer-submit auto-fire, and the task
// row's answer-submit auto-fire — so a rapid double-tap or two answers in the
// same tick can't fire redundant sweeps. Lives here (not in agentView.js) so it
// covers callers on both surfaces.
let _triageInFlight = false;

// Consumers that repaint from cache after a realtime push has reloaded the rows.
const _listeners = new Set();

// In-progress, unsent needs_words answers, keyed by agent_queue row id → the
// current textarea text. A realtime-push repaint (or a task-row rebuild) tears
// down the answer textarea and builds a fresh empty one, silently dropping
// whatever the user typed but hadn't sent. Both surfaces mirror the draft here on
// every keystroke and re-apply it after a rebuild, so an unsent answer survives —
// and an answer typed on one surface appears on the other, since they share this
// one store. Cleared on a successful send. Session-scoped only.
export const pendingAnswers = new Map();

// The Agent board's triage-sweep dispatcher, registered by agentView.js so the
// task-row answer path can fire the EXACT same sweep (driving the same header
// pill, sharing the same in-flight guard) without importing agentView.js — the
// row layer must not, to avoid the toDoRow → agentView import cycle. Null until
// the Agent module registers it (it does so at module load).
let _triageDispatcher = null;
export function setTriageDispatcher(fn) {
    _triageDispatcher = typeof fn === 'function' ? fn : null;
}
// Fire a triage sweep for the named project through the registered board
// dispatcher. Resolves to null when nothing is registered (Agent module not
// loaded) so a caller can treat it as a no-op rather than throwing.
export function fireTriageSweep(projectName) {
    if (_triageDispatcher) return Promise.resolve(_triageDispatcher(projectName));
    return Promise.resolve(null);
}

// The project-scoped shipped-marker refresher (`refreshShippedMarkersForProject`
// in inject.js), registered by inject.js at module load. Held via a setter — not
// a static import — because inject.js pulls in modals → agentView, whose
// top-level `setTriageDispatcher` call reaches back into this module: importing
// inject here would re-enter this file before its own `let`s initialize (a TDZ
// crash). Same registration idiom as the triage dispatcher above. Null until
// inject registers, so the refresh is a safe no-op before then.
let _shippedMarkerRefresher = null;
export function setShippedMarkerRefresher(fn) {
    _shippedMarkerRefresher = typeof fn === 'function' ? fn : null;
}

// The Worker-call helpers the persistent dispatch reconciler needs, registered by
// inject.js at module load (same setter idiom, and for the same TDZ-avoidance
// reason, as setShippedMarkerRefresher above — the store must not statically
// import inject.js). The bundle carries `pollRunStatus`, `isRunWaiting`,
// `fetchRunResult`, `fetchActiveRuns`, `resolveEntryByMarker`, `findTargetById`,
// `refreshShippedMarkersForProject`, and `resolveEntryRunState`. Null until inject
// registers, so the reconciler is a no-op before then (and under a bare stub).
let _reconcilerDeps = null;
export function setDispatchReconcilerDeps(deps) {
    _reconcilerDeps = (deps && typeof deps === 'object') ? deps : null;
}

// Read-only view of the cache; always an array.
export function getQueueRows() {
    return Array.isArray(_rows) ? _rows : [];
}
export function getLoadedProjectName() {
    return _loadedProjectName;
}
// Overwrite the cache. `projectName` (optional) records which project the rows
// belong to; omit it to leave the loaded-project marker untouched.
export function setQueueRows(rows, projectName) {
    _rows = Array.isArray(rows) ? rows : [];
    if (projectName !== undefined) {
        _loadedProjectName = projectName;
        _loadedProjectId = findProjectId(projectName);
    }
}

function findProjectId(projectName) {
    return (projectName && listLogic.getProjectId(projectName)) || null;
}

// Recency key for a queue row, used to break ties when a single todo links more
// than one agent_queue row (see getQueueRowForTodo). `created_at` reflects when
// the row was created, which is the signal we want: a fresh direct-injection
// dispatch row is created AFTER the stale row it should supersede. Falls back to
// `updated_at`, then to -Infinity when neither is present or parseable — a row
// with a timestamp always outranks one without, and two timestamp-less rows tie
// (so the first-encountered wins, preserving the original first-match behavior).
function queueRowRecency(row) {
    const raw = (row && (row.created_at || row.updated_at)) || null;
    if (!raw) return -Infinity;
    const t = Date.parse(raw);
    return Number.isNaN(t) ? -Infinity : t;
}

// Synchronous lookup of a todo's linked agent_queue row (agent_queue.todo_id ===
// todoId). Used by derivePhase on the render path — returns null when nothing is
// cached or nothing links, so a row with no queue row is unaffected.
//
// A todo can accumulate MORE THAN ONE queue row: e.g. a task whose mockup
// generation is deferred leaves a stale `needs_mockup` row, and pivoting to a
// direct inject then creates a second, newer `dispatched` row. First-match would
// return whichever the cache happened to list first — often the stale one — which
// pins derivePhase in PHASE.MOCKUP so the row never paints its pending glyph.
// Return the MOST RECENT matching row instead (by created_at, then updated_at),
// so the current run wins; a strictly-greater comparison keeps the
// first-encountered row on a tie, so the single-row common case is unchanged.
export function getQueueRowForTodo(todoId) {
    return newestRowForTodo(getQueueRows(), todoId);
}

// The same lookup for a todo in any project, on screen or not. The selected
// project's own cache still answers first, so for that project the two agree.
export function getQueueRowForTodoAnywhere(todoId) {
    return getQueueRowForTodo(todoId) || newestRowForTodo(getAllQueueRows(), todoId);
}

function newestRowForTodo(rows, todoId) {
    if (!todoId) return null;
    let best = null;
    let bestTs = -Infinity;
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row || row.todo_id !== todoId) continue;
        const ts = queueRowRecency(row);
        if (best === null || ts > bestTs) {
            best = row;
            bestTs = ts;
        }
    }
    return best;
}

// Synchronous lookup of the agent_queue row that shipped a given TODO.md entry
// (agent_queue.entry_id === entryId). The revert path resolves its row this way
// because a Revert control has only the entry's marker id in hand — the Runs tab
// and the TODO.md viewer never see a todo id. Searches BOTH caches (the
// all-projects cache first, then the selected project's), because a revert can
// be fired from the Runs tab for a run that shipped out of a project other than
// the one currently loaded. Ties break on recency exactly as getQueueRowForTodo
// does — a retried entry can leave more than one row carrying the same id, and
// the current one is the one to move. Returns null when nothing matches, so a
// hand-injected entry (which never had a queue row) reads as "no row" rather
// than raising.
export function getQueueRowForEntry(entryId) {
    if (!entryId) return null;
    const seen = new Set();
    const pools = [getAllQueueRows(), getQueueRows()];
    let best = null;
    let bestTs = -Infinity;
    for (let p = 0; p < pools.length; p++) {
        const rows = pools[p];
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (!row || row.entry_id !== entryId) continue;
            if (row.id != null) {
                if (seen.has(row.id)) continue;
                seen.add(row.id);
            }
            const ts = queueRowRecency(row);
            if (best === null || ts > bestTs) {
                best = row;
                bestTs = ts;
            }
        }
    }
    return best;
}

export function isTriageInFlight() { return _triageInFlight; }
export function setTriageInFlight(v) { _triageInFlight = !!v; }

// Read-only view of the all-projects cache; always an array.
export function getAllQueueRows() {
    return Array.isArray(_allRows) ? _allRows : [];
}

// Per-project count of triage questions still waiting on the user — the amber
// number the project switcher paints next to each project. A row counts ONLY
// when it is parked in `needs_words` (a pending triage question, the ASKING
// state). Nothing else is included: shipped-but-unreviewed entries and landed
// drafts are deliberately out of scope, and counting drafts would require each
// project's todos in memory (which broke an earlier attempt). Returns a
// `{ [projectName]: count }` map with only non-zero projects present.
//
// Reads NO todo data. It resolves each queue row's `project_id` to a project
// NAME through the same in-memory model the store already uses
// (`listLogic.getProjectId`), so an unresolvable id contributes nothing and
// reads as zero downstream rather than raising. Reads the all-rows cache
// synchronously; degrades to `{}` when it is empty (e.g. under the stub client,
// where the all-fetch resolves to `[]`) and never throws — the switcher's render
// leans on this so a broken count source can never abort its project list.
export function getWaitingQuestionCounts() {
    const counts = {};
    try {
        const rows = getAllQueueRows();
        if (!rows.length) return counts;
        // Reverse-map project id → name from the in-memory model so each queue
        // row's `project_id` resolves to the switcher row it belongs to. A name
        // whose id is not yet known simply never enters the map, so it counts as
        // zero rather than raising.
        const names = (listLogic.listProjectsArray && listLogic.listProjectsArray()) || [];
        const idToName = {};
        for (let i = 0; i < names.length; i++) {
            const pid = listLogic.getProjectId(names[i]);
            if (pid) idToName[pid] = names[i];
        }
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (!row || row.state !== 'needs_words') continue;
            const name = idToName[row.project_id];
            if (!name) continue;
            counts[name] = (counts[name] || 0) + 1;
        }
    } catch (e) {
        return {};
    }
    return counts;
}

// How long one read of agent_queue may take before it counts as failed.
const QUEUE_READ_LIMIT_MS = 8000;

// Whether the session can be read, asked beside each read of the table. Without its
// session a read goes out signed out, and row level security then answers with no rows
// instead of an error. A client that has no auth at all (the tests') has nothing to read.
function isSessionReadable() {
    try {
        if (!supabase.auth) return Promise.resolve(true);
        return Promise.resolve(supabase.auth.getSession()).then(function (res) {
            return !(res && res.error);
        }, function () { return false; });
    } catch (e) {
        return Promise.resolve(false);
    }
}

// Run one read of agent_queue. Resolves to its rows, or to null when it failed: on an
// error, a throw, no answer within QUEUE_READ_LIMIT_MS, or an empty answer while the
// session can't be read. Never rejects. `buildQuery` returns the query, so a throw from
// a client without that chain (the stub's .select() has no .eq) counts as failed too.
function readQueue(buildQuery) {
    return new Promise(function (resolve) {
        const limit = setTimeout(function () { resolve(null); }, QUEUE_READ_LIMIT_MS);
        function settle(rows) {
            clearTimeout(limit);
            resolve(rows);
        }
        const sessionReadable = isSessionReadable();
        try {
            Promise.resolve(buildQuery()).then(function (res) {
                if (res && res.error) { settle(null); return; }
                const rows = (res && res.data) || [];
                if (rows.length) { settle(rows); return; }
                sessionReadable.then(function (readable) { settle(readable ? rows : null); });
            }, function () { settle(null); });
        } catch (e) {
            settle(null);
        }
    });
}

// Query agent_queue for one project's rows. Resolves to null when the read failed
// (see readQueue), so a caller can tell that from a project without rows.
export function fetchQueueRows(projectId) {
    return readQueue(function () {
        return supabase.from('agent_queue').select('*').eq('project_id', projectId);
    });
}

// The same rows with their `id` and `state` only, for the working watch's check.
function fetchQueueStates(projectId) {
    return readQueue(function () {
        return supabase.from('agent_queue').select('id, state').eq('project_id', projectId);
    });
}

// Query agent_queue for EVERY project's rows in a single round trip. RLS already
// scopes the table to the user, so a select with no `project_id` filter returns
// all of the user's rows. Resolves to null when the read failed, as fetchQueueRows does.
export function fetchAllQueueRows() {
    return readQueue(function () {
        return supabase.from('agent_queue').select('*');
    }).then(function (rows) {
        if (rows) reconcileShippedStamps(rows);
        return rows;
    });
}

// Repair the `shipped_at` invariant across every already-loaded queue row.
// `settleShipped` stamps the linked todo exactly once, at settle time, and does
// not gate the ship on that stamp succeeding — so a stamp that fails in that one
// moment (most plausibly a startup reconcile settling rows before the todos have
// hydrated, making listLogic's in-memory scan miss the todo) is never retried,
// and the row reaches `shipped` with a todo that carries no `shippedAt`. The
// derived REVIEW/DONE phase then rests solely on the TODO.md marker and a
// `clear all entries` wipes it. This pass makes the stamp a repairable invariant
// instead of a one-shot: for every row already at `shipped` carrying a
// `todo_id`, re-stamp its todo. `stampEntryShipped` is idempotent (an
// already-stamped todo keeps its original time), so this is safe to run on every
// load and needs no separate migration for rows stranded before this shipped —
// they repair on the next pass. Gated on todos actually being hydrated: before
// hydration the scan would miss a todo that exists on the server, so the pass
// skips and retries on the next load rather than firing a doomed lookup per row.
// Best-effort like the settle stamp — a not-yet-loaded todo is left for the next
// pass, not warned about, since this pass exists precisely to be re-run.
export function reconcileShippedStamps(rows) {
    if (!listLogic.hasHydratedTodos()) return;
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
        if (!row || row.state !== 'shipped' || !row.todo_id) return;
        try {
            listLogic.stampEntryShipped(row.todo_id);
        } catch (e) {
            /* transient — the pass re-runs on the next load and repairs then */
        }
    });
}

// Reload the all-projects cache. A failed read keeps the rows it has. Resolves to
// the cached rows. Does NOT repaint or notify — the caller decides what to re-render.
// Used for the switcher's initial paint; realtime pushes refresh it alongside the
// selected-project cache.
export function loadAllQueueRows() {
    return readAllRows().then(function (loaded) {
        noteLoad(loaded);
        return getAllQueueRows();
    });
}

// Resolves to whether the read succeeded.
function readAllRows() {
    return fetchAllQueueRows().then(function (rows) {
        if (rows) _allRows = rows;
        return !!rows;
    });
}

// Re-scope and reload the cache for a project. Sets `_loadedProjectName`
// synchronously (the stale-guard anchor) and applies the fetched rows only when
// that project is still the loaded one, so a stale in-flight fetch from a
// since-abandoned project can't clobber a newer load. Until they arrive, and when
// the read fails, a newly loaded project shows its rows from the all-projects cache,
// never the previous project's, and a project loaded before keeps the rows it has.
// Resolves to the cached rows. Does NOT repaint or notify — the caller decides what
// to re-render.
export function loadQueueRows(projectName) {
    const read = readProjectRows(projectName);
    if (!read) return Promise.resolve(getQueueRows());
    return read.then(function (loaded) {
        noteLoad(loaded);
        return getQueueRows();
    });
}

// The latest read of the loaded project's rows, while it is out.
let _projectRead = null;

// Resolves to whether the read succeeded. Null when the project has no id, so there is
// nothing to read.
function readProjectRows(projectName) {
    const projectId = findProjectId(projectName);
    const switched = projectName !== _loadedProjectName || projectId !== _loadedProjectId;
    _loadedProjectName = projectName;
    _loadedProjectId = projectId;
    if (!projectId) {
        _rows = [];
        return null;
    }
    if (switched) {
        _rows = getAllQueueRows().filter(function (row) { return row && row.project_id === projectId; });
    }
    const read = fetchQueueRows(projectId).then(function (rows) {
        if (_projectRead === read) _projectRead = null;
        if (rows && _loadedProjectName === projectName) _rows = rows;
        return !!rows;
    });
    _projectRead = read;
    return read;
}

// ── LOADING AGAIN AFTER A FAILED LOAD ──
// One timer for both caches. It runs only while the page is visible; a page that comes
// back to the front loads at once.

// How long after each failed load the next one starts. The last wait repeats.
const LOAD_RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];
let _loadFailed = false;
let _loadRetries = 0;
let _loadRetryTimer = null;
let _isRecovering = false;

function isPageVisible() {
    return typeof document !== 'undefined' && document.visibilityState === 'visible';
}

function stopLoadRetry() {
    clearTimeout(_loadRetryTimer);
    _loadRetryTimer = null;
}

function scheduleLoadRetry() {
    if (_loadRetryTimer || _isRecovering || !isPageVisible()) return;
    const delay = LOAD_RETRY_DELAYS_MS[Math.min(_loadRetries, LOAD_RETRY_DELAYS_MS.length - 1)];
    _loadRetryTimer = setTimeout(function () {
        _loadRetries += 1;
        recoverLoads();
    }, delay);
}

// Told how every load ended. The first good one after a failure brings both caches
// back, whichever cache it was for.
function noteLoad(loaded) {
    if (!loaded) {
        _loadFailed = true;
        scheduleLoadRetry();
    } else if (_loadFailed) {
        recoverLoads();
    }
}

// Load both caches, repaint once, and follow the runs in flight, as at boot. What still
// fails is tried again on the timer.
function recoverLoads() {
    if (_isRecovering) return;
    stopLoadRetry();
    _isRecovering = true;
    // A load that fails while these are out sets it again.
    _loadFailed = false;
    const prevAllRows = getAllQueueRows();
    Promise.all([
        readProjectRows(resolveSelectedProjectName()),
        readAllRows(),
    ]).then(function (loaded) {
        _isRecovering = false;
        if (loaded.includes(false)) _loadFailed = true;
        if (loaded.includes(true)) {
            // With no rows from before there is nothing to compare, and every shipped
            // row would count as just shipped.
            if (prevAllRows.length) refreshMarkersForShippedTransitions(prevAllRows, getAllQueueRows());
            notifyQueueChange();
        }
        if (_loadFailed) {
            scheduleLoadRetry();
            return;
        }
        _loadRetries = 0;
        // Asks made while the account couldn't be reached had no fair chance either.
        restoreGivenUpRows();
        kickDispatchReconciler();
    });
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', function () {
        if (!_loadFailed) return;
        stopLoadRetry();
        if (isPageVisible()) recoverLoads();
    });
}

// Register a change listener, invoked after a realtime push has reloaded the
// store. Returns an unsubscribe thunk.
export function onQueueChange(listener) {
    if (typeof listener === 'function') _listeners.add(listener);
    return function () { _listeners.delete(listener); };
}
export function notifyQueueChange() {
    _listeners.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
}

// Resolve the selected project from the sidebar — the same source agentView and
// the row layer read — so a realtime push reloads the on-screen project's rows.
function resolveSelectedProjectName() {
    if (typeof document === 'undefined') return '';
    const selected = document.querySelector('.selectedProject');
    if (!selected) return '';
    const input = selected.querySelector('#projInput');
    return input ? (input.value || '').trim() : '';
}

// Reverse-map project id → name from the in-memory model, so a queue row's
// `project_id` resolves to the project it belongs to. A name whose id is not
// yet known simply never enters the map (reads as unresolvable downstream).
function buildProjectIdToNameMap() {
    const idToName = {};
    const names = (listLogic.listProjectsArray && listLogic.listProjectsArray()) || [];
    for (let i = 0; i < names.length; i++) {
        const pid = listLogic.getProjectId(names[i]);
        if (pid) idToName[pid] = names[i];
    }
    return idToName;
}

// After a realtime push has reloaded the all-projects cache, force a
// shipped-marker refresh for any project whose queue row just transitioned INTO
// the terminal `shipped` state. This is the one event that guarantees TODO.md
// changed: a run that merges on Actions never goes through the client ship
// path's forced refresh (`shipEntry.js`), so without this the row keeps reading
// the pre-merge marker cache (up to a TTL stale) and shows its pending glyph
// instead of flipping to `⌁ REVIEW`.
//
// Fires ONLY on the transition edge (prev state !== shipped, new state ===
// shipped) so ordinary triage churn does not put a GitHub read behind every
// push. Dedups by project so several rows shipping together produce one forced
// refresh per project (and `refreshShippedMarkers` further coalesces per repo
// via its in-flight map). Resolves each row's project from its own
// `project_id`, NOT the selected project, since a run can finish for a project
// the user is not looking at. Never throws — a push handler must not break.
export function refreshMarkersForShippedTransitions(prevRows, currentRows) {
    try {
        const prevState = new Map();
        const pRows = Array.isArray(prevRows) ? prevRows : [];
        for (let i = 0; i < pRows.length; i++) {
            const r = pRows[i];
            if (r && r.id != null) prevState.set(r.id, r.state);
        }
        const cRows = Array.isArray(currentRows) ? currentRows : [];
        const projectIds = new Set();
        for (let i = 0; i < cRows.length; i++) {
            const row = cRows[i];
            if (!row || row.state !== SHIPPED_STATE) continue;
            // Skip rows that were already shipped before this push — only a
            // fresh transition into shipped warrants a fetch.
            if (row.id != null && prevState.get(row.id) === SHIPPED_STATE) continue;
            if (row.project_id != null) projectIds.add(row.project_id);
        }
        if (!projectIds.size) return;
        if (!_shippedMarkerRefresher) return;
        const idToName = buildProjectIdToNameMap();
        projectIds.forEach(function (pid) {
            const name = idToName[pid];
            if (name) _shippedMarkerRefresher(name, true);
        });
    } catch (e) { /* never let a realtime push handler throw */ }
}

// Reload both queue caches and repaint from them. This is what a realtime push
// does, factored out so the reconnect catch-up below can run the exact same work
// rather than a second, drifting copy of it.
//
// One pass refreshes BOTH the selected-project cache (task-row badges) and the
// all-projects cache (the switcher's per-project question counts); listeners then
// repaint both surfaces from cache. Reuses this single app-lifetime channel rather
// than opening a second subscription for the switcher counts.
function reloadAndNotifyQueue() {
    // Snapshot the all-projects rows BEFORE the reload so a row's transition into
    // the terminal shipped state can be detected against the prior cache
    // (loadAllQueueRows REPLACES `_allRows` rather than mutating it, so this
    // reference stays the old set).
    const prevAllRows = getAllQueueRows();
    return Promise.all([
        loadQueueRows(resolveSelectedProjectName()),
        loadAllQueueRows(),
    ]).then(function () {
        // A run that merges on Actions flips its queue row to `shipped` without the
        // client ship path's forced marker refresh, so force one here for any
        // project whose row just reached shipped — the row then repaints to
        // `⌁ REVIEW` via the TODO_RUN_STATUS_EVENT refreshShippedMarkers emits.
        refreshMarkersForShippedTransitions(prevAllRows, getAllQueueRows());
        notifyQueueChange();
    });
}

// Open the realtime subscription on agent_queue. Idempotent. On each push it
// reloads the selected project's rows ONCE, then notifies listeners to repaint
// from cache — so the board and the task rows update from a single fetch. The
// channel is user-scoped by RLS. Unlike the old board-only channel this is NOT
// torn down on Agent-tab exit: the task rows need live updates on the list view
// too, so it is started once and left open (mirroring the persistent working
// watch's own channel in agentView.js).
export function startAgentQueueSubscription() {
    if (_channel || !supabase || typeof supabase.channel !== 'function') return;
    try {
        _channel = supabase
            .channel('public:agent_queue')
            .on('postgres_changes',
                { event: '*', schema: 'public', table: 'agent_queue' },
                function () { reloadAndNotifyQueue(); })
            .subscribe(function (status) {
                // Supabase replays nothing on reconnect, so every push that landed
                // while the socket was down is simply lost — the rows a finished
                // triage sweep flipped to `drafted` stay painted Generating… until a
                // manual refresh. Treat the re-SUBSCRIBED after a drop as one
                // synthetic push and run the same reload, so the reconnect catches
                // up. Gated on having actually seen a drop, so the FIRST subscribe
                // (which the caller's own initial load already covers) doesn't
                // trigger a redundant reload.
                if (status === 'SUBSCRIBED') {
                    if (_channelDropped) {
                        _channelDropped = false;
                        reloadAndNotifyQueue();
                    }
                    return;
                }
                if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
                    _channelDropped = true;
                }
            });
    } catch (e) {
        _channel = null;
    }
}
export function stopAgentQueueSubscription() {
    if (_channel && supabase && typeof supabase.removeChannel === 'function') {
        try { supabase.removeChannel(_channel); } catch (e) { /* ignore */ }
    }
    _channel = null;
    _channelDropped = false;
}

// ── PERSISTENT DISPATCH RECONCILER ────────────────────────────────────
// A mount-INDEPENDENT poller that settles dispatched runs no matter which surface
// dispatched them or what is on screen. It was extracted here out of agentView.js,
// whose per-row pollers only ran while the Agent BOARD was mounted — so a run
// dispatched from the task row or the detail pane (the normal path now) never
// settled: its queue row stayed `dispatched` forever, the nav working dot stayed
// lit, and the row never flipped to REVIEW. Mirroring the persistent working
// watch's shape (one module-level started flag, one interval, no dependence on a
// mounted view), it lives in the store — the shared owner of the queue cache and
// the realtime channel — so the board and the row layer both reach ONE poller
// rather than racing two. The reconciliation LOGIC is unchanged from the board's:
// a completed run is proven shipped by the entry's checkbox on main (didEntryShip),
// else settled to no_change with the run's closing summary.

// Poll cadence and give-up window for a dispatched run. Match the board poller
// they replace: a completed run is normally observed within minutes, and a run
// that GitHub Actions no longer surfaces (aged out of the status window) can only
// be settled by the checkbox signal, which the startup/mount backlog pass covers.
// A row past the window is still asked about, since the page may have slept while its
// run finished. It is given up on when that answer settles nothing, or after
// RECONCILE_GIVE_UP_ASKS asks in a row without one.
const RECONCILE_POLL_MS = 5000;
const RECONCILE_GIVE_UP_MS = 15 * 60 * 1000;
const RECONCILE_GIVE_UP_ASKS = 3;

// Workflow conclusions that positively mean the run failed — mirrors the board's
// FAILURE_CONCLUSIONS. Any other completed conclusion (neutral / skipped / none)
// keeps the row in-progress rather than asserting failure.
const RECONCILE_FAILURE_CONCLUSIONS = ['failure', 'cancelled', 'timed_out'];

let _reconcilerStarted = false;
let _reconcilePoller = null;
// rowId → ms of the last alive signal; the give-up window's anchor. Set the first
// tick a row is seen in flight (its real dispatch time is unknown for a stranded
// row), then refreshed whenever a poll reports the run queued or in progress.
const _rowStartedAt = new Map();
// rowIds given up on: skip status-polling them until the app comes back to the screen,
// but the checkbox backlog pass can still settle a genuinely-shipped one.
const _rowGaveUp = new Set();
// rowId → how many asks in a row got no answer, for a row past the give-up window.
const _unansweredAsks = new Map();
// rowIds with a settle in flight — the double-settle guard. A row being settled by
// one path (a poll tick) must not be settled again by another (a concurrent
// backlog pass, or the board's mount kick), so both consult this set.
const _settleInFlight = new Set();
// correlation_id → ms GitHub created the run. A row patched for a new run keeps
// its old `created_at`, so this is the only shared record of when it started.
const _runStartedAt = new Map();
// correlation_id → ms a poll last saw the run waiting or going.
const _runAliveAt = new Map();
// correlation_ids already looked up, whatever the answer. Never pruned: it is
// what holds the lookup to one call per run per page load.
const _runStartAsked = new Set();
// correlation_id → ms this page dispatched the run. A run sent behind another has no
// record in runState.js, so this holds its start until GitHub's own is learned. Never
// pruned: a new run's row can take a moment to land.
const _runDispatchedAt = new Map();
// Ids of the settled rows whose pull request was already looked up, for the same
// reason: one call per row per page load.
const _pullRequestAsked = new Set();

// Every in-flight (dispatched/running) row across ALL projects, read from the
// all-projects cache so a run finishing for a project the user is not looking at
// still settles.
function getInFlightRows() {
    return getAllQueueRows().filter(isInFlightRow);
}

function isInFlightRow(row) {
    return !!row && (row.state === 'dispatched' || row.state === 'running');
}

export function noteRunDispatched(correlationId, dispatchedAt) {
    _runDispatchedAt.set(correlationId, dispatchedAt);
}

// Every in-flight run across all projects as a plain object, for surfaces that
// name what is running (the phone's running banner). A row whose project does not
// resolve is left out.
export function getInFlightRuns() {
    const idToName = buildProjectIdToNameMap();
    return getInFlightRows().map(function (row) {
        return {
            id: row.id,
            projectName: idToName[row.project_id] || '',
            state: row.state,
            createdAt: Date.parse(row.created_at) || 0,
            startedAt: _runStartedAt.get(row.correlation_id)
                ?? _runDispatchedAt.get(row.correlation_id) ?? null,
            aliveAt: _runAliveAt.get(row.correlation_id) ?? null,
            correlationId: row.correlation_id || null,
            todoId: row.todo_id || null,
            draft: row.draft || '',
            runUrl: row.run_url || '',
        };
    }).filter(function (run) { return run.projectName; });
}

// Resolve a queue row's project name from its own `project_id` (NOT the selected
// project — a background reconcile spans projects). '' when unresolvable.
function resolveRowProjectName(row) {
    if (!row || row.project_id == null) return '';
    const idToName = buildProjectIdToNameMap();
    return idToName[row.project_id] || '';
}

// Resolve a queue row's routed inject target (repo/filePath) from its project,
// via the same getProjectTargetId → findTargetById path resolveDispatchTarget
// uses. null when there's no routing (the Worker then falls back to its default
// repo), mirroring the board's target resolution.
function resolveRowTarget(row) {
    if (!_reconcilerDeps) return null;
    const name = resolveRowProjectName(row);
    if (!name) return null;
    const targetId = listLogic.getProjectTargetId(name);
    return targetId ? _reconcilerDeps.findTargetById(targetId) : null;
}

// Run `fn` under the row's settle guard: skip if a settle is already in flight for
// the row, otherwise mark it in-flight, run, and clear on resolve OR reject. This
// is what keeps a poll tick and a concurrent backlog/mount pass from double-
// settling the same row.
function withSettleGuard(rowId, fn) {
    if (_settleInFlight.has(rowId)) return Promise.resolve();
    _settleInFlight.add(rowId);
    return Promise.resolve().then(fn).then(function (v) {
        _settleInFlight.delete(rowId);
        return v;
    }, function () {
        _settleInFlight.delete(rowId);
    });
}

// Reload BOTH caches and notify listeners so a mounted board / the task rows
// repaint after a settle even where realtime isn't observed (the stub client).
// notifyQueueChange also re-runs evaluateReconciler (registered as a listener),
// which prunes tracking for the just-settled row and stops the interval when
// nothing is left in flight.
function refreshQueueAndNotify() {
    return Promise.all([
        loadQueueRows(resolveSelectedProjectName()),
        loadAllQueueRows(),
    ]).then(function () {
        notifyQueueChange();
    });
}

// Whether a completed dispatched run actually shipped. The lag-free signal is the
// entry's checkbox on main: force the project's shipped-marker cache current
// (coalesced per repo with any concurrent refresh via inject's in-flight map, so
// this REUSES the marker path rather than issuing a second TODO.md read), then read
// the checkbox from the cache — 'shipped' → true, 'pending' → false. Only when the
// marker is absent from the cache (a failed read, or the entry is gone) do we fall
// back to the merged-PR marker search, so a transient miss never mislabels a real
// ship as no_change.
function didEntryShip(projectName, entryId, target) {
    if (!_reconcilerDeps) return Promise.resolve(false);
    return Promise.resolve(_reconcilerDeps.refreshShippedMarkersForProject(projectName, true))
        .then(function () {
            const state = _reconcilerDeps.resolveEntryRunState(entryId);
            if (state === 'shipped') return true;
            if (state === 'pending') return false;
            return null; // absent — fall back to the PR-marker search
        }, function () { return null; })
        .then(function (decided) {
            if (decided !== null) return decided;
            return Promise.resolve(_reconcilerDeps.resolveEntryByMarker(entryId, target)).then(isMergedAnswer,
                function () { return false; });
        });
}

// Whether a marker lookup found the entry's merged pull request.
function isMergedAnswer(resolved) {
    return !!(resolved && resolved.ok && resolved.found === true && resolved.merge_commit_sha);
}

// The open pull request a marker lookup named, as `{ number, url }`, or null. The url
// ends up in a link, so anything but a GitHub address counts as no pull request.
function readOpenPr(resolved) {
    const openPr = resolved && resolved.ok && resolved.open_pr;
    if (!openPr || typeof openPr.url !== 'string' || !openPr.url.startsWith('https://github.com/')) return null;
    return { number: openPr.number != null ? openPr.number : null, url: openPr.url };
}

// The open pull request carrying the entry's marker, or null. A lookup that fails
// counts as none, so a run settles with or without the Worker's help.
function findOpenPr(entryId, target) {
    return Promise.resolve(_reconcilerDeps.resolveEntryByMarker(entryId, target)).then(readOpenPr,
        function () { return null; });
}

// Best-effort PR link for a shipped entry. Resolving the marker to a closed PR lags
// GitHub's index, so this only decorates the Shipped card's link — the shipped
// transition is never gated on it; a missing link fills in on a later poll.
function bestEffortPrLink(entryId, target) {
    if (!_reconcilerDeps) return Promise.resolve({ pr_url: '', pr_number: undefined });
    return Promise.resolve(_reconcilerDeps.resolveEntryByMarker(entryId, target)).then(function (resolved) {
        if (resolved && resolved.ok && resolved.found === true) {
            return {
                pr_url: resolved.pr_url || resolved.html_url || '',
                pr_number: resolved.pr_number != null ? resolved.pr_number : undefined,
            };
        }
        return { pr_url: '', pr_number: undefined };
    }, function () { return { pr_url: '', pr_number: undefined }; });
}

// A completed run's closing summary (the agent's verdict), surfaced on a no_change
// / failed row. Keyed by run id when known, else the correlation id (the Worker
// resolves either). Degrades to '' on any failure so the row falls back to a
// friendly default line.
function fetchClosingSummary(runId, correlationId, target) {
    if (!_reconcilerDeps) return Promise.resolve('');
    const key = (runId != null && runId !== '') ? runId : correlationId;
    return Promise.resolve(_reconcilerDeps.fetchRunResult(key, target || null)).then(function (res) {
        if (res && res.ok && typeof res.result === 'string') return res.result.trim();
        return '';
    }, function () { return ''; });
}

// Stamp `shipped_at` on the settled row's linked todo via listLogic (never a
// direct Supabase write — the store owns queue rows, listLogic owns todos). Best-
// effort and non-blocking in the SAME sense as the PR link: a missing todo id or a
// stamp failure is SURFACED with a warning but must not prevent the row reaching
// `shipped`, and a silently-unstamped ship is the exact regression this guards, so
// the failure is never swallowed quietly. listLogic makes the stamp idempotent, so
// a re-settling tick won't overwrite an earlier ship time. Never throws.
function stampShippedTodo(todoId) {
    if (!todoId) {
        console.warn('settleShipped: settled row has no todo_id; shipped_at not stamped');
        return;
    }
    try {
        const res = listLogic.stampEntryShipped(todoId);
        if (!res || res.ok !== true) {
            console.warn('settleShipped: failed to stamp shipped_at on todo '
                + todoId + ': ' + ((res && res.error) || 'unknown error'));
        }
    } catch (e) {
        console.warn('settleShipped: error stamping shipped_at on todo ' + todoId, e);
    }
}

// Persist a row to `shipped`, attaching the run id and a best-effort PR link
// (resolved without blocking the ship — a missing link still ships), and record
// the ship in the database by stamping `shipped_at` on the linked todo so the
// derived REVIEW/DONE phase survives a TODO.md rewrite. Takes the full row (like
// resolveRowProjectName / resolveRowTarget) so it can read `row.todo_id` without a
// new parameter threaded through the callers. The stamp is best-effort and does
// NOT gate the ship: a failed stamp is surfaced but the row still reaches shipped.
function settleShipped(row, entryId, runId) {
    const patch = { state: 'shipped' };
    if (runId != null) patch.run_id = runId;
    return bestEffortPrLink(entryId, resolveRowTarget(row)).then(function (link) {
        if (link.pr_url) patch.pr_url = link.pr_url;
        if (link.pr_number != null) patch.pr_number = link.pr_number;
        stampShippedTodo(row.todo_id);
        return listLogic.setAgentRunState(row.id, patch);
    });
}

// Reconcile a completed run into a terminal state. A green conclusion alone isn't
// proof of a ship — the routine can exit clean having merged nothing — so consult
// the entry's checkbox on main: checked → shipped + a best-effort PR link; still
// unchecked → a no-change run whose closing summary we surface. When the run left its
// pull request open, the row keeps the link, and that link is what makes a no_change
// row read as held rather than stuck. Without one the link is cleared, so one left
// from an earlier ship can't.
function reconcileShipped(row, runId) {
    const projectName = resolveRowProjectName(row);
    const target = resolveRowTarget(row);
    return didEntryShip(projectName, row.entry_id, target).then(function (shipped) {
        if (shipped) return settleShipped(row, row.entry_id, runId);
        return Promise.all([
            fetchClosingSummary(runId, row.correlation_id, target),
            findOpenPr(row.entry_id, target),
        ]).then(function ([summary, openPr]) {
            return listLogic.setAgentRunState(row.id, {
                state: 'no_change',
                failure_reason: summary || 'The run finished without merging any changes.',
                run_id: runId,
                pr_url: openPr ? openPr.url : null,
                pr_number: openPr ? openPr.number : null,
            });
        });
    }).then(refreshQueueAndNotify);
}

// Reconcile a run that ended red. It can have merged first and failed in a later step,
// so the entry's checkbox is asked before the row is called failed.
function reconcileFailed(row, runId) {
    const target = resolveRowTarget(row);
    const proof = row.entry_id
        ? didEntryShip(resolveRowProjectName(row), row.entry_id, target)
        : Promise.resolve(false);
    return proof.then(function (shipped) {
        if (shipped) return settleShipped(row, row.entry_id, runId);
        return fetchClosingSummary(runId, row.correlation_id, target).then(function (summary) {
            return listLogic.setAgentRunState(row.id, {
                state: 'failed',
                failure_reason: summary || 'The run failed.',
                run_id: runId,
            });
        });
    }).then(refreshQueueAndNotify);
}

// Learn when GitHub started a live run, once per run. The probe reports only the
// repo's newest run, so any other run is left without a start. Fire-and-forget:
// the caller never waits on it and no failure reaches it.
function learnRunStart(correlationId, runId, target) {
    if (!correlationId || runId == null || _runStartAsked.has(correlationId)) return;
    if (typeof _reconcilerDeps.fetchActiveRuns !== 'function') return;
    _runStartAsked.add(correlationId);
    const fetchActiveRuns = _reconcilerDeps.fetchActiveRuns;
    Promise.resolve().then(function () {
        return fetchActiveRuns(target);
    }).then(function (res) {
        const newest = res && res.ok !== false && res.newest;
        if (!newest || String(newest.run_id) !== String(runId)) return;
        const startedAt = Date.parse(newest.created_at);
        if (Number.isNaN(startedAt)) return;
        _runStartedAt.set(correlationId, startedAt);
        notifyQueueChange();
    }).catch(function () { /* the row's created_at stands in */ });
}

// Whether a row has gone the whole give-up window without a sign that its run is alive.
function isRowOverdue(rowId) {
    const lastSign = _rowStartedAt.get(rowId);
    return lastSign !== undefined && Date.now() - lastSign >= RECONCILE_GIVE_UP_MS;
}

function giveUpOnRow(rowId) {
    _rowGaveUp.add(rowId);
    _unansweredAsks.delete(rowId);
}

function noteUnansweredAsk(rowId) {
    const asks = (_unansweredAsks.get(rowId) || 0) + 1;
    _unansweredAsks.set(rowId, asks);
    if (asks >= RECONCILE_GIVE_UP_ASKS) giveUpOnRow(rowId);
}

function restoreGivenUpRows() {
    _rowGaveUp.clear();
    _unansweredAsks.clear();
}

// Whether the cache already holds the row's outcome. A slow answer can land after a
// later ask has settled the row, and must not write over it.
function isRowSettled(rowId) {
    const cached = getAllQueueRows().find(function (r) { return r && r.id === rowId; });
    return !!cached && !isInFlightRow(cached);
}

// One poll tick for a single dispatched row. Mirrors the board's pollDispatchOnce:
// completed+success reconciles success against the checkbox proof; a recognized
// failure conclusion asks the same proof, and without it flips to failed with the
// closing summary; any other completed conclusion (neutral/skipped/none) is NOT a
// positive failure and keeps the row in-progress; dispatched/running reflect whether
// GitHub has started it. A row past the give-up window is given up on when the answer
// neither settles it nor shows its run alive. Exported so a test can drive one
// reconcile without the interval.
export function reconcileDispatchRow(row) {
    if (!_reconcilerDeps || !row || !row.id) return Promise.resolve();
    const rowId = row.id;
    if (_settleInFlight.has(rowId)) return Promise.resolve();
    const target = resolveRowTarget(row);
    const isOverdue = isRowOverdue(rowId);
    return Promise.resolve(_reconcilerDeps.pollRunStatus({ correlationId: row.correlation_id, target: target || null }))
        .then(function (res) {
            if (isRowSettled(rowId)) return;
            if (!res || res.ok === false) { // transient — keep polling
                if (isOverdue) noteUnansweredAsk(rowId);
                return;
            }
            _unansweredAsks.delete(rowId);
            if (res.found === false) { // run not surfaced yet — stay dispatched
                if (isOverdue) giveUpOnRow(rowId);
                return;
            }
            if (res.status === 'completed') {
                if (res.conclusion === 'success') {
                    _rowGaveUp.delete(rowId);
                    return withSettleGuard(rowId, function () { return reconcileShipped(row, res.runId); });
                }
                if (RECONCILE_FAILURE_CONCLUSIONS.indexOf(res.conclusion) !== -1) {
                    _rowGaveUp.delete(rowId);
                    return withSettleGuard(rowId, function () { return reconcileFailed(row, res.runId); });
                }
                // neutral / skipped / no conclusion — keep polling
                if (isOverdue) giveUpOnRow(rowId);
                return;
            }
            // The run is alive (waiting / in progress): slide the give-up window
            // forward so a healthy long build never ages out. The window only trips
            // after RECONCILE_GIVE_UP_MS with no alive signal.
            _rowGaveUp.delete(rowId);
            _rowStartedAt.set(rowId, Date.now());
            _runAliveAt.set(row.correlation_id, Date.now());
            learnRunStart(row.correlation_id, res.runId, target);
            const desired = _reconcilerDeps.isRunWaiting(res.status) ? 'dispatched' : 'running';
            if (row.state !== desired) {
                return listLogic.setAgentRunState(rowId, { state: desired }).then(refreshQueueAndNotify);
            }
        })
        .catch(function () { /* transient — keep polling */ });
}

// Whether no poll has seen the run alive for the whole give-up window, or ever.
function isAliveSignOld(correlationId) {
    return Date.now() - (_runAliveAt.get(correlationId) ?? 0) >= RECONCILE_GIVE_UP_MS;
}

// One interval tick: poll every in-flight row across all projects. Sets each row's
// give-up anchor on first sight and skips rows given up on (or already settling).
// The Running strip drops an old run with no recent sign of life, so the first sign
// after a gap tells the listeners.
function reconcileTick() {
    const rows = getInFlightRows();
    const now = Date.now();
    rows.forEach(function (row) {
        if (!row || !row.correlation_id || !row.entry_id) return;
        if (_rowGaveUp.has(row.id) || _settleInFlight.has(row.id)) return;
        if (!_rowStartedAt.has(row.id)) _rowStartedAt.set(row.id, now);
        const wasSignOld = isAliveSignOld(row.correlation_id);
        reconcileDispatchRow(row).then(function () {
            if (wasSignOld && !isAliveSignOld(row.correlation_id)) notifyQueueChange();
        });
    });
}

// Read the shipped markers of every project the rows belong to, once each.
function refreshMarkersForRows(rows) {
    const projectNames = new Set(rows.map(resolveRowProjectName).filter(Boolean));
    return Promise.all(Array.from(projectNames, function (n) {
        return Promise.resolve(_reconcilerDeps.refreshShippedMarkersForProject(n, true)).catch(function () {});
    }));
}

// Settle any already-shipped in-flight rows from the lag-free checkbox signal — a
// run that merged while every surface was closed (possibly aged out of the status
// window, so its poller could never observe completion) still settles to shipped
// here with no poll. Refreshes each involved project's marker cache ONCE (one
// GitHub read per repo, not per row) then reads each row's checkbox from the cache.
// Rows still unchecked are left to the poller — an unchecked in-flight row may
// simply still be running. Exported for the startup/mount backlog pass and tests.
export function settleShippedRows(rows) {
    if (!_reconcilerDeps) return Promise.resolve(0);
    const inFlight = (Array.isArray(rows) ? rows : []).filter(function (r) {
        return r && r.entry_id && (r.state === 'dispatched' || r.state === 'running');
    });
    if (!inFlight.length) return Promise.resolve(0);
    return refreshMarkersForRows(inFlight).then(function () {
        const settles = [];
        inFlight.forEach(function (row) {
            if (_settleInFlight.has(row.id)) return;
            if (_reconcilerDeps.resolveEntryRunState(row.entry_id) !== 'shipped') return;
            settles.push(withSettleGuard(row.id, function () {
                return settleShipped(row, row.entry_id, row.run_id);
            }));
        });
        if (!settles.length) return 0;
        return Promise.all(settles).then(function () {
            refreshQueueAndNotify();
            return settles.length;
        });
    });
}

// ── SETTLED ROWS THAT CAN STILL MOVE ──
// A no_change row is not the end of the story: its run may have left a pull request
// open, and that request is merged or closed on GitHub, where nothing tells the app.
// A failed row moves on only when its entry is ticked: its run merged before it ended
// red, or a person merged for it. Its pull request is never looked up.

// Put in front of a row's reason once its pull request is gone.
const PR_CLOSED_NOTE = 'Its pull request was closed without merging.';

function getNoChangeRows() {
    return getAllQueueRows().filter(function (r) {
        return r && r.entry_id && r.state === 'no_change';
    });
}

// The settled rows a tick on main can still move on.
function getUnmergedRows() {
    return getAllQueueRows().filter(function (r) {
        return r && r.entry_id && (r.state === 'no_change' || r.state === 'failed');
    });
}

function hasShippedEntry(row) {
    return _reconcilerDeps.resolveEntryRunState(row.entry_id) === 'shipped';
}

// Run `change` on each row, which resolves to true once it has written the row, and
// repaint when any did. Resolves to how many changed.
function changeRows(rows, change) {
    return Promise.all(rows.map(function (row) {
        return withSettleGuard(row.id, function () { return change(row); });
    })).then(function (results) {
        const changed = results.filter(Boolean).length;
        return changed ? refreshQueueAndNotify().then(function () { return changed; }) : 0;
    });
}

function wasWritten(res) {
    return !!(res && res.ok);
}

function settleMergedRow(row) {
    return settleShipped(row, row.entry_id, row.run_id).then(wasWritten);
}

// Settle the no_change and failed rows whose entry has since been ticked on main, so a
// merge made by hand moves the task on. Reads the marker cache only, so it can run on
// every change of it.
export function promoteMergedRows() {
    if (!_reconcilerDeps) return Promise.resolve(0);
    return changeRows(getUnmergedRows().filter(hasShippedEntry), settleMergedRow);
}

// Whether the repo to look a row up in is known. Until the inject targets have loaded
// a routed project has no target yet, and the Worker would search its default repo.
function isRowRepoKnown(row) {
    const name = resolveRowProjectName(row);
    return !!name && (!listLogic.getProjectTargetId(name) || !!resolveRowTarget(row));
}

// Bring one no_change row in line with its pull request.
function followPullRequest(row) {
    return Promise.resolve(_reconcilerDeps.resolveEntryByMarker(row.entry_id, resolveRowTarget(row))).then(function (resolved) {
        // A retry can have taken the row back while the lookup was out.
        const isSettled = getNoChangeRows().some(function (r) { return r.id === row.id; });
        if (!resolved || !resolved.ok || !isSettled) return false;

        const reason = stuckReasonText(row);
        const openPr = readOpenPr(resolved);
        if (openPr) {
            if (row.pr_url === openPr.url) return false;
            const patch = { pr_url: openPr.url, pr_number: openPr.number };
            // Closed, and opened again since.
            if (reason.startsWith(PR_CLOSED_NOTE)) patch.failure_reason = reason.slice(PR_CLOSED_NOTE.length).trim();
            return listLogic.setAgentRunState(row.id, patch).then(wasWritten);
        }
        if (isMergedAnswer(resolved)) {
            // An unticked entry can have an older merged pull request that was rolled
            // back since. That one says nothing about this run.
            const isOwn = row.pr_number != null && row.pr_number === resolved.pr_number;
            const isUnticked = _reconcilerDeps.resolveEntryRunState(row.entry_id) === 'pending';
            return isOwn || !isUnticked ? settleMergedRow(row) : false;
        }
        if (!row.pr_url || resolved.found === true) return false;
        return listLogic.setAgentRunState(row.id, {
            pr_url: null,
            pr_number: null,
            failure_reason: PR_CLOSED_NOTE + ' ' + reason,
        }).then(wasWritten);
    });
}

// Check every no_change and failed row, in all projects, against main, and settle the
// ticked ones to shipped. A no_change row that is left is then checked against its pull
// request: a merged one settles to shipped, an open one makes the row held, and a
// closed one makes it stuck again. Each row's pull request is looked up once per page
// load; a row whose repo is not known yet is left for the next call.
export function recheckSettledRows() {
    if (!_reconcilerDeps) return Promise.resolve(0);
    const rows = getUnmergedRows();
    if (!rows.length) return Promise.resolve(0);
    return refreshMarkersForRows(rows).then(promoteMergedRows).then(function (promoted) {
        const asks = getNoChangeRows().filter(function (row) {
            return !hasShippedEntry(row) && !_pullRequestAsked.has(row.id)
                && !_settleInFlight.has(row.id) && isRowRepoKnown(row);
        });
        asks.forEach(function (row) { _pullRequestAsked.add(row.id); });
        return changeRows(asks, followPullRequest).then(function (moved) { return promoted + moved; });
    });
}

// Reconcile the interval against what's in flight: prune tracking for rows that
// have left the in-flight states, then arm the interval when at least one pollable
// row remains (in flight, carrying its ids, not given up) and clear it when none
// do — so an idle app performs no work. `rowsOverride` lets a test drive the
// decision without populating the cache.
export function evaluateReconciler(rowsOverride) {
    const inFlight = Array.isArray(rowsOverride) ? rowsOverride : getInFlightRows();
    const liveIds = new Set();
    inFlight.forEach(function (r) { if (r && r.id != null) liveIds.add(r.id); });
    [_rowStartedAt, _rowGaveUp, _unansweredAsks].forEach(function (tracked) {
        Array.from(tracked.keys()).forEach(function (id) {
            if (!liveIds.has(id)) tracked.delete(id);
        });
    });
    // An empty cache can mean that no load has succeeded yet, and a start dropped here
    // is never asked for again, so it prunes nothing.
    if (getAllQueueRows().length) {
        const liveRuns = new Set(inFlight.map(function (r) { return r && r.correlation_id; }));
        [_runStartedAt, _runAliveAt].forEach(function (tracked) {
            Array.from(tracked.keys()).forEach(function (correlationId) {
                if (!liveRuns.has(correlationId)) tracked.delete(correlationId);
            });
        });
    }
    const pollable = inFlight.some(function (r) {
        return r && r.correlation_id && r.entry_id && !_rowGaveUp.has(r.id);
    });
    if (pollable) {
        if (!_reconcilePoller) _reconcilePoller = setInterval(reconcileTick, RECONCILE_POLL_MS);
    } else if (_reconcilePoller) {
        clearInterval(_reconcilePoller);
        _reconcilePoller = null;
    }
}

// Whether the reconcile interval is currently armed. Exposed for tests.
export function isReconcilePollerActive() {
    return !!_reconcilePoller;
}

// Refresh the all-projects cache, settle any already-shipped stranded rows, then
// (re)evaluate the interval and fire one immediate tick. The board's mount and the
// board dispatch tail call this so a run settles promptly without waiting for the
// interval; startDispatchReconciler shares the same body on app init. The settled rows
// are rechecked last and not waited for, so their lookups never hold a poll up.
export function kickDispatchReconciler() {
    return loadAllQueueRows().then(function () {
        return settleShippedRows(getInFlightRows());
    }).then(function () {
        evaluateReconciler();
        reconcileTick();
        recheckSettledRows().catch(function () { /* the next load tries again */ });
    });
}

// A sleeping page can miss the end of a run, so every return to the screen asks about
// the rows in flight at once, also those given up on.
function reconcileOnReturn() {
    if (!isPageVisible() || !getInFlightRows().length) return;
    restoreGivenUpRows();
    kickDispatchReconciler();
}

// Start the persistent dispatch reconciler. Idempotent (guarded against double-
// init, like startAgentWorkingWatch). Registers an onQueueChange listener so every
// realtime push re-evaluates what's in flight — the one signal that arms the poller
// when a run is dispatched from ANY surface and stops it when the last run settles —
// follows the page's returns to the screen, then runs the startup backlog reconcile.
export function startDispatchReconciler() {
    if (_reconcilerStarted) return;
    _reconcilerStarted = true;
    onQueueChange(function () { evaluateReconciler(); });
    document.addEventListener('visibilitychange', reconcileOnReturn);
    kickDispatchReconciler();
}

// Tear down the reconciler and clear its tracking. Production never calls this
// (the reconciler is app-lifetime); it exists for test isolation.
export function stopDispatchReconciler() {
    if (_reconcilePoller) { clearInterval(_reconcilePoller); _reconcilePoller = null; }
    _reconcilerStarted = false;
    document.removeEventListener('visibilitychange', reconcileOnReturn);
    _rowStartedAt.clear();
    restoreGivenUpRows();
    _settleInFlight.clear();
    _runStartedAt.clear();
    _runAliveAt.clear();
    _runStartAsked.clear();
    _runDispatchedAt.clear();
    _pullRequestAsked.clear();
}

// ── TRIAGE-SWEEP & DERIVE RUN TRACKERS ────────────────────────────────
// Two mount-INDEPENDENT run trackers relocated here out of agentView.js, beside
// the dispatch reconciler and the persistent working watch they mirror. Each drives
// the board's Working/Idle pill from a REAL GitHub Actions run — the sweep tracker
// from claude-triage.yml, the derive tracker from claude-derive.yml — via the
// Worker's workflow-scoped `active_runs` probe, because neither run is represented
// by any lasting agent_queue row state. They used to live in the board and so only
// ran while it was mounted; a sweep or derive dispatched from anywhere else had no
// pending state (the same defect that stranded dispatched runs before the reconciler
// moved). Here they poll regardless of whether the board is open.
//
// The board (and, next entry, the coverage tab) OBSERVE the trackers through the
// isSweepActive() / isDeriveActive() accessors and drive their own rendering; the
// trackers reach the board's pill repaint, the working watch's seed, and the Worker
// probes ONLY through callbacks registered via configureRunTrackers — the store must
// not import a view or inject.js (the same TDZ / acyclic rule the reconciler follows).

// Poll cadence and windows. The poll runs every SWEEP_POLL_MS; a run that hasn't
// registered yet holds the pill optimistically Working up to SWEEP_GRACE_MS
// (registration lag), and SWEEP_HARD_CAP_MS force-stops a wedged poller regardless.
// GRACE and HARD_CAP are exported because the view's persistent working watch mirrors
// the same grace arc for the nav dot and shares these exact windows.
//
// SWEEP_RECONCILE_QUIET_MS is a SEPARATE, longer window that gates only the row
// reconcile (never the pill). claude-triage.yml serialises on
// `concurrency: { group: claude-triage, cancel-in-progress: false }`, so a Generate
// click fired while an earlier sweep is running dispatches a run that sits QUEUED on
// GitHub — invisible to the `active_runs` probe until the earlier run frees the slot,
// routinely well past the 30s grace window. Settling the pill on that is harmless;
// failing the row is not, so the reconcile waits out this quiet window of CONFIRMED
// inactivity first (see verifyThenReconcile).
const SWEEP_POLL_MS = 5000;
export const SWEEP_GRACE_MS = 30 * 1000;
export const SWEEP_HARD_CAP_MS = 5 * 60 * 1000;
export const SWEEP_RECONCILE_QUIET_MS = 90 * 1000;

// Board + Worker callbacks, registered on boot by the wiring module (agentWiring.js
// in the running app; agentView.js still self-registers them when a test mounts the
// board). Same setter idiom and acyclic rationale as setDispatchReconcilerDeps: the
// store must not import inject.js or a view, so the live probes are injected. Null
// until a registrar runs, so a tracker call degrades to a no-op before then.
//   refreshStatusPill()          — repaint the board header pill in place (board-only,
//                                  OPTIONAL: omitted by the app wiring, which has no board)
//   paint()                      — full board repaint (board-only, OPTIONAL, as above)
//   refreshAgentQueue(name)      — reload + notify the selected project's rows (live)
//   fetchActiveRuns(target, wf)  — Worker active-runs probe (inject.js)
//   pollRunStatus(opts)          — Worker run-status lookup (inject.js)
//   resolveDispatchTarget()      — the selected project's routed target (dispatchDraft.js)
//   showInjectToast(msg, kind)   — non-blocking notice (inject.js)
// The board-only repaint callbacks are guarded at each call site (checked present
// before invoking) so a wiring that omits them — the app's — never throws.
let _trackerDeps = null;
export function configureRunTrackers(deps) {
    _trackerDeps = (deps && typeof deps === 'object') ? deps : null;
}

// The selected project's target, read once when tracking starts. Every later check of
// that run asks about the kept target, so opening a project in another repo can't make
// a run that is still going look finished.
function readDispatchTarget() {
    return _trackerDeps ? _trackerDeps.resolveDispatchTarget() : null;
}

// Triage-sweep tracking state. `_sweepActive` is what the pill reads; `_sweepPoller`
// is the interval handle; `_sweepSeenActive` records whether a poll has confirmed the
// run in flight (so registration lag is distinguished from a finished run); the
// deadlines bound the grace window and the hard cap; `_sweepProjectName` is the
// project captured when tracking starts, so the post-finish reconcile targets THIS
// project's rows rather than whatever board is on screen when the sweep settles.
// `_sweepTarget` is that project's target, captured with it.
let _sweepActive = false;
let _sweepPoller = null;
let _sweepSeenActive = false;
let _sweepGraceDeadline = 0;
let _sweepHardDeadline = 0;
let _sweepProjectName = null;
let _sweepTarget = null;

// Pending reconcile-verification state (the quiet window between a settle and the row
// reconcile). `_sweepVerifyTimer` is the chained timeout handle; `_sweepVerifyGen` is a
// generation counter so an in-flight probe whose window was cancelled — by a new sweep,
// a teardown, or a resume — resolves into a no-op instead of writing rows late.
let _sweepVerifyTimer = null;
let _sweepVerifyGen = 0;

// Derive-run tracking state, mirroring the sweep tracker but with no post-finish row
// reconcile (derive rows leave `proposed` via Accept, not a stuck state).
// `_deriveCorrelationId` is the id minted for the in-flight run, retained so a genuine
// completion can look up the run's conclusion; set via setDeriveCorrelationId on
// dispatch, cleared on stop. `_deriveTarget` is the target the run was started in.
let _deriveActive = false;
let _derivePoller = null;
let _deriveSeenActive = false;
let _deriveGraceDeadline = 0;
let _deriveHardDeadline = 0;
let _deriveCorrelationId = null;
let _deriveTarget = null;

// Accessors — the board (and the coverage tab, next entry) observe the trackers
// through these rather than the raw bindings, so a consumer reads the signal without
// being able to mutate it.
export function isSweepActive() { return _sweepActive; }
export function isDeriveActive() { return _deriveActive; }
export function setDeriveCorrelationId(id) { _deriveCorrelationId = (id != null ? id : null); }

// ── triage-sweep tracking ────────────────────────────────────────────
// Drive the pill from the real claude-triage.yml run. A sweep is a batch workflow
// with no lasting agent_queue row state, so the pill can't be computed from rows
// alone — instead poll the Worker's triage-scoped `active_runs` probe and flip the
// pill Working → Idle from what GitHub actually reports. Cross-device: a sweep started
// on another device is picked up by the mount-time seed (seedSweepState).

// Begin (or refresh) tracking a triage sweep. Sets the pill optimistically to Working
// immediately, (re)arms the poller, and kicks a one-shot poll so an already-completed
// run settles at once. `alreadyConfirmed` is true only for the mount-time seed, where
// the seed fetch has already observed the run in flight — otherwise we start
// unconfirmed so the grace window covers the registration lag. This is also the single
// chokepoint that seeds the persistent working watch (both local dispatch via
// fireTriageSweep and the cross-device mount seed via seedSweepState), so the nav
// "● Agent" dot lights the instant a sweep dispatches instead of waiting on the watch's
// slow remote probe to observe the run once it registers.
// `origin` ({ projectName, target }) is passed when the sweep was started earlier and may
// belong to a project that is no longer selected; without it the selected one is taken.
export function startSweepTracking(alreadyConfirmed, origin) {
    const now = Date.now();
    // A fresh sweep supersedes any pending reconcile verification: the rows it would
    // have failed belong to the run we are now tracking again.
    cancelReconcileVerify();
    _sweepActive = true;
    _sweepSeenActive = !!alreadyConfirmed;
    _sweepProjectName = origin ? origin.projectName : resolveSelectedProjectName();
    _sweepTarget = origin ? origin.target : readDispatchTarget();
    _sweepGraceDeadline = now + SWEEP_GRACE_MS;
    _sweepHardDeadline = now + SWEEP_HARD_CAP_MS;
    if (!_sweepPoller) {
        _sweepPoller = setInterval(pollSweepOnce, SWEEP_POLL_MS);
    }
    // Seed the mount-independent working watch so the nav dot lights now, not
    // 30-45s later when the probe finally observes the registered run. The watch
    // now lives in this module, so this is a local call rather than a DI hop.
    seedWorkingWatchSweep(alreadyConfirmed);
    if (_trackerDeps && _trackerDeps.refreshStatusPill) _trackerDeps.refreshStatusPill();
    pollSweepOnce();
}

// Stop tracking and settle the pill to Idle. Idempotent; refreshes the pill only when
// it was actually showing Working, so a no-op stop (e.g. on view exit with no sweep)
// doesn't touch the DOM.
export function stopSweepTracking() {
    if (_sweepPoller) {
        clearInterval(_sweepPoller);
        _sweepPoller = null;
    }
    // Drop any pending reconcile verification too, so a teardown (view exit, test
    // cleanup) can't leave a timer that fails rows minutes after the tracker is gone.
    // finishSweep arms its window AFTER calling this, so the settle path is unaffected.
    cancelReconcileVerify();
    const wasActive = _sweepActive;
    _sweepActive = false;
    _sweepSeenActive = false;
    if (wasActive && _trackerDeps && _trackerDeps.refreshStatusPill) _trackerDeps.refreshStatusPill();
}

// One poll tick: ask the Worker whether claude-triage.yml has an in-flight run.
// `active:true` confirms the sweep (and keeps the pill Working); `active:false` after a
// confirmation means it finished → settle to Idle. Before any confirmation,
// `active:false` is registration lag: stay Working until the grace window elapses. A
// transient failure (`ok:false`) is ignored and retried. A hard cap force-stops
// regardless so a wedged run can't pin the pill forever.
function pollSweepOnce() {
    if (Date.now() >= _sweepHardDeadline) {
        finishSweep();
        return;
    }
    const target = _sweepTarget;
    Promise.resolve(_trackerDeps ? _trackerDeps.fetchActiveRuns(target, 'triage') : null).then(function (res) {
        if (!_sweepPoller && !_sweepActive) return; // torn down mid-flight
        if (target !== _sweepTarget) return; // a sweep in another repo is tracked now
        if (!res || res.ok === false) return; // transient — retry next tick
        if (res.active) {
            _sweepSeenActive = true;
            if (!_sweepActive) { _sweepActive = true; if (_trackerDeps && _trackerDeps.refreshStatusPill) _trackerDeps.refreshStatusPill(); }
            return;
        }
        // active === false
        if (_sweepSeenActive || Date.now() >= _sweepGraceDeadline) {
            // Either the confirmed run has finished, or the grace window for a
            // run that never registered has elapsed — settle to Idle.
            finishSweep();
        }
    });
}

// A tracked sweep has reached a terminal point — the probe confirmed its run finished,
// the grace window for a never-registered run elapsed, or the hard cap force-stopped a
// wedged run. Settle the pill to Idle, then reconcile any row the sweep left stuck at
// 'triaging'. Only reconcile when a sweep was genuinely being tracked (`wasActive`), so
// a stray poll while idle is a pure no-op. This is deliberately NOT folded into
// stopSweepTracking(): that also fires on plain teardown (view exit, or a dispatch that
// never launched a run), where the sweep may still be running and its rows must be left
// untouched.
function finishSweep() {
    const projectName = _sweepProjectName;
    const target = _sweepTarget;
    const wasActive = _sweepActive;
    stopSweepTracking();
    if (!wasActive) return;
    // The confirmed end of the run is also the moment its verdicts are on the table,
    // so reload the swept project's rows here. On the SUCCESS path nothing else did:
    // verifyThenReconcile reloads rows only in its stuck-'triaging' failure branch, so
    // the drafted row's repaint rested entirely on the `agent_queue` realtime push —
    // and a push missed (socket dropped while the app was backgrounded, reconnect
    // without replay) left the task row stuck at Generating… until a manual refresh.
    // refreshAgentQueue already no-ops its notify when the swept project is no longer
    // the loaded one, so a mid-sweep project switch can't repaint the wrong board.
    if (_trackerDeps && _trackerDeps.refreshAgentQueue) _trackerDeps.refreshAgentQueue(projectName);
    verifyThenReconcile(projectName, target);
}

// Cancel a pending reconcile verification. Bumping the generation is what actually
// stops it — a probe already in flight compares the generation it captured and returns
// without writing — while clearing the handle stops the next chained tick.
function cancelReconcileVerify() {
    _sweepVerifyGen++;
    if (_sweepVerifyTimer) {
        clearTimeout(_sweepVerifyTimer);
        _sweepVerifyTimer = null;
    }
}

// The quiet window between a settled sweep and the row reconcile. finishSweep settles
// the pill on the FIRST reading that shows no triage run in flight, which is right for
// the pill but far too eager for the reconcile: claude-triage.yml serialises on the
// `claude-triage` concurrency group, so a dispatch fired while an earlier sweep is
// running sits QUEUED and shows up in the probe only once the earlier run frees the
// slot. Reconciling on the settle flipped that row to `failed` (⌁ STUCK) while its run
// had not even started.
//
// So keep probing for SWEEP_RECONCILE_QUIET_MS after the settle and decide on what the
// window actually observed:
//   • any reading with a run in flight → that is the queued run promoted (or a long run
//     the hard cap cut short). Resume tracking it and never reconcile — resuming keeps
//     the pill honest and hands the reconcile back to the real completion. The captured
//     project and target are passed on so a mid-sweep navigation still follows and
//     reconciles what the sweep was dispatched for, not whatever is on screen now.
//   • at least one CONFIRMED inactive reading and nothing in flight by the deadline →
//     genuinely abandoned; reconcile as before.
//   • no successful reading at all (the Worker probe erroring for the whole window) →
//     write nothing. Absence of evidence is not evidence the run died, and a wrongly
//     failed row is worse than a row that stays Triaging until the next sweep settles.
// Only a live GitHub reading can resume tracking, so a wedged probe can never defeat
// the hard cap by re-arming the poller forever.
function verifyThenReconcile(projectName, target) {
    cancelReconcileVerify();
    const gen = _sweepVerifyGen;
    const deadline = Date.now() + SWEEP_RECONCILE_QUIET_MS;
    let sawInactive = false;

    function probeOnce() {
        Promise.resolve(_trackerDeps ? _trackerDeps.fetchActiveRuns(target, 'triage') : null)
            .then(function (res) {
                if (gen !== _sweepVerifyGen) return; // superseded — teardown, or a new sweep
                if (res && res.ok !== false) {
                    if (res.active) {
                        _sweepVerifyTimer = null;
                        startSweepTracking(true, { projectName: projectName, target: target });
                        return;
                    }
                    sawInactive = true;
                }
                if (Date.now() >= deadline) {
                    _sweepVerifyTimer = null;
                    if (sawInactive) reconcileStuckTriaging(projectName);
                    return;
                }
                _sweepVerifyTimer = setTimeout(probeOnce, SWEEP_POLL_MS);
            });
    }
    probeOnce();
}

// Reconcile rows a finished triage sweep left behind. A flagged todo's agent_queue row
// is set to 'triaging' at flag time (and again on re-triage after an answer), before any
// run exists, and nothing ever revisits that row from the client: dispatchTriage is
// fire-and-forget and the sweep poller only drives the header pill. So if
// claude-triage.yml errors, times out, or exhausts its turns before writing a verdict for
// a given row, that row is left at 'triaging' indefinitely. Once the tracked run is
// confirmed finished, flip each still-'triaging' row for the swept project to a visible
// 'failed' state (surfaced in the Stuck bucket) with an explanatory reason, so the user
// can re-run triage from the row's Retry triage control rather than stall unseen — that
// control is the recovery the reason names, since such a row has no entry and no draft
// and so has nothing a dispatch could ship. The queue is read fresh
// (not the possibly-stale render cache) so a row the sweep DID resolve is never clobbered,
// and the board repaints only when the swept project is still the one on screen.
// An 'escalated' row with no run behind it is stuck the same way, so it is reaped too.
async function reconcileStuckTriaging(projectName) {
    const projectId = projectName ? listLogic.getProjectId(projectName) : null;
    if (!projectId) return;
    const rows = await fetchQueueRows(projectId);
    const stuck = (Array.isArray(rows) ? rows : []).filter(function (r) {
        return r && isGeneratingState(r.state);
    });
    if (!stuck.length) return;
    let changedAny = false;
    for (let i = 0; i < stuck.length; i++) {
        const res = await listLogic.setAgentRunState(stuck[i].id, {
            state: 'failed',
            failure_reason: 'The triage sweep didn’t finish for this task. Use Retry triage to run it again.',
        });
        if (res && res.ok) changedAny = true;
    }
    if (changedAny && resolveSelectedProjectName() === projectName && _trackerDeps) {
        _trackerDeps.refreshAgentQueue(projectName);
    }
}

// Mount-time seed: a one-shot triage active_runs check so a sweep already running
// (possibly started on another device) shows Working here too and is tracked to
// completion. Fire-and-forget; a miss or transient error leaves the pill as the row
// states dictate.
export function seedSweepState() {
    const origin = { projectName: resolveSelectedProjectName(), target: readDispatchTarget() };
    Promise.resolve(_trackerDeps ? _trackerDeps.fetchActiveRuns(origin.target, 'triage') : null).then(function (res) {
        if (res && res.ok !== false && res.active) {
            startSweepTracking(true, origin);
        }
    });
}

// ── derive-run tracking ──────────────────────────────────────────────
// Drive the header pill (and the Draft button's disabled state) from the real
// claude-derive.yml run for its whole duration, rather than a fixed timer. Mirrors the
// triage-sweep tracker but with no row reconcile: a derive run's results land as
// `proposed` rows and leave via Accept, so there's no stuck state to clean up when it
// settles.

// Begin tracking a derive run. Sets the pill optimistically to Working, arms the poller,
// and kicks a one-shot poll so an already-finished run settles at once. Always starts
// unconfirmed so the grace window covers the registration lag before the run appears in
// the probe.
export function startDeriveTracking() {
    const now = Date.now();
    _deriveActive = true;
    _deriveSeenActive = false;
    _deriveTarget = readDispatchTarget();
    _deriveGraceDeadline = now + SWEEP_GRACE_MS;
    _deriveHardDeadline = now + SWEEP_HARD_CAP_MS;
    if (!_derivePoller) {
        _derivePoller = setInterval(pollDeriveOnce, SWEEP_POLL_MS);
    }
    if (_trackerDeps && _trackerDeps.refreshStatusPill) _trackerDeps.refreshStatusPill();
    // Announce on the store's channel so the Coverage tab repaints its Derive action
    // into the disabled "Deriving…" state (read from isDeriveActive() on each paint).
    // Only the DERIVE tracker notifies, not the sweep tracker: derive runs boardless
    // in the app (via the Coverage tab), whereas the sweep tracker only runs while the
    // Agent board is mounted (the app's triage dispatcher is board-owned), so notifying
    // on a sweep transition would only reach the mounted board — whose full-paint
    // onQueueChange listener would clobber the Run button's transient "Queued" label,
    // a behaviour the board still relies on. The board's own refreshStatusPill covers
    // the sweep pill; a derive-button repaint is safe because it reads its durable
    // state from isDeriveActive() rather than a captured transient label.
    notifyQueueChange();
    // Light the nav working dot at dispatch time. The persistent watch polls
    // independently and does NOT observe onQueueChange, so the notify above won't
    // move the dot; set the class directly here, and pollAgentWorkingWatch folds
    // isDeriveActive() into its signal so the dot stays lit for the run's duration.
    setAgentWorkingClass(true);
    pollDeriveOnce();
}

// Stop tracking and settle the pill to Idle, re-enabling the Draft button. Idempotent;
// repaints only when it was actually showing Working so a no-op stop doesn't churn the
// DOM. A full paint() (not just refreshStatusPill) is used so the rebuilt assignment
// card picks up the cleared `_deriveActive` and drops its "Drafting…" disabled state.
// `silent` is passed on board teardown (unsubscribeAgentView), where the board is being
// torn down and a settle paint would be wasted.
export function stopDeriveTracking(silent) {
    if (_derivePoller) {
        clearInterval(_derivePoller);
        _derivePoller = null;
    }
    const wasActive = _deriveActive;
    _deriveActive = false;
    _deriveSeenActive = false;
    _deriveCorrelationId = null;
    if (wasActive && !silent && _trackerDeps && _trackerDeps.paint) _trackerDeps.paint();
    // The board's paint() above is dead in the app; the surface that used to be the
    // rebuilt assignment card is now the Coverage tab, which repaints from
    // isDeriveActive() on an onQueueChange notification. Fire that on a real settle
    // (not a silent board teardown) so the Derive action leaves "Deriving…" without
    // a project switch. Then recompute the nav dot — isDeriveActive() is now false,
    // so it clears unless a ship run or triage sweep still holds it lit.
    if (wasActive && !silent) notifyQueueChange();
    if (wasActive) pollAgentWorkingWatch();
}

// One poll tick: ask the Worker whether claude-derive.yml has an in-flight run.
// `active:true` confirms the run (keeps the pill Working); `active:false` after a
// confirmation means it finished → settle to Idle. Before any confirmation,
// `active:false` is registration lag: stay Working until the grace window elapses. A
// transient failure (`ok:false`) is ignored and retried. A hard cap force-stops
// regardless so a wedged run can't pin the pill forever.
function pollDeriveOnce() {
    if (Date.now() >= _deriveHardDeadline) {
        stopDeriveTracking();
        return;
    }
    const target = _deriveTarget;
    Promise.resolve(_trackerDeps ? _trackerDeps.fetchActiveRuns(target, 'derive') : null).then(function (res) {
        if (!_derivePoller && !_deriveActive) return; // torn down mid-flight
        if (target !== _deriveTarget) return; // a run in another repo is tracked now
        if (!res || res.ok === false) return; // transient — retry next tick
        if (res.active) {
            _deriveSeenActive = true;
            if (!_deriveActive) { _deriveActive = true; if (_trackerDeps && _trackerDeps.refreshStatusPill) _trackerDeps.refreshStatusPill(); notifyQueueChange(); setAgentWorkingClass(true); }
            return;
        }
        // active === false
        if (_deriveSeenActive) {
            // A confirmed run has finished — capture its correlation id before settling
            // to Idle, then fetch the run's conclusion so a silent failure surfaces, and
            // refresh the queue so proposals land even if the realtime push lagged.
            const correlationId = _deriveCorrelationId;
            stopDeriveTracking();
            finishDeriveRun(correlationId, target);
        } else if (Date.now() >= _deriveGraceDeadline) {
            // The grace window for a run that never registered has elapsed — there's
            // no genuine run outcome to report, so settle silently.
            stopDeriveTracking();
        }
    });
}

// Called once a confirmed derive run reports finished. Fetches the run's conclusion by
// its correlation id (reusing the ship flow's pollRunStatus / FAILURE_CONCLUSIONS
// machinery) and raises a failure toast when it failed; then refreshes the queue so
// newly written proposals appear even if the realtime push was missed. Never throws — a
// transient status miss just skips the toast, and the queue refresh still runs.
function finishDeriveRun(correlationId, target) {
    const refresh = function () {
        if (_trackerDeps) _trackerDeps.refreshAgentQueue(resolveSelectedProjectName());
    };
    if (!correlationId) { refresh(); return; }
    Promise.resolve(_trackerDeps ? _trackerDeps.pollRunStatus({ correlationId: correlationId, target: target || null }) : null)
        .then(
            function (res) {
                if (res && res.ok !== false && res.status === 'completed'
                    && RECONCILE_FAILURE_CONCLUSIONS.indexOf(res.conclusion) !== -1) {
                    if (_trackerDeps) _trackerDeps.showInjectToast('Derive run failed — check the run.', 'error');
                }
            },
            function () {}
        )
        .then(refresh);
}

// ── generic active-runs poll tracker ─────────────────────────────────
// The triage-sweep and derive-run trackers above share one shape: a single
// interval, a grace window that holds the flag optimistically on through the run's
// registration lag, and a hard cap that force-settles a wedged run. They predate
// this factory and keep their bespoke settle side-effects — a sweep reconciles
// stuck 'triaging' rows and seeds the working watch, a derive fetches its run
// conclusion and toggles the nav dot — so retrofitting them is out of scope here.
// This factory captures the shared poll loop so a NEW tracker (the refactor scan)
// is a configured instance rather than a third hand-rolled copy. `workflow` scopes
// the active_runs probe; `onStart(context)` runs as tracking begins and
// `onSettle(context)` runs once when a tracked run reaches a terminal point
// (confirmed finished, grace elapsed, or hard cap), each with the context captured
// at start. Both hooks default to no-ops. `targetFor(context)` names the target every
// check of the run asks about, read once as tracking begins; it defaults to the selected
// project's. Probes flow through the same injected `_trackerDeps` the sweep/derive
// trackers use (fetchActiveRuns / resolveDispatchTarget).
function makeRunTracker(opts) {
    const workflow = opts.workflow;
    const onStart = (typeof opts.onStart === 'function') ? opts.onStart : function () {};
    const onSettle = (typeof opts.onSettle === 'function') ? opts.onSettle : function () {};
    const targetFor = (typeof opts.targetFor === 'function') ? opts.targetFor : readDispatchTarget;
    let active = false;
    let poller = null;
    let seenActive = false;
    let graceDeadline = 0;
    let hardDeadline = 0;
    let context = null;
    let trackedTarget = null;

    function settle() {
        if (poller) { clearInterval(poller); poller = null; }
        const wasActive = active;
        const ctx = context;
        active = false;
        seenActive = false;
        if (wasActive) onSettle(ctx);
    }

    function pollOnce() {
        if (Date.now() >= hardDeadline) { settle(); return; }
        const target = trackedTarget;
        Promise.resolve(_trackerDeps ? _trackerDeps.fetchActiveRuns(target, workflow) : null).then(function (res) {
            if (!poller && !active) return;          // torn down mid-flight
            if (target !== trackedTarget) return;    // a run in another repo is tracked now
            if (!res || res.ok === false) return;    // transient — retry next tick
            if (res.active) {
                seenActive = true;
                active = true;
                return;
            }
            // active === false: a confirmed run has finished, or the grace window
            // for a run that never registered has elapsed — either way, settle.
            if (seenActive || Date.now() >= graceDeadline) settle();
        });
    }

    return {
        start: function (ctx) {
            const now = Date.now();
            active = true;
            seenActive = false;
            context = (ctx === undefined ? null : ctx);
            trackedTarget = targetFor(context);
            graceDeadline = now + SWEEP_GRACE_MS;
            hardDeadline = now + SWEEP_HARD_CAP_MS;
            if (!poller) poller = setInterval(pollOnce, SWEEP_POLL_MS);
            onStart(context);
            pollOnce();
        },
        stop: function () {
            if (poller) { clearInterval(poller); poller = null; }
            active = false;
            seenActive = false;
        },
        isActive: function () { return active; },
        context: function () { return context; },
    };
}

// ── refactor-scan tracking ───────────────────────────────────────────
// Drive the NEXT REFACTOR card's pending state from the real claude-scan.yml run.
// A scan writes NO agent_queue row — its only lasting record is the refactor_scans
// row the Worker writes at the END of the run — so the card cannot infer "scanning"
// from queue state; it observes this tracker instead. On dispatch the card starts
// tracking; the poll flips off when the scan-scoped active_runs probe reports the
// run gone (or the grace window elapses for a run that never registered), and the
// card re-reads its stored scan on the settle notification. The pending state lives
// HERE, not on the card element, so a lens switch, a project switch, or a tab reopen
// renders pending from isScanActive() unchanged. The captured context is the scanned
// repo, so a card can tell a scan for its own repo apart from one dispatched for a
// different project's.
const _scanListeners = new Set();

// Subscribe to scan-tracker transitions (dispatch → pending, settle → re-read).
// Returns an unsubscribe thunk. The card subscribes on mount and self-unsubscribes
// once it leaves the DOM, so stale cards from earlier mounts don't accumulate.
export function onScanChange(listener) {
    if (typeof listener === 'function') _scanListeners.add(listener);
    return function () { _scanListeners.delete(listener); };
}
function notifyScanChange() {
    _scanListeners.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
}

// The scanned repo's target. A scan is tracked only once its dispatch has answered, and
// by then a project in another repo may be selected, so the repo decides.
function scanTargetFor(repo) {
    const selected = readDispatchTarget();
    return (!repo || (selected && selected.repo === repo)) ? selected : { repo: repo };
}

const _scanTracker = makeRunTracker({
    workflow: 'scan',
    targetFor: scanTargetFor,
    onStart: function () { notifyScanChange(); },
    onSettle: function () { notifyScanChange(); },
});

// Begin tracking a refactor scan for `repo`. Notifies on start so a mounted card
// flips to its pending state at once, then polls the scan-scoped active_runs probe.
export function startScanTracking(repo) { _scanTracker.start(repo || null); }
// Stop tracking WITHOUT a settle notification — used to cancel the optimistic poller
// when a dispatch fails, where the card renders its own error and repaint. A genuine
// run settle goes through the tracker's own onSettle (which does notify).
export function stopScanTracking() { _scanTracker.stop(); }
export function isScanActive() { return _scanTracker.isActive(); }
export function getScanningRepo() { return _scanTracker.context(); }

// ── PERSISTENT AGENT-WORKING WATCH ──
// A lightweight, mount-INDEPENDENT watch on whether the agent is actively
// working — a triage sweep in flight, or a ship run dispatched/running for the
// selected project. Relocated here out of agentView.js so it survives the
// board's deletion, beside the dispatch reconciler and the run trackers it
// mirrors. The board subscription (subscribeAgentView) is torn down by
// unsubscribeAgentView() on tab-exit (a backgrounded board holds no open
// socket), which also clears the board's row cache and forces `_sweepActive`
// false via stopSweepTracking — so the header pill's working signal goes dark the
// instant you leave the Agent tab, exactly the context the nav "working" dot
// exists to serve. This watch is therefore started once at app init and NEVER
// torn down. It carries ONLY the working signal: its own minimal agent_queue
// realtime subscription (separate from the shared board channel, to catch
// dispatched/running transitions) plus a slow triage active-runs probe. It
// deliberately does NOT keep the board subscription or the dispatch pollers alive
// off-tab, and never rebuilds the board — it only toggles a `body.agentWorking`
// class the nav CSS keys the dot off, mirroring the `agentUnavailable` body-flag
// pattern. The Worker probes it needs (fetchActiveRuns / resolveDispatchTarget)
// are reached through the run-tracker DI bundle (_trackerDeps) the same acyclic
// way the sweep/derive trackers reach them — the store must not import inject.js
// or a view — so the sweep half degrades to a no-op before agentView.js has
// registered the trackers (the ship half needs only the store-local queue cache).
let _workingWatchStarted = false;
let _workingWatchChannel = null;
let _workingWatchPoller = null;
let _workingWatchState = false;
// The watch's own view of a locally-seeded triage sweep, independent of the
// mounted board's `_sweepActive`/`_sweepSeenActive` (which are cleared on tab
// exit). Seeded by startSweepTracking the instant a sweep dispatches so the nav
// dot lights synchronously, then settled by the watch's poll: held true through
// the registration window, and cleared once the probe has confirmed the run in
// flight and then seen it gone (seen-active-then-gone), or once the grace / hard
// cap elapses — mirroring pollSweepOnce's grace semantics so the optimistic seed
// doesn't flicker off on the first pre-registration tick.
let _workingWatchSweepSeeded = false;
let _workingWatchSweepSeenActive = false;
let _workingWatchSweepGraceDeadline = 0;
let _workingWatchSweepHardDeadline = 0;

// Stranded-row reaping state (see noteStrandedTriaging). `_watchStrandedSince` is
// the timestamp the current run of stranded readings began, `_watchStrandedProject`
// the project those readings belong to (a switch restarts the window), and
// `_watchReconciling` guards against a second reap starting while one is in flight —
// ticks fire on both the interval and every agent_queue realtime push.
let _watchStrandedSince = null;
let _watchStrandedProject = null;
let _watchReconciling = false;

// Background probe cadence for the persistent working watch. Slower than the
// mounted sweep poller (SWEEP_POLL_MS) — this only drives a cosmetic nav dot, so
// a gentle tick keeps Worker load low while still catching a triage sweep or a
// project switch that no realtime push covers.
const WORKING_WATCH_POLL_MS = 15000;

// Toggle body.agentWorking to reflect the computed working signal, but only when
// it actually changes so the class isn't churned every tick. No-op before
// document.body exists.
function setAgentWorkingClass(working) {
    working = !!working;
    if (working === _workingWatchState) return;
    _workingWatchState = working;
    if (document.body) document.body.classList.toggle('agentWorking', working);
}

// Seed the watch with a just-dispatched triage sweep: arm the grace / hard-cap
// deadlines and light the nav dot immediately, so it lights from dispatch time
// rather than from the first probe that observes the registered run. Called from
// startSweepTracking (the shared chokepoint for local dispatch and the
// cross-device mount seed). `alreadyConfirmed` marks the mount seed, whose fetch
// already saw the run in flight, so the seen-active-then-gone settle applies at
// once instead of waiting out the grace window.
function seedWorkingWatchSweep(alreadyConfirmed) {
    const now = Date.now();
    _workingWatchSweepSeeded = true;
    _workingWatchSweepSeenActive = !!alreadyConfirmed;
    _workingWatchSweepGraceDeadline = now + SWEEP_GRACE_MS;
    _workingWatchSweepHardDeadline = now + SWEEP_HARD_CAP_MS;
    setAgentWorkingClass(true);
}

// Drop the watch's seeded-sweep state. Called when a dispatch fails (no run will
// register) so the seed can't hold the dot lit through the grace window, and
// from the watch's own settle logic once a sweep is confirmed finished.
export function clearWorkingWatchSweepSeed() {
    _workingWatchSweepSeeded = false;
    _workingWatchSweepSeenActive = false;
    _workingWatchSweepGraceDeadline = 0;
    _workingWatchSweepHardDeadline = 0;
}

// Resolve the sweep component of the working signal from the latest probe result
// plus any local seed. A live probe (`active:true`) always means Working and
// promotes a seed to seen-active. With the probe quiet, a seed still holds the
// dot lit through the registration window and settles it only once the run has
// been seen active and then gone, or the grace / hard cap elapses — the same
// arc pollSweepOnce uses for the mounted pill. Without a seed the probe alone
// decides (e.g. a sweep started on another device that this client never seeded).
function resolveWatchSweepWorking(probeActive) {
    if (probeActive) {
        if (_workingWatchSweepSeeded) _workingWatchSweepSeenActive = true;
        return true;
    }
    if (!_workingWatchSweepSeeded) return false;
    const now = Date.now();
    if (now >= _workingWatchSweepHardDeadline) { clearWorkingWatchSweepSeed(); return false; }
    // Confirmed in flight and now gone → finished.
    if (_workingWatchSweepSeenActive) { clearWorkingWatchSweepSeed(); return false; }
    // Never registered within the grace window → give up.
    if (now >= _workingWatchSweepGraceDeadline) { clearWorkingWatchSweepSeed(); return false; }
    // Still inside the registration window → hold the dot lit.
    return true;
}

// Reap rows left stranded at 'triaging' with no sweep behind them.
//
// The post-settle reconcile (verifyThenReconcile → reconcileStuckTriaging) only ever
// runs in the session that dispatched the sweep, so a row flagged by a dispatch that
// never registered, flagged from another device whose sweep has since settled, or
// stranded before the workflow-side reaper existed, sits at Generating… forever with
// no run behind it. The watch already computes both halves of that condition every
// tick for the nav dot — the project owns a 'triaging' row, and the repo-wide triage
// probe says nothing is in flight — so it can repair the row too.
//
// A single reading is never enough: claude-triage.yml serialises on its concurrency
// group, so a just-dispatched run sits QUEUED and invisible to the probe for a while.
// The reap therefore requires CONFIRMED inactivity sustained across the whole
// SWEEP_RECONCILE_QUIET_MS window — the same window verifyThenReconcile waits out.
// Any active reading, any probe error, a live local seed, an active sweep tracker, or
// a project switch resets it, so a row flagged seconds ago inside the registration lag
// is never reaped.
function noteStrandedTriaging(projectName, reading) {
    const stranded = !!(
        reading.projectTriaging && !reading.repoActive && reading.probeOk &&
        !_sweepActive && !_workingWatchSweepSeeded
    );
    // Any non-stranded reading, or a switch to a different project, restarts the
    // window from this tick (or drops it entirely when nothing is stranded).
    if (!stranded || projectName !== _watchStrandedProject) {
        _watchStrandedSince = stranded ? Date.now() : null;
        _watchStrandedProject = stranded ? projectName : null;
        return;
    }
    if (Date.now() - _watchStrandedSince < SWEEP_RECONCILE_QUIET_MS) return;
    // Window elapsed — clear it first so a reconcile that finds nothing (or fails)
    // starts a fresh window rather than re-firing on every subsequent tick.
    _watchStrandedSince = null;
    _watchStrandedProject = null;
    if (_watchReconciling) return;
    _watchReconciling = true;
    // reconcileStuckTriaging reads the queue fresh and refreshes it through
    // _trackerDeps.refreshAgentQueue, whose agent_queue push re-syncs every
    // .generateBtn via syncGenerateControl — no extra repaint wiring needed here.
    Promise.resolve(reconcileStuckTriaging(projectName))
        .catch(function () { /* transient — the next quiet window retries */ })
        .then(function () { _watchReconciling = false; });
}

// Order-independent `id:state` fingerprint of a row set. The watch compares two
// separate fetches, and `select` promises no ordering, so the ids are sorted before
// joining — otherwise a reshuffled but unchanged result would read as a diff and
// repaint every tick.
function queueRowsSignature(rows) {
    return (Array.isArray(rows) ? rows : [])
        .map(function (r) { return String(r && r.id) + ':' + String(r && r.state); })
        .sort()
        .join('|');
}

// Bring the render cache in line with the watch's check. A realtime push missed while
// the app was backgrounded leaves the cache, and every badge painted from it, stale
// indefinitely, so when the check disagrees with it the project's full rows are loaded
// and a missed push self-heals within one tick.
//
// Notified only on an actual `id:state` change, and only after `_rows` has been
// replaced, so the board's full-paint listener (which clobbers the Run button's
// transient label) fires at most once per change rather than on every tick. A check of
// a project that is no longer the loaded one is dropped: the tick is async, so a
// project switch mid-flight would otherwise load the project just left.
//
// A load already out is waited for first. A push starts one beside this check, and it
// usually brings the same change.
function adoptWatchQueueRows(projectName, states) {
    if (!projectName || projectName !== _loadedProjectName) return Promise.resolve();
    if (queueRowsSignature(states) === queueRowsSignature(_rows)) return Promise.resolve();
    if (_projectRead) {
        return _projectRead.then(function () { return adoptWatchQueueRows(projectName, states); });
    }
    const rowsBefore = _rows;
    return loadQueueRows(projectName).then(function (rows) {
        if (projectName === _loadedProjectName && rows !== rowsBefore) notifyQueueChange();
    });
}

// One watch tick: compute `working` = a triage sweep in flight for the selected
// project OR any dispatched/running row for the selected project OR a derive run in
// flight (isDeriveActive, folded in below) — the same predicate the header pill uses
// (refreshStatusPill), but resolved independently so it holds off-tab where the
// board's row cache / `_sweepActive` are cleared.
// Both halves are scoped to the selected project and read from one fetch of its rows'
// ids and states: the ship half looks for a dispatched/running row, and the sweep half
// asks the repo-wide triage active-runs probe only when the project owns an in-flight
// 'triaging' row (see below). The sweep component then folds the raw probe with any
// local seed via resolveWatchSweepWorking, so a just-dispatched sweep stays lit through
// the registration window instead of blinking dark until the probe first observes the
// registered run. A check whose fetch failed knows nothing, so it leaves the dot and
// the cache as they are. A hidden page is not checked at all. With no selected project
// or no routed target (or before the run trackers register their Worker probes) the
// fetch or the probe is skipped, so a pre-auth or repo-less state is a cheap no-op (a
// local seed is still honored — the probe simply resolves false).
export function pollAgentWorkingWatch() {
    if (!isPageVisible()) return Promise.resolve();
    const projectName = resolveSelectedProjectName();
    const projectId = projectName ? listLogic.getProjectId(projectName) : null;
    const target = _trackerDeps ? _trackerDeps.resolveDispatchTarget() : null;

    return (projectId ? fetchQueueStates(projectId) : Promise.resolve([])).then(function (states) {
        if (!states) {
            // Not a confirmed reading, so the stranded-row window starts over.
            noteStrandedTriaging(projectName, NO_SWEEP);
            return;
        }
        return readTriageSweep(target, states).then(function (reading) {
            const sweepWorking = resolveWatchSweepWorking(reading.repoActive && reading.projectTriaging);
            // Repair a row the sweep left behind, using the same readings. Runs after the
            // sweep resolution above so the local-seed check sees the settled seed state.
            noteStrandedTriaging(projectName, reading);
            const shipWorking = states.some(function (r) {
                return r && (r.state === 'dispatched' || r.state === 'running');
            });
            // Fold in a live derive run. A derive isn't a triage sweep and leaves no
            // dispatched/running row (its output lands as `proposed`), so neither half
            // above catches it — without this the nav dot would never light for a derive.
            // isDeriveActive() is a synchronous module flag, so this needs no extra probe.
            setAgentWorkingClass(shipWorking || sweepWorking || isDeriveActive());
            // Self-heal the render cache, so a row the realtime push never delivered
            // still repaints within WORKING_WATCH_POLL_MS.
            return adoptWatchQueueRows(projectName, states);
        });
    });
}

// The sweep half of a tick. The repo-wide triage active-runs probe only reports whether
// the TARGET REPO has a claude-triage.yml run in flight, with no project attribution —
// on its own it lights the dot for every project sharing that repo (or the null default
// target). It is therefore asked only when the project owns an in-flight 'triaging'
// agent_queue row (the state flagTaskForAgent writes and reconcileStuckTriaging later
// clears), so the dot lights only while THIS project has a sweep actually processing
// its flagged tasks.
// The raw pieces are kept rather than collapsed to one boolean: the dot reads
// `repoActive && projectTriaging`, while the stranded-row reap needs the opposite
// pairing (a triaging row with NO run in flight) plus whether the probe reading is
// trustworthy at all — an errored probe must never reap a row.
const NO_SWEEP = { repoActive: false, projectTriaging: false, probeOk: false };
function readTriageSweep(target, states) {
    const projectTriaging = states.some(function (r) { return r && isGeneratingState(r.state); });
    if (!target || !projectTriaging) {
        return Promise.resolve(NO_SWEEP);
    }
    return Promise.resolve().then(function () {
        return _trackerDeps.fetchActiveRuns(target, 'triage');
    }).catch(function () { return null; }).then(function (res) {
        const probeOk = !!(res && res.ok !== false);
        return { repoActive: probeOk && !!res.active, projectTriaging: projectTriaging, probeOk: probeOk };
    });
}

// Start the persistent working watch. Idempotent — guarded against double-init
// (app-init code can evaluate more than once), so a second call is a no-op
// rather than a second channel plus a second poller. Opens its own agent_queue
// realtime channel (each push re-evaluates the working signal) and a slow
// background poller, then kicks one immediate tick. Ticks are skipped while the page
// is hidden, so coming back to it kicks one too.
export function startAgentWorkingWatch() {
    if (_workingWatchStarted) return;
    _workingWatchStarted = true;
    if (!_workingWatchChannel && supabase && typeof supabase.channel === 'function') {
        try {
            _workingWatchChannel = supabase
                .channel('agent-working-watch:agent_queue')
                .on('postgres_changes',
                    { event: '*', schema: 'public', table: 'agent_queue' },
                    function () { pollAgentWorkingWatch(); })
                .subscribe();
        } catch (e) {
            _workingWatchChannel = null;
        }
    }
    if (!_workingWatchPoller) {
        _workingWatchPoller = setInterval(pollAgentWorkingWatch, WORKING_WATCH_POLL_MS);
    }
    document.addEventListener('visibilitychange', pollAgentWorkingWatch);
    pollAgentWorkingWatch();
}

// ── AGENT AVAILABILITY GATE ───────────────────────────────────────────
// Relocated here out of agentView.js so it survives the board's deletion. A
// project with no routed inject target can't draft, dispatch, or ship agent
// work — there's nowhere to append the TODO.md entry. A single `agentUnavailable`
// body flag (toggled here) drives the hollow "no-repo" marker's CSS on the
// STRUCTURE entry points and the board's paint() unavailable branch while the
// board still exists. main.js routes every project switch through
// syncAgentAvailabilityForProject and reads its hasRepo return to bail off a
// now-dead board; the badge-route handler consults the same gate. It is the SAME
// test the sidebar thunderbolt uses: inject configured globally AND this project
// carrying a routed inject target.
//
// The gate reaches inject.js's configured-check through the store's established DI
// channel rather than a static import — the store must not import a view or
// inject.js, the same acyclic rule the reconciler and run trackers already follow:
//   • isInjectConfigured() — registered from inject.js via setAgentAvailabilityDeps
//     at that module's load (its natural home; survives the board's deletion).
// The nav-dot recompute (pollAgentWorkingWatch) is now a local call: the
// persistent working watch relocated into this module beside the run trackers.
export const AGENT_UNAVAILABLE_MSG =
    'Agent unavailable here — no repo configured for this project';

// inject.js registers { isInjectConfigured } here at module load — same setter
// idiom and TDZ-avoidance reason as setDispatchReconcilerDeps: the store must not
// statically import inject.js, so it reaches the check through a registered bundle.
let _availabilityDeps = null;
export function setAgentAvailabilityDeps(deps) {
    _availabilityDeps = (deps && typeof deps === 'object') ? deps : null;
}

function applyAgentAvailability(hasRepo) {
    // Just toggle the body flag — the CSS keys the hollow "no-repo" marker off it
    // and the board's paint() renders the unavailable message in-view when opened
    // on a repo-less project.
    document.body.classList.toggle('agentUnavailable', !hasRepo);
}

// Recompute agent availability for the given project and apply it. Called from
// main.js's project-switch hooks (alongside syncClaudeSheetForProject) so both
// gates derive from one source of truth and clear together, and from the
// badge-route handler to refuse a route into a repo-less board. Returns hasRepo so
// the caller can bail off a now-dead board.
export function syncAgentAvailabilityForProject(projectName) {
    const injectConfigured = !!(_availabilityDeps
        && typeof _availabilityDeps.isInjectConfigured === 'function'
        && _availabilityDeps.isInjectConfigured());
    const hasRepo = injectConfigured
        && !!listLogic.getProjectTargetId(projectName);
    applyAgentAvailability(hasRepo);
    // Recompute the nav "agent working" dot for the newly selected project right
    // now. The working signal is scoped to the selected project, but the watch
    // otherwise only ticks on its 15s interval or an agent_queue realtime push —
    // never on a project switch. Without this the dot hangs on the previous
    // project's state for up to WORKING_WATCH_POLL_MS after switching. This is the
    // documented project-switch hook, so recompute here (local call — the watch
    // lives in this module).
    pollAgentWorkingWatch();
    return hasRepo;
}

// True while the agent gate is off for the active project. The board's paint()
// consults this to render the in-view unavailable message instead of the queue.
export function isAgentUnavailable() {
    return document.body.classList.contains('agentUnavailable');
}

// Resolve the reason text a Stuck (`failed` / `no_change`) row surfaces: its own
// recorded `failure_reason` when present, else a state-specific fallback. The
// single copy resolver shared by the Agent board (buildStuckSecondary), the mobile
// desc-editor modal, and the desktop row layer (via the registered resolver seam),
// so none defines a second copy of the fallback strings. Pure over `agent_queue`
// row fields — it lives here with the rest of the row data model.
export function stuckReasonText(row) {
    const reason = (row && row.failure_reason ? String(row.failure_reason) : '').trim();
    if (reason) return reason;
    return (row && row.state === 'no_change')
        ? 'The run finished without merging any changes.'
        : 'The run failed. Retry from the queue.';
}
