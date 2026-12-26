// The TODO.md viewer: renders a project's linked TODO.md as a checklist and runs, reverts or redeploys its entries.
// It also places the viewer card for the current layout and tracks the
// project's active run or Pages redeploy while one is in flight.

import { listLogic } from './listLogic.js';
import { isTodoMdShowCompleted, setTodoMdShowCompleted } from './prefs.js';
import { showConfirmModal } from './modals.js';
import { isMobileViewport } from './viewport.js';
import { derivePhase, PHASE } from './phase.js';
import {
    onQueueChange,
    getQueueRowForTodo,
    getQueueRowForEntry,
    kickDispatchReconciler,
    noteRunDispatched,
} from './agentQueueStore.js';
import { trackDispatchedRun } from './claudeSheet.js';
import {
    unshipEntry,
    revertConfirmMessage,
    revertToastMessage,
} from './dispatchDraft.js';
import {
    readActiveRun,
    writeActiveRun,
    clearActiveRun,
    readActiveRedeploy,
    writeActiveRedeploy,
    clearActiveRedeploy,
    activeProjectNameForViewer,
    ACTIVE_RUN_CHANGE_EVENT,
} from './runState.js';
import { describeEntryRunBlock, describeProjectRunLock } from './runLock.js';
import {
    findTargetById,
    readTodoMdFromWorker,
    rewriteTodoMd,
    dispatchRun,
    pollRunStatus,
    isRunWaiting,
    fetchActiveRuns,
    fetchPagesStatus,
    requestPagesRebuild,
    revertEntry,
    showInjectToast,
    forgetEntryMarkerLocally,
    refreshShippedMarkers,
    emitTodoRunStatusChange,
    TODO_RUN_STATUS_EVENT,
} from './inject.js';
import { hasAccount } from './accessMode.js';
import { triggerAcceptAll } from './taskFilter.js';

// Predicate shared by the viewer's completed-collapse, count, and amber-
// treatment paths: a checked entry is "shipped but unreviewed" when its
// `<!-- id -->` marker resolves to a todo in the active project that carries no
// acknowledgement stamp. Delegates to listLogic (never re-parses markers) and
// returns false for an unresolved marker, so a checked entry with no resolvable
// marker collapses exactly as it does today.
function isViewerEntryUnreviewed(entryId) {
    if (!entryId) return false;
    try {
        const info = listLogic.getEntryReviewInfo(entryId);
        return !!(info && info.found && !info.reviewed);
    } catch (e) { return false; }
}

// The Runs-tab title for an entry run, read off the entry row the "Run this
// entry" button sits in. The rendered label already has the `<!-- id -->`
// marker and the checkbox stripped, so it reads exactly as the entry does in
// the viewer. Falls back to a generic label when the row can't be reached (the
// button is detached, or the caller passed none).
function runEntryTitle(btn) {
    const row = btn && btn.closest ? btn.closest('.todoMdViewerCheckRow') : null;
    const label = row ? row.querySelector('.todoMdViewerCheckText') : null;
    const text = label ? label.textContent.trim() : '';
    return text || 'Entry run';
}

// The Runs-tab title for a backlog run. The dispatch names no entry, but it
// does name a task row — and with several projects able to run at once, that
// name is what tells two in-flight rows apart. Falls back to the generic label
// only when the project has no usable name.
export function backlogRunTitle(projectName) {
    const name = typeof projectName === 'string' ? projectName.trim() : '';
    return name || 'Backlog run';
}

// Entries reverted (merged) this session — once a completed row's change has
// been rolled back, its Revert control disappears so it can never be triggered
// again. This is the double-revert guard: a second merged revert of the same PR
// would re-apply the original change. Session-scoped — it resets on a full
// reload, which is acceptable given the confirm step and the pending-PR link
// below. `pendingRevertPrUrls` tracks entries whose revert PR opened but didn't
// auto-merge: the control then opens that existing PR rather than POSTing a
// duplicate revert. Both live at module scope so they survive re-renders.
const revertedThisSession = new Set();
const pendingRevertPrUrls = new Map();

// The viewer card's mobile tap-to-open-sheet behavior lives in main.js
// (the completed + viewer mobile-sheet machinery stays there). main.js
// registers a handler here via setViewerCardTapHandler so the card-tap
// wiring below can reach it without a circular import back into main.js.
let viewerCardTapHandler = null;
export function setViewerCardTapHandler(fn) {
    viewerCardTapHandler = typeof fn === 'function' ? fn : null;
}

// Open the mounted viewer card scrolled to a specific entry's block, with a
// brief highlight so the eye lands on the right entry in a long file. Invoked
// by the tasks-surface `⌁ REVIEW` badge (through a handler main.js registers on
// todoStatus, which also opens the mobile bottom sheet on touch). Locates the
// live card — inline in #mainList on desktop, or hosted in the mobile sheet —
// and defers to its per-card `__anchorToEntry` closure, which owns the
// expand-before-scroll ordering because applyCollapsedState / applyExpandedHeight
// are per-card closures. No-ops when no card is mounted (the project isn't
// routed to an inject target). If the entry's marker isn't in the current body
// the card still opens/expands, just unanchored.
export function openViewerAnchoredToEntry(entryId) {
    if (typeof document === 'undefined') return;
    const card = document.getElementById('todoMdViewerCard');
    if (!card || typeof card.__anchorToEntry !== 'function') return;
    card.__anchorToEntry(entryId);
}

// Record a dispatched entry run on its todo's `agent_queue` row, as dispatchDraft
// does for a task-row run: the Worker stores a run's screenshots on the row whose
// correlation id matches, and that row is what every other device reads. The
// todo's existing row is patched, otherwise one is inserted. Called only after the
// run is dispatched, and never dispatches anything itself. Best effort — the run
// is already tracked on this device, so a failed write only costs its screenshots,
// and a toast says so.
async function recordEntryRunOnQueue(entryId, correlationId, dispatched) {
    try {
        const info = listLogic.getEntryReviewInfo(entryId);
        if (!info || !info.todoId) return;
        const row = getQueueRowForTodo(info.todoId) || getQueueRowForEntry(entryId);
        let res;
        if (row) {
            const patch = {
                state: 'dispatched',
                entry_id: entryId,
                correlation_id: correlationId,
            };
            if (dispatched.runId != null) patch.run_id = dispatched.runId;
            if (dispatched.model) patch.model = dispatched.model;
            res = await listLogic.setAgentRunState(row.id, patch);
        } else {
            res = await listLogic.insertDispatchedRun(info.todoId, {
                entryId: entryId,
                correlationId: correlationId,
                runId: dispatched.runId,
                model: dispatched.model,
            });
        }
        if (!res || !res.ok) {
            console.warn('dispatchEntryRun: queue row not written: ' + ((res && res.error) || 'unknown error'));
            toastRowWriteFailure(res && res.error);
            return;
        }
    } catch (e) {
        console.warn('dispatchEntryRun: could not record the run on the queue', e);
        toastRowWriteFailure(e && e.message);
        return;
    }
    // Arm the reconciler for this run so the row settles without a reload. The row
    // is saved by now, so a failed kick is not worth a toast.
    try {
        await kickDispatchReconciler();
    } catch (e) {
        console.warn('dispatchEntryRun: could not kick the reconciler', e);
    }
}

function toastRowWriteFailure(error) {
    const reason = error ? String(error).slice(0, 80) : 'unknown error';
    showInjectToast('Run started, but its screenshots won\'t show here: ' + reason, 'error');
}

// A refusal because the repo already has a run is a notice, not a failure.
function toastRunNotStarted(res) {
    const reason = (res && res.reason) || 'unknown error';
    if (res && res.locked) showInjectToast(reason);
    else showInjectToast('Run failed — ' + reason, 'error');
}

const ENTRY_REPEAT_MS = 30 * 1000;
const ENTRY_REPEAT_REASON = 'This entry is already running or waiting';
// Entry id → ms this page sent its run, for the seconds before the run's queue row
// lands. Infinity while the dispatch is still unanswered.
const entrySentAt = new Map();

function isEntryRunInFlight(entryId) {
    const row = getQueueRowForEntry(entryId);
    if (row && (row.state === 'dispatched' || row.state === 'running')) return true;
    return entrySentAt.has(entryId) && entrySentAt.get(entryId) > Date.now() - ENTRY_REPEAT_MS;
}

// Forget every entry sent, as a page reload does.
export function resetEntryDispatchesForTests() {
    entrySentAt.clear();
}

// ── SHARED SINGLE-ENTRY RUN DISPATCH ──
// The dispatch body behind every "run exactly this TODO.md entry" surface: the
// viewer's per-entry "Run this entry" control and the post-inject prompt below.
// It owns the guards (never overlap a manual redeploy; never the same entry twice),
// the entry-mode dispatch itself, the persisted active-run record, the Runs-tab
// mirror, and the run's queue row — so a second caller can't drift from the first by
// re-implementing a guard slightly differently. A run already in flight is no reason
// to refuse: GitHub keeps this one waiting its turn.
//
// Always entry mode: a backlog dispatch lets the routine pick whichever task it
// likes, which is exactly what a caller naming one entry does not want.
//
// The header pill stays with the caller: writeActiveRun emits
// ACTIVE_RUN_CHANGE_EVENT, which a mounted card turns into a pill on its own,
// and the viewer's own button additionally starts it directly so the pill is up
// before the event settles. Returns { ok: true, correlationId } on a dispatched
// run, with `waiting: true` when another run already has the project's record, or
// { ok: false } when a guard refused or the dispatch failed — both of which have
// already raised their own toast.
export async function dispatchEntryRun(options) {
    const opts = options || {};
    const entryId = opts.entryId;
    if (!entryId) return { ok: false };
    const projectName = opts.projectName || '';
    const target = opts.target || null;

    const refusal = describeEntryRunBlock(projectName)
        || (isEntryRunInFlight(entryId) ? ENTRY_REPEAT_REASON : '');
    if (refusal) {
        showInjectToast(refusal);
        return { ok: false };
    }

    entrySentAt.set(entryId, Infinity);
    const correlationId =
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
            ? crypto.randomUUID()
            : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
    const res = await dispatchRun({
        mode: 'entry',
        entryId: entryId,
        correlationId: correlationId,
        target: target,
        mayWait: true,
    });
    if (!res || !res.ok) {
        entrySentAt.delete(entryId);
        toastRunNotStarted(res);
        return { ok: false };
    }

    const dispatchedAt = Date.now();
    entrySentAt.set(entryId, dispatchedAt);
    noteRunDispatched(correlationId, dispatchedAt);
    // The record names one run. While another holds it, this one is waiting, and its
    // queue row and Runs-tab record are what track it.
    const waiting = !!readActiveRun(projectName);
    if (!waiting) {
        writeActiveRun(projectName, {
            correlationId: correlationId,
            project: projectName,
            target: target ? { repo: target.repo, file_path: target.file_path } : null,
            dispatchedAt: dispatchedAt,
        });
    }
    // Mirror the dispatch into the chat sheet's Runs tab. Entry runs carry
    // their entry id, so the record joins the shipped entry rather than
    // duplicating it, and the row becomes iterable/revertable once it lands.
    trackDispatchedRun({
        correlationId: correlationId,
        entryId: entryId,
        title: opts.title || 'Entry run',
        repo: target ? target.repo : null,
        project: projectName,
        dispatchedAt: dispatchedAt,
        ownsRunGuard: true,
    });
    showInjectToast('Entry run dispatched');
    // Not awaited: a slow row write must not hold up the pill or the run deck.
    // After the toast above, so a failed write's toast replaces it, never the reverse.
    recordEntryRunOnQueue(entryId, correlationId, res);
    const started = { ok: true, correlationId: correlationId };
    return waiting ? Object.assign(started, { waiting: true }) : started;
}

// ── POST-INJECT "RUN IT NOW?" PROMPT ──
// Offered by the per-todo Inject button once its entry has landed in TODO.md,
// from both of that button's hosts (the desktop description panel and the
// mobile description modal). Injecting used to end the flow silently, leaving
// the entry sitting in the file with no hint that running it is one tap away.
//
// Confirming opens the viewer anchored to the entry that was just written and
// dispatches a run scoped to ONLY that entry through dispatchEntryRun.
// Cancelling leaves the entry injected and undispatched — the viewer's own
// "Run this entry" control can still start it whenever the user wants.
//
// `options.beforeRun` lets a host that covers the viewer (the mobile
// description modal) close itself on the Run path, so the anchored entry and
// its run pill are actually visible; it is not called on Cancel.
export function promptRunInjectedEntry(item, target, projectName, options) {
    if (!item || !item.entryId) return;
    const opts = options || {};
    const project = (projectName || '').trim() || activeProjectNameForViewer();
    const title = (item.tit || '').toString().trim() || 'Entry run';
    showConfirmModal({
        message: 'Injected to TODO.md. Run this entry now?',
        confirmLabel: 'Run',
        // Not a destructive action — keep the neutral (non-danger) treatment
        // the confirm modal's `danger: false` path gives the primary button.
        danger: false,
        onConfirm: function() {
            if (typeof opts.beforeRun === 'function') {
                try { opts.beforeRun(); } catch (e) { /* host already gone */ }
            }
            // Anchor first so the entry is on screen by the time the dispatch's
            // pill replaces the Run backlog button in the same card's header.
            openViewerAnchoredToEntry(item.entryId);
            Promise.resolve(dispatchEntryRun({
                entryId: item.entryId,
                projectName: project,
                target: target,
                title: title,
            })).catch(function() { /* dispatchEntryRun toasts its own failures */ });
        },
    });
}

// On the mobile breakpoint the anchored "⋯" overflow dropdown is cramped and
// easy to mis-tap, so the overflow button opens a slide-up bottom-sheet menu
// instead (desktop keeps the anchored dropdown). The sheet machinery lives in
// mobileSheets.js; main.js registers it here as a controller so the overflow
// wiring below can reach it without a circular import back into mobileSheets.js
// (which already imports from this module). The controller is
// `{ open(menuEl, opts), close() }` — see openOverflowMobileSheet /
// closeOverflowMobileSheet. When unset (e.g. tests that mount the card without
// main.js), the overflow button falls back to the anchored dropdown.
let overflowSheetController = null;
export function setOverflowSheetController(controller) {
    overflowSheetController =
        controller && typeof controller.open === 'function' &&
        typeof controller.close === 'function'
            ? controller
            : null;
}

