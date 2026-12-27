// Single source of truth for a task row's pipeline phase.
//
// A task row used to compute its pipeline state in two independent places —
// the status badge resolved shipped-and-unreviewed to decide whether to render
// `⌁ REVIEW`, and the run glyph separately resolved shipped/pending to pick its
// icon. Both read the same underlying facts through different code paths, so
// they could drift and visibly duplicated (an unreviewed row showed the amber
// REVIEW badge AND the green shipped check at once, marking one fact twice).
//
// `derivePhase(item)` collapses both decisions into ONE phase per item so both
// surfaces read from the same result. It is deliberately kept in its own module,
// consumed only by the row layer (`toDoRow.js`): it imports `resolveEntryRunState`
// from `inject.js`, reads the in-memory item's acknowledgement stamp, and reads
// the shared agent-queue cache (`getQueueRowForTodo`) — none of those touch the
// row layer, so a module the row layer consumes stays acyclic. Do NOT import this
// module from `todoStatus.js` or `inject.js`; that would recreate the import
// cycle those files are structured to avoid.
//
// The phase vocabulary has no `'run'` phase. Per-entry run state is not tracked on
// task rows, so `derivePhase` never reaches for the Worker `active_runs` probe or
// `runState.js` to synthesize one. The user-blocking values beyond the four pipeline
// phases are `'asking'`, `'drafted'`, `'held'`, `'stuck'`, and `'mockup'` — all states
// that live on the triage `agent_queue` rather than the marker pipeline. `'asking'` is a linked queue row parked in `needs_words`
// (triage has a pending question); `'drafted'` is a linked queue row in `drafted`
// whose landed draft the user has not yet looked at (`!item.draftSeenAt`);
// `'held'` is a linked queue row in `no_change` that has a pull request link — a run
// that finished and left its pull request open for the user to merge;
// `'stuck'` is any other linked queue row in `failed` or `no_change` — a run that broke
// or completed without changing anything; `'mockup'` is a linked queue row parked in
// `needs_mockup` — the run is waiting on a mockup decision that happens on the
// Agent board. All five are triage-queue facts, not pipeline facts, so they
// outrank the four marker-derived phases when they apply (a failed run usually
// leaves its entry unchecked, which would otherwise read as DRAFT). They are
// mutually exclusive but for `held`, which is checked ahead of `stuck`.

import { resolveEntryRunState } from './inject.js';
import { getQueueRowForTodo, getQueueRowForTodoAnywhere } from './agentQueueStore.js';


// The pipeline phases a task row can occupy, exported so both the badge and the
// glyph key off the same constants rather than re-hardcoding the strings.
//   'none'  — no entry id, or the marker is absent from every cached TODO.md
//   'draft' — the marker is present in TODO.md but its entry is still unchecked
//   'accept'— the marker sits on a CHECKED entry that has NOT been acknowledged
//   'done'  — the marker sits on a CHECKED entry that HAS been acknowledged
//   'asking'— the item's linked agent_queue row is in `needs_words`: triage has a
//             pending question. Outranks the four above; independent of the marker.
//   'drafted'— the item's linked agent_queue row is in `drafted` and its landed
//             draft has not been looked at yet (`!item.draftSeenAt`): the derived
//             entry is sitting unread. Outranks the four marker-derived phases;
//             `asking` outranks it. Independent of the marker.
//   'held'  — the item's linked agent_queue row is in `no_change` and has a `pr_url`:
//             the run finished and its pull request is open, waiting on a merge.
//             Checked ahead of `stuck`. Clears when the row settles to shipped, or
//             falls back to `stuck` when the link is cleared.
//   'stuck' — the item's linked agent_queue row is in `failed` or `no_change`: the
//             run broke, or completed and merged nothing. Outranks every
//             marker-derived phase (a failed run usually leaves its entry
//             unchecked, which would otherwise read as DRAFT). Independent of the
//             marker; clears when the queue row leaves failed/no_change.
//   'mockup'— the item's linked agent_queue row is in `needs_mockup`: the run is
//             parked waiting on a mockup decision (the choose-a-variant flow lives
//             on the Agent board). Outranks the marker-derived phases like the
//             other queue states. Independent of the marker; clears when the queue
//             row leaves needs_mockup (a mockup is chosen or the row re-triaged).
//   'running'— the item's linked agent_queue row is in `dispatched` or `running`:
//             an agent-dispatched run is in flight. Like the other queue-derived
//             states it outranks the marker-derived phases (a dispatched run's
//             injected marker would otherwise read as DRAFT), but it is NOT a
//             blocked-on-you state — a run in flight is waiting on the agent, not
//             the user — so it stays out of `isBlockedPhase` and out of the rail
//             vocabulary, resolving to its underlying DRAFT stage there. It ranks
//             BELOW asking/drafted/held/stuck/mockup so those user-blocking states keep
//             winning, and above the marker phases. It exists so the desktop queue
//             rail's RUNNING filter can isolate in-flight runs; it is blind to
//             backlog runs, which are per-file and can't be attributed to a row.
export const PHASE = Object.freeze({
    NONE: 'none',
    DRAFT: 'draft',
    ACCEPT: 'accept',
    DONE: 'done',
    ASKING: 'asking',
    DRAFTED: 'drafted',
    HELD: 'held',
    STUCK: 'stuck',
    MOCKUP: 'mockup',
    RUNNING: 'running',
});