// ── READ-ONLY TODO.md VIEWER CARD ──
// For projects routed to an inject target, surface the live contents of
// that target's TODO.md (or whatever file_path the target points at) in
// a card mounted below the Completed section. View-only — writes happen
// through the existing inject button on todo descriptions. Reuses the
// same Worker URL + shared secret the inject button reads (no separate
// config surface); reuses the routing config + target lookup so the
// repo / filePath always match the project's inject destination.
//
// The card has two tabs ("Rendered" — parsed checklist; "Raw markdown"
// — verbatim text), a "synced Xd ago" relative timestamp, and a Sync
// button that re-fetches on demand. Project switches re-fetch
// automatically; incremental row mutations on the same project don't
// (the card is preserved across mainListRendered events that don't
// change the active project).
const VIEWER_LASTFETCH_PREFIX = 'todoapp_todomd_lastfetch_';
const VIEWER_EXPANDED_PREFIX = 'todoapp_todomd_expanded_';
// The one in-flight automation run the pill tracks is held in per-project
// active-run state (see runState.js) so a run dispatched from the chat ship
// path drives this same pill and runs on different projects stay independent.
// It survives project navigation and full reloads so the pill can re-attach
// and resume polling on the project the run was launched from.
let viewerActiveTab = 'rendered';
let viewerActiveProject = null;
let viewerResizeHandler = null;
let viewerActiveRunChangeHandler = null;
// Reconciles the viewer's amber shipped-but-unreviewed treatments in place when
// an acknowledgement lands from the tasks-surface REVIEW badge (which emits
// TODO_RUN_STATUS_EVENT). Bound to the mounted card; detached with it.
let viewerReviewSyncHandler = null;
// Unsubscribe thunk for the queue-change subscription that repaints the desktop
// rail strip's "✓ Accept N" count when a realtime agent_queue push lands (e.g. a
// task ships from another device). Bound to the mounted card; dropped on teardown.
let viewerQueueChangeUnsub = null;
// Desktop-only: true while the TODO.md card is expanded into the detail pane
// (#descDetailPane) from its rail strip. The strip stays pinned in the queue rail
// either way; this only tracks whether the card body is showing in the pane. Reset
// whenever the strip is torn down or the viewport drops below the desktop
// breakpoint. See placeViewerCardDesktop / expandViewerIntoPane below.
let viewerStripExpanded = false;
let viewerRunPollInterval = null;
// Separate interval from the local run poll: this one polls the Worker's
// repo-level `active_runs` probe so a run started on ANOTHER device lights up
// the viewer's Running pill (and self-clears when that run finishes), even when
// no local active-run record exists. Cleared with the card on teardown.
let viewerServerRunPollInterval = null;
// Interval that polls the Worker's `pages_status` probe while a Redeploy is in
// flight, so the header's Redeploy pill settles back to neutral (or red) once
// the GitHub Pages publish completes. Cleared with the card on teardown.
let viewerPagesPollInterval = null;
// Low-frequency background poll that passively re-reads the latest Pages publish
// health for the card's whole lifetime, so a deploy that fails while the viewer
// is already open turns the Redeploy pill red within ~30s without a manual Sync.
// Cleared with the card on teardown.
let viewerPagesHealthInterval = null;
// The run id of the most recently observed Pages deploy, refreshed from every
// pages_status probe that carries one. A manual redeploy captures this as its
// baseline so the poll can tell the pre-redeploy run (already completed) apart
// from the genuinely-new publish it just kicked off.
let lastPagesRunId = null;

function viewerLastFetchKey(projectName) {
    return VIEWER_LASTFETCH_PREFIX + encodeURIComponent(projectName || '');
}

function viewerExpandedKey(projectName) {
    return VIEWER_EXPANDED_PREFIX + encodeURIComponent(projectName || '');
}

function readViewerLastFetch(projectName) {
    try {
        const raw = localStorage.getItem(viewerLastFetchKey(projectName));
        const n = parseInt(raw || '0', 10);
        return isNaN(n) ? 0 : n;
    } catch (e) { return 0; }
}

function writeViewerLastFetch(projectName, ts) {
    try {
        localStorage.setItem(viewerLastFetchKey(projectName), String(ts));
    } catch (e) { /* private mode */ }
}

function readViewerExpanded(projectName) {
    try {
        return localStorage.getItem(viewerExpandedKey(projectName)) === '1';
    } catch (e) { return false; }
}

function writeViewerExpanded(projectName, expanded) {
    try {
        localStorage.setItem(viewerExpandedKey(projectName), expanded ? '1' : '0');
    } catch (e) { /* private mode */ }
}

function detachViewerResizeHandler() {
    if (viewerResizeHandler) {
        window.removeEventListener('resize', viewerResizeHandler);
        viewerResizeHandler = null;
    }
    // Clear any in-flight run-status poll so a leaked interval can't keep
    // firing against a pill whose card was torn down or re-rendered.
    stopViewerRunPoll();
    stopViewerServerRunPoll();
    stopViewerPagesPoll();
    stopPagesHealthPoll();
    // Drop the per-project active-run subscription with the card it belonged to
    // so a torn-down card can't keep reacting to run changes.
    if (viewerActiveRunChangeHandler) {
        document.removeEventListener(ACTIVE_RUN_CHANGE_EVENT, viewerActiveRunChangeHandler);
        viewerActiveRunChangeHandler = null;
    }
    // Drop the cross-surface review-sync subscription with the card too.
    if (viewerReviewSyncHandler) {
        document.removeEventListener(TODO_RUN_STATUS_EVENT, viewerReviewSyncHandler);
        viewerReviewSyncHandler = null;
    }
    // Drop the queue-change subscription that repaints the strip's review count.
    if (viewerQueueChangeUnsub) {
        try { viewerQueueChangeUnsub(); } catch (e) { /* already gone */ }
        viewerQueueChangeUnsub = null;
    }
}

// Re-run the expanded viewer card's height computation against the live
// layout. `applyExpandedHeight()` is a per-card closure, so the module-level
// `viewerResizeHandler` (which calls it when the card is expanded) is the
// public seam. Row-level layout changes elsewhere in #mainList — e.g. a todo
// description panel opening or closing, which shifts every row below it — call
// this so the card's cached height tracks the live layout instead of a stale
// one-time snapshot. No-op when no card is mounted or the card isn't expanded.
// Mode-aware: in desktop detail-pane mode the card body no longer lives inside
// #mainList, so its expanded height is owned by the pane's own scroll rather than
// the list-relative computation the resize handler runs. Skipping the handler
// there keeps these callers (a description panel opening/closing in #mainList)
// no-ops for the relocated card instead of stamping a stale #mainList-relative
// height on a body the pane now sizes. Otherwise it still drives viewerResizeHandler.
export function refreshViewerExpandedHeight() {
    if (isViewerCardInPane()) return;
    if (viewerResizeHandler) viewerResizeHandler();
}

// ── Desktop rail strip + detail-pane expansion ───────────────────────────────
// At desktop widths the TODO.md viewer splits in two: a compact strip pinned at
// the top of the queue rail (#mainBar, above #taskFilterBar) carrying the file
// name, sync state, a "✓ Accept N" control, and the action controls; and the card
// body, which renders in the detail pane (#descDetailPane) at full width when the
// strip is expanded. Mobile (and any width with no detail pane) keeps the in-list
// card and its bottom sheet exactly as before — every branch here is gated on
// isViewerDesktopMode(), which mirrors toDoRow.js's isDetailPaneMode() by also
// requiring the pane host to exist so unit tests that build bare DOM stay on the
// in-list path.
function isViewerDesktopMode() {
    return typeof window !== 'undefined'
        && typeof document !== 'undefined'
        && window.innerWidth > 1023
        && !!document.getElementById('descDetailPane');
}

// True when the viewer card currently lives inside the detail pane, regardless of
// whether it is the visible (expanded) or hidden (collapsed) occupant. Used to
// gate the #mainList-relative height computation and the mode-aware refresh above.
function isViewerCardInPane() {
    if (typeof document === 'undefined') return false;
    const card = document.getElementById('todoMdViewerCard');
    const pane = document.getElementById('descDetailPane');
    return !!(card && pane && card.parentNode === pane);
}

// The strip's reason to exist: how many of the active project's tasks are shipped
// but not yet acknowledged — i.e. resolve to PHASE.ACCEPT (the REVIEW badge). It
// runs through derivePhase, the same source the row badges and the blocked chip
// read, so the count can never disagree with them; it never parses TODO.md.
function countTodoEntriesAwaitingReview(projectName) {
    if (!projectName) return 0;
    try {
        const items = listLogic.listItems(projectName) || [];
        let n = 0;
        for (let i = 0; i < items.length; i++) {
            if (derivePhase(items[i]) === PHASE.ACCEPT) n++;
        }
        return n;
    } catch (e) { return 0; }
}

function paintViewerStripReview(strip, projectName) {
    if (!strip) return;
    const badge = strip.querySelector('.todoMdViewerStripReview');
    if (!badge) return;
    const n = countTodoEntriesAwaitingReview(projectName);
    if (n > 0) {
        badge.hidden = false;
        badge.textContent = '✓ Accept ' + n;
        badge.setAttribute('aria-label', 'Accept all ' + n + ' shipped tasks awaiting review');
    } else {
        badge.hidden = true;
        badge.textContent = '';
        badge.removeAttribute('aria-label');
    }
}

// The action controls (synced label, Run backlog, Redeploy, Sync, overflow) are
// built into the card's `.todoMdViewerMeta` group. On desktop they MOVE — same
// elements, handlers intact — into the strip so they stay reachable while the body
// lives in the pane. The collapse chevron stays behind on the card (its body
// toggle is meaningless in the pane and hidden there by CSS). Idempotent: once
// moved, meta.querySelector finds nothing to move on the next placement.
// The run pill sits next to the Run backlog button in this list because it takes
// that button's slot while a run is in flight (only one of the two is ever in the
// DOM), so it must travel in both directions too — otherwise a breakpoint crossing
// strands the pill in the hidden card or destroys it with the strip.
const VIEWER_STRIP_ACTION_SELECTORS = [
    '.todoMdViewerSynced',
    '.todoMdViewerRunBtn',
    '.todoMdViewerRunPill',
    '.todoMdViewerDeployPill',
    '.todoMdViewerSyncBtn',
    '.todoMdViewerOverflowWrap',
];

function relocateActionsToStrip(card, actionsHost) {
    const meta = card.querySelector('.todoMdViewerMeta');
    if (!meta || !actionsHost) return;
    VIEWER_STRIP_ACTION_SELECTORS.forEach(function(sel) {
        const el = meta.querySelector(sel);
        if (el && el.parentNode !== actionsHost) actionsHost.appendChild(el);
    });
}

// Undo relocateActionsToStrip: move the action controls back into the card's meta,
// re-inserted ahead of the collapse chevron so the original meta order is restored.
// Called when a desktop→mobile resize drops the strip.
function restoreActionsToMeta(card) {
    const meta = card.querySelector('.todoMdViewerMeta');
    const strip = document.getElementById('todoMdViewerStrip');
    if (!meta || !strip) return;
    const host = strip.querySelector('.todoMdViewerStripActions');
    if (!host) return;
    const collapseBtn = meta.querySelector('.todoMdViewerCollapseBtn');
    VIEWER_STRIP_ACTION_SELECTORS.forEach(function(sel) {
        const el = host.querySelector(sel);
        if (el) meta.insertBefore(el, collapseBtn || null);
    });
}

function buildViewerRailStrip() {
    const strip = document.createElement('div');
    strip.id = 'todoMdViewerStrip';
    strip.className = 'todoMdViewerStrip';

    // The file name doubles as the expand/collapse control — tapping it opens the
    // file in the detail pane (or closes it if already open). aria-expanded tracks
    // the pane state for screen readers.
    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = 'todoMdViewerStripName';
    nameBtn.setAttribute('aria-expanded', 'false');
    nameBtn.title = 'Open TODO.md in the detail pane';
    nameBtn.textContent = 'TODO.md';

    // The review count doubles as the accept control: it accepts every Review
    // task in the project through the same handler the filter-bar button uses.
    const review = document.createElement('button');
    review.type = 'button';
    review.className = 'todoMdViewerStripReview';
    review.setAttribute('aria-live', 'polite');
    review.hidden = true;
    review.addEventListener('click', function(event) {
        event.stopPropagation();
        triggerAcceptAll();
    });

    const actions = document.createElement('div');
    actions.className = 'todoMdViewerStripActions';

    strip.appendChild(nameBtn);
    strip.appendChild(review);
    strip.appendChild(actions);

    nameBtn.addEventListener('click', function() {
        // Resolve the card live rather than closing over it: the card is rebuilt on
        // every project switch, but the strip persists, so a captured reference
        // would go stale. getElementById always yields the current card.
        const card = document.getElementById('todoMdViewerCard');
        if (!card) return;
        if (viewerStripExpanded) collapseViewerToRail(card);
        else expandViewerIntoPane(card);
    });

    return strip;
}

// Hide (never unmount) the detail pane's task content — the open task's panel, its
// header, and the empty-state message — so the expanded viewer card is the pane's
// sole visible occupant. Stashing rather than removing is what lets the previously
// open task survive the expansion and be restored verbatim on close.
function stashPaneTaskContent(pane, card) {
    ['#descSibling', '.descDetailHeader', '.descDetailEmpty'].forEach(function(sel) {
        const el = pane.querySelector(sel);
        if (el && el !== card) {
            el.dataset.viewerStashed = '1';
            el.style.display = 'none';
        }
    });
}

function restorePaneTaskContent(pane) {
    if (!pane) return;
    pane.querySelectorAll('[data-viewer-stashed="1"]').forEach(function(el) {
        delete el.dataset.viewerStashed;
        el.style.display = '';
    });
    // Re-resolve the empty-state visibility exactly as toDoRow's
    // updateDetailPaneEmptyState would: shown only when no task panel occupies the
    // pane. Restoring the previously open panel keeps it hidden; an empty pane
    // shows it again.
    const empty = pane.querySelector('.descDetailEmpty');
    if (empty) {
        empty.style.display = '';
        empty.hidden = !!pane.querySelector('#descSibling');
    }
}

function expandViewerIntoPane(card) {
    const pane = document.getElementById('descDetailPane');
    if (!pane) return;
    if (card.parentNode !== pane) pane.appendChild(card);
    stashPaneTaskContent(pane, card);
    card.hidden = false;
    // The card mounts collapsed for its in-list life; the pane always shows the
    // full body, so clear the collapsed flag when it takes the pane.
    card.classList.remove('collapsed');
    card.classList.add('todoMdViewerCard--inPane');
    // Clear any inline body sizing left over from the in-list expand path.
    // applyExpandedHeight stamps a #mainList-relative floor (min-height) and ceiling
    // (max-height) onto the body (keyed off --expanded); nothing clears them when the
    // card relocates here, so a stale rail-sized ceiling would pin the body short and
    // leave dead space below it in the taller pane. The pane owns the body's height
    // via its own flex sizing, so drop the inline values and let CSS take over.
    const body = card.querySelector('.todoMdViewerBody');
    if (body) {
        body.style.height = '';
        body.style.minHeight = '';
        body.style.maxHeight = '';
    }
    viewerStripExpanded = true;
    const strip = document.getElementById('todoMdViewerStrip');
    if (strip) {
        strip.classList.add('todoMdViewerStrip--expanded');
        const nameBtn = strip.querySelector('.todoMdViewerStripName');
        if (nameBtn) nameBtn.setAttribute('aria-expanded', 'true');
    }
}

function collapseViewerToRail(card) {
    const pane = document.getElementById('descDetailPane');
    if (card) card.hidden = true;
    viewerStripExpanded = false;
    restorePaneTaskContent(pane);
    const strip = document.getElementById('todoMdViewerStrip');
    if (strip) {
        strip.classList.remove('todoMdViewerStrip--expanded');
        const nameBtn = strip.querySelector('.todoMdViewerStripName');
        if (nameBtn) nameBtn.setAttribute('aria-expanded', 'false');
    }
    // Restore the in-list expanded-height behavior. Once the card is being sized by
    // #mainList again (a viewport that has dropped below the desktop breakpoint),
    // the body needs applyExpandedHeight to recompute its height — otherwise the
    // value cleared on the way into the pane leaves it with no height at all, the
    // mirror image of the stale-height bug. The resize handler guards on pane mode,
    // so this is a no-op while the card is still hosted in the pane.
    if (viewerResizeHandler) viewerResizeHandler();
}

// Called from the row-open path (toDoRow.js openPanel) so opening a task while the
// file is showing dismisses the viewer, leaving the pane free for the task. No-op
// unless the desktop viewer is currently expanded.
export function dismissDesktopTodoViewer() {
    if (!viewerStripExpanded) return;
    const card = typeof document !== 'undefined'
        ? document.getElementById('todoMdViewerCard') : null;
    collapseViewerToRail(card);
}

// Drop the rail strip and reset the expanded state, restoring any stashed pane
// content. Called before a fresh card is built (project switch) and by the
// desktop→mobile teardown path.
function removeViewerRailStrip() {
    const pane = typeof document !== 'undefined'
        ? document.getElementById('descDetailPane') : null;
    restorePaneTaskContent(pane);
    viewerStripExpanded = false;
    const strip = typeof document !== 'undefined'
        ? document.getElementById('todoMdViewerStrip') : null;
    if (strip && strip.parentNode) strip.parentNode.removeChild(strip);
}

// Restore the in-list layout when the viewport drops below the desktop breakpoint
// mid-session: move the action controls back into the card header and drop the
// strip so the mobile in-list card and bottom sheet behave exactly as before.
function teardownViewerDesktopChrome(card) {
    restoreActionsToMeta(card);
    removeViewerRailStrip();
    card.hidden = false;
    card.classList.remove('todoMdViewerCard--inPane');
}

// Desktop placement: pin the strip in the rail, move the actions into it, and keep
// the card mounted in the pane — hidden until expanded so the strip's toggle can
// always resolve it. Idempotent across the mainListRendered re-renders that fire
// on the same project.
function placeViewerCardDesktop(card) {
    const mainBar = document.getElementById('mainBar');
    const pane = document.getElementById('descDetailPane');
    if (!mainBar || !pane) return;
    let strip = document.getElementById('todoMdViewerStrip');
    if (!strip) strip = buildViewerRailStrip();
    const filterBar = mainBar.querySelector('#taskFilterBar');
    if (strip.parentNode !== mainBar || (filterBar && strip.nextSibling !== filterBar)) {
        mainBar.insertBefore(strip, filterBar || mainBar.firstChild);
    }
    const actionsHost = strip.querySelector('.todoMdViewerStripActions');
    relocateActionsToStrip(card, actionsHost);
    if (card.parentNode !== pane) pane.appendChild(card);
    card.classList.add('todoMdViewerCard--inPane');
    // Preserve an already-open expansion across a same-project re-render; default
    // to collapsed (card hidden, task content visible) otherwise.
    if (viewerStripExpanded) expandViewerIntoPane(card);
    else card.hidden = true;
    paintViewerStripReview(strip, card.dataset.projectName || activeProjectNameForViewer());
}

function stopViewerRunPoll() {
    if (viewerRunPollInterval) {
        clearInterval(viewerRunPollInterval);
        viewerRunPollInterval = null;
    }
}

function stopViewerServerRunPoll() {
    if (viewerServerRunPollInterval) {
        clearInterval(viewerServerRunPollInterval);
        viewerServerRunPollInterval = null;
    }
}

function stopViewerPagesPoll() {
    if (viewerPagesPollInterval) {
        clearInterval(viewerPagesPollInterval);
        viewerPagesPollInterval = null;
    }
}

function stopPagesHealthPoll() {
    if (viewerPagesHealthInterval) {
        clearInterval(viewerPagesHealthInterval);
        viewerPagesHealthInterval = null;
    }
}

function formatViewerSyncedAgo(ts) {
    if (!ts) return 'never synced';
    const diff = Date.now() - ts;
    if (diff < 0) return 'synced just now';
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return 'synced just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return 'synced ' + min + 'm ago';
    const hr = Math.floor(min / 60);
    if (hr < 24) return 'synced ' + hr + 'h ago';
    const d = Math.floor(hr / 24);
    return 'synced ' + d + 'd ago';
}

// Exact form of the entry-id marker the inject Worker stamps onto each
// injected TODO.md entry: `<!-- id: ` + id + ` -->` (one space each side).
// The dedup guard and the routine's entry-mode targeting rely on this exact
// shape, so id extraction must match it character-for-character. The id
// itself (a crypto.randomUUID) carries no whitespace.
const TODO_MD_ID_MARKER_RE = /<!-- id: (\S+) -->/;

// Vanilla checklist parser — no markdown library per CLAUDE.md. Splits
// the file into ordered tokens so the rendered tab can lay them out as
// rows. Recognised shapes:
//   `- [ ] foo` / `- [x] foo` → checkbox row (checked = x | X)
//   `# foo` / `## foo` ...     → heading (level = leading # count)
//   anything else             → plain text line (preserves blank lines)
// Each top-level (indent 0) checkbox token is additionally tagged with the
// `entryId` of its `<!-- id: … -->` marker when one is found anywhere in that
// entry's block — the checkbox line itself or any following line up to the
// next top-level checkbox or heading. This lets the rendered tab offer a
// per-entry "Run this entry" control only for entries the routine can target.
export function parseTodoMdChecklist(text) {
    if (typeof text !== 'string') return [];
    const lines = text.split('\n');
    const tokens = lines.map(function(raw) {
        const cb = raw.match(/^(\s*)- \[( |x|X)\]\s?(.*)$/);
        if (cb) {
            return {
                type: 'checkbox',
                checked: cb[2].toLowerCase() === 'x',
                text: cb[3],
                indent: cb[1].length,
            };
        }
        const h = raw.match(/^(#{1,6})\s+(.*)$/);
        if (h) {
            return { type: 'heading', level: h[1].length, text: h[2] };
        }
        return { type: 'text', text: raw };
    });

    // Associate each top-level entry with its marker id. The marker may sit
    // inline on the checkbox line or on any line within the entry's block.
    let currentTop = null;
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.type === 'heading') {
            currentTop = null;
            continue;
        }
        if (t.type === 'checkbox' && t.indent === 0) {
            currentTop = t;
        }
        if (currentTop && !currentTop.entryId) {
            const m = t.text.match(TODO_MD_ID_MARKER_RE);
            if (m) currentTop.entryId = m[1];
        }
    }
    return tokens;
}

// Walk a parsed token list and drop every completed (`- [x]`) top-level
// entry along with ALL of its nested lines — sub-bullets, nested checkboxes,
// continuation text, and the trailing `<!-- id: … -->` marker — when
// `hideCompleted` is true. An entry's block runs from its top-level checkbox
// line through to (but not including) the next top-level checkbox or heading,
// which is what bounds the hide range. The completed top-level count is always
// tallied (regardless of `hideCompleted`) so the "Show completed (N)" toggle
// can label itself off the live content.
//
// NOTE: this filters the VIEWER's rendered DOM only. TODO.md on disk is never
// touched, and the pipeline reads the full file server-side via the GitHub
// API — so this render-side filter is purely cosmetic and must never be
// "consolidated" into anything that affects the pipeline read path.
// `isEntryUnreviewed(entryId)` is an optional predicate that returns true when a
// completed entry has SHIPPED but hasn't been acknowledged yet (its `<!-- id -->`
// marker resolves to an un-reviewed todo). Such an entry is treated like an
// active one — it is never hidden (it stays visible in its normal document
// position even while completed entries are collapsed) and it is excluded from
// `completedCount` so the "Show completed (N)" toggle counts only what is truly
// hidden. Omitted or returning false → the entry collapses as any other
// completed entry does today.
export function filterCompletedTokens(tokens, hideCompleted, isEntryUnreviewed) {
    let completedCount = 0;
    const kept = [];
    let hiding = false;
    tokens.forEach(function(tok) {
        if (tok.type === 'heading') {
            // A heading bounds the previous entry's block and never belongs
            // to a completed entry, so it always renders.
            hiding = false;
            kept.push(tok);
            return;
        }
        if (tok.type === 'checkbox' && tok.indent === 0) {
            // Top-level checkbox: starts a new entry block.
            const unreviewed = tok.checked && typeof isEntryUnreviewed === 'function'
                && isEntryUnreviewed(tok.entryId);
            if (tok.checked && !unreviewed) {
                completedCount++;
                hiding = !!hideCompleted;
                if (hiding) return; // drop the completed entry's own line
            } else {
                // Active entries — and unreviewed-but-shipped entries, which
                // must stay visible above the collapse toggle — end any prior
                // hide range and never count toward the hidden total.
                hiding = false;
            }
            kept.push(tok);
            return;
        }
        // Any other line (nested bullet, text, blank, marker) belongs to the
        // current entry block — drop it while hiding a completed entry.
        if (hiding) return;
        kept.push(tok);
    });
    return { tokens: kept, completedCount };
}

// Count completed top-level entries in raw TODO.md markdown. Used to label the
// viewer's "Show completed (N)" toggle without rendering.
export function countCompletedTodoMdEntries(text, isEntryUnreviewed) {
    return filterCompletedTokens(
        parseTodoMdChecklist(text), false, isEntryUnreviewed
    ).completedCount;
}

// True when the markdown has at least one unchecked (`- [ ]`) top-level entry —
// i.e. there is a backlog to run. Mirrors the per-entry run-button gate
// predicate (`tok.indent === 0 && !tok.checked`) so the Run backlog pill's idle
// state stays in lockstep with whether any entry is actually runnable.
export function hasUncheckedTodoEntries(text) {
    return parseTodoMdChecklist(text).some(function(tok) {
        return tok.type === 'checkbox' && tok.indent === 0 && !tok.checked;
    });
}

const RUN_ENTRY_PLAY_GLYPH =
    '<svg class="todoMdViewerRunEntryIcon" viewBox="0 0 24 24" width="10" height="10" fill="currentColor" aria-hidden="true">' +
    '<polygon points="6 4 20 12 6 20"/>' +
    '</svg>';

const DELETE_ENTRY_TRASH_GLYPH =
    '<svg class="todoMdViewerDeleteEntryIcon" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="4 6 20 6"/>' +
    '<path d="M7 6V4h10v2"/>' +
    '<path d="M6 6l1 14h10l1-14"/>' +
    '<line x1="10" y1="10" x2="10" y2="17"/>' +
    '<line x1="14" y1="10" x2="14" y2="17"/>' +
    '</svg>';

// Quiet counter-clockwise / undo arrow for the per-entry Revert pill — same
// glyph the Runs-tab Revert control uses so the two surfaces read identically.
const REVERT_ENTRY_UNDO_GLYPH =
    '<svg class="todoMdViewerRevertEntryIcon" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="1 4 1 10 7 10"/>' +
    '<path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>' +
    '</svg>';

// Check-in-circle glyph for the per-entry Acknowledge pill — reads as
// "I've seen what shipped" on an amber-flagged, shipped-but-unreviewed entry.
// DOM-built inline SVG like the sibling glyphs above, no icon library.
const ACKNOWLEDGE_ENTRY_GLYPH =
    '<svg class="todoMdViewerAckEntryIcon" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>' +
    '<polyline points="22 4 12 14.01 9 11.01"/>' +
    '</svg>';

// Refresh / sync glyph for the icon-only Sync chip in the viewer bar. The
// button reads as a neutral 36×36 chip alongside the amber Run backlog pill,
// so the "Sync" text label is dropped in favor of this glyph (the aria-label
// and title still name the action for assistive tech and hover).
const SYNC_GLYPH =
    '<svg class="todoMdViewerSyncIcon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="23 4 23 10 17 10"/>' +
    '<polyline points="1 20 1 14 7 14"/>' +
    '<path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>' +
    '</svg>';