// Resolve a single item to exactly one pipeline phase. Synchronous by contract:
// every call site is on the render path and cannot await — `getQueueRowForTodo`
// reads the shared agent-queue cache synchronously, `resolveEntryRunState` reads
// the shared marker cache synchronously, and the acknowledgement check reads the
// in-memory item's own `entryReviewedAt` stamp. `asking` is checked first because
// a pending triage question outranks the marker-derived phases; `drafted` is
// checked next (a landed-but-unread draft, `!item.draftSeenAt`) so it too outranks
// the marker phases while yielding to `asking`; `held` (a `no_change` queue row with
// a pull request link), `stuck` (any other `failed`/`no_change` queue row) and `mockup` (a `needs_mockup` queue row) are checked alongside them,
// above the `entryId` guard, so a broken run or a mockup-parked run outranks the
// DRAFT its still-unchecked entry would otherwise read as. An acknowledgement stamp
// (`item.entryReviewedAt`) is then checked as its own terminal DONE gate: because
// acknowledging is only reachable from ACCEPT — which already requires shipped-ness —
// a review stamp is sufficient proof the task shipped, so it resolves DONE even when
// neither `shippedAt` nor a surviving marker does (tasks acknowledged before the
// stamp existed, or whose markers `clear all entries` destroyed). A database-recorded
// ship (`item.shippedAt`) is checked next, ahead of the marker: once set it resolves
// the terminal phase from the row itself — accept (unreviewed) / done (reviewed) —
// so the state survives a TODO.md rewrite. The remaining mapping mirrors the
// three-way run state resolver as the FALLBACK for pre-stamp ships — 'pending' →
// draft, 'shipped' splits on the acknowledgement stamp into accept (unreviewed) or
// done (reviewed), and both the falsy-id and cache-miss cases collapse to 'none'.
//
// `queueRowFor` finds the item's queue row. The default knows only the selected
// project's rows, which is all the row layer ever asks about.
export function derivePhase(item, queueRowFor = getQueueRowForTodo) {
    if (!item) return PHASE.NONE;
    const queueRow = item.id ? queueRowFor(item.id) : null;
    if (queueRow && queueRow.state === 'needs_words') return PHASE.ASKING;
    if (queueRow && queueRow.state === 'drafted' && !item.draftSeenAt) return PHASE.DRAFTED;
    if (queueRow && queueRow.state === 'no_change' && queueRow.pr_url) return PHASE.HELD;
    if (queueRow && (queueRow.state === 'failed' || queueRow.state === 'no_change')) return PHASE.STUCK;
    if (queueRow && queueRow.state === 'needs_mockup') return PHASE.MOCKUP;
    // Above the marker-derived phases, or an in-flight run would read as DRAFT.
    if (queueRow && (queueRow.state === 'dispatched' || queueRow.state === 'running')) return PHASE.RUNNING;
    if (item.entryReviewedAt) return PHASE.DONE;
    if (item.shippedAt) {
        return item.entryReviewedAt ? PHASE.DONE : PHASE.ACCEPT;
    }
    if (!item.entryId) return PHASE.NONE;
    const runState = resolveEntryRunState(item.entryId);
    if (runState === 'pending') return PHASE.DRAFT;
    if (runState === 'shipped') {
        return item.entryReviewedAt ? PHASE.DONE : PHASE.ACCEPT;
    }
    return PHASE.NONE;
}