export function buildViewerRenderedBody(text, options) {
    const opts = options || {};
    const onRunEntry = typeof opts.onRunEntry === 'function' ? opts.onRunEntry : null;
    const onDeleteEntry = typeof opts.onDeleteEntry === 'function' ? opts.onDeleteEntry : null;
    const onRevertEntry = typeof opts.onRevertEntry === 'function' ? opts.onRevertEntry : null;
    const isEntryUnreviewed = typeof opts.isEntryUnreviewed === 'function' ? opts.isEntryUnreviewed : null;
    const wrap = document.createElement('div');
    wrap.className = 'todoMdViewerRendered';
    const tokens = filterCompletedTokens(
        parseTodoMdChecklist(text),
        !!opts.hideCompleted,
        isEntryUnreviewed
    ).tokens;
    tokens.forEach(function(tok) {
        if (tok.type === 'heading') {
            const h = document.createElement('div');
            h.className = 'todoMdViewerHeading todoMdViewerHeading--h' + tok.level;
            h.textContent = tok.text;
            wrap.appendChild(h);
            return;
        }
        if (tok.type === 'checkbox') {
            const row = document.createElement('div');
            row.className = 'todoMdViewerCheckRow';
            if (tok.checked) row.classList.add('todoMdViewerCheckRow--done');
            if (tok.indent > 0) row.style.paddingLeft = (12 + tok.indent * 4) + 'px';
            // Tag each top-level entry block with its resolved marker id so the
            // tasks-surface REVIEW badge can anchor the viewer to it with a
            // querySelector rather than re-parsing markers (see
            // openViewerAnchoredToEntry). Only top-level entries carry a marker.
            if (tok.indent === 0 && tok.entryId) row.dataset.entryId = tok.entryId;
            const box = document.createElement('span');
            box.className = 'todoMdViewerCheckBox';
            box.setAttribute('aria-hidden', 'true');
            box.textContent = tok.checked ? '✓' : '';
            const label = document.createElement('span');
            label.className = 'todoMdViewerCheckText';
            // Strip an inline id marker from the visible label — it is
            // internal plumbing, never shown to the user.
            label.textContent = tok.text.replace(TODO_MD_ID_MARKER_RE, '').replace(/\s+$/, '');
            row.appendChild(box);
            row.appendChild(label);
            // Per-entry "Run this entry" control — only for top-level OPEN
            // (unchecked) entries whose `<!-- id: … -->` marker resolved to a
            // concrete id. Entries without an id never get the control (running
            // the wrong thing is worse than not offering it); a completed entry
            // gets Revert instead (re-running a shipped entry isn't wanted).
            if (onRunEntry && tok.indent === 0 && tok.entryId && !tok.checked) {
                const runBtn = document.createElement('button');
                runBtn.type = 'button';
                runBtn.className = 'todoMdViewerRunEntryBtn todoMdViewerActionBtn';
                runBtn.dataset.entryId = tok.entryId;
                runBtn.setAttribute('aria-label', 'Run this entry');
                runBtn.title = 'Run the automation routine for this entry';
                runBtn.innerHTML = RUN_ENTRY_PLAY_GLYPH +
                    '<span class="todoMdViewerRunEntryLabel">Run this entry</span>';
                runBtn.addEventListener('click', function(event) {
                    event.stopPropagation();
                    onRunEntry(tok.entryId, runBtn);
                });
                row.appendChild(runBtn);
            }
            // Per-entry Revert control — only for top-level COMPLETED (checked)
            // entries carrying a resolved id, and only while the entry hasn't
            // already been reverted this session (the double-revert guard — a
            // second merged revert of the same PR re-applies the original
            // change). Rolls the shipped change back through the Worker `revert`
            // route. A still-pending revert PR (auto-merge failed) keeps the
            // pill so it can link out to that existing PR.
            if (onRevertEntry && tok.indent === 0 && tok.entryId && tok.checked &&
                !revertedThisSession.has(tok.entryId)) {
                const revertBtn = document.createElement('button');
                revertBtn.type = 'button';
                revertBtn.className = 'todoMdViewerRevertEntryBtn';
                revertBtn.dataset.entryId = tok.entryId;
                const pendingPr = pendingRevertPrUrls.has(tok.entryId);
                revertBtn.setAttribute('aria-label',
                    pendingPr ? 'Open the revert pull request' : 'Revert this change');
                revertBtn.title =
                    pendingPr ? 'Open the revert pull request' : 'Revert this shipped change';
                revertBtn.innerHTML = REVERT_ENTRY_UNDO_GLYPH +
                    '<span class="todoMdViewerRevertEntryLabel">Revert</span>';
                const revertLabel = label.textContent;
                revertBtn.addEventListener('click', function(event) {
                    event.stopPropagation();
                    onRevertEntry(tok.entryId, revertLabel, revertBtn);
                });
                row.appendChild(revertBtn);
            }
            // Shipped-but-unacknowledged: a top-level completed entry whose
            // marker resolves to an un-reviewed todo gets an amber left-edge
            // treatment (so it stands out even while completed entries collapse)
            // and an Acknowledge pill.
            const unreviewedShipped = tok.indent === 0 && tok.checked && tok.entryId
                && isEntryUnreviewed && isEntryUnreviewed(tok.entryId);
            if (unreviewedShipped) row.classList.add('todoMdViewerCheckRow--review');
            // Per-entry Acknowledge control — only on the amber shipped-but-
            // unreviewed rows. Tapping it stamps `entry_reviewed_at` through
            // listLogic, dropping the amber treatment and this pill in place and
            // clearing the matching tasks-surface `⌁ REVIEW` badge. It is a
            // local data write with no dispatch, so it is deliberately NOT swept
            // by syncRunEntryButtonsDisabled — it stays enabled during a run.
            const onAcknowledgeEntry = typeof opts.onAcknowledgeEntry === 'function' ? opts.onAcknowledgeEntry : null;
            if (onAcknowledgeEntry && unreviewedShipped) {
                const ackBtn = document.createElement('button');
                ackBtn.type = 'button';
                ackBtn.className = 'todoMdViewerAckEntryBtn';
                ackBtn.dataset.entryId = tok.entryId;
                ackBtn.setAttribute('aria-label', 'Acknowledge this shipped entry');
                ackBtn.title = 'Mark this shipped entry as reviewed';
                ackBtn.innerHTML = ACKNOWLEDGE_ENTRY_GLYPH +
                    '<span class="todoMdViewerAckEntryLabel">Acknowledge</span>';
                ackBtn.addEventListener('click', function(event) {
                    event.stopPropagation();
                    onAcknowledgeEntry(tok.entryId, ackBtn);
                });
                row.appendChild(ackBtn);
            }
            // Per-entry delete control — same gate as the Run button (top-level
            // entries carrying a resolved id marker). Deleting an id-less entry
            // isn't offered: with no marker the Worker can't target it safely.
            if (onDeleteEntry && tok.indent === 0 && tok.entryId) {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'todoMdViewerDeleteEntryBtn';
                delBtn.dataset.entryId = tok.entryId;
                delBtn.setAttribute('aria-label', 'Delete this entry');
                delBtn.title = 'Delete this entry from TODO.md';
                delBtn.innerHTML = DELETE_ENTRY_TRASH_GLYPH;
                const entryLabel = label.textContent;
                delBtn.addEventListener('click', function(event) {
                    event.stopPropagation();
                    onDeleteEntry(tok.entryId, entryLabel, delBtn);
                });
                row.appendChild(delBtn);
            }
            wrap.appendChild(row);
            return;
        }
        // Suppress marker-only lines — the id has been consumed onto its
        // entry's token; the raw comment is not user-facing content.
        if (/^\s*<!-- id: \S+ -->\s*$/.test(tok.text)) return;
        const line = document.createElement('div');
        line.className = 'todoMdViewerTextLine';
        if (tok.text === '') line.classList.add('todoMdViewerTextLine--blank');
        line.textContent = tok.text;
        wrap.appendChild(line);
    });
    return wrap;
}

function buildViewerRawBody(text) {
    const pre = document.createElement('pre');
    pre.className = 'todoMdViewerRaw';
    pre.textContent = typeof text === 'string' ? text : '';
    return pre;
}

export function placeViewerCard(card, mainListDiv) {
    // Desktop: the card body renders in the detail pane and a compact strip lives
    // in the rail. Resolved the same way toDoRow's placeDescPanel / placeChatContent
    // resolve their host — one definition governs, so there is no second placement
    // path. Below the breakpoint (or with no detail pane) fall through to the
    // in-list card exactly as before.
    if (isViewerDesktopMode()) {
        placeViewerCardDesktop(card);
        return;
    }
    // A desktop→mobile resize may leave the strip behind and the actions relocated;
    // undo that before re-homing the card in-list so the mobile surface is intact.
    if (typeof document !== 'undefined' && document.getElementById('todoMdViewerStrip')) {
        teardownViewerDesktopChrome(card);
    }
    const spacer = mainListDiv.querySelector('#projectsGhostSpacer');
    if (spacer && spacer.parentNode === mainListDiv) {
        if (card.nextSibling !== spacer) mainListDiv.insertBefore(card, spacer);
    } else if (card.parentNode !== mainListDiv) {
        mainListDiv.appendChild(card);
    }
}

function buildTodoMdViewerCard(projectName, target) {
    const card = document.createElement('div');
    card.id = 'todoMdViewerCard';
    card.className = 'todoMdViewerCard';
    card.dataset.projectName = projectName;

    const header = document.createElement('div');
    header.className = 'todoMdViewerHeader';

    const tabs = document.createElement('div');
    tabs.className = 'todoMdViewerTabs';
    tabs.setAttribute('role', 'tablist');

    const renderedTab = document.createElement('button');
    renderedTab.type = 'button';
    renderedTab.className = 'todoMdViewerTab';
    renderedTab.dataset.tab = 'rendered';
    renderedTab.setAttribute('role', 'tab');
    renderedTab.textContent = 'Rendered';

    const rawTab = document.createElement('button');
    rawTab.type = 'button';
    rawTab.className = 'todoMdViewerTab';
    rawTab.dataset.tab = 'raw';
    rawTab.setAttribute('role', 'tab');
    rawTab.textContent = 'Raw markdown';

    tabs.appendChild(renderedTab);
    tabs.appendChild(rawTab);

    const meta = document.createElement('div');
    meta.className = 'todoMdViewerMeta';

    const syncedLabel = document.createElement('span');
    syncedLabel.className = 'todoMdViewerSynced';
    syncedLabel.setAttribute('aria-live', 'polite');
    syncedLabel.textContent = formatViewerSyncedAgo(readViewerLastFetch(projectName));

    const runBacklogBtn = document.createElement('button');
    runBacklogBtn.type = 'button';
    runBacklogBtn.className = 'todoMdViewerRunBtn todoMdViewerActionBtn';
    runBacklogBtn.setAttribute('aria-label', 'Run backlog automation');
    runBacklogBtn.title = 'Trigger the automation routine in backlog mode';
    runBacklogBtn.innerHTML =
        '<svg class="todoMdViewerRunIcon" viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true">' +
        '<polygon points="6 4 20 12 6 20"/>' +
        '</svg>' +
        '<span class="todoMdViewerRunLabel">Run backlog</span>';

    // Health-aware "Redeploy" pill. GitHub Pages' managed publish occasionally
    // fails, leaving the live site stale with no in-app recovery. This pill
    // reflects the newest deploy's health (quiet/neutral when healthy, red on a
    // failed publish, an amber spinner while a publish is in flight) and, when
    // tapped, re-triggers the publish through the Worker. Its live wiring
    // (fetchPagesStatus / requestPagesRebuild) lives further down the closure.
    const deployPill = document.createElement('button');
    deployPill.type = 'button';
    deployPill.className = 'todoMdViewerDeployPill todoMdViewerActionBtn todoMdViewerDeployPill--idle';
    deployPill.setAttribute('aria-live', 'polite');

    const syncBtn = document.createElement('button');
    syncBtn.type = 'button';
    syncBtn.className = 'todoMdViewerSyncBtn';
    syncBtn.setAttribute('aria-label', 'Sync TODO.md');
    syncBtn.title = 'Sync TODO.md';
    syncBtn.innerHTML = SYNC_GLYPH;

    // Body collapse toggle — hides everything below the header (todo rows
    // and any non-header content) so only the fixed header bar remains.
    // State is in-memory only (default expanded); it intentionally does not
    // persist across reloads.
    const collapseBodyBtn = document.createElement('button');
    collapseBodyBtn.type = 'button';
    collapseBodyBtn.className = 'todoMdViewerCollapseBtn';

    const bodyExpandedGlyph =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="6 15 12 9 18 15"/>' +
        '</svg>';
    const bodyCollapsedGlyph =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="6 9 12 15 18 9"/>' +
        '</svg>';

    // "⋯" overflow menu — holds the whole-file destructive actions (Clear
    // completed / Clear all) out of the way of the always-visible controls.
    // The button and its anchored menu share a position:relative wrapper so
    // the menu floats below the button without disturbing the flex row.
    const overflowWrap = document.createElement('div');
    overflowWrap.className = 'todoMdViewerOverflowWrap';

    const overflowBtn = document.createElement('button');
    overflowBtn.type = 'button';
    overflowBtn.className = 'todoMdViewerOverflowBtn';
    overflowBtn.setAttribute('aria-label', 'More TODO.md actions');
    overflowBtn.setAttribute('aria-haspopup', 'true');
    overflowBtn.setAttribute('aria-expanded', 'false');
    overflowBtn.title = 'More actions';
    overflowBtn.textContent = '⋯';

    const overflowMenu = document.createElement('div');
    overflowMenu.className = 'todoMdViewerOverflowMenu';
    overflowMenu.setAttribute('role', 'menu');
    overflowMenu.hidden = true;

    // "Show completed (N)" toggle — a checkable menu item at the top of the
    // overflow menu (above the destructive clear actions, separated by a
    // divider). Replaces the old standalone header icon button, which crowded
    // the meta row. Defaults OFF (completed entries hidden in the rendered
    // body). The visible label flips between "Show completed (N)" and "Hide
    // completed (N)"; aria-checked reflects the persisted state for screen
    // readers. N recomputes from live content on every render.
    const showCompletedItem = document.createElement('button');
    showCompletedItem.type = 'button';
    showCompletedItem.className = 'todoMdViewerOverflowItem todoMdViewerShowCompletedItem';
    showCompletedItem.setAttribute('role', 'menuitemcheckbox');
    showCompletedItem.setAttribute('aria-checked', 'false');
    const showCompletedCheck = document.createElement('span');
    showCompletedCheck.className = 'todoMdViewerShowCompletedCheck';
    showCompletedCheck.setAttribute('aria-hidden', 'true');
    showCompletedCheck.innerHTML =
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="20 6 9 17 4 12"/>' +
        '</svg>';
    const showCompletedLabel = document.createElement('span');
    showCompletedLabel.className = 'todoMdViewerShowCompletedLabel';
    showCompletedLabel.textContent = 'Show completed (0)';
    showCompletedItem.appendChild(showCompletedCheck);
    showCompletedItem.appendChild(showCompletedLabel);

    const overflowDivider = document.createElement('div');
    overflowDivider.className = 'todoMdViewerOverflowDivider';
    overflowDivider.setAttribute('role', 'separator');

    const clearCompletedItem = document.createElement('button');
    clearCompletedItem.type = 'button';
    clearCompletedItem.className = 'todoMdViewerOverflowItem';
    clearCompletedItem.setAttribute('role', 'menuitem');
    clearCompletedItem.textContent = 'Clear completed';

    const clearAllItem = document.createElement('button');
    clearAllItem.type = 'button';
    clearAllItem.className = 'todoMdViewerOverflowItem danger';
    clearAllItem.setAttribute('role', 'menuitem');
    clearAllItem.textContent = 'Clear all';

    overflowMenu.appendChild(showCompletedItem);
    overflowMenu.appendChild(overflowDivider);
    overflowMenu.appendChild(clearCompletedItem);
    overflowMenu.appendChild(clearAllItem);
    overflowWrap.appendChild(overflowBtn);
    overflowWrap.appendChild(overflowMenu);

    meta.appendChild(syncedLabel);
    meta.appendChild(runBacklogBtn);
    meta.appendChild(deployPill);
    meta.appendChild(syncBtn);
    meta.appendChild(overflowWrap);
    meta.appendChild(collapseBodyBtn);

    header.appendChild(tabs);
    header.appendChild(meta);

    // Close control for the detail-pane host: dismisses the expanded viewer and
    // returns the pane to the previously open task. Hidden by CSS on the in-list /
    // mobile card (which is never "expanded into" a pane), shown only under
    // #descDetailPane. Resolves the card at click time from `card` in this closure.
    const paneCloseBtn = document.createElement('button');
    paneCloseBtn.type = 'button';
    paneCloseBtn.className = 'todoMdViewerPaneCloseBtn';
    paneCloseBtn.setAttribute('aria-label', 'Close TODO.md');
    paneCloseBtn.title = 'Close';
    paneCloseBtn.textContent = '✕';
    paneCloseBtn.addEventListener('click', function() { collapseViewerToRail(card); });
    header.appendChild(paneCloseBtn);

    const body = document.createElement('div');
    body.className = 'todoMdViewerBody';
    body.dataset.state = 'loading';
    const loadingNote = document.createElement('div');
    loadingNote.className = 'todoMdViewerNote';
    loadingNote.textContent = 'Loading…';
    body.appendChild(loadingNote);

    card.appendChild(header);
    card.appendChild(body);

    function applyTab(tab) {
        viewerActiveTab = tab === 'raw' ? 'raw' : 'rendered';
        renderedTab.classList.toggle('is-active', viewerActiveTab === 'rendered');
        renderedTab.setAttribute('aria-selected', viewerActiveTab === 'rendered' ? 'true' : 'false');
        rawTab.classList.toggle('is-active', viewerActiveTab === 'raw');
        rawTab.setAttribute('aria-selected', viewerActiveTab === 'raw' ? 'true' : 'false');
        const text = card.dataset.content || '';
        if (card.dataset.state !== 'ready') return;
        body.innerHTML = '';
        body.appendChild(
            viewerActiveTab === 'raw'
                ? buildViewerRawBody(text)
                : buildViewerRenderedBody(text, { onRunEntry: runEntry, onDeleteEntry: deleteEntry, onRevertEntry: revertCompletedEntry, onAcknowledgeEntry: acknowledgeEntry, isEntryUnreviewed: isViewerEntryUnreviewed, hideCompleted: !isTodoMdShowCompleted() })
        );
        syncRunEntryButtonsDisabled();
    }

    // Reflect the persisted toggle state onto the overflow menu item
    // (aria-checked + the "Show/Hide completed (N)" label). N is recomputed
    // each call so it tracks content changes between renders. At N=0 the item
    // (and its divider) is hidden + disabled — "show completed (0)" is a no-op.
    function applyShowCompletedState() {
        const on = isTodoMdShowCompleted();
        const n = countCompletedTodoMdEntries(card.dataset.content || '', isViewerEntryUnreviewed);
        showCompletedItem.setAttribute('aria-checked', on ? 'true' : 'false');
        showCompletedLabel.textContent =
            (on ? 'Hide' : 'Show') + ' completed (' + n + ')';
        const empty = n === 0;
        showCompletedItem.hidden = empty;
        showCompletedItem.disabled = empty;
        overflowDivider.hidden = empty;
    }

    showCompletedItem.addEventListener('click', function(event) {
        event.stopPropagation();
        setTodoMdShowCompleted(!isTodoMdShowCompleted());
        // Preserve scroll position so toggling doesn't jump the body to top.
        const prevScroll = body.scrollTop;
        applyShowCompletedState();
        applyTab(viewerActiveTab);
        body.scrollTop = prevScroll;
        // Close the menu (matching the clear items) so the re-rendered list
        // is visible behind the dismissed menu.
        closeOverflowMenu();
    });

    renderedTab.addEventListener('click', function() { applyTab('rendered'); });
    rawTab.addEventListener('click', function() { applyTab('raw'); });
    applyTab(viewerActiveTab);
    applyShowCompletedState();

    function renderError(reason) {
        card.dataset.state = 'error';
        body.dataset.state = 'error';
        body.innerHTML = '';
        const err = document.createElement('div');
        err.className = 'todoMdViewerError';
        err.textContent = 'Couldn’t load TODO.md — ' + (reason || 'unknown error');
        body.appendChild(err);
    }

    function renderContent(content) {
        card.dataset.state = 'ready';
        card.dataset.content = content;
        body.dataset.state = 'ready';
        body.innerHTML = '';
        body.appendChild(
            viewerActiveTab === 'raw'
                ? buildViewerRawBody(content)
                : buildViewerRenderedBody(content, { onRunEntry: runEntry, onDeleteEntry: deleteEntry, onRevertEntry: revertCompletedEntry, onAcknowledgeEntry: acknowledgeEntry, isEntryUnreviewed: isViewerEntryUnreviewed, hideCompleted: !isTodoMdShowCompleted() })
        );
        syncRunEntryButtonsDisabled();
        // A REVIEW-badge anchor requested before the body finished loading waits
        // here for the rendered rows to exist, then scrolls + flashes.
        flushPendingAnchor();
        // Refresh the toggle's (N) now that live content is available.
        applyShowCompletedState();
        // Neutralize the Run backlog pill when there's nothing pending to run,
        // so amber means "there's a backlog" and neutral means "nothing to run."
        // Re-runs after every sync (including the post-run re-fetch once boxes
        // get checked on main), so the state stays correct with no extra hook.
        const hasUnchecked = hasUncheckedTodoEntries(content);
        runBacklogBtn.classList.toggle('todoMdViewerRunBtn--idle', !hasUnchecked);
        if (hasUnchecked) {
            runBacklogBtn.setAttribute('aria-label', 'Run backlog automation');
            runBacklogBtn.title = 'Trigger the automation routine in backlog mode';
        } else {
            runBacklogBtn.setAttribute('aria-label', 'Run backlog automation — nothing to run');
            runBacklogBtn.title = 'Nothing to run — no pending backlog entries';
        }
    }

    async function runSync() {
        if (syncBtn.disabled) return;
        syncBtn.disabled = true;
        syncBtn.classList.add('todoMdViewerSyncBtn--loading');
        // Swap the idle "Sync" label for an animated spinner + "Syncing"
        // label for the duration of the fetch; restored in finally on both
        // success and failure.
        syncBtn.innerHTML =
            '<span class="todoMdViewerSyncSpinner" aria-hidden="true"></span>' +
            '<span class="todoMdViewerSyncLabel">Syncing</span>';
        try {
            const res = await readTodoMdFromWorker(target);
            if (res.ok) {
                writeViewerLastFetch(projectName, Date.now());
                syncedLabel.textContent = formatViewerSyncedAgo(Date.now());
                renderContent(res.content);
            } else {
                renderError(res.reason || 'fetch failed');
            }
        } finally {
            syncBtn.disabled = false;
            syncBtn.classList.remove('todoMdViewerSyncBtn--loading');
            syncBtn.innerHTML = SYNC_GLYPH;
        }
        // Refresh the Redeploy pill's health after every sync (this includes the
        // mount fetch, so the pill reflects deploy health on first render too).
        // Fire-and-forget — a Pages-probe failure never blocks or errors the sync.
        refreshPagesStatus();
    }

    syncBtn.addEventListener('click', runSync);

    // ── Overflow menu (Clear completed / Clear all) ──
    // Whole-file destructive ops live behind the "⋯" button so they stay out
    // of the way of the always-visible controls. The menu closes the app's
    // usual four ways: selecting an item, clicking outside, pressing Escape,
    // or re-tapping the button.
    let overflowOutsideHandler = null;
    let overflowKeydownHandler = null;
    // True while the overflow menu is hosted in the mobile bottom sheet rather
    // than the anchored desktop dropdown — gates the sheet-specific teardown.
    let overflowInSheet = false;

    function closeOverflowMenu() {
        if (overflowMenu.hidden) return;
        overflowMenu.hidden = true;
        overflowBtn.setAttribute('aria-expanded', 'false');
        // Re-clip the card now that the menu is gone (see openOverflowMenu).
        card.classList.remove('todoMdViewerCard--menuOpen');
        if (overflowOutsideHandler) {
            document.removeEventListener('click', overflowOutsideHandler, true);
            overflowOutsideHandler = null;
        }
        if (overflowKeydownHandler) {
            document.removeEventListener('keydown', overflowKeydownHandler, true);
            overflowKeydownHandler = null;
        }
        // Mobile: the menu was moved into a bottom sheet — dismiss the sheet
        // and return the menu element to its anchored wrapper. close() here is
        // the programmatic teardown (it does NOT re-fire the sheet's onDismiss,
        // so we restore the menu ourselves).
        if (overflowInSheet) {
            overflowInSheet = false;
            if (overflowSheetController) overflowSheetController.close();
            restoreOverflowMenuToWrap();
        }
    }

    // Move the overflow menu element back under its anchored wrapper (it is
    // DOM-moved into the bottom sheet on mobile). Idempotent — used by both the
    // programmatic close above and the sheet's own dismiss path.
    function restoreOverflowMenuToWrap() {
        if (overflowMenu.parentNode !== overflowWrap) {
            overflowWrap.appendChild(overflowMenu);
        }
        overflowMenu.hidden = true;
    }

    function openOverflowSheet() {
        // The menu element is DOM-moved into the sheet, so every item's click
        // handler and the state they read (card.dataset.content, the toggle,
        // performRewrite) stay in scope. hidden=false so it shows inside the
        // sheet; the sheet CSS strips the dropdown's floating chrome.
        overflowInSheet = true;
        overflowMenu.hidden = false;
        overflowBtn.setAttribute('aria-expanded', 'true');
        overflowSheetController.open(overflowMenu, {
            title: 'More actions',
            // Fired only when the user dismisses via the sheet's own
            // affordances (close button / backdrop / Escape / swipe-down).
            onDismiss: function() {
                overflowInSheet = false;
                overflowBtn.setAttribute('aria-expanded', 'false');
                restoreOverflowMenuToWrap();
            },
        });
    }

    function openOverflowMenu() {
        if (!overflowMenu.hidden) return;
        // Mobile: open the menu as a slide-up bottom sheet with large touch
        // targets instead of the cramped anchored dropdown. Falls back to the
        // dropdown when no sheet controller is registered.
        if (isMobileViewport() && overflowSheetController) {
            openOverflowSheet();
            return;
        }
        overflowMenu.hidden = false;
        overflowBtn.setAttribute('aria-expanded', 'true');
        // A collapsed card is only as tall as its header, and the card clips
        // with `overflow: hidden`; the menu drops below the header into that
        // clipped region. Let the card overflow show while the menu is open so
        // the menu is visible without first expanding the card.
        card.classList.add('todoMdViewerCard--menuOpen');
        overflowOutsideHandler = function(event) {
            if (!overflowWrap.contains(event.target)) closeOverflowMenu();
        };
        overflowKeydownHandler = function(event) {
            if (event.key === 'Escape') {
                event.stopPropagation();
                closeOverflowMenu();
            }
        };
        document.addEventListener('click', overflowOutsideHandler, true);
        document.addEventListener('keydown', overflowKeydownHandler, true);
    }

    overflowBtn.addEventListener('click', function(event) {
        event.stopPropagation();
        if (overflowMenu.hidden) openOverflowMenu();
        else closeOverflowMenu();
    });

    // Route a destructive TODO.md rewrite through the Worker, then re-run the
    // viewer's own fetch-and-render so the rendered + raw tabs reflect disk. A
    // `skipped` result (nothing matched) refreshes without surfacing an error;
    // a genuine failure surfaces a toast and leaves the view untouched.
    async function performRewrite(op, id, btn) {
        if (btn) {
            btn.disabled = true;
            btn.classList.add('todoMdViewerDeleteEntryBtn--loading');
        }
        try {
            const res = await rewriteTodoMd(target, op, id);
            if (res.ok) {
                await runSync();
            } else {
                showInjectToast('Update failed — ' + (res.reason || 'unknown error'), 'error');
            }
            return res.ok;
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.classList.remove('todoMdViewerDeleteEntryBtn--loading');
            }
        }
    }

    // Re-render the rendered body from the already-loaded content so the session
    // reverted/pending sets are re-read and the Revert pill reflects the new
    // state. Scroll position is preserved so the list doesn't jump. No re-fetch,
    // which is why this is only for the outcomes that genuinely leave TODO.md
    // alone — a revert PR that opened without merging. A MERGED revert now
    // rewrites the file (the entry is removed or reopened by unshipEntry), so
    // that path re-syncs from the Worker instead.
    function rerenderViewerBody() {
        if (card.dataset.state !== 'ready') return;
        const prevScroll = body.scrollTop;
        applyTab(viewerActiveTab);
        body.scrollTop = prevScroll;
    }

    // Roll back a completed entry's shipped change through the Worker `revert`
    // route. Only ever reached from a completed, id-bearing row's Revert pill
    // (the render gate). A revert is a PR op — NOT a dispatch — so it's allowed
    // even while this project has an active run (no readActiveRun guard). When a
    // prior attempt opened a revert PR that didn't auto-merge, the pill links to
    // that existing PR instead of POSTing a duplicate revert.
    function revertCompletedEntry(entryId, entryLabel, btn) {
        if (!entryId) return;
        const pendingUrl = pendingRevertPrUrls.get(entryId);
        if (pendingUrl) {
            try { window.open(pendingUrl, '_blank', 'noopener'); } catch (e) { /* popup blocked */ }
            return;
        }
        showConfirmModal({
            // The confirm names what the rollback does to the BOOKKEEPING, by
            // source — shared with the Runs tab's and the task row's Revert
            // controls so one action is never described two ways.
            message: revertConfirmMessage(entryId),
            confirmLabel: 'Revert',
            onConfirm: function() { performRevert(entryId, btn); },
        });
    }

    async function performRevert(entryId, btn) {
        if (btn) {
            btn.disabled = true;
            btn.classList.add('todoMdViewerRevertEntryBtn--loading');
        }
        try {
            const res = await revertEntry(entryId, target);
            if (res && res.ok && res.merged === true) {
                // Rollback merged — a new build is deploying. Roll the
                // bookkeeping back through the ONE shared post-merge step (the
                // entry leaves TODO.md and its proposal returns to the Proposed
                // list, or the entry reopens unchecked), then mark it reverted so
                // the pill can't be triggered again and re-read the file so the
                // body shows its new state.
                const unship = await unshipEntry(entryId, { target: target });
                showInjectToast(revertToastMessage(unship));
                revertedThisSession.add(entryId);
                await runSync();
                return;
            }
            if (res && res.ok && res.merged === false) {
                // The revert PR opened but didn't auto-merge (conflict, or
                // mergeability unconfirmed). Track the PR URL so the pill
                // switches to opening it rather than POSTing again, and surface
                // the reason so the user can finish it in GitHub.
                if (res.revert_pr_url) pendingRevertPrUrls.set(entryId, res.revert_pr_url);
                showInjectToast(res.reason
                    ? ('Revert needs attention: ' + res.reason)
                    : 'Revert PR opened — finish it in GitHub', 'error');
                rerenderViewerBody();
                return;
            }
            // ok === false → surface the error and leave the pill so it can retry.
            showInjectToast((res && res.reason)
                ? ('Revert failed — ' + res.reason)
                : 'Revert failed', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.classList.remove('todoMdViewerRevertEntryBtn--loading');
            }
        }
    }

    // Per-entry delete — confirm naming the entry, then delete by id. Only ever
    // reached from an id-bearing row's trash button (the render gate).
    function deleteEntry(entryId, entryLabel, btn) {
        if (!entryId) return;
        const named = entryLabel ? ' “' + entryLabel + '”' : '';
        showConfirmModal({
            message: 'Delete this entry' + named + ' from TODO.md? This can’t be undone.',
            confirmLabel: 'Delete',
            onConfirm: function() {
                performRewrite('delete_entry', entryId, btn).then(function(ok) {
                    if (!ok) return;
                    // The entry's marker is gone from TODO.md — clear the task
                    // row's status glyph, then force a marker read so the cache
                    // reconciles against the real (now-shortened) file.
                    forgetEntryMarkerLocally(entryId);
                    refreshShippedMarkers(target, true);
                });
            },
        });
    }

    // Per-entry Acknowledge — stamp `entry_reviewed_at` on the entry's source
    // todo (through listLogic, reusing the same write the tasks-surface REVIEW
    // badge uses), then drop the amber treatment + this pill in place with no
    // full body rebuild. Emitting TODO_RUN_STATUS_EVENT clears the matching
    // row's `⌁ REVIEW` badge on the tasks surface (refreshDescStatusDots hears
    // it); the viewer's own review-sync handler no-ops here since the row is
    // already de-flagged. applyShowCompletedState re-tallies the collapse (N),
    // which no longer counts this entry as shown-above-the-fold.
    function acknowledgeEntry(entryId, btn) {
        if (!entryId) return;
        const info = listLogic.getEntryReviewInfo(entryId);
        if (!info || !info.found || !info.todoId) return;
        listLogic.markEntryReviewed(info.todoId);
        const row = btn.closest('.todoMdViewerCheckRow');
        if (row) row.classList.remove('todoMdViewerCheckRow--review');
        if (btn.parentNode) btn.parentNode.removeChild(btn);
        applyShowCompletedState();
        emitTodoRunStatusChange();
    }

    clearCompletedItem.addEventListener('click', function(event) {
        event.stopPropagation();
        closeOverflowMenu();
        showConfirmModal({
            message: 'Clear completed entries? This removes every completed (done) entry from TODO.md — your shipped history. This can’t be undone.',
            confirmLabel: 'Clear completed',
            onConfirm: function() { performRewrite('clear_completed', undefined, null); },
        });
    });

    clearAllItem.addEventListener('click', function(event) {
        event.stopPropagation();
        closeOverflowMenu();
        // Clear all gets the stronger two-step: a first confirm spelling out the
        // full wipe, then a final guard before the irreversible write.
        showConfirmModal({
            message: 'Clear the ENTIRE backlog? This wipes every entry in TODO.md, including completed and shipped entries.',
            confirmLabel: 'Clear all',
            onConfirm: function() {
                showConfirmModal({
                    message: 'This permanently empties TODO.md and can’t be undone. Really clear everything?',
                    confirmLabel: 'Yes, clear everything',
                    onConfirm: function() { performRewrite('clear_all', undefined, null); },
                });
            },
        });
    });

    // ── Run-status pill ──
    // After a successful dispatch the Run backlog button is swapped out for
    // a status pill that polls the Worker every 5s and reflects the run's
    // lifecycle (starting → queued → running → terminal). The pill occupies
    // the button's slot in `meta`; only one run is tracked at a time. The
    // correlation_id is internal plumbing for the dispatch/status calls and
    // is NEVER rendered in the UI.
    const RUN_POLL_INTERVAL_MS = 5000;
    const RUN_GIVE_UP_MS = 20 * 60 * 1000;

    const runPillCheckGlyph =
        '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 7.5 6 10.5 11 4.5"/></svg>';
    const runPillAlertGlyph =
        '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 1.5l6 11H1z"/><line x1="7" y1="5.5" x2="7" y2="8.5"/><line x1="7" y1="10.6" x2="7" y2="10.7"/></svg>';
    const runPillClockGlyph =
        '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="5.5"/><polyline points="7 4 7 7 9.5 8.5"/></svg>';
    const runPillLinkGlyph =
        '<svg viewBox="0 0 14 14" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 2.5H2.5v9h9v-3"/><polyline points="8 2.5 11.5 2.5 11.5 6"/><line x1="6" y1="8" x2="11.5" y2="2.5"/></svg>';

    let runPill = null;
    let runPillLastUrl = null;
    // Correlation id of the run the pill follows, null while the server probe drives it.
    // A poll answered after another run took the pill over checks it, and says nothing.
    let runPillId = null;
    // True only while the mounted pill is driven by the ambient server probe
    // (a cross-device run with no local active-run record) rather than by a
    // local dispatch. The local lifecycle (startRunPill / restoreRunButton)
    // always clears it, so a local run cleanly takes over a server pill, and
    // the server probe only ever tears down a pill it owns — never a local
    // terminal pill (success/failure/timeout) that lingers after clearActiveRun.
    let serverDrivenPill = false;

    function actionsFallbackUrl() {
        return target && target.repo
            ? 'https://github.com/' + target.repo + '/actions'
            : '';
    }

    function renderRunPill(opts) {
        if (!runPill) return;
        runPill.className = 'todoMdViewerRunPill todoMdViewerRunPill--' + opts.state;
        runPill.dataset.dismissible = opts.dismissible ? '1' : '0';
        runPill.innerHTML = '';
        if (opts.spinner) {
            const sp = document.createElement('span');
            sp.className = 'todoMdViewerRunPillSpinner';
            sp.setAttribute('aria-hidden', 'true');
            runPill.appendChild(sp);
        } else if (opts.glyph) {
            const g = document.createElement('span');
            g.className = 'todoMdViewerRunPillGlyph';
            g.setAttribute('aria-hidden', 'true');
            g.innerHTML = opts.glyph;
            runPill.appendChild(g);
        }
        const label = document.createElement('span');
        label.className = 'todoMdViewerRunPillLabel';
        label.textContent = opts.label;
        runPill.appendChild(label);
        if (opts.url) {
            const link = document.createElement('a');
            link.className = 'todoMdViewerRunPillLink';
            link.href = opts.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.setAttribute('aria-label', 'Open the run in GitHub Actions');
            link.title = 'Open in GitHub Actions';
            link.innerHTML = runPillLinkGlyph;
            runPill.appendChild(link);
        }
        // Every run-pill state render (start / queued / running and the terminal
        // settles) passes through here, so this is the single chokepoint that
        // disables the deploy pill on run start and re-enables it the instant the
        // run goes terminal.
        syncDeployPillEnabled();
    }

    function restoreRunButton() {
        stopViewerRunPoll();
        serverDrivenPill = false;
        if (runPill && runPill.parentNode) {
            runPill.parentNode.replaceChild(runBacklogBtn, runPill);
        }
        runPill = null;
        // A run is no longer tracked — re-enable the deploy pill (in case it was
        // blocked by an active run).
        syncRunEntryButtonsDisabled();
        syncDeployPillEnabled();
    }

    // The per-entry "Run this entry" controls are greyed only while a manual
    // redeploy owns this project (a run and a redeploy are mutually exclusive), so
    // the buttons visibly read as unavailable rather than staying enabled behind the
    // click-time guard. A run in flight leaves them enabled: the next one waits.
    // Reads the shared per-project redeploy state directly so a card remounted
    // (or its body rebuilt) mid-redeploy repaints greyed. Called after each body
    // rebuild and on every pill start / teardown.
    function syncRunEntryButtonsDisabled() {
        const redeployBlocked = !!readActiveRedeploy(projectName);
        const btns = card.querySelectorAll('.todoMdViewerRunEntryBtn');
        btns.forEach(function(b) {
            if (b.classList.contains('todoMdViewerRunEntryBtn--loading')) return;
            b.disabled = redeployBlocked;
            b.classList.toggle('todoMdViewerRunEntryBtn--redeployblocked', redeployBlocked);
        });
    }

    // Grey out and disable the Run backlog button while a manual redeploy owns
    // this project, mirroring the deploy pill's run-blocked treatment in the
    // reverse direction (a run blocks redeploy; a redeploy blocks runs). The
    // per-entry controls fold the same block into syncRunEntryButtonsDisabled.
    // Skips the Run backlog button while it is mid-dispatch (--loading) so an
    // in-flight run isn't disturbed; the run pill (swapped in on a successful
    // dispatch) is untouched since a run and a redeploy never overlap here. The
    // click-time readActiveRedeploy guards in runBacklog/runEntry remain a
    // backstop. Reads the shared per-project redeploy state so a card remounted
    // mid-redeploy paints greyed too.
    function syncRunButtonsRedeployBlocked() {
        const blocked = !!readActiveRedeploy(projectName);
        if (!runBacklogBtn.classList.contains('todoMdViewerRunBtn--loading')) {
            runBacklogBtn.disabled = blocked;
            runBacklogBtn.classList.toggle('todoMdViewerRunBtn--redeployblocked', blocked);
        }
        syncRunEntryButtonsDisabled();
    }

    // The project's record can name another run by the time the pill's own run ends.
    function clearPillRunRecord() {
        const rec = readActiveRun(projectName);
        if (rec && rec.correlationId === runPillId) clearActiveRun(projectName);
    }

    function showRunSuccess() {
        stopViewerRunPoll();
        // Render terminal state before clearing: the clear emits a change event
        // this card hears, and the subscriber keeps a pill only when terminal.
        renderRunPill({ state: 'success', label: 'Done', glyph: runPillCheckGlyph });
        clearPillRunRecord();
        const successPill = runPill;
        // Auto-dismiss ~5s after success, restoring the Run backlog button —
        // but only if this same pill is still mounted in the success state
        // (a later run or a teardown may have replaced it).
        setTimeout(function() {
            if (runPill && runPill === successPill &&
                runPill.classList.contains('todoMdViewerRunPill--success')) {
                restoreRunButton();
            }
        }, 5000);
    }

    function showRunFailure(url) {
        stopViewerRunPoll();
        renderRunPill({
            state: 'failure',
            label: 'Failed',
            glyph: runPillAlertGlyph,
            url: url || runPillLastUrl || actionsFallbackUrl(),
            dismissible: true,
        });
        clearPillRunRecord();
    }

    function showRunTimeout() {
        stopViewerRunPoll();
        renderRunPill({
            state: 'timeout',
            label: 'Still running? — check Actions',
            glyph: runPillClockGlyph,
            url: runPillLastUrl || actionsFallbackUrl(),
            dismissible: true,
        });
        clearPillRunRecord();
    }

    async function pollRunOnce(correlationId, startedAt) {
        // Give-up timeout: stop watching after 20 minutes without a terminal
        // status. The run may still be going on GitHub; the client just
        // stops polling and offers a link to check.
        if (Date.now() - startedAt >= RUN_GIVE_UP_MS) {
            showRunTimeout();
            return;
        }
        // Poll the run's own stored target when present (a chat-shipped run can
        // target a different repo than the viewer's closure `target`).
        const rec = readActiveRun(projectName);
        const pollTarget = (rec && rec.target && rec.target.repo) ? rec.target : target;
        const res = await pollRunStatus({ correlationId: correlationId, target: pollTarget });
        if (!runPill || runPillId !== correlationId) return;
        if (!res || res.ok === false) {
            // Transient error (network blip / not-yet-surfaced) — keep the
            // current state and keep polling.
            return;
        }
        if (res.runUrl) runPillLastUrl = res.runUrl;
        if (res.found === false) {
            // Post-dispatch race window: the run hasn't surfaced yet.
            renderRunPill({ state: 'starting', label: 'Starting…', spinner: true });
            return;
        }
        if (res.status === 'completed') {
            if (res.conclusion === 'success') showRunSuccess();
            else showRunFailure(res.runUrl);
            return;
        }
        if (isRunWaiting(res.status)) {
            renderRunPill({ state: 'queued', label: 'Queued', spinner: true });
        } else {
            renderRunPill({ state: 'running', label: 'Running…', spinner: true });
        }
    }

    function startRunPill(correlationId) {
        stopViewerRunPoll();
        serverDrivenPill = false; // a local dispatch always owns the pill
        runPillId = correlationId;
        // Idempotent restart: drop any pill already mounted (the change-event
        // subscriber and the dispatch finally can both ask to start one) so a
        // single pill ends up in the meta slot, not two stacked nodes.
        if (runPill && runPill.parentNode) {
            runPill.parentNode.replaceChild(runBacklogBtn, runPill);
        }
        runPillLastUrl = null;
        runPill = document.createElement('div');
        runPill.className = 'todoMdViewerRunPill';
        runPill.setAttribute('role', 'status');
        runPill.setAttribute('aria-live', 'polite');
        // Tap-to-dismiss for the persistent terminal states (failure /
        // timeout). The link affordance opens in a new tab and must not
        // also dismiss the pill.
        runPill.addEventListener('click', function(event) {
            if (event.target.closest('a')) return;
            if (runPill && runPill.dataset.dismissible === '1') restoreRunButton();
        });
        if (runBacklogBtn.parentNode) {
            runBacklogBtn.parentNode.replaceChild(runPill, runBacklogBtn);
        } else {
            meta.insertBefore(runPill, syncBtn);
        }
        renderRunPill({ state: 'starting', label: 'Starting…', spinner: true });
        // Give-up is measured against the PERSISTED dispatch timestamp, so a
        // reload or project switch mid-run does not reset the 10-minute clock.
        // Falls back to now for the rare case the record is missing.
        const rec = readActiveRun(projectName);
        const startedAt = (rec && typeof rec.dispatchedAt === 'number') ? rec.dispatchedAt : Date.now();
        viewerRunPollInterval = setInterval(function() {
            pollRunOnce(correlationId, startedAt);
        }, RUN_POLL_INTERVAL_MS);
        // Poll once immediately so a re-attached run that already finished
        // lands straight on its terminal state instead of waiting a full
        // interval (and never flashing "running" first).
        pollRunOnce(correlationId, startedAt);
        syncRunEntryButtonsDisabled();
    }

    // Mount a Running pill driven purely by the server signal — no local
    // active-run record, no correlation id, no give-up clock. Used for the
    // cross-device case: a run started elsewhere for this project's repo. It
    // reuses the same pill geometry/state as the local "running" stage; the
    // ambient poll tears it down the moment the server reports the repo idle.
    function mountServerRunPill() {
        runPillLastUrl = null;
        runPillId = null;
        serverDrivenPill = true;
        runPill = document.createElement('div');
        runPill.className = 'todoMdViewerRunPill';
        runPill.setAttribute('role', 'status');
        runPill.setAttribute('aria-live', 'polite');
        if (runBacklogBtn.parentNode) {
            runBacklogBtn.parentNode.replaceChild(runPill, runBacklogBtn);
        } else {
            meta.insertBefore(runPill, syncBtn);
        }
        renderRunPill({ state: 'running', label: 'Running…', spinner: true });
        syncRunEntryButtonsDisabled();
    }

    // Ambient probe of the Worker's repo-level `active_runs` signal so a run
    // started on another device surfaces here (and self-clears when it ends).
    // The local active-run record always wins: when one exists, the rich local
    // lifecycle owns the pill and this probe stands down. A lingering local
    // terminal pill (success/failure/timeout, runPill set but not server-driven)
    // is likewise left untouched. Fire-and-forget — `ok:false` means "not
    // active", never an error toast.
    async function pollServerRunSignal() {
        if (readActiveRun(projectName)) return;
        if (runPill && !serverDrivenPill) return;
        if (!target || !target.repo) return;
        const res = await fetchActiveRuns(target);
        // The card may have been torn down or a local run may have started
        // while the probe was in flight — bail rather than fight the local path.
        if (readActiveRun(projectName)) return;
        if (runPill && !serverDrivenPill) return;
        const active = !!(res && res.ok && res.active === true);
        if (active) {
            if (!runPill) mountServerRunPill();
        } else if (serverDrivenPill) {
            restoreRunButton();
        }
    }

    function startServerRunPoll() {
        stopViewerServerRunPoll();
        viewerServerRunPollInterval = setInterval(pollServerRunSignal, RUN_POLL_INTERVAL_MS);
        // Poll once immediately so a cross-device run surfaces on mount without
        // waiting a full interval.
        pollServerRunSignal();
    }

    // ── Redeploy pill lifecycle ──
    // The pill mirrors the newest GitHub Pages publish for this project's repo:
    // quiet/neutral when the latest deploy succeeded, red (danger) when it
    // failed, and an amber "Deploying" spinner while a publish is in flight.
    // Tapping it re-triggers the publish and polls until it settles. Pages
    // publishes usually land in ~2 minutes; give up after 5.
    const PAGES_POLL_INTERVAL_MS = 5000;
    const PAGES_GIVE_UP_MS = 5 * 60 * 1000;
    // Slow passive health cadence: re-read the latest publish status every 30s
    // for the card's lifetime so a deploy that fails while the viewer is open
    // surfaces on the pill on its own. Much slower than the 5s redeploy poll,
    // and refreshPagesStatus stands down while a local redeploy is mid-poll, so
    // the two never fight.
    const PAGES_HEALTH_INTERVAL_MS = 30000;
    // Monochrome line-rocket that inherits `currentColor`, so it recolors with
    // the pill state (muted grey when idle, danger red on failure) and matches
    // the grey stroke icons beside it. One rocket definition, shown on desktop
    // beside the "Redeploy" label and on the collapsed mobile card icon-only.
    const deployPillGlyph =
        '<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 1.3c2.1 2.1 2.6 4.7 2 7.7H5c-.6-3-.1-5.6 2-7.7z"/><circle cx="7" cy="5" r="1"/><path d="M5 8.3 3.2 11.5 5.2 10.2"/><path d="M9 8.3 10.8 11.5 8.8 10.2"/><path d="M6 10.5 7 12.7 8 10.5"/></svg>';
    // True while a locally-initiated redeploy is being polled — the passive
    // refresh stands down so it can't stomp the optimistic "Deploying" state.
    let pagesRebuilding = false;

    // Set the local rebuild flag AND mirror it into the shared per-project
    // redeploy state, so a run dispatch (Run backlog / Run this entry / chat
    // ship) is gated for the whole time a redeploy owns this project — the
    // reverse of the deploy pill disabling while a run is active. The two stay
    // in lockstep because every rebuild-flag transition routes through here.
    function setPagesRebuilding(active) {
        pagesRebuilding = active;
        if (active) writeActiveRedeploy(projectName, { startedAt: Date.now() });
        else clearActiveRedeploy(projectName);
        // Every redeploy transition (tap, poll-completed, poll-give-up, failure)
        // routes through here, so this is the single chokepoint that greys the
        // Run backlog / Run this entry controls for the redeploy's duration and
        // un-greys them the instant it settles.
        syncRunButtonsRedeployBlocked();
    }

    // Paint the pill for one of three states: 'idle' (quiet/healthy),
    // 'failure' (red), or 'deploying' (amber spinner). The label always reads
    // "Redeploy" except while deploying, and the pill is disabled mid-deploy so
    // a second publish can't be queued on top of the first.
    function renderDeployPill(state) {
        deployPill.className = 'todoMdViewerDeployPill todoMdViewerActionBtn todoMdViewerDeployPill--' + state;
        deployPill.innerHTML = '';
        const icon = document.createElement('span');
        icon.setAttribute('aria-hidden', 'true');
        if (state === 'deploying') {
            icon.className = 'todoMdViewerDeployPillSpinner';
        } else {
            icon.className = 'todoMdViewerDeployPillGlyph';
            icon.innerHTML = deployPillGlyph;
        }
        deployPill.appendChild(icon);
        const label = document.createElement('span');
        label.className = 'todoMdViewerDeployPillLabel';
        label.textContent = state === 'deploying' ? 'Deploying' : 'Redeploy';
        deployPill.appendChild(label);
        syncDeployPillEnabled(state);
    }

    // Reflect the deploy pill's disabled state, its run-blocked styling, and its
    // title/aria. The pill is disabled while a publish is in flight
    // (state === 'deploying') AND while a backlog run is active — a run that
    // merges kicks off its own Pages deploy, so a manual redeploy mid-run is
    // redundant. The run block uses `!!runPill && !isTerminalRunPill()`, so it
    // lifts the instant the run goes terminal (success/failure/timeout) rather
    // than when its pill is dismissed. Called with an explicit deploy state from
    // renderDeployPill, or with no argument from the run-pill lifecycle
    // (renderRunPill / restoreRunButton), in which case the current deploy state
    // is read back off the pill's class so the right per-state title is
    // restored. Guarded against a run being restored on mount before the pill is
    // built.
    function syncDeployPillEnabled(state) {
        if (!deployPill) return;
        if (!state) {
            if (deployPill.classList.contains('todoMdViewerDeployPill--deploying')) state = 'deploying';
            else if (deployPill.classList.contains('todoMdViewerDeployPill--failure')) state = 'failure';
            else state = 'idle';
        }
        const runActive = !!runPill && !isTerminalRunPill();
        const runBlocked = runActive && state !== 'deploying';
        deployPill.disabled = (state === 'deploying') || runActive;
        deployPill.classList.toggle('todoMdViewerDeployPill--runblocked', runBlocked);
        if (runBlocked) {
            deployPill.setAttribute('aria-label', 'Redeploy is unavailable while a backlog run is running');
            deployPill.title = 'Redeploy is unavailable while a backlog run is running';
        } else if (state === 'deploying') {
            deployPill.setAttribute('aria-label', 'Deploying the site');
            deployPill.title = 'A site publish is in progress';
        } else if (state === 'failure') {
            deployPill.setAttribute('aria-label', 'Redeploy the site — the last publish failed');
            deployPill.title = 'The last site publish failed — tap to redeploy';
        } else {
            deployPill.setAttribute('aria-label', 'Redeploy the site');
            deployPill.title = 'Redeploy the site';
        }
    }

    // Map a fetchPagesStatus result onto a pill state. A transient failure
    // (ok:false) leaves the current state untouched — never alarm on a blip.
    function applyPagesStatus(res) {
        if (!res || res.ok === false) return;
        // Remember the current/previous deploy's run id so a manual redeploy can
        // baseline against it and ignore that stale run until a new one appears.
        if (res.runId) lastPagesRunId = res.runId;
        if (res.status && res.status !== 'completed') {
            renderDeployPill('deploying');
        } else if (res.conclusion === 'failure') {
            renderDeployPill('failure');
        } else {
            renderDeployPill('idle');
        }
    }

    // Passive health refresh, called on mount and after each sync. Stands down
    // while a local redeploy is mid-poll so it can't overwrite the optimistic
    // "Deploying" state the rebuild flow owns.
    async function refreshPagesStatus() {
        if (pagesRebuilding) return;
        if (!target || !target.repo) return;
        const res = await fetchPagesStatus(target);
        if (pagesRebuilding) return; // a redeploy started while the probe was in flight
        applyPagesStatus(res);
    }

    // Poll the Worker's pages_status probe until the in-flight publish reports
    // completed, then settle the pill to neutral or red. Gives up after
    // PAGES_GIVE_UP_MS and falls back to a passive refresh.
    //
    // baselineRunId is the run id of the deploy that was current when the
    // redeploy was tapped. A fresh pages-build-deployment run takes ~10-20s to
    // register, so the first few ticks still see that baseline run — already
    // `completed` — and must NOT settle the pill: doing so drops it to idle while
    // the real redeploy is still queued. So long as the probe reports the
    // baseline run, hold the Deploying state and keep polling; only once a
    // genuinely-new run id appears does the normal completed-check settle it.
    // A null baseline (pages_status never carried a run id) falls back to the
    // old behavior — settle on the first completed run.
    function startPagesPoll(baselineRunId) {
        stopViewerPagesPoll();
        const startedAt = Date.now();
        viewerPagesPollInterval = setInterval(async function() {
            if (Date.now() - startedAt >= PAGES_GIVE_UP_MS) {
                stopViewerPagesPoll();
                setPagesRebuilding(false);
                refreshPagesStatus();
                return;
            }
            const res = await fetchPagesStatus(target);
            if (!res || res.ok === false) return; // transient — keep polling
            // The new publish hasn't registered yet — the probe is still seeing
            // the pre-redeploy run. Hold Deploying and keep polling; don't let its
            // stale `completed` settle the pill.
            if (baselineRunId && res.found && res.runId === baselineRunId) {
                renderDeployPill('deploying');
                return;
            }
            if (res.status === 'completed') {
                stopViewerPagesPoll();
                setPagesRebuilding(false);
                applyPagesStatus(res);
            }
            // Otherwise a publish is still in flight — hold the Deploying state.
        }, PAGES_POLL_INTERVAL_MS);
    }

    // Start the ambient health poll for the card's lifetime. Mirrors
    // startServerRunPoll: it re-reads the latest publish status on a slow
    // cadence and repaints the pill, so a deploy that fails (or starts) while
    // the viewer is already open surfaces within one interval. refreshPagesStatus
    // early-returns while a local redeploy owns the poll, so this never stomps
    // the optimistic Deploying state.
    function startPagesHealthPoll() {
        stopPagesHealthPoll();
        viewerPagesHealthInterval = setInterval(refreshPagesStatus, PAGES_HEALTH_INTERVAL_MS);
    }

    // Tap handler: re-trigger the Pages publish, flip to the optimistic
    // "Deploying" state, then poll until it settles.
    async function requestPagesRedeploy() {
        if (pagesRebuilding) return;
        if (!target || !target.repo) return;
        setPagesRebuilding(true);
        renderDeployPill('deploying');
        const res = await requestPagesRebuild(target);
        if (!res || res.ok === false) {
            showInjectToast('Redeploy failed — ' + ((res && res.reason) || 'unknown error'), 'error');
            setPagesRebuilding(false);
            refreshPagesStatus();
            return;
        }
        showInjectToast('Redeploy dispatched');
        // Baseline against the run that was current at tap time so the poll can
        // ignore it until the new publish registers (falls back to the old
        // settle-on-first-completed behavior when no run id was ever seen).
        startPagesPoll(lastPagesRunId);
    }

    deployPill.addEventListener('click', function(event) {
        event.stopPropagation();
        requestPagesRedeploy();
    });
    // Paint the initial idle content (glyph + "Redeploy" label) synchronously so
    // the pill reads correctly before the first pages_status probe resolves. The
    // mount runSync() then settles it to the real deploy health.
    renderDeployPill('idle');

    async function runBacklog() {
        if (runBacklogBtn.disabled) return;
        // Per-project single-run guard: refuse a dispatch when this project
        // already has a run in flight (from any device), or a manual redeploy: a
        // merged run kicks off its own deploy, so the two must never overlap.
        const lock = describeProjectRunLock(projectName);
        if (lock) {
            showInjectToast(lock);
            return;
        }
        runBacklogBtn.disabled = true;
        runBacklogBtn.classList.add('todoMdViewerRunBtn--loading');
        let dispatchedId = null;
        try {
            const correlationId =
                (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
                    ? crypto.randomUUID()
                    : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
            const res = await dispatchRun({
                mode: 'backlog',
                correlationId: correlationId,
                target: target,
            });
            if (res.ok) {
                dispatchedId = correlationId;
                const dispatchedAt = Date.now();
                // Persist the run under this project's key so the pill can
                // re-attach after a project switch or full reload.
                writeActiveRun(projectName, {
                    correlationId: correlationId,
                    project: projectName,
                    target: target ? { repo: target.repo, file_path: target.file_path } : null,
                    dispatchedAt: dispatchedAt,
                });
                // Same correlation id, second surface: give the chat sheet's
                // Runs tab a live QUEUED row for this dispatch too, so a run
                // started here is visible there while it's in flight instead of
                // appearing only once its entry is checked off. Label that row
                // with the task row the dispatch came from — the same name
                // handed over as `project` — so concurrent backlog runs across
                // projects stay tellable apart.
                trackDispatchedRun({
                    correlationId: correlationId,
                    title: backlogRunTitle(projectName),
                    repo: target ? target.repo : null,
                    project: projectName,
                    dispatchedAt: dispatchedAt,
                    // A backlog dispatch names no entry — the routine picks the
                    // task itself — so hand the tracker the TODO.md body as it
                    // stands at dispatch: once the run lands, diffing it
                    // against main reveals which entry got checked off, and the
                    // row can show that entry's real title in place of the
                    // task row's name.
                    todoSnapshot: card.dataset.content || '',
                });
                showInjectToast('Backlog run dispatched');
            } else {
                toastRunNotStarted(res);
            }
        } finally {
            runBacklogBtn.disabled = false;
            runBacklogBtn.classList.remove('todoMdViewerRunBtn--loading');
            // On a successful dispatch, swap the button for the status pill
            // and begin polling with the same correlation id.
            if (dispatchedId) startRunPill(dispatchedId);
        }
    }

    runBacklogBtn.addEventListener('click', runBacklog);

    // Dispatch an entry-mode run for a single resolved TODO.md entry id and
    // hand it to the same header pill the Run backlog button drives. The
    // guards, the dispatch and the bookkeeping live in the shared
    // dispatchEntryRun (which the post-inject prompt calls too); what stays
    // here is this button's own in-flight styling plus the pill start.
    async function runEntry(entryId, btn) {
        if (!entryId) return;
        if (btn && btn.disabled) return;
        if (btn) {
            btn.disabled = true;
            btn.classList.add('todoMdViewerRunEntryBtn--loading');
        }
        let dispatchedId = null;
        try {
            const res = await dispatchEntryRun({
                entryId: entryId,
                projectName: projectName,
                target: target,
                title: runEntryTitle(btn),
            });
            // A run waiting behind another leaves the pill to that one.
            if (res.ok && !res.waiting) dispatchedId = res.correlationId;
        } finally {
            if (btn) {
                btn.classList.remove('todoMdViewerRunEntryBtn--loading');
                btn.disabled = false;
            }
            syncRunEntryButtonsDisabled();
            if (dispatchedId) startRunPill(dispatchedId);
        }
    }

    function applyExpandedHeight() {
        if (!card.classList.contains('todoMdViewerCard--expanded')) {
            body.style.height = '';
            body.style.minHeight = '';
            body.style.maxHeight = '';
            return;
        }
        const mainListDiv = document.getElementById('mainList');
        if (!mainListDiv) return;
        const mainListRect = mainListDiv.getBoundingClientRect();
        const headerRect = header.getBoundingClientRect();
        // The card sits inside #mainList (overflow-y: auto). The expanded
        // body's height needs to be the vertical room left between the
        // header's bottom edge and the bottom of the mainList viewport —
        // not relying on flex-grow, since #mainList is a CSS grid and the
        // card's chain doesn't propagate a flex height.
        const bottomGap = 16;
        const available = mainListRect.bottom - headerRect.bottom - bottomGap;
        const fallback = 240;
        // Hug the content rather than stamping a hard height: clear the height so
        // the body is sized by its content, set a floor so a nearly-empty backlog
        // doesn't collapse the card to a header sliver (and so it doesn't visibly
        // resize on every check-off), and set the room as a ceiling so the body
        // scrolls internally once the content genuinely exceeds the space.
        body.style.height = '';
        body.style.minHeight = '120px';
        body.style.maxHeight = Math.max(fallback, available) + 'px';
    }

    function applyCollapsedState(collapsed) {
        card.classList.toggle('collapsed', !!collapsed);
        if (collapsed) {
            collapseBodyBtn.innerHTML = bodyCollapsedGlyph;
            collapseBodyBtn.setAttribute('aria-label', 'Expand panel');
            collapseBodyBtn.title = 'Expand panel';
        } else {
            collapseBodyBtn.innerHTML = bodyExpandedGlyph;
            collapseBodyBtn.setAttribute('aria-label', 'Collapse panel');
            collapseBodyBtn.title = 'Collapse panel';
        }
    }

    collapseBodyBtn.addEventListener('click', function() {
        const willBeCollapsed = !card.classList.contains('collapsed');
        applyCollapsedState(willBeCollapsed);
        // When uncollapsing, also fill the body to the bottom of #mainList
        // by applying the --expanded class that applyExpandedHeight keys off.
        // When collapsing, remove the class so applyExpandedHeight clears
        // the inline height.
        card.classList.toggle('todoMdViewerCard--expanded', !willBeCollapsed);
        applyExpandedHeight();
    });

    applyCollapsedState(true);

    // ── Anchor-to-entry support for the tasks-surface REVIEW badge ──
    // main.js registers an open handler on todoStatus that reaches the mounted
    // card through the module-level openViewerAnchoredToEntry, which calls this
    // closure. It lives here (not at module scope) because the expand path uses
    // the per-card applyCollapsedState / applyExpandedHeight closures. A pending
    // id defers the scroll when the body is still loading; renderContent flushes
    // it once the rendered rows exist.
    let pendingAnchorEntryId = null;

    function findEntryRow(entryId) {
        if (!entryId) return null;
        const rendered = body.querySelector('.todoMdViewerRendered');
        if (!rendered) return null;
        // Marker ids are generated UUIDs (hex + hyphen), safe in an attribute
        // selector; guard against a malformed id throwing all the same.
        try {
            return rendered.querySelector(
                '.todoMdViewerCheckRow[data-entry-id="' + entryId + '"]');
        } catch (e) { return null; }
    }

    function flashAnchorRow(rowEl) {
        if (!rowEl) return;
        const CLS = 'todoMdViewerCheckRow--anchorFlash';
        rowEl.classList.remove(CLS);
        // Force a reflow so re-adding the class restarts the animation when the
        // same entry is re-anchored.
        void rowEl.offsetWidth;
        rowEl.classList.add(CLS);
        rowEl.addEventListener('animationend', function onEnd() {
            rowEl.classList.remove(CLS);
            rowEl.removeEventListener('animationend', onEnd);
        });
    }

    function scrollToEntry(entryId) {
        const rowEl = findEntryRow(entryId);
        if (!rowEl) return false;
        // The test environment stubs scrollIntoView; guard the capability so a
        // missing implementation degrades to no scroll rather than throwing.
        if (typeof rowEl.scrollIntoView === 'function') {
            try { rowEl.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
            catch (e) { try { rowEl.scrollIntoView(); } catch (_) { /* ignore */ } }
        }
        flashAnchorRow(rowEl);
        return true;
    }

    function flushPendingAnchor() {
        if (!pendingAnchorEntryId) return;
        if (scrollToEntry(pendingAnchorEntryId)) pendingAnchorEntryId = null;
    }

    card.__anchorToEntry = function(entryId) {
        // Desktop inline: the card sits collapsed in #mainList until opened, so
        // expand it (un-collapse + fill height) BEFORE scrolling —
        // applyExpandedHeight must settle first or the scroll lands at the wrong
        // offset. On mobile the card is hosted full-height in the bottom sheet
        // (moved out of #mainList, where the collapse rule no longer applies), so
        // skip the inline expand there.
        const inMainList = card.parentNode && card.parentNode.id === 'mainList';
        if (inMainList && card.classList.contains('collapsed')) {
            applyCollapsedState(false);
            card.classList.add('todoMdViewerCard--expanded');
            applyExpandedHeight();
        }
        // Entry rows only exist on the rendered tab.
        if (viewerActiveTab !== 'rendered') applyTab('rendered');
        // The body may still be loading (card just mounted) — defer to the next
        // render, which flushes the pending anchor once the rows exist.
        if (!scrollToEntry(entryId)) pendingAnchorEntryId = entryId;
    };
    card.__flushPendingAnchor = flushPendingAnchor;

    // Mobile: tapping the card body anywhere outside its own buttons /
    // tabs opens the viewer in a slide-up bottom sheet. The inline card
    // is cramped on touch — the sheet hosts the same card (DOM move,
    // preserving all the listeners wired above) so tabs, Sync, and the
    // expand toggle keep working inside the sheet. The mobile-sheet
    // machinery lives in main.js, which registers the handler via
    // setViewerCardTapHandler — keeping this wiring here without a
    // circular import back into main.js.
    card.addEventListener('click', function(event) {
        if (viewerCardTapHandler) viewerCardTapHandler(card, event);
    });

    detachViewerResizeHandler();
    viewerResizeHandler = function() {
        // In the detail pane the pane's own flex sizing owns the body height;
        // running applyExpandedHeight here would stamp a stale #mainList-relative
        // height straight back onto the body on every resize. Skip it there — the
        // computed height is only for the in-list card. refreshViewerExpandedHeight
        // carries the same guard.
        if (isViewerCardInPane()) return;
        if (card.classList.contains('todoMdViewerCard--expanded')) {
            applyExpandedHeight();
        }
    };
    window.addEventListener('resize', viewerResizeHandler);

    // True while the mounted pill is in a terminal state (success / failure /
    // timeout). Those states clear the project's run entry themselves and then
    // linger (auto-dismiss on success, tap-to-dismiss otherwise), so an
    // external clear event must not tear them down early.
    function isTerminalRunPill() {
        if (!runPill) return false;
        return runPill.classList.contains('todoMdViewerRunPill--success') ||
            runPill.classList.contains('todoMdViewerRunPill--failure') ||
            runPill.classList.contains('todoMdViewerRunPill--timeout');
    }

    // React to run state written/cleared elsewhere (notably a chat-shipped run
    // for the project this card is showing). A write attaches the pill if one
    // isn't already up; a clear restores the button when a still-live pill is
    // mounted. Changes for other projects are ignored.
    viewerActiveRunChangeHandler = function(event) {
        const changed = event && event.detail ? event.detail.project : '';
        if (changed !== projectName) return;
        const rec = readActiveRun(projectName);
        if (rec) {
            // A local run takes over even from a server-driven pill, so the
            // cross-device "Running…" upgrades into the rich local lifecycle.
            if (!runPill || serverDrivenPill) startRunPill(rec.correlationId);
        } else if (runPill && !isTerminalRunPill()) {
            restoreRunButton();
            // The local record cleared — re-probe the server signal so a run
            // still in flight elsewhere keeps the pill up instead of flashing
            // back to the button for one interval.
            pollServerRunSignal();
        }
    };
    document.addEventListener(ACTIVE_RUN_CHANGE_EVENT, viewerActiveRunChangeHandler);

    // Cross-surface acknowledgement sync: the tasks-surface REVIEW badge stamps
    // its acknowledgement and emits TODO_RUN_STATUS_EVENT. Reconcile the amber
    // shipped-but-unreviewed treatments in place (no full body rebuild) so a
    // card mounted alongside the row drops the amber flag + Acknowledge pill for
    // any entry that is now reviewed. The viewer's own Acknowledge tap emits the
    // same event, but it has already de-flagged its row, so this handler no-ops
    // for that path.
    viewerReviewSyncHandler = function() {
        const rows = card.querySelectorAll('.todoMdViewerCheckRow--review');
        let changed = false;
        rows.forEach(function(row) {
            const pill = row.querySelector('.todoMdViewerAckEntryBtn');
            const eid = pill && pill.dataset.entryId;
            if (!eid || isViewerEntryUnreviewed(eid)) return;
            row.classList.remove('todoMdViewerCheckRow--review');
            if (pill.parentNode) pill.parentNode.removeChild(pill);
            changed = true;
        });
        if (changed) applyShowCompletedState();
        // Keep the rail strip's "✓ Accept N" count in step with acknowledgements,
        // which move a task out of PHASE.ACCEPT.
        const strip = document.getElementById('todoMdViewerStrip');
        if (strip) paintViewerStripReview(strip, projectName);
    };
    document.addEventListener(TODO_RUN_STATUS_EVENT, viewerReviewSyncHandler);

    // Repaint the strip's review count on realtime queue pushes too — a task that
    // ships from another device enters PHASE.ACCEPT via an agent_queue change with
    // no local TODO_RUN_STATUS_EVENT. Unsubscribed with the card on teardown.
    if (viewerQueueChangeUnsub) {
        try { viewerQueueChangeUnsub(); } catch (e) { /* already gone */ }
    }
    viewerQueueChangeUnsub = onQueueChange(function() {
        const strip = document.getElementById('todoMdViewerStrip');
        if (strip) paintViewerStripReview(strip, projectName);
    });

    // Re-attach an in-flight run's pill if one is tracked for THIS project and
    // hasn't resolved yet. This fires on every card mount — both project
    // switches and a full page reload — so the run's tracking survives
    // navigation. readActiveRun is keyed by project, so runs launched from
    // other projects never surface here, and a stale (aged-out) record is
    // cleared rather than re-attached. startRunPill reads the persisted
    // dispatch timestamp for the give-up clock and polls once immediately, so
    // an already-finished run lands on its terminal state without flashing
    // "running".
    const activeRun = readActiveRun(projectName);
    if (activeRun) {
        startRunPill(activeRun.correlationId);
    }

    // Begin the ambient cross-device run probe for this project's repo. It runs
    // for the card's whole lifetime (not just while a local run is tracked), so
    // a run started on another device lights up the Running pill within one
    // interval and self-clears when the run completes. When a local run is
    // active the probe stands down and the local lifecycle owns the pill.
    startServerRunPoll();

    // Kick off the initial fetch — the card mounts with the cached
    // timestamp in the header and a "Loading…" body, then the body fills
    // in (or flips to an inline error) when the Worker responds.
    runSync();

    // Begin the ambient Pages health poll for this card's lifetime, so a deploy
    // that fails while the viewer stays open turns the Redeploy pill red on its
    // own (~30s) without waiting for a manual Sync. The mount runSync() already
    // did the first health read; this keeps it fresh from here on.
    startPagesHealthPoll();

    // Paint the Run backlog / Run this entry controls greyed if this project is
    // already mid-redeploy at mount time: this card heard no change event for it,
    // so it would otherwise render the buttons ungreyed.
    syncRunButtonsRedeployBlocked();

    return card;
}

function updateTodoMdViewerCard() {
    const mainListDiv = document.getElementById('mainList');
    if (!mainListDiv) return;

    const projectName = activeProjectNameForViewer();
    // Resolve the card wherever it lives — in-list on mobile, or relocated into the
    // detail pane on desktop — so the reconcile still finds it after a desktop
    // placement moved it out of #mainList.
    const existing = document.getElementById('todoMdViewerCard');

    if (!projectName) {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        removeViewerRailStrip();
        detachViewerResizeHandler();
        viewerActiveProject = null;
        return;
    }

    // Offline (no-account) mode has no TODO.md to read, so no card mounts.
    const targetId = hasAccount() ? listLogic.getProjectTargetId(projectName) : null;
    const target = targetId ? findTargetById(targetId) : null;

    if (!target) {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        removeViewerRailStrip();
        detachViewerResizeHandler();
        viewerActiveProject = null;
        return;
    }

    if (existing && existing.dataset.projectName === projectName) {
        placeViewerCard(existing, mainListDiv);
        return;
    }

    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    // A fresh card carries fresh action controls in its meta group; drop the old
    // strip (which holds the previous card's now-orphaned actions) so a new one is
    // built for this card.
    removeViewerRailStrip();
    const card = buildTodoMdViewerCard(projectName, target);
    placeViewerCard(card, mainListDiv);
    viewerActiveProject = projectName;
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    document.addEventListener('mainListRendered', function() {
        try { updateTodoMdViewerCard(); }
        catch (e) { console.warn('[mainListRendered] viewer update failed:', e); }
    });
}