// The set of phases that mean a task is genuinely blocked on the user: ACCEPT
// (shipped but unacknowledged — derivePhase never returns ACCEPT once a review
// stamp is set, because `entryReviewedAt` is now an independent terminal gate
// checked ahead of both the `shippedAt` and marker branches: a review stamp is
// sufficient proof of shipping on its own, so any reviewed task resolves DONE
// before either ACCEPT branch is reached, and no extra unreviewed check is needed
// here), ASKING (a parked triage question), and DRAFTED (a landed draft
// not yet looked at). This is the single definition of the blocked set — the
// status filter's blocked-on-you toggle reads it rather than inlining the
// phases, so a further blocked state later lands in exactly one place. STUCK (a
// broken or no-change run) joins the amber three: it too is genuinely blocked on
// the user, even though it paints in danger red rather than amber on the row.
// MOCKUP (a `needs_mockup` run awaiting a mockup decision) joins them as a fifth
// amber "waiting on you" state — the decision lives on the Agent board, but the
// task is just as blocked, so the chip counts it alongside the others. HELD (a run
// whose open pull request waits on a merge) is blocked on the user too.
export function isBlockedPhase(phase) {
    return phase === PHASE.ACCEPT || phase === PHASE.ASKING
        || phase === PHASE.DRAFTED || phase === PHASE.STUCK
        || phase === PHASE.MOCKUP || phase === PHASE.HELD;
}


// How many of a project's items are ready to run: titled, not checked off, and in
// DRAFT. The same rule as the task filter's unrun count, read from the items rather
// than the rows on screen, so it also answers for a project that is not open.
export function countReadyItems(items) {
    return (items || []).filter(function(item) {
        return !!item.tit && !item.completed
            && derivePhase(item, getQueueRowForTodoAnywhere) === PHASE.DRAFT;
    }).length;
}


// A project's injected items whose last run waits on the user: its pull request is
// open, or it failed or merged nothing. The same rule as the task filter's held and
// stuck lists, and like the count above it also answers for a project that is not open.
export function listWaitingItems(items) {
    return (items || []).filter(function(item) {
        if (!item.tit || !item.entryId || item.completed) return false;
        const phase = derivePhase(item, getQueueRowForTodoAnywhere);
        return phase === PHASE.HELD || phase === PHASE.STUCK;
    });
}


// A project's injected items that shipped and wait on the user's Accept. The same rule
// as the task filter's Accept all, and like the two above it also answers for a project
// that is not open.
export function listReviewItems(items) {
    return (items || []).filter(function(item) {
        return !!item.tit && !!item.entryId && !item.completed
            && derivePhase(item, getQueueRowForTodoAnywhere) === PHASE.ACCEPT;
    });
}


// ── PHASE RAIL VOCABULARY ────────────────────────────────────────────────
// The read-only phase rail (currently rendered in the mobile description-editor
// modal) shows the pipeline as four ordered nodes and highlights the one a task
// occupies. These two exports are its single source of truth so any surface that
// grows a rail later — e.g. the desktop `#descSibling` panel — reuses the same
// vocabulary and order rather than defining a second copy that could drift.
//
// PHASE_RAIL_ORDER is the left → right node order. It intentionally lists only
// the FOUR pipeline phases, not the queue-derived states (`asking`, `drafted`,
// `held`, `stuck`, `mockup`, `running`): those are triage-queue facts, not pipeline nodes, so they
// have no rail node of their own — a rail renderer resolves each to its underlying
// pipeline stage rather than inventing an extra node. There is
// deliberately no RUN node: per-row run state is not tracked, and a permanently
// empty node reads worse than no node.
export const PHASE_RAIL_ORDER = Object.freeze([
    PHASE.NONE, PHASE.DRAFT, PHASE.ACCEPT, PHASE.DONE,
]);

// The short uppercase display label each rail node shows. Keyed by the same
// phase values derivePhase returns so a renderer can map a derived phase straight
// to its node label.
export const PHASE_RAIL_LABELS = Object.freeze({
    [PHASE.NONE]: 'IDEA',
    [PHASE.DRAFT]: 'DRAFT',
    [PHASE.ACCEPT]: 'REVIEW',
    [PHASE.DONE]: 'DONE',
});
