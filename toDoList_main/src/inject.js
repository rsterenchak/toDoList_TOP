// Inject to TODO.md — sends a todo's description to a user-configured
// Cloudflare Worker that appends it as a new entry to TODO.md in this repo.
//
// Worker URL and shared secret are per-device, stored in localStorage and
// configured via the Inject settings modal (opened from the ghost menu's
// "Configure inject" row). Once configured, each todo's expanded
// description panel renders an "Inject to TODO.md" button that POSTs the
// description verbatim, stamps `injectedAt` on the todo, and persists.

import { showConfirmModal } from './modals.js';
import { listLogic } from './listLogic.js';
import { supabase } from './supabaseClient.js';
import { isMobileViewport } from './viewport.js';
import { setShippedMarkerRefresher, setDispatchReconcilerDeps, setAgentAvailabilityDeps } from './agentQueueStore.js';
import { setPublishedRelay } from './publishedBase.js';
import { getEntryScreenshot, hasScreenshotLine, clearStagedScreenshot } from './entryScreenshot.js';
import { createUnattendedTags } from './unattendedTag.js';

const URL_KEY              = 'todoapp_injectWorkerUrl';
const SECRET_KEY           = 'todoapp_injectSharedSecret';
const LAST_TESTED_KEY      = 'todoapp_injectLastTestedAt';
const LAST_RESULT_KEY      = 'todoapp_injectLastTestResult';
const LAST_TESTED_NICK_KEY = 'todoapp_injectLastTestedNickname';
const ONBOARD_RUNS_KEY     = 'todoapp_injectOnboardRuns';
const TARGETS_KEY          = 'todoapp_injectTargets';

// Module-level cache populated on app boot via initInjectConfig.
let cachedUrl = '';
let cachedSecret = '';

// Targets cache populated while the settings modal is open. Re-fetched
// after any add/edit/delete so the list always reflects DB state. No
// realtime subscription — at this scale a refetch is cheap and avoids
// extra wiring.
let cachedTargets = [];
// Whose rows those are, null when that isn't known, and whether they are a list at
// all: false until a read has ended well or the saved list has been taken.
let cachedTargetsUserId = null;
let targetsKnown = false;

// Each allowlisted repo's registry `purpose`, keyed by lowercased repo slug, as
// reported by the Worker's `repos` route. Purpose has only ever travelled
// outbound from the client — onboardRepo / preflightRepo send it and nothing
// read it back — so no descriptor downstream could tell an assignment repo from
// a personal one. The coverage surface needs exactly that, since an assignment
// repo's context lives in `assignment.md` and a personal repo's in `project.md`.
// Null until the first fetch resolves, so a failed fetch simply retries on the
// next targets load rather than caching an empty answer.
let cachedRepoPurposes = null;
let repoPurposesInFlight = null;

export function initInjectConfig() {
    try {
        cachedUrl    = localStorage.getItem(URL_KEY)    || '';
        cachedSecret = localStorage.getItem(SECRET_KEY) || '';
    } catch (e) { /* private mode */ }
    loadOnboardRuns();
}

export function isInjectConfigured() {
    return !!(cachedUrl && cachedSecret);
}

function saveInjectConfig(url, secret) {
    cachedUrl    = url    || '';
    cachedSecret = secret || '';
    try {
        if (cachedUrl)    localStorage.setItem(URL_KEY, cachedUrl);
        else              localStorage.removeItem(URL_KEY);
        if (cachedSecret) localStorage.setItem(SECRET_KEY, cachedSecret);
        else              localStorage.removeItem(SECRET_KEY);
    } catch (e) { /* private mode */ }
    // Let inject-dependent UI (e.g. the sidebar project-row thunderbolt
    // indicators) refresh live on save/clear without a page reload.
    try {
        document.dispatchEvent(new CustomEvent('injectConfigChanged'));
    } catch (e) { /* non-DOM context */ }
}

function readLastTest() {
    try {
        const ts = parseInt(localStorage.getItem(LAST_TESTED_KEY) || '0', 10);
        const result = localStorage.getItem(LAST_RESULT_KEY) || '';
        const nickname = localStorage.getItem(LAST_TESTED_NICK_KEY) || '';
        return {
            ts: isNaN(ts) ? 0 : ts,
            result: result,
            nickname: nickname,
        };
    } catch (e) { return { ts: 0, result: '', nickname: '' }; }
}

function writeLastTest(result, nickname) {
    try {
        localStorage.setItem(LAST_TESTED_KEY, String(Date.now()));
        localStorage.setItem(LAST_RESULT_KEY, result || '');
        if (nickname) {
            localStorage.setItem(LAST_TESTED_NICK_KEY, nickname);
        } else {
            localStorage.removeItem(LAST_TESTED_NICK_KEY);
        }
    } catch (e) { /* private mode */ }
}


// ── TOAST ──
// Self-contained mirror of the jsonImportExport.js pattern. A single toast
// node is reused — any prior one is yanked before the new one appears.
export function showInjectToast(message, variant) {
    const prior = document.getElementById('injectToast');
    if (prior && prior.parentNode) prior.parentNode.removeChild(prior);

    const toast = document.createElement('div');
    toast.id = 'injectToast';
    if (variant === 'error') toast.classList.add('injectToast--error');
    else                     toast.classList.add('injectToast--ok');
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(function() {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 4000);
}


// ── WORKER CALLS ──
// `opts.timeoutMs` (optional) bounds the request: an AbortController cancels the
// fetch once it elapses and the call throws an error flagged `timeout` (with the
// `timeoutMs` it waited), so a stalled Worker call settles instead of hanging
// forever. Callers that pass no `opts` get the bare, unbounded fetch as before.
export async function postToWorker(payload, opts) {
    if (!isInjectConfigured()) {
        const e = new Error('Not configured');
        e.notConfigured = true;
        throw e;
    }
    const token = await readSessionToken();
    const timeoutMs = (opts && typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0) ? opts.timeoutMs : 0;
    const controller = timeoutMs ? new AbortController() : null;
    const timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;
    let res;
    try {
        const init = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + cachedSecret,
            },
            body: JSON.stringify(payload),
        };
        if (token) init.headers['X-Supabase-Token'] = token;
        if (controller) init.signal = controller.signal;
        res = await fetch(cachedUrl, init);
    } catch (networkErr) {
        if (controller && controller.signal.aborted) {
            const e = new Error('Timed out');
            e.timeout = true;
            e.timeoutMs = timeoutMs;
            throw e;
        }
        const e = new Error('Network error');
        e.network = true;
        throw e;
    } finally {
        if (timer) clearTimeout(timer);
    }
    if (!res.ok) {
        const worker = await readWorkerError(res);
        const e = new Error(worker ? worker.message : 'HTTP ' + res.status);
        e.status = res.status;
        if (worker) {
            e.workerError = worker.message;
            if (worker.detail) e.workerDetail = worker.detail;
        }
        throw e;
    }
    try { return await res.json(); } catch (e) { return null; }
}

// The signed-in user's Supabase access token, or '' with no session. The Worker
// verifies it to gate its routes to admin accounts; the app never decides that
// itself, so a missing session (or a getSession that throws) just sends the
// request without the header. getSession refreshes an expiring token itself.
async function readSessionToken() {
    try {
        const result = await supabase.auth.getSession();
        const session = result && result.data && result.data.session;
        return (session && typeof session.access_token === 'string') ? session.access_token : '';
    } catch (e) {
        return '';
    }
}

// Every Worker route answers a failure with `json({ error, ...context }, status)`,
// so the body names the cause exactly ("Target not in allowlist") where the bare
// status does not. Read it here — the one wrapper every Worker call funnels
// through — and hand it to describeError. Some routes add a `detail` alongside
// (the upstream API's own text on the 502 paths), kept but truncated. A body that
// is absent, unparseable, or carries no `error` yields null so the caller falls
// back to the bare status: the raw text is never surfaced, since an opaque
// failure is likelier to be Cloudflare's HTML error page than the Worker's JSON,
// and dumping markup into the UI is worse than the status alone. Nothing reads
// the body on the failure path after this, so consuming the stream is safe.
const WORKER_DETAIL_MAX = 200;

async function readWorkerError(res) {
    let body = null;
    try {
        if (!res || typeof res.json !== 'function') return null;
        body = await res.json();
    } catch (e) { return null; }
    if (!body || typeof body !== 'object') return null;
    const message = typeof body.error === 'string' ? body.error.trim() : '';
    if (!message) return null;
    let detail = typeof body.detail === 'string' ? body.detail.trim() : '';
    if (detail.length > WORKER_DETAIL_MAX) detail = detail.slice(0, WORKER_DETAIL_MAX) + '…';
    return { message: message, detail: detail };
}

function describeError(e) {
    if (!e) return 'Unknown error';
    if (e.notConfigured) return 'Not configured';
    // The Worker's session gate: no signed-in user, or one that isn't an admin.
    if (e.status === 401 && e.workerError === 'Sign-in required') return 'Sign in to use this';
    if (e.status === 403 && e.workerError === 'Admin only') return "Your account isn't an admin";
    // The Worker's own `error` string leads and the status trails as secondary
    // detail, so a failure reads as its cause rather than as a number. The
    // status-only messages below apply only when the body carried no `error`.
    if (e.workerError) {
        let described = e.workerError + (e.status ? ' (' + e.status + ')' : '');
        if (e.workerDetail) described += ' — ' + e.workerDetail;
        return described;
    }
    if (e.status === 401) return '401 Unauthorized';
    if (e.status === 403) return '403 Forbidden';
    if (e.status && e.status >= 500) return 'Server error ' + e.status;
    if (e.status) return 'HTTP ' + e.status;
    if (e.timeout) return 'Timed out after ' + Math.round((e.timeoutMs || 0) / 1000) + 's';
    if (e.network) return 'Network error';
    return e.message || 'Unknown error';
}

// Mint a stable entry id. Prefers crypto.randomUUID with a Date.now()+random
// fallback for environments without it. Shared by the inject button and the
// Claude sheet's author flow so both stamp ids the Worker's dedup-by-id and
// the routine's entry-mode lookup can rely on.
export function mintEntryId() {
    return (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
}

// Trail an entry's text with the `<!-- id: <id> -->` marker. Marker format is
// exactly one space each side of the id to match the Worker, the routine's
// entry-mode lookup, and TODO_MD_ID_MARKER_RE in main.js. The source text is
// never mutated — trailing whitespace is trimmed only on the returned copy.
export function embedEntryMarker(text, id) {
    return String(text || '').replace(/\s+$/, '') + '\n  <!-- id: ' + id + ' -->';
}

// ── TODO-ROW RUN-STATUS CORRELATION ──
// The run records the Claude sheet persists are the source of truth for whether
// an injected entry has actually shipped a run. The description-status dot on a
// todo row correlates `item.entryId` against those records. This key mirrors
// RUNS_KEY in claudeSheet.js (the documented-stable `todoapp_` key); it is kept
// here so the row layer can read run status without importing claudeSheet.js —
// that would form a toDoRow → claudeSheet → modals → toDoRow import cycle.
export const CLAUDE_RUNS_KEY = 'todoapp_claudeRuns';

// Document event fired whenever an injected entry's run status may have changed:
// a fresh inject stamps `injectedAt` (pending edge), and a run reconciling to
// SHIPPED promotes it (shipped edge). Row-level dot listeners re-evaluate on this
// event so the dot updates live without a full reload. The inject button
// dispatches the pending edge; claudeSheet's run-record persistence dispatches
// the shipped edge.
export const TODO_RUN_STATUS_EVENT = 'todoapp:todoRunStatusChange';

// Per-repo cache of TODO.md marker ids — the cross-device source of truth for
// the row status glyph. Keyed by `target.repo` → `{ present: Set<markerId>,
// shipped: Set<markerId>, fetchedAt: ms, read: bool }`, populated by
// refreshShippedMarkers, which reads the routed target's TODO.md through the Worker and records, for
// every top-level entry, its `<!-- id -->` marker in `present` and — when that
// entry's checkbox is `[x]` — also in `shipped`. So a marker in `present` but
// not `shipped` is injected-but-unshipped; a marker absent from `present`
// altogether means the entry is no longer in TODO.md (never injected, or
// deleted/reverted). `read` is true once the sets came from a successful read; an
// entry seeded by a failed read or an optimistic mark lacks it. Every device that
// syncs the entry id agrees — unlike the old device-local todoapp_claudeRuns scan, whose freshly-minted ids never
// intersected a row's injected entry id.
const shippedMarkerCache = new Map();
const shippedMarkersInFlight = new Map();
export const SHIPPED_MARKERS_TTL_MS = 60 * 1000;
// How each repo's latest marker read went, keyed like the cache. Kept apart from it
// because a failed read leaves an older good cache entry in place.
const markerReadStates = new Map();
const MARKER_READ_TIMEOUT_MS = 20 * 1000;

// True once the entry's `<!-- id -->` marker has been seen on a CHECKED
// top-level TODO.md entry (i.e. its run merged). Reads the in-memory cache
// populated by refreshShippedMarkers — synchronous so the row render path and
// refreshDescStatusDots can call it directly without awaiting. Entry ids are
// globally-unique UUIDs, so a hit in any cached repo's set is authoritative;
// false when the cache is empty, the id is falsy, or the id isn't yet shipped.
export function hasShippedRunForEntry(entryId) {
    if (!entryId) return false;
    let shipped = false;
    shippedMarkerCache.forEach(function(entry) {
        if (entry && entry.shipped && entry.shipped.has(entryId)) shipped = true;
    });
    return shipped;
}

// Resolve an entry id to its three-way run state for the row status glyph:
//   'shipped' — the marker sits on a CHECKED top-level TODO.md entry
//   'pending' — the marker is present in TODO.md but its entry is unchecked
//   'none'    — the marker is absent from every cached TODO.md (never injected,
//               or deleted/reverted) — so the glyph clears instead of sticking
// Synchronous, reading the same cache hasShippedRunForEntry does. Entry ids are
// globally-unique UUIDs, so scanning across repos is safe: a `shipped` hit in
// any repo wins, else a `present` hit yields 'pending', else 'none'.
export function resolveEntryRunState(entryId) {
    if (!entryId) return 'none';
    let state = 'none';
    shippedMarkerCache.forEach(function(entry) {
        if (!entry) return;
        if (entry.shipped && entry.shipped.has(entryId)) {
            state = 'shipped';
        } else if (state !== 'shipped' && entry.present && entry.present.has(entryId)) {
            state = 'pending';
        }
    });
    return state;
}

// The shipped marker ids cached for `repo` (the `[x]` top-level TODO.md entries),
// as an array — empty when the repo has no cache entry yet. Lets the RUNS list
// source its spine of every shipped entry from the same per-repo marker cache the
// row status glyphs read, rather than re-fetching or re-parsing TODO.md. The
// cache is populated by refreshShippedMarkers on a ~60s TTL. Synchronous, so the
// list render path can call it directly without awaiting.
export function getShippedMarkersForRepo(repo) {
    if (!repo) return [];
    const entry = shippedMarkerCache.get(repo);
    if (!entry || !entry.shipped) return [];
    return Array.from(entry.shipped);
}

// Every marker id cached for `repo`, checked or not, in the order its entries stand in
// TODO.md. Empty when the repo has no cache entry yet. An entry injected since the last
// read is last, which is where the Worker appends it.
export function getPresentMarkersForRepo(repo) {
    const entry = shippedMarkerCache.get(repo);
    return entry && entry.present ? Array.from(entry.present) : [];
}

// True once `repo`'s TODO.md has been read successfully, so its cached sets can be
// counted. False before that, and after a first read that failed.
export function hasMarkersForRepo(repo) {
    const entry = shippedMarkerCache.get(repo);
    return !!(entry && entry.read);
}

// How the latest read of `repo`'s TODO.md went: 'none' before the first one,
// 'reading' while one is out, then 'read' or 'failed'. A failed read says 'failed'
// even when hasMarkersForRepo still has an older good one to answer from.
export function markerReadState(repo) {
    return markerReadStates.get(repo) || 'none';
}

// Optimistically record a just-injected entry's marker as present (unshipped)
// in the target repo's cache so the amber pending glyph appears immediately,
// before the next TODO.md read confirms it. Does NOT bump `fetchedAt`, so the
// next TTL/forced refresh still reconciles against the real file. Creates the
// per-repo cache entry if absent (with fetchedAt: 0 so it reads as stale).
export function markEntryPresentLocally(repo, entryId) {
    if (!repo || !entryId) return;
    let entry = shippedMarkerCache.get(repo);
    if (!entry) {
        entry = { present: new Set(), shipped: new Set(), fetchedAt: 0 };
        shippedMarkerCache.set(repo, entry);
    }
    if (!entry.present) entry.present = new Set();
    entry.present.add(entryId);
    emitTodoRunStatusChange();
}

// Optimistically drop an entry's marker from every cached repo's present and
// shipped sets so its row glyph clears immediately on a delete/revert, before
// the next TODO.md read confirms the removal. A forced refresh afterwards
// reconciles against the real file.
export function forgetEntryMarkerLocally(entryId) {
    if (!entryId) return;
    shippedMarkerCache.forEach(function(entry) {
        if (!entry) return;
        if (entry.present) entry.present.delete(entryId);
        if (entry.shipped) entry.shipped.delete(entryId);
    });
    emitTodoRunStatusChange();
}

// Dispatch TODO_RUN_STATUS_EVENT so row-level status dots re-evaluate. Safe in
// non-DOM environments (no-op when `document` is absent).
export function emitTodoRunStatusChange() {
    if (typeof document === 'undefined') return;
    try {
        document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));
    } catch (e) { /* CustomEvent unsupported */ }
}

// True while listeners are being told that a marker read has landed. The task rows
// answer every status event with a forced read of the open project's repo, so
// without this each landed read of another repo would cost one more.
let announcingRead = false;

async function injectDescription(item, target) {
    if (!item || !item.desc) return { ok: false, reason: 'No description' };
    // A `- Screenshot:` line is the Worker's contract that the image rides along
    // (it 400s otherwise). The staged image is in-memory only, so a reload can
    // leave the line with nothing to send — refuse rather than post a dangling path.
    const screenshot = getEntryScreenshot(item);
    if (!screenshot && hasScreenshotLine(item.desc)) {
        return { ok: false, reason: 'Reattach the screenshot or remove its line' };
    }
    try {
        // Mint once and reuse on re-inject so the Worker's dedup-by-id makes
        // a repeat a no-op and the entry traces back to its merged PR.
        if (!item.entryId) item.entryId = mintEntryId();
        const body = {
            entry: embedEntryMarker(item.desc, item.entryId),
            id: item.entryId,
        };
        if (target) {
            body.repo = target.repo;
            body.filePath = target.file_path;
        }
        if (screenshot) {
            body.screenshot = { media_type: screenshot.media_type, data: screenshot.data };
        }
        await postToWorker(body);
        item.injectedAt = Date.now();
        // The Worker has committed the image to docs/context/, so that file is
        // now the source; drop the staged copy but keep the entry's line.
        if (screenshot) clearStagedScreenshot(item);
        listLogic.saveToStorage();
        // Show the amber pending glyph immediately, then reconcile against the
        // real TODO.md (forced past the TTL so the just-injected entry lands).
        if (target && target.repo && item.entryId) {
            markEntryPresentLocally(target.repo, item.entryId);
            refreshShippedMarkers(target, true);
        }
        // Persist the entry id to the todo's Supabase row so the task→entry
        // link survives hydration on any device. `saveToStorage()` above only
        // writes localStorage, which is exactly what has masked this: the
        // originating device's local fallback fills `entryId` back in, so a
        // null `entry_id` column is invisible there but orphans the task
        // everywhere else. Route through the same single-field write the Agent
        // dispatch path uses (stampTodoEntryId → toTodoRowPayload carries
        // entry_id to Supabase), keyed by the todo's own id. Runs only AFTER
        // postToWorker resolves, so a failed inject never records an id for an
        // entry that isn't in the file. The inject itself has already
        // succeeded, so a stamp failure is a link failure, not an inject
        // failure — surface it distinctly rather than swallowing it.
        let linkFailed = false;
        try {
            const stamp = await Promise.resolve(
                listLogic.stampTodoEntryId(item.id, item.entryId)
            );
            if (!stamp || stamp.ok === false) linkFailed = true;
        } catch (stampErr) {
            linkFailed = true;
        }
        return linkFailed ? { ok: true, linkFailed: true } : { ok: true };
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Inject a ready-made TODO.md entry through the same Worker the inject button
// uses (same URL + Bearer secret). Unlike injectDescription, this takes a raw
// entry string and an id directly — the Claude sheet's author flow mints the
// id and embeds the marker via mintEntryId/embedEntryMarker, then hands the
// finished entry here. Posts `{ entry, id }` (plus repo/filePath when a target
// is supplied) and returns `{ ok: true, id }` on success or `{ ok: false,
// reason }` via describeError on failure.
export async function injectEntry(options) {
    const opts = options || {};
    if (!opts.entry) return { ok: false, reason: 'No entry' };
    const id = opts.id || mintEntryId();
    try {
        const body = { entry: opts.entry, id: id };
        if (opts.target) {
            body.repo = opts.target.repo;
            body.filePath = opts.target.file_path;
        }
        await postToWorker(body);
        return { ok: true, id: id };
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Hold a chat turn with Claude through the same Worker the inject/dispatch
// flows use (same URL + Bearer secret). Mirrors postToWorker's wiring but
// POSTs `{ chat: true, messages }` — the running conversation history — and
// returns the assistant's reply text. Tolerates a couple of response shapes
// (`{ reply }`, `{ text }`, or a bare string). Lets postToWorker's error
// throw so the caller can surface it; the thrown error carries a `reason`
// from describeError matching the inject button's vocabulary, plus the HTTP
// `status` when one is available so callers can special-case it (e.g. the
// iterate flow treats a 404 as "nothing to iterate on yet").
//
// `entryId` is optional and only passed on the FIRST turn of an iterate
// session: it makes the Worker resolve the merged diff for that entry's
// marker and assemble the seed context. Every later turn omits it.
//
// `attachFiles` is an optional array of repo-relative source paths. When
// non-empty it rides along as `attach_files` so the Worker fetches each file
// and prepends its content to the system field — giving the assistant the
// actual source to reason over. The current attachment set is sent on every
// turn (per-conversation accumulation) so later turns retain that context.
//
// `repo` is the owner/name the conversation's workspace is anchored to. The
// Worker is multi-repo aware (validates against the inject_targets registry) and reframes
// its system prompt around this repo, so it rides on every turn — not just when
// files are attached. When attachments are present they come from this same
// repo, so the Worker knows where to fetch them.
//
// `suggestedAttachFiles` is an optional array of repo-relative paths the user
// accepted from a Worker file suggestion. It rides as `suggested_attach_files`
// so the Worker applies its tighter 20KB suggestion cap, separate from the
// manual `attach_files` budget.
//
// `attachTask` is an optional `{ title, description }` for a task scoped to the
// conversation (the chat's task-scope chip). It rides as `attach_task` so the
// whole conversation stays anchored to that task without re-explaining it each
// turn. It is placed LAST in the payload, in the turn-variable tail alongside
// the file/image attachments rather than in the repo-stable block, because
// attach/detach is frequent and putting it earlier would invalidate the Worker's
// cached repo-stable prefix on every scope change.
//
// `opts` is an optional trailing object handed straight to postToWorker — e.g.
// `{ timeoutMs }` bounds the request so a stalled turn rejects with a
// "Timed out after <N>s" reason instead of never settling. Its `bookScope` (the
// Understanding chapter the conversation is scoped to — `{ chapter, prose,
// refs }`) is lifted off first and rides as `book_scope` in the same
// turn-variable tail as `attach_task`; the rest is handed on.
//
// Returns `{ reply, suggestedFiles }`: `reply` is the assistant's text, and
// `suggestedFiles` is the array of paths the Worker proposed attaching this
// turn (empty when none).
export async function chatWithWorker(messages, entryId, attachFiles, repo, suggestedAttachFiles, deepThink, attachTask, opts) {
    try {
        const payload = { chat: true, messages: messages };
        if (entryId) payload.entry_id = entryId;
        if (repo) payload.repo = repo;
        // Per-message "deep think" flag: the Deep send button sets this so the
        // Worker routes just this turn to a heavier model. Omitted entirely on
        // Fast turns, so an un-updated Worker simply never sees the field.
        if (deepThink) payload.deep_think = true;
        if (Array.isArray(attachFiles) && attachFiles.length) {
            payload.attach_files = attachFiles.slice();
        }
        // Worker-suggested files ("Lever 4") ride a separate field so the Worker
        // applies its tighter 20KB suggestion cap to them, never co-mingling
        // them with the 40KB manual-attach budget.
        if (Array.isArray(suggestedAttachFiles) && suggestedAttachFiles.length) {
            payload.suggested_attach_files = suggestedAttachFiles.slice();
        }
        // Task scope rides in the turn-variable tail (last field) so a frequent
        // attach/detach never disturbs the cached repo-stable prefix above it.
        // Only title/description are sent — the id stays client-side.
        if (attachTask && (attachTask.title || attachTask.description)) {
            payload.attach_task = {
                title: attachTask.title || '',
                description: attachTask.description || '',
            };
        }
        let postOpts = opts;
        if (opts && typeof opts === 'object' && Object.prototype.hasOwnProperty.call(opts, 'bookScope')) {
            postOpts = Object.assign({}, opts);
            delete postOpts.bookScope;
            if (opts.bookScope && typeof opts.bookScope === 'object') payload.book_scope = opts.bookScope;
        }
        const res = await postToWorker(payload, postOpts);
        const suggestedFiles = res && Array.isArray(res.suggested_files)
            ? res.suggested_files.slice()
            : [];
        let reply = '';
        if (res && typeof res.reply === 'string') reply = res.reply;
        else if (res && typeof res.text === 'string') reply = res.text;
        else if (typeof res === 'string') reply = res;
        return { reply: reply, suggestedFiles: suggestedFiles };
    } catch (e) {
        const err = new Error(describeError(e));
        err.reason = describeError(e);
        if (e && typeof e.status === 'number') err.status = e.status;
        throw err;
    }
}

// Turn one free-text paragraph into several discrete tasks through the Worker's
// `extract` route. Shaped exactly like chatWithWorker — same postToWorker
// wrapper, same describeError translation on failure — because the mobile
// quick-capture panel needs the same error vocabulary the chat surfaces use.
//
// `openTitles` is the target project's still-open task titles; the Worker uses
// them to flag a candidate that duplicates existing work by echoing the matched
// title back as `similar_to`, which the panel renders as a struck-through,
// unchecked row rather than dropping silently. `repo` is optional (null for a
// project with no inject target) — it only sharpens the Worker's framing.
//
// Always resolves to `{ tasks: [...] }` with a normalized shape, so a Worker
// reply missing `tasks` (or carrying junk entries) yields an empty list rather
// than a render-time crash.
export async function extractTasksFromWorker(projectName, repo, transcript, openTitles) {
    try {
        const payload = {
            extract: true,
            project_name: projectName || '',
            transcript: String(transcript == null ? '' : transcript),
        };
        if (repo) payload.repo = repo;
        if (Array.isArray(openTitles) && openTitles.length) {
            payload.open_titles = openTitles.slice();
        }
        const res = await postToWorker(payload);
        const raw = (res && Array.isArray(res.tasks)) ? res.tasks : [];
        const tasks = [];
        for (let i = 0; i < raw.length; i++) {
            const t = raw[i];
            if (!t || typeof t !== 'object') continue;
            const title = typeof t.title === 'string' ? t.title.trim() : '';
            if (!title) continue;
            tasks.push({
                title: title,
                description: typeof t.description === 'string' ? t.description : '',
                source: typeof t.source === 'string' ? t.source : '',
                similar_to: typeof t.similar_to === 'string' ? t.similar_to.trim() : '',
            });
        }
        return { tasks: tasks };
    } catch (e) {
        const err = new Error(describeError(e));
        err.reason = describeError(e);
        if (e && typeof e.status === 'number') err.status = e.status;
        throw err;
    }
}

// Generate A/B/C mockup variants through the Worker's `mockup` route. Shaped
// like extractTasksFromWorker — same postToWorker wrapper, same describeError
// translation on failure. The dedicated route runs the mockup model on its own
// output budget rather than a chat turn, so the three documents aren't cut off
// mid-variant. `prompt` is the marker-delimited generation prompt; `repo` is
// optional (null for a project with no inject target). `opts` is handed straight
// to postToWorker — e.g. `{ timeoutMs }` bounds the request.
//
// Always resolves to `{ reply, variants, truncated, model }` with missing fields
// normalized to '' / 0 / false / '', so a sparse Worker reply never crashes the
// caller. `truncated` is the Worker's signal that the reply hit its output cap.
export async function generateMockupsFromWorker(prompt, repo, opts) {
    try {
        const payload = { mockup: true, prompt: String(prompt == null ? '' : prompt) };
        if (repo) payload.repo = repo;
        const res = await postToWorker(payload, opts);
        return {
            reply: (res && typeof res.reply === 'string') ? res.reply : '',
            variants: (res && typeof res.variants === 'number') ? res.variants : 0,
            truncated: !!(res && res.truncated === true),
            model: (res && typeof res.model === 'string') ? res.model : '',
        };
    } catch (e) {
        const err = new Error(describeError(e));
        err.reason = describeError(e);
        if (e && typeof e.status === 'number') err.status = e.status;
        throw err;
    }
}

// Read a file from the configured Worker. Mirrors postToWorker's wiring
// (same URL, same Bearer secret, same `Content-Type: application/json`)
// but sends `{ read: true, repo, filePath }` so the Worker fetches the
// file through GitHub and echoes its contents back. Returns
// `{ ok: true, content, sha }` on success, or `{ ok: false, reason }`
// on any failure. Used by the read-only TODO.md viewer card in main.js;
// callers pass the resolved inject_targets row so the repo/filePath
// match the project's routing. `opts` is handed to postToWorker, for a time limit.
export async function readTodoMdFromWorker(target, opts) {
    if (!target || !target.repo || !target.file_path) {
        return { ok: false, reason: 'No target' };
    }
    try {
        const res = await postToWorker({
            read: true,
            repo: target.repo,
            filePath: target.file_path,
        }, opts);
        if (!res || typeof res.content !== 'string') {
            return { ok: false, reason: 'Empty response' };
        }
        return { ok: true, content: res.content, sha: res.sha };
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Read an arbitrary repo-relative file from the configured Worker. Mirrors
// readTodoMdFromWorker's wiring exactly (same `{ read: true, repo, filePath }`
// shape and `{ ok, content, sha }` return) but takes the path directly rather
// than reusing `target.file_path` or deriving a sibling, so the coverage-commit
// manifest can pull any shipped file's full current content for a paste-into-
// GitLab transfer. Depends on the Worker's read handler allowing any path in a
// registered repo; a path outside the registry 400s and returns not-ok.
export async function readRepoFile(target, filePath) {
    if (!target || !target.repo || typeof filePath !== 'string' || !filePath) {
        return { ok: false, reason: 'No target' };
    }
    try {
        const res = await postToWorker({
            read: true,
            repo: target.repo,
            filePath: filePath,
        });
        if (!res || typeof res.content !== 'string') {
            return { ok: false, reason: 'Empty response' };
        }
        return { ok: true, content: res.content, sha: res.sha };
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Normalize a registry purpose to the two values the Worker recognizes.
// Anything unrecognized — a missing value, or a target descriptor cached before
// the purpose was ever threaded through — resolves to 'personal', matching the
// Worker's own normalization, so a personal repo can never be sent looking for
// a file that will never exist.
export function normalizePurpose(purpose) {
    return purpose === 'assignment' ? 'assignment' : 'personal';
}

// Which document holds a routed repo's context. An assignment repo is graded
// against `assignment.md`; a personal repo is described by a `project.md` beside
// its TODO.md. Callers pass a target and never a filename, so the one `purpose`
// field decides the path here and the copy in assignmentCoverage.js alike.
export function assignmentDocName(target) {
    return normalizePurpose(target && target.purpose) === 'assignment'
        ? 'assignment.md'
        : 'project.md';
}

// The repo-relative path of that document: the directory portion of the
// registry's TODO.md path with the purpose-appropriate basename appended. Shared
// by the read and the write so the two can never resolve different files for the
// same target.
function assignmentDocPath(target) {
    const fp = target.file_path;
    const slash = fp.lastIndexOf('/');
    const dir = slash === -1 ? '' : fp.slice(0, slash + 1);
    return dir + assignmentDocName(target);
}

// Write the routed repo's TODO.md back through the Worker's `write` branch —
// the same `{ write: true, repo, filePath, content, sha }` shape
// writeAssignmentToWorker uses, differing only in the path (the target's own
// `file_path` rather than its sibling context document), which is why that
// function can't be reused. The `rewrite` branch can only DELETE entries
// (delete_entry / clear_completed / clear_all), so an edit that rewrites an
// entry in place — reopening a `[x]` entry after a merged revert — goes through
// read-modify-write instead, passing readTodoMdFromWorker's `sha` as the
// optimistic-concurrency token so a change landed since the read is rejected by
// the Worker rather than silently overwritten. Returns `{ ok: true, sha }` with
// the new blob sha, `{ ok: false, conflict: true, reason }` on the Worker's HTTP
// 409, and `{ ok: false, reason }` via describeError otherwise.
export async function writeTodoMdToWorker(target, content, sha) {
    if (!target || !target.repo || !target.file_path) {
        return { ok: false, reason: 'No target' };
    }
    try {
        const res = await postToWorker({
            write: true,
            repo: target.repo,
            filePath: target.file_path,
            content: content,
            sha: sha,
        });
        return { ok: true, sha: res && res.sha };
    } catch (e) {
        if (e && e.status === 409) {
            return { ok: false, conflict: true, reason: describeError(e) };
        }
        return { ok: false, reason: describeError(e) };
    }
}


// Read the context-document sibling of the routed repo's TODO.md through the
// Worker. Mirrors readTodoMdFromWorker's wiring exactly (same `{ read: true,
// repo, filePath }` shape, same `{ ok, content, sha }` return), differing only
// in the path: it derives the sibling of `target.file_path` via
// assignmentDocPath rather than reusing `target.file_path`, which is why
// readTodoMdFromWorker can't be reused. Assumes the Worker's read handler serves
// an arbitrary repo-relative path; until that document exists in a routed repo
// this returns not-ok, which the AGENT view renders as the absent (no-card)
// state.
export async function readAssignmentFromWorker(target) {
    if (!target || !target.repo || !target.file_path) {
        return { ok: false, reason: 'No target' };
    }
    const assignmentPath = assignmentDocPath(target);
    try {
        const res = await postToWorker({
            read: true,
            repo: target.repo,
            filePath: assignmentPath,
        });
        if (!res || typeof res.content !== 'string') {
            return { ok: false, reason: 'Empty response' };
        }
        return { ok: true, content: res.content, sha: res.sha };
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Write the routed repo's context document back through the Worker's `write`
// branch. Derives the sibling path exactly as readAssignmentFromWorker does
// (both go through assignmentDocPath) and posts
// `{ write: true, repo, filePath, content, sha }`, passing the open-time `sha`
// as the optimistic-concurrency token so a change landed since the read is
// caught by the Worker rather than silently overwritten. Returns `{ ok: true,
// sha }` on success (the Worker echoes the new blob sha); maps the Worker's HTTP
// 409 to `{ ok: false, conflict: true, reason }` so the caller can reload and
// reapply, and any other failure to `{ ok: false, reason }` via describeError —
// matching the vocabulary of the other Worker calls.
export async function writeAssignmentToWorker(target, content, sha) {
    if (!target || !target.repo || !target.file_path) {
        return { ok: false, reason: 'No target' };
    }
    const assignmentPath = assignmentDocPath(target);
    try {
        const res = await postToWorker({
            write: true,
            repo: target.repo,
            filePath: assignmentPath,
            content: content,
            sha: sha,
        });
        return { ok: true, sha: res && res.sha };
    } catch (e) {
        if (e && e.status === 409) {
            return { ok: false, conflict: true, reason: describeError(e) };
        }
        return { ok: false, reason: describeError(e) };
    }
}


// Exact form of the entry-id marker the inject Worker stamps onto each entry.
// Replicated here (rather than imported from todoMdViewer.js) so the row layer's
// toDoRow → inject dependency stays acyclic — importing todoMdViewer would form
// a toDoRow → todoMdViewer → inject cycle.
const SHIPPED_MARKER_RE = /<!-- id: (\S+) -->/;

// Parse a TODO.md body for top-level entry markers, returning `{ present,
// shipped }` — `present` holds every top-level entry's `<!-- id -->` marker,
// `shipped` only those whose checkbox is `[x]`. Mirrors the viewer's
// entry→marker association (todoMdViewer.js parseTodoMdChecklist): a top-level
// (unindented) `- [ ]`/`- [x]` line starts an entry block, and the entry's
// marker may sit on that line or on any following line of the block up to the
// next top-level checkbox or heading — so we track the current entry and attach
// the first marker found in its block. A non-string body yields two empty sets.
// Deliberately NOT a same-line regex.
function parseTodoMdMarkers(text) {
    const present = new Set();
    const shipped = new Set();
    if (typeof text !== 'string') return { present: present, shipped: shipped };
    let current = null; // { checked, id } for the current top-level entry block
    function flush() {
        if (current && current.id) {
            present.add(current.id);
            if (current.checked) shipped.add(current.id);
        }
    }
    text.split('\n').forEach(function(raw) {
        if (/^#{1,6}\s+/.test(raw)) {
            // A heading bounds the previous entry's block.
            flush();
            current = null;
            return;
        }
        const cb = raw.match(/^- \[( |x|X)\]\s?(.*)$/); // unindented = top-level
        if (cb) {
            flush();
            current = { checked: cb[1].toLowerCase() === 'x', id: null };
            const inline = raw.match(SHIPPED_MARKER_RE);
            if (inline) current.id = inline[1];
            return;
        }
        if (current && !current.id) {
            const m = raw.match(SHIPPED_MARKER_RE);
            if (m) current.id = m[1];
        }
    });
    flush();
    return { present: present, shipped: shipped };
}

// Read the routed target's TODO.md through the Worker and record every top-level
// entry's marker id (present) plus the CHECKED subset (shipped) into the
// per-repo marker cache. This is the cross-device source of truth for the row
// status glyph. Cached with a ~60s TTL keyed by `target.repo` (a fresh call
// inside the window is a no-op unless `force` is set) and coalesced so
// overlapping callers share one read. Pass `force` after an inject/delete so the
// real file reconciles promptly instead of waiting out the TTL; it is ignored for a
// call made in answer to another read landing. On a resolved read it dispatches TODO_RUN_STATUS_EVENT so rendered glyphs re-evaluate; a
// missing/malformed read stores two empty sets (no glyph) and never throws. A
// resolved read also stamps `shippedAt` on any todo whose entry is newly observed
// as shipped (see stampNewlyShippedEntries), which is the only ship timestamp
// entries dispatched outside the agent queue ever get.
// A read that fails, throws or gets no answer in MARKER_READ_TIMEOUT_MS is announced
// the same way, and markerReadState says which ending it was.
// Returns a promise that settles when the cache is up to date.
// Seed a repo's marker cache with empty sets ONLY when it has no entry yet, so a
// first-ever failed read still reads as "no glyph" (fresh timestamp, so the TTL
// still governs the retry) without clobbering a previously-good cache on a
// transient failure.
function seedEmptyMarkersIfAbsent(repo) {
    if (shippedMarkerCache.has(repo)) return;
    shippedMarkerCache.set(repo, {
        present: new Set(),
        shipped: new Set(),
        fetchedAt: Date.now(),
    });
}

// Entry ids whose ship stamp is already accounted for — either just stamped or
// reported already-stamped by listLogic. The ledger is what makes the observer
// below a one-shot per id without gating on the marker cache's own previous
// `shipped` set: that set is also written optimistically (markEntryPresentLocally
// / forgetEntryMarkerLocally) and is replaced wholesale on every read, and a
// stamp that fails because todos haven't hydrated yet MUST be retried rather
// than counted as done — the same repairable-invariant discipline
// reconcileShippedStamps applies to queue rows.
const shippedStampLedger = new Set();

// Stamp `shippedAt` the first time an entry id is observed in a repo's shipped
// marker set. Without this, `shippedAt` is only ever written by the agent-queue
// settle path, so an entry shipped via the TODO.md viewer's "Run backlog" button
// or an entry's own "Run this entry" pill — neither of which creates an
// `agent_queue` row — keeps an unset `shippedAt`. The Runs tab's newest-first
// sort reads that field for marker-derived records, so an unstamped entry
// resolves to 0 and pins itself to the bottom of the list no matter how recently
// it actually shipped. Observing the marker set is the only signal available for
// those ships, and it works cross-device: whichever device first sees the `[x]`
// entry stamps it and mirrors the stamp to Supabase for the rest.
//
// Best-effort by design: an id that resolves to no todo (another project's entry
// on a shared repo, or todos not yet hydrated) stays out of the ledger and is
// re-attempted on the next refresh. Never throws — a marker refresh must not fail
// because a stamp did.
function stampNewlyShippedEntries(shipped) {
    if (!shipped || !shipped.size) return;
    shipped.forEach(function(entryId) {
        if (!entryId || shippedStampLedger.has(entryId)) return;
        try {
            const res = listLogic.stampEntryShippedByEntryId(entryId);
            if (res && res.ok) shippedStampLedger.add(entryId);
        } catch (e) { /* retried on the next refresh */ }
    });
}

export function refreshShippedMarkers(target, force) {
    if (!target || !target.repo || !target.file_path) return Promise.resolve();
    const repo = target.repo;
    const cached = shippedMarkerCache.get(repo);
    if ((!force || announcingRead) && cached && (Date.now() - cached.fetchedAt) < SHIPPED_MARKERS_TTL_MS) {
        return Promise.resolve();
    }
    const inFlight = shippedMarkersInFlight.get(repo);
    if (inFlight) return inFlight;
    markerReadStates.set(repo, 'reading');
    const p = readTodoMdFromWorker(target, { timeoutMs: MARKER_READ_TIMEOUT_MS }).then(function(res) {
        if (!res || !res.ok || typeof res.content !== 'string') {
            // Failed read: preserve any good cache (see seedEmptyMarkersIfAbsent).
            seedEmptyMarkersIfAbsent(repo);
            markerReadStates.set(repo, 'failed');
            announcingRead = true;
            emitTodoRunStatusChange();
            announcingRead = false;
            return;
        }
        const markers = parseTodoMdMarkers(res.content);
        shippedMarkerCache.set(repo, {
            present: markers.present,
            shipped: markers.shipped,
            fetchedAt: Date.now(),
            read: true,
        });
        markerReadStates.set(repo, 'read');
        // Stamp before the emit so the repaint the event triggers (the Runs list
        // re-sorts on it) already sees the fresh `shippedAt` values.
        stampNewlyShippedEntries(markers.shipped);
        announcingRead = true;
        emitTodoRunStatusChange();
        announcingRead = false;
    }).catch(function() {
        seedEmptyMarkersIfAbsent(repo);
        markerReadStates.set(repo, 'failed');
        announcingRead = true;
        emitTodoRunStatusChange();
        announcingRead = false;
    }).then(function() {
        shippedMarkersInFlight.delete(repo);
    });
    shippedMarkersInFlight.set(repo, p);
    return p;
}

// Resolve a project's routed inject target (via the same
// getProjectTargetId → findTargetById path the inject button uses) and refresh
// its shipped-marker cache. A no-op when inject isn't configured or the project
// has no linked target. Lets the row layer kick a refresh with only a project
// name in hand, without importing the target-cache internals. Pass `force` to
// bypass the TTL so a just-shipped run reconciles the row glyph immediately.
export function refreshShippedMarkersForProject(projectName, force) {
    if (!projectName || !isInjectConfigured()) return Promise.resolve();
    const targetId = listLogic.getProjectTargetId(projectName);
    if (!targetId) return Promise.resolve();
    const target = findTargetById(targetId);
    if (!target) return Promise.resolve();
    return refreshShippedMarkers(target, force);
}

// Register the project-scoped refresher with the agent-queue store so a queue
// row transitioning into the terminal shipped state can force a marker refresh
// (see refreshMarkersForShippedTransitions). Done via a setter rather than the
// store importing this module, which would form an init-time cycle.
setShippedMarkerRefresher(refreshShippedMarkersForProject);

// Register the Worker call publishedBase.js relays a repo's published files
// through when GitHub Pages cannot be reached. A setter for the same reason:
// publishedBase.js stays import-free.
setPublishedRelay(postToWorker);

// Register the Worker-call helpers the persistent dispatch reconciler (in the
// agent-queue store) needs. Same setter idiom and TDZ-avoidance reason as the
// refresher above: the store must not statically import this module, so it reaches
// these through a registered bundle instead.
setDispatchReconcilerDeps({
    pollRunStatus: pollRunStatus,
    isRunWaiting: isRunWaiting,
    fetchActiveRuns: fetchActiveRuns,
    fetchRunResult: fetchRunResult,
    resolveEntryByMarker: resolveEntryByMarker,
    findTargetById: findTargetById,
    refreshShippedMarkersForProject: refreshShippedMarkersForProject,
    resolveEntryRunState: resolveEntryRunState,
});

// Register the inject-configured check the relocated agent availability gate (in
// the agent-queue store) needs. Same setter idiom and TDZ-avoidance reason as the
// two above: the store must not statically import this module, so it reaches
// isInjectConfigured() through a registered bundle instead.
setAgentAvailabilityDeps({
    isInjectConfigured: isInjectConfigured,
});


// Mutate the target repo's TODO.md through the Worker's `rewrite` branch.
// Mirrors readTodoMdFromWorker's wiring (same URL + Bearer secret) but POSTs
// `{ rewrite: true, op, id, repo, filePath }`. `op` is one of `delete_entry`
// (removes the single entry whose `<!-- id: … -->` marker matches `id`),
// `clear_completed` (drops every completed `[x]` entry), or `clear_all` (wipes
// the whole backlog); `id` is only meaningful for `delete_entry`. The whole
// Worker payload is spread onto the result so callers can read a `skipped`
// flag (nothing matched). Returns `{ ok: false, reason }` via describeError on
// any failure, matching the inject button's error vocabulary.
export async function rewriteTodoMd(target, op, id) {
    if (!target || !target.repo || !target.file_path) {
        return { ok: false, reason: 'No target' };
    }
    try {
        const res = await postToWorker({
            rewrite: true,
            op: op,
            id: id,
            repo: target.repo,
            filePath: target.file_path,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// ── ONE RUN PER REPO ──
// The hard stop behind every button that starts a run. A repo's slot is held from
// the moment a start is checked until its dispatch has been answered. GitHub takes
// a few seconds more to list the new run, so a repo dispatched to within
// RUN_LISTING_MS stays refused too. Keyed by repo, '' for the Worker's default.
const RUN_LISTING_MS = 30 * 1000;
const RUN_ACTIVE_REASON = 'A run is already in progress for this repo';
const RUN_UNKNOWN_REASON = 'Could not check for a run in progress. Try again.';
const heldRunSlots = new Set();
const lastDispatchedAt = new Map();
// Per repo, the entry runs waiting for its slot, first come first served.
const slotWaiters = new Map();

function runSlotKey(target) {
    return (target && target.repo) || '';
}

function refuseRun(reason) {
    return { ok: false, locked: true, reason: reason };
}

// Ask GitHub, through the Worker, whether the repo has a run in flight. Returns
// the refusal, or null when it has none. Fails closed.
async function probeForActiveRun(target) {
    const active = await fetchActiveRuns(target);
    if (!active.ok) return refuseRun(RUN_UNKNOWN_REASON);
    return active.active ? refuseRun(RUN_ACTIVE_REASON) : null;
}

// Run `work` while holding the repo's slot, and return what it returns. When a
// run is active or being started, `work` is never called and the refusal
// `{ ok: false, locked: true, reason }` comes back instead. A caller that writes
// anything before it dispatches does all of it in `work`, so a refusal leaves
// nothing behind, and passes `holdsRunSlot: true` on to dispatchRun.
export async function withRunSlot(target, work) {
    const key = runSlotKey(target);
    const sinceDispatch = Date.now() - (lastDispatchedAt.get(key) || 0);
    if (heldRunSlots.has(key) || sinceDispatch < RUN_LISTING_MS) return refuseRun(RUN_ACTIVE_REASON);
    heldRunSlots.add(key);
    try {
        return (await probeForActiveRun(target)) || (await work());
    } finally {
        releaseRunSlot(key);
    }
}

// Pass the slot straight to the next one waiting, or free it when nobody is.
function releaseRunSlot(key) {
    const waiters = slotWaiters.get(key);
    if (waiters && waiters.length) waiters.shift()();
    else heldRunSlots.delete(key);
}

// Run `work` while holding the repo's slot, waiting for the slot instead of being
// refused, and without asking whether a run is active: GitHub queues the run.
async function takeRunSlotInTurn(target, work) {
    const key = runSlotKey(target);
    if (heldRunSlots.has(key)) {
        await new Promise(function(resolve) {
            if (!slotWaiters.has(key)) slotWaiters.set(key, []);
            slotWaiters.get(key).push(resolve);
        });
    } else {
        heldRunSlots.add(key);
    }
    try {
        return await work();
    } finally {
        releaseRunSlot(key);
    }
}

// Forget every held slot and recent dispatch, as a page reload does.
export function resetRunSlotsForTests() {
    heldRunSlots.clear();
    slotWaiters.clear();
    lastDispatchedAt.clear();
}


// Dispatch a Claude Code automation run through the same Worker the inject
// and read flows already use (same URL, same Bearer secret). Sends
// `{ dispatch: true, mode, entry_id, correlation_id, repo, filePath }` so the
// Worker triggers the routine in the requested mode. `backlog` mode lets the
// routine pick the next eligible task; `entry` mode targets a specific TODO.md
// entry by id. The Worker's dispatch branch returns `{ ok: true, dispatched:
// true, ... }` on success — that whole payload is spread onto the result so
// callers can surface an Actions-run link when the Worker provides one, and so
// the `model` / `model_source` / `billing` / `auto_merge` facts it echoes reach
// the caller that stamps them onto a run record.
// Returns `{ ok: false, reason }` via describeError on any failure, matching
// the inject button's error vocabulary.
//
// Refused with `locked: true`, and nothing sent, while the repo has a run in
// flight (see withRunSlot). A caller that already holds the slot sets
// `holdsRunSlot`. GitHub is asked again even then, since a run can have started
// elsewhere while that caller was writing its entry.
//
// `mayWait` is for a run that names one entry already in TODO.md. It is sent
// whatever is in flight, since the `queue: max` in claude-run.yml makes GitHub hold
// it until its turn. Two such dispatches for one repo still go out one at a time.
//
// `model` is the OPTIONAL per-run override — one ship on one model, distinct
// from the per-repo/global defaults the Models panel writes. It is sent only
// when set: the Worker's precedence is per-run pick → repo row → global row →
// workflow default, so omitting the key is what "inherit" means, exactly as
// the Worker omits a default input rather than sending a placeholder for it.
export async function dispatchRun(options) {
    const opts = options || {};
    const target = opts.target || null;
    const model = typeof opts.model === 'string' ? opts.model.trim() : '';

    async function send() {
        try {
            const res = await postToWorker({
                dispatch: true,
                mode: opts.mode,
                entry_id: opts.entryId || '',
                correlation_id: opts.correlationId,
                repo: target ? target.repo : undefined,
                filePath: target ? target.file_path : undefined,
                model: model || undefined,
            });
            const result = Object.assign({ ok: true }, res || {});
            if (result.ok) lastDispatchedAt.set(runSlotKey(target), Date.now());
            return result;
        } catch (e) {
            return { ok: false, reason: describeError(e) };
        }
    }

    if (opts.mayWait) return takeRunSlotInTurn(target, send);
    if (opts.holdsRunSlot) return (await probeForActiveRun(target)) || send();
    return withRunSlot(target, send);
}


// Fire the triage sweep for one project through the same Worker the dispatch
// and status flows already use (same URL + Bearer secret). POSTs
// `{ dispatch_triage: true, project_id, correlation_id, repo, filePath }` so the
// Worker dispatches claude-triage.yml against the project's linked repo (or its
// default when `target` is null). Triage is a batch, read-only sweep, so this is
// fire-and-forget — the Agent board reflects the verdicts live via the
// agent_queue realtime subscription and there is nothing to poll here. The
// correlation_id is optional (used only for the run name) and carries no UI
// meaning; `project_id` scopes the Supabase sweep and is orthogonal to the repo.
// The Worker payload is spread onto `{ ok: true }` on success; on any failure it
// returns `{ ok: false, reason }` via describeError, matching dispatchRun's
// error vocabulary.
export async function dispatchTriage(projectId, correlationId, target) {
    try {
        const res = await postToWorker({
            dispatch_triage: true,
            project_id: projectId,
            correlation_id: correlationId,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Dispatch a "derive" run through the same Worker the dispatch and triage flows
// already use (same URL + Bearer secret). POSTs
// `{ dispatch_derive: true, project_id, correlation_id, repo, filePath }` so the
// Worker dispatches the derive routine against the project's linked repo (or its
// default when `target` is null): it reads assignment.md, enumerates the rubric
// aspects, and writes candidate tasks plus clarifying questions to agent_queue.
// Like triage this is a batch, fire-and-forget sweep — results surface via the
// agent_queue realtime subscription (once the Proposed bucket ships) and there is
// nothing to poll here. Mirrors dispatchTriage's shape exactly: the Worker payload
// is spread onto `{ ok: true }` on success; on any failure it returns
// `{ ok: false, reason }` via describeError, matching dispatchRun's vocabulary.
export async function dispatchDerive(projectId, correlationId, target) {
    try {
        const res = await postToWorker({
            dispatch_derive: true,
            project_id: projectId,
            correlation_id: correlationId,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Dispatch a code-book run through the same Worker the other dispatch flows use
// (same URL + Bearer secret). POSTs
// `{ dispatch_book: true, scope, correlation_id, repo, filePath }` so the Worker
// fires the book workflow against the project's linked repo, rewriting every
// chapter (`scope: 'all'`) or only the stale ones (`scope: 'stale'`). Like the
// scan this is a fire-and-forget batch — the Understanding view tracks the run
// through the book-scoped active_runs probe and re-reads src-book.json when it
// settles. Mirrors dispatchDerive's shape: the Worker payload
// (`{ dispatched, book, scope }`) is spread onto `{ ok: true }` on success; on any
// failure it returns `{ ok: false, reason }` via describeError.
export async function dispatchBook(scope, correlationId, target) {
    try {
        const res = await postToWorker({
            dispatch_book: true,
            scope: scope,
            correlation_id: correlationId,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Dispatch a "scan" run through the same Worker the dispatch, triage, and derive
// flows already use (same URL + Bearer secret). POSTs
// `{ dispatch_scan: true, correlation_id, repo, filePath }` so the Worker fires
// claude-scan.yml against the project's linked repo (or its default when `target`
// is null); that workflow calls the Worker's `scan` route, which writes the
// `refactor_scans` row at the END of the run. The Worker REQUIRES a non-empty
// correlation id (it 400s without one), so callers mint it with mintEntryId() as
// the other dispatch paths do. Like triage and derive this is a fire-and-forget
// batch — there is NO agent_queue row for a scan and no status echoed here; the
// NEXT REFACTOR card tracks the run via the scan-scoped active_runs probe and
// re-reads the stored scan when it settles. Mirrors dispatchTriage's shape: the
// Worker payload is spread onto `{ ok: true }` on success; on any failure it
// returns `{ ok: false, reason }` via describeError, matching dispatchRun's
// error vocabulary. A dispatch_scan against a repo whose claude-scan.yml is
// missing 502s from the Worker — the reason surfaces so the real cause is visible.
export async function dispatchScan(correlationId, target) {
    try {
        const res = await postToWorker({
            dispatch_scan: true,
            correlation_id: correlationId,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Dispatch a per-file "complexity scan" run through the same Worker the other
// dispatch flows use (same URL + Bearer secret). POSTs
// `{ dispatch_complexity_scan: true, repo, filePath, target_file }` so the Worker
// fires claude-complexity-scan.yml against the project's linked repo; that
// workflow calls the Worker's inline `complexity_scan` route (~90s Sonnet pass),
// which writes the `complexity_scans` row for `target_file` at the END of the
// run. `target_file` is the repo-relative path of the file to scan (e.g.
// `toDoList_main/src/taskSort.js`) — `filePath` stays the target's TODO.md path,
// exactly as the other dispatch payloads use it. Unlike dispatchScan there is no
// correlation id: completion is detected by polling the stored row for a newer
// `scanned_at`, not through active_runs, so nothing needs to correlate a run
// here. Mirrors dispatchScan's return shape — the Worker payload spread onto
// `{ ok: true }` on success, `{ ok: false, reason }` via describeError on any
// failure — so the chip's error state speaks the same vocabulary as the rest.
export async function dispatchComplexityScan(target, targetFile) {
    try {
        const res = await postToWorker({
            dispatch_complexity_scan: true,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
            target_file: targetFile,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Dispatch a "capture" run through the same Worker the dispatch, triage, and
// derive flows already use (same URL + Bearer secret). Mirrors dispatchRun's
// shape: POSTs `{ dispatch_capture: true, correlation_id, args, project, repo,
// filePath }` so the Worker inserts a `run_outputs` row at status `running` and
// fires `run-capture.yml`. Takes an options object like dispatchRun —
// `{ target, correlationId, args, project }`, where `target` is
// `{ repo, file_path }` and `args`/`project` default to `''` (empty ⇒ the
// workflow's demo/auto-discover paths). The Worker payload is spread onto
// `{ ok: true }` on success; on any failure it returns `{ ok: false, reason }`
// via describeError, matching dispatchRun's error vocabulary. The card owns the
// live view via subscribeRunOutputs on the same correlation id — the Worker's
// insert of the `running` row fires the first realtime event.
export async function dispatchCapture(options) {
    const opts = options || {};
    const target = opts.target || null;
    try {
        const res = await postToWorker({
            dispatch_capture: true,
            correlation_id: opts.correlationId,
            args: opts.args || '',
            project: opts.project || '',
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Open a realtime subscription on the `run_outputs` row for one capture,
// keyed by correlation id. Mirrors subscribeAgentView's channel wiring but is
// per-capture, not a module-level singleton: the caller (the capture card) owns
// the channel and tears it down with `supabase.removeChannel(...)` on unmount
// and once status reaches a terminal value. Each INSERT/UPDATE invokes
// `onRow(payload.new)` — the Worker's insert of the `running` row fires the
// first event and `capture_result`'s update fires the terminal one. RLS scopes
// `run_outputs` to the signed-in user; the `correlation_id` filter keeps the
// channel from waking on unrelated captures. Returns the channel so the caller
// owns teardown, or `null` when realtime is unavailable (no supabase client)
// so the caller can degrade gracefully.
export function subscribeRunOutputs(correlationId, onRow) {
    if (!supabase || typeof supabase.channel !== 'function') return null;
    try {
        const channel = supabase
            .channel('run_outputs:' + correlationId)
            .on('postgres_changes',
                { event: '*', schema: 'public', table: 'run_outputs', filter: 'correlation_id=eq.' + correlationId },
                function (payload) {
                    if (typeof onRow === 'function') onRow(payload.new);
                })
            .subscribe();
        return channel;
    } catch (e) {
        return null;
    }
}


// Read the `run_outputs` row for one correlation id directly, instead of
// waiting for a realtime event to deliver it. Realtime rides a WebSocket, and
// iOS Safari drops those when the tab backgrounds, the screen locks, or the
// network moves between cellular and wifi — without reconnecting. The row
// itself settles correctly either way, so a surface that waits only on the
// socket can hang forever on a result that already exists. Every such surface
// pairs its subscription with this read. Returns the row, or null when there is
// none / the read fails, so a caller can tell "still in flight" (a row that
// isn't terminal yet) from "nothing was recorded" (null).
export async function readRunOutput(correlationId) {
    if (!correlationId) return null;
    try {
        const res = await Promise.resolve(
            supabase
                .from('run_outputs')
                .select()
                .eq('correlation_id', correlationId)
                .limit(1)
        );
        if (!res || res.error) return null;
        const rows = res.data;
        if (Array.isArray(rows)) return rows.length ? rows[0] : null;
        return rows || null;
    } catch (e) {
        return null;
    }
}


// A `run_outputs` row is terminal once the workflow has reported back — either
// outcome. Anything else (`running`, or a status added later) means the run is
// still in flight and the watcher keeps waiting.
function isTerminalRunOutput(row) {
    return !!row && (row.status === 'done' || row.status === 'failed');
}


// Whether a run's status means GitHub has not started it. One held back by its
// concurrency group reads `pending`, not `queued`, and more words mean the same.
export function isRunWaiting(status) {
    return status !== 'in_progress' && status !== 'completed';
}


// Poll a dispatched run's status through the same Worker the dispatch and
// read flows already use (same URL, same Bearer secret). Sends
// `{ status: true, correlation_id, repo, filePath }` so the Worker matches
// the run by correlation id and echoes back its lifecycle. The parsed
// response — `{ found, status, conclusion, runUrl, runId }` — is spread onto
// an `{ ok: true }` envelope so the viewer header pill can map it to a state.
// Returns `{ ok: false, reason }` via describeError on any failure, matching
// the vocabulary dispatchRun and the inject button already use. The
// correlation_id is internal plumbing for this call only — it is never shown
// in the UI.
export async function pollRunStatus(options) {
    const opts = options || {};
    const target = opts.target || null;
    try {
        const res = await postToWorker({
            status: true,
            correlation_id: opts.correlationId,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Ambient, fire-and-forget probe of whether the target repo has ANY run in
// flight right now, through the same Worker the dispatch and status flows
// already use (same URL, same Bearer secret). POSTs
// `{ active_runs: true, repo, filePath }` so the Worker reports repo-level
// in-flight state. When `workflow` is passed (e.g. `'triage'`), it is included
// in the body so the Worker scopes the probe to that workflow's runs
// (`claude-triage.yml`) rather than the default ship workflow (`claude-run.yml`);
// `'book'` scopes it to the code-book run the Understanding view dispatches;
// existing callers pass just `target`, so the field is omitted and behavior is
// unchanged. The parsed response — `{ active, count, newest }` — is spread onto
// an `{ ok: true }` envelope, mirroring pollRunStatus. Returns
// `{ ok: false, reason }` via describeError on any failure; ambient callers treat
// `ok:false` as "not active" and never raise an error toast, since for them this
// is a background liveness probe (cross-device "is something running?") rather
// than a user-initiated action. The gates in front of a dispatch fail closed.
export async function fetchActiveRuns(target, workflow) {
    const t = target || null;
    try {
        const res = await postToWorker({
            active_runs: true,
            repo: t ? t.repo : undefined,
            filePath: t ? t.file_path : undefined,
            workflow: workflow || undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Read a repo's finished and running `claude-run.yml` runs for the last `days` days
// (7, 30 or 90) through the same Worker every other call here uses. POSTs
// `{ run_history: true, days, repo, filePath }`. The answer is
// `{ repo, days, since, verdicts_read, truncated, runs }`, each run with the pull
// requests it opened and the merge gate's verdict on them; runHistory.js caches and
// counts it. The Worker reads many GitHub pages for this, hence the 30 second limit.
// Mirrors dispatchBook's shape: the answer is spread onto `{ ok: true }`, and a
// failure returns `{ ok: false, reason }` via describeError.
const RUN_HISTORY_TIMEOUT_MS = 30 * 1000;

export async function fetchRunHistory(target, days) {
    try {
        const res = await postToWorker({
            run_history: true,
            days: days,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        }, { timeoutMs: RUN_HISTORY_TIMEOUT_MS });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Read and switch a repo's hourly timer (`claude-unattended.yml`), which starts the
// next entry marked for it. Both answer `{ repo, state, off_by, last_tick_at }` on
// an `{ ok: true }` envelope, or `{ ok: false, reason }`, as fetchRunHistory does.
// unattendedTag.js turns the state into the tag on each Inject settings target.
const UNATTENDED_TIMEOUT_MS = 20 * 1000;

export async function fetchUnattended(target) {
    try {
        const res = await postToWorker({
            unattended_get: true,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        }, { timeoutMs: UNATTENDED_TIMEOUT_MS });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

export async function setUnattended(target, on) {
    try {
        const res = await postToWorker({
            unattended_set: true,
            on: !!on,
            repo: target ? target.repo : undefined,
            filePath: target ? target.file_path : undefined,
        }, { timeoutMs: UNATTENDED_TIMEOUT_MS });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Ambient, fire-and-forget probe of the target repo's latest GitHub Pages
// deployment, through the same Worker the dispatch and status flows already use
// (same URL, same Bearer secret). POSTs `{ pages_status: true, repo, filePath }`
// so the Worker reports the newest "pages build and deployment" run. The parsed
// response — `{ status, conclusion, ... }` — is spread onto an `{ ok: true }`
// envelope, mirroring fetchActiveRuns: `status !== 'completed'` means a publish
// is in flight, and on a completed run `conclusion` is `success` / `failure`.
// Returns `{ ok: false, reason }` via describeError on any failure; callers
// treat `ok:false` as "leave the current state" and never raise an error toast,
// since this is a background health probe rather than a user-initiated action.
export async function fetchPagesStatus(target) {
    const t = target || null;
    try {
        const res = await postToWorker({
            pages_status: true,
            repo: t ? t.repo : undefined,
            filePath: t ? t.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Kick off a fresh GitHub Pages publish for the target repo through the same
// Worker every other call here uses (same URL + Bearer secret). POSTs
// `{ pages_rebuild: true, repo, filePath }` so the Worker re-triggers the
// "pages build and deployment" that occasionally fails and leaves the live site
// stale. The parsed response is spread onto an `{ ok: true }` envelope, mirroring
// fetchActiveRuns; callers flip the Redeploy pill to its optimistic "Deploying"
// state on `ok:true` and then poll fetchPagesStatus to settle it. Returns
// `{ ok: false, reason }` via describeError on any failure, matching the
// vocabulary the other Worker calls already use.
export async function requestPagesRebuild(target) {
    const t = target || null;
    try {
        const res = await postToWorker({
            pages_rebuild: true,
            repo: t ? t.repo : undefined,
            filePath: t ? t.file_path : undefined,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Fetch the closing summary a completed run left behind — the agent's verdict on
// why it merged nothing — through the same Worker the dispatch and status flows
// use (same URL + Bearer secret). POSTs `{ run_result: true, run_id, repo,
// filePath }`; the Worker resolves the run's result and echoes `{ result }` (the
// summary text). The run is keyed by `run_id` (the numeric GitHub Actions run id
// persisted at reconcile); older records that predate that field fall back to
// their correlation id, which the caller passes in `runId`'s place — the Worker
// resolves either. The parsed response is spread onto an `{ ok: true }` envelope,
// mirroring pollRunStatus. Returns `{ ok: false, reason }` via describeError on
// any failure; callers treat a missing/empty `result` as "couldn't read the
// summary" and degrade to the full-log link rather than raising an error toast.
export async function fetchRunResult(runId, target) {
    const t = target || null;
    try {
        const payload = { run_result: true };
        if (runId) payload.run_id = runId;
        if (t) {
            payload.repo = t.repo;
            payload.filePath = t.file_path;
        }
        const res = await postToWorker(payload);
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// ── MODEL SETTINGS ──
// The four thin calls behind the Models panel. Each one funnels through the same
// postToWorker the rest of this file uses (same URL + Bearer secret) and returns
// the `{ ok: true, ... }` / `{ ok: false, reason }` envelope every other Worker
// call here speaks, so the panel never has to catch. The registry these read and
// write — `inject_targets`' `models` jsonb plus `auto_merge_3p`, with a
// `repo: '*'` sentinel row standing in for the per-user global default — lives
// behind the Worker; nothing here touches Supabase directly.

// The registry's `repo: '*'` sentinel is a Worker-internal row key, never a
// request value — every models route resolves identity from a real allowlisted
// row and rejects the sentinel with "Target not in allowlist". Scope is chosen
// by the `scope` field (writes) or by reading the right layer out of the
// response (reads), never by swapping the repo out for `'*'`.
function realRepoOnly(repo) {
    return (repo && repo !== '*') ? repo : undefined;
}

// The catalog of pickable models: `{ models: [{ id, provider, lanes, quota }],
// plan_lanes, ghost_model, defaults }`. `lanes` is the set of surfaces a model
// is allowlisted for, `plan_lanes` names the surfaces that bill to plan quota,
// `ghost_model` is the server-pinned model the ghost always runs on, and
// `defaults` maps each surface — including `deep`, the composer's deep-think
// send mode — to the id its workflow hardcode resolves to —
// what an unconfigured surface is really running, which the UI used to be able
// to call nothing but the word `default`. Catalog shape is the Worker's to
// define, so every field rides through untouched and the panel reads them
// defensively rather than hardcoding a model list — or a defaults map — that
// would drift the moment the Worker's changed.
export async function fetchModelCatalog() {
    try {
        const res = await postToWorker({ models: true });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Everything the Models panel renders, for the ACTIVE workspace repo — one read
// serving both scopes:
//   • `surfaces: { run|triage|derive|scan|chat|deep|ghost: { value, source } }` —
//     the resolved view, where `source` (`repo` / `global` / `default`) names the
//     layer each value fell out of. `deep` is the composer's deep-think mode; the
//     Worker resolves it repo → global → default and validates picks against the
//     `chat` lane.
//   • `global: { models: { <surface>: <id> }, autoMerge3p }` and `repo_overrides`
//     in the same shape — the RAW per-scope layers, carrying only the keys
//     explicitly set at that layer, which is what lets the panel show a scope's
//     own settings without a second request.
//
// `repo` is ALWAYS a real repo, at either scope. The registry's `repo: '*'`
// sentinel row is a Worker-internal key, never a request value: the Worker
// resolves identity from a real allowlisted row, so a request naming `'*'` is
// refused with "Target not in allowlist" — which reads like a broken allowlist
// rather than the caller's mistake it actually is. Strip it here so no caller
// can resurrect that, and pick the global layer out of the response instead.
export async function fetchModelSettings(repo) {
    try {
        const res = await postToWorker({ models_get: true, repo: realRepoOnly(repo) });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Pin one surface to one model at `scope` ('repo' or 'global'), or clear it back
// to inherited by passing `model: null`. `repo` is ALWAYS the active workspace
// repo, even for a global-scope write — the Worker resolves the auth context
// from it and reads `scope` to decide which row it lands on.
export async function saveModelSetting(options) {
    const o = options || {};
    try {
        const res = await postToWorker({
            models_set: true,
            scope: o.scope,
            surface: o.surface,
            model: o.model === undefined ? null : o.model,
            repo: realRepoOnly(o.repo),
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Flip the auto-merge-3p flag at `scope`. Same route and same always-send-the-
// active-repo rule as saveModelSetting; only the payload key differs, since the
// flag is a peer of the per-surface picks rather than one of them.
export async function saveAutoMerge3p(options) {
    const o = options || {};
    try {
        const res = await postToWorker({
            models_set: true,
            scope: o.scope,
            auto_merge_3p: !!o.value,
            repo: realRepoOnly(o.repo),
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Cross-check whether an entry's marker is present in a merged PR through the
// same Worker the dispatch and status flows already use (same URL, same Bearer
// secret). Sends `{ resolve: true, entry_id }` so the Worker searches merged PR
// bodies for the entry's `<!-- id: entry_id -->` marker and echoes back
// `{ found, pr_number, merge_commit_sha }`. A `found:true` carrying a
// `merge_commit_sha` is positive proof the entry shipped — used to retroactively
// promote a run record that was over-asserted as FAILED back to SHIPPED.
// The answer may also carry `open_pr: { number, url }` beside `found: false`, for a
// pull request that is open and not merged yet. With a `target` the Worker looks in
// that repo; without one it looks in its default repo.
// Returns `{ ok: false, reason }` via describeError on any failure, matching the
// vocabulary dispatchRun and pollRunStatus already use.
export async function resolveEntryByMarker(entryId, target) {
    if (!entryId) return { ok: false, reason: 'No entry id' };
    try {
        const payload = { resolve: true, entry_id: entryId };
        if (target) {
            payload.repo = target.repo;
            payload.filePath = target.file_path;
        }
        const res = await postToWorker(payload);
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Roll back an entry's shipped change through the Worker's already-deployed
// full-auto `revert` route (same URL + Bearer secret as every other call here).
// POSTs `{ revert: true, entry_id }` — plus `repo` + `filePath` from `target`
// when supplied, so a run shipped to a non-default workspace reverts against the
// correct repo, mirroring pollRunStatus. The Worker resolves the marker to its
// merged PR, opens a revert PR via GraphQL, and auto-merges it so deploy.yml
// ships the rollback. The parsed response — `{ merged, reason, revert_pr_url }`
// — is spread onto an `{ ok: true }` envelope: `merged:true` is a completed
// rollback, `merged:false` carries a `reason` and `revert_pr_url` for the user
// to finish in GitHub. Returns `{ ok: false, reason }` via describeError on any
// failure (404 nothing-to-revert, 409 already-a-revert, 5xx), matching the
// vocabulary the other Worker calls already use.
export async function revertEntry(entryId, target) {
    if (!entryId) return { ok: false, reason: 'No entry id' };
    try {
        const payload = { revert: true, entry_id: entryId };
        if (target) {
            payload.repo = target.repo;
            payload.filePath = target.file_path;
        }
        const res = await postToWorker(payload);
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}


// Fetch the Worker's allowlist of repos the chat workspace can target. Mirrors
// postToWorker's wiring (same URL + Bearer secret) but POSTs `{ repos: true }`,
// to which the Worker replies `{ ok: true, default, repos: [{ repo, srcPrefix }] }`.
// Returns the parsed `{ default, repos }` object on success, or null on any
// failure so the caller can fall back to a hardcoded default and degrade
// gracefully without surfacing an error.
export async function fetchAllowedRepos() {
    try {
        const res = await postToWorker({ repos: true }, { timeoutMs: TARGETS_READ_LIMIT_MS });
        if (!res || !Array.isArray(res.repos)) return null;
        return { default: res.default, repos: res.repos };
    } catch (e) {
        return null;
    }
}


// Test connection sends `{ test: true }` plus repo/filePath when at least
// one target is defined — the Worker exercises the same route a real
// inject would take. With no targets defined, the request omits repo/
// filePath entirely so the Worker falls back to its default target;
// keeps "Test connection" usable before the user has set up any targets.
async function testConnection() {
    const first = (cachedTargets && cachedTargets.length > 0) ? cachedTargets[0] : null;
    try {
        const body = { test: true };
        if (first) {
            body.repo = first.repo;
            body.filePath = first.file_path;
        }
        await postToWorker(body);
        writeLastTest('ok', first ? first.nickname : '');
        const label = first
            ? 'Connected (target: ' + first.nickname + ')'
            : 'Connected';
        return { ok: true, label: label };
    } catch (e) {
        const label = describeError(e);
        writeLastTest(label, '');
        return { ok: false, label: label };
    }
}


// ── INJECT BUTTON FACTORY ──
// Builds a single inject button used in both the desktop descSibling panel
// and the mobile edit modal. Returns the button element. State is computed
// from `item` via refreshInjectButton — callers should re-refresh when the
// description changes (becomes empty / non-empty) or after a successful
// inject.
//
// `options.onInjected(item, target)` fires after a successful POST so callers
// can re-sync any other UI they own (e.g., the mobile edit modal can swap its
// own copy of the button alongside the row's) and offer follow-up actions on
// the entry that just landed. The resolved inject target rides along because
// the click handler is the only place it exists — a caller that wants to run
// the new entry needs the same repo / file_path this POST wrote to, and
// re-resolving it call-side would duplicate the routing lookup below. The
// handler stashes the item on the button so refreshAllInjectButtons can
// re-render every visible button after a config change without each caller
// re-registering.
export function makeInjectButton(item, options) {
    const opts = options || {};
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'injectBtn';
    btn._injectItem = item;
    btn._injectProjectName = typeof opts.projectName === 'string'
        ? opts.projectName
        : '';

    // Inline SVG icons — upload arrow for ready/unconfigured, checkmark for
    // injected. Matching the inline-SVG approach used elsewhere in the app
    // (toDoRow.js, modals.js) instead of importing icon assets.
    btn.innerHTML = injectBtnInnerHTML('ready');

    refreshInjectButton(btn, item);

    btn.addEventListener('click', async function(event) {
        event.stopPropagation();
        if (btn.disabled) return;
        const state = btn.dataset.state || '';

        if (state === 'unconfigured') {
            showInjectSettingsModal();
            return;
        }
        if (state === 'no-target') {
            showInjectSettingsModal({ focusSection: 'projectRouting' });
            return;
        }
        if (state === 'injected') return;
        if (state === 'ready') {
            // Disable immediately to block double-clicks during the in-
            // flight request (acceptance criteria: double-click must not
            // produce two commits).
            btn.disabled = true;
            const targetId = listLogic.getProjectTargetId(btn._injectProjectName || '');
            const target = findTargetById(targetId);
            const result = await injectDescription(item, target);
            if (result.ok) {
                // The entry landed in TODO.md in every ok case. When the
                // entry-id persistence write failed, say so explicitly — the
                // inject succeeded but the task couldn't be linked to its
                // entry — without reading as a failed inject.
                if (result.linkFailed) {
                    showInjectToast('Injected to TODO.md, but couldn’t link this task to its entry', 'error');
                } else {
                    showInjectToast('Injected to TODO.md');
                }
                refreshInjectButton(btn, item);
                // injectDescription just stamped item.injectedAt — surface the
                // amber pending dot on this row's description indicator now.
                emitTodoRunStatusChange();
                if (typeof opts.onInjected === 'function') opts.onInjected(item, target);
            } else {
                showInjectToast('Inject failed — ' + result.reason, 'error');
                btn.disabled = false;
            }
        }
    });

    return btn;
}

function injectBtnInnerHTML(state) {
    if (state === 'injected') {
        return '<svg class="injectBtnIcon" viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 7.5 6 10.5 11 4.5"/></svg>'
             + '<span class="injectBtnLabel">Injected</span>';
    }
    return '<svg class="injectBtnIcon" viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="7" y1="11.5" x2="7" y2="3"/><polyline points="3.5 6.5 7 3 10.5 6.5"/><line x1="3" y1="13" x2="11" y2="13"/></svg>'
         + '<span class="injectBtnLabel"></span>';
}

// State precedence (top wins):
//   1. unconfigured  — no Worker URL / shared secret on this device
//   2. no-target     — project has no inject_targets row mapped
//   3. hidden        — description text is empty
//   4. injected      — item.injectedAt already set
//   5. ready         — terminal happy-path state
// (1) and (2) are visible-but-dimmed call-to-action states that override
// the empty-desc hide so the user always has a place to fix the missing
// pre-requisite. Once both are satisfied, the button reverts to the
// "hides on empty desc" rhythm the description editor depends on.
export function refreshInjectButton(btn, item, projectName) {
    if (!btn || !item) return;
    btn._injectItem = item;
    if (typeof projectName === 'string') {
        btn._injectProjectName = projectName;
    }
    const project = btn._injectProjectName || '';

    if (!isInjectConfigured()) {
        btn.style.display = '';
        btn.dataset.state = 'unconfigured';
        btn.disabled = false;
        btn.classList.add('injectBtn--unconfigured');
        btn.classList.remove('injectBtn--no-target');
        btn.classList.remove('injectBtn--injected');
        btn.innerHTML = injectBtnInnerHTML('unconfigured');
        const label = btn.querySelector('.injectBtnLabel');
        if (label) label.textContent = 'Inject';
        btn.setAttribute('aria-label', 'Open inject settings');
        btn.title = 'Inject is not configured — open settings';
        return;
    }

    const targetId = project ? listLogic.getProjectTargetId(project) : null;
    if (!targetId) {
        btn.style.display = '';
        btn.dataset.state = 'no-target';
        btn.disabled = false;
        btn.classList.add('injectBtn--no-target');
        btn.classList.remove('injectBtn--unconfigured');
        btn.classList.remove('injectBtn--injected');
        btn.innerHTML = injectBtnInnerHTML('no-target');
        const noTargetLabel = btn.querySelector('.injectBtnLabel');
        if (noTargetLabel) noTargetLabel.textContent = 'Set inject target';
        btn.setAttribute('aria-label', 'Set inject target for this project');
        btn.title = "This project doesn't have an inject target — open settings";
        return;
    }

    const hasDesc = !!(item.desc && item.desc.trim().length > 0);
    if (!hasDesc) {
        btn.style.display = 'none';
        btn.disabled = true;
        btn.dataset.state = 'hidden';
        return;
    }
    btn.style.display = '';

    if (item.injectedAt) {
        btn.dataset.state = 'injected';
        btn.disabled = true;
        btn.classList.remove('injectBtn--unconfigured');
        btn.classList.remove('injectBtn--no-target');
        btn.classList.add('injectBtn--injected');
        btn.innerHTML = injectBtnInnerHTML('injected');
        btn.setAttribute('aria-label', 'Already injected to TODO.md');
        btn.title = 'This description was already sent to TODO.md';
        return;
    }

    btn.dataset.state = 'ready';
    btn.disabled = false;
    btn.classList.remove('injectBtn--unconfigured');
    btn.classList.remove('injectBtn--no-target');
    btn.classList.remove('injectBtn--injected');
    btn.innerHTML = injectBtnInnerHTML('ready');
    const label = btn.querySelector('.injectBtnLabel');
    if (label) label.textContent = 'Inject to TODO.md';
    btn.setAttribute('aria-label', 'Inject description to TODO.md');
    btn.title = 'Send this description to TODO.md';
}

// Look up a target by id in the module-level cache populated by
// loadInjectTargets. Returns null when the id doesn't match or the cache
// is empty (e.g. before initInjectTargets has run). Exported so the click
// handler can resolve the active project's target_id into a row without
// re-fetching from Supabase on every inject.
export function findTargetById(id) {
    if (!id || !Array.isArray(cachedTargets)) return null;
    for (let i = 0; i < cachedTargets.length; i++) {
        if (cachedTargets[i] && cachedTargets[i].id === id) return cachedTargets[i];
    }
    return null;
}

// Warm the targets cache at app boot so inject buttons rendering before
// the settings modal opens can already resolve their project's
// target_id. Called from main.js after the Supabase session is ready.
//
// The repo purposes are warmed FIRST, so no target descriptor is ever reachable
// through findTargetById before it carries one. Doing it the other way round
// leaves a window in which the coverage surface resolves a routed target with no
// purpose and reads `project.md` on an assignment repo — a read that 404s and
// classifies the project as having no context at all.
export async function initInjectTargets() {
    await ensureRepoPurposes();
    await readInjectTargets();
    announceTargetsLoaded();
}

function announceTargetsLoaded() {
    refreshAllInjectButtons();
    // The cache is warm now. Tell the surfaces that resolve a routed target off
    // it — the coverage tab mounts long before this lands and leaves its read
    // unresolved rather than mis-settling as "no context document", so without
    // this signal it would only re-read on the next project switch. Distinct
    // from `injectTargetsChanged`, which reports a user edit to the target set;
    // this one reports the boot warm-up completing, once, and again when a read
    // succeeds after one that failed.
    try {
        document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
    } catch (e) { /* defensive: non-DOM environment */ }
}

function refreshAllInjectButtons() {
    const buttons = document.querySelectorAll('.injectBtn');
    buttons.forEach(function(btn) {
        const item = btn._injectItem;
        if (item) refreshInjectButton(btn, item);
    });
    // Inject-cache state changed (targets loaded, routing toggled,
    // config saved/cleared) — give the read-only TODO.md viewer card
    // in main.js a chance to re-evaluate against the new state. Reusing
    // the existing mainListRendered event keeps the viewer's wiring to
    // a single listener.
    try {
        document.dispatchEvent(new CustomEvent('mainListRendered'));
    } catch (e) { /* defensive */ }
}


// ── INJECT TARGETS ──
// Targets are stored in the `inject_targets` Supabase table, scoped per-
// user via RLS. The settings modal lists them; an add/edit sub-modal
// writes through here. The inject button itself does NOT consume these
// yet — per-project routing lands in a follow-up entry.

// Fetch each allowlisted repo's purpose once and remember it. Single-flighted so
// a burst of loadInjectTargets calls (the onboard poll runs one every 4s) makes
// at most one request, and left null on failure so a later load retries rather
// than settling on a blank answer. Never rejects: fetchAllowedRepos already
// swallows an unreachable or unconfigured Worker.
async function ensureRepoPurposes() {
    if (cachedRepoPurposes) return;
    if (!repoPurposesInFlight) {
        repoPurposesInFlight = fetchAllowedRepos().then(function(allowed) {
            repoPurposesInFlight = null;
            if (!allowed || !Array.isArray(allowed.repos)) return;
            const map = Object.create(null);
            allowed.repos.forEach(function(r) {
                if (r && r.repo && r.purpose) {
                    map[normalizeOnboardRepo(r.repo)] = normalizePurpose(r.purpose);
                }
            });
            cachedRepoPurposes = map;
        });
    }
    await repoPurposesInFlight;
}

// Stamp each cached target with its repo's registry purpose so findTargetById
// returns a descriptor the coverage layer can route on. Only repos the allowlist
// actually named are touched, so a purpose the target row already carried
// survives a fetch that failed or answered without one.
function stampTargetPurposes() {
    if (!cachedRepoPurposes || !Array.isArray(cachedTargets)) return;
    cachedTargets.forEach(function(t) {
        if (!t || !t.repo) return;
        const purpose = cachedRepoPurposes[normalizeOnboardRepo(t.repo)];
        if (purpose) t.purpose = purpose;
    });
}

// Whether the list of targets is known, from a read or from the one saved on this
// device. Until then an empty cache means "not known", not "no targets" — the
// Understanding, Structure and Results views read this to show a loading state
// rather than claiming a linked project isn't linked.
export function targetsLoaded() {
    return targetsKnown;
}

// How the latest read of the targets ended: 'reading' until the first one has, then
// 'read' or 'failed'. A read on its way leaves it alone, so nothing blinks.
let targetsState = 'reading';
export function targetsReadState() {
    return targetsState;
}

function setTargetsState(state, listChanged) {
    if (state === targetsState && !listChanged) return;
    targetsState = state;
    try {
        document.dispatchEvent(new CustomEvent('injectTargetsReadChanged'));
    } catch (e) { /* defensive: non-DOM environment */ }
}

// How long a read of the targets, and the Worker call before the first one, may take.
const TARGETS_READ_LIMIT_MS = 8000;
// How long after each failed read the next one starts. The last wait repeats.
const TARGETS_RETRY_DELAYS_MS = [5000, 15000, 30000, 60000];
let targetsRetries = 0;
let targetsRetryTimer = null;

function stopTargetsRetry() {
    clearTimeout(targetsRetryTimer);
    targetsRetryTimer = null;
}

function scheduleTargetsRetry() {
    if (targetsRetryTimer || document.visibilityState !== 'visible') return;
    const delay = TARGETS_RETRY_DELAYS_MS[Math.min(targetsRetries, TARGETS_RETRY_DELAYS_MS.length - 1)];
    targetsRetryTimer = setTimeout(function() {
        targetsRetries += 1;
        loadInjectTargets();
    }, delay);
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', function() {
        if (targetsState !== 'failed') return;
        stopTargetsRetry();
        if (document.visibilityState === 'visible') loadInjectTargets();
    });
}

function withinReadLimit(promise) {
    let timer = null;
    const limit = new Promise(function(resolve, reject) {
        timer = setTimeout(function() { reject(new Error('Timed out')); }, TARGETS_READ_LIMIT_MS);
    });
    return Promise.race([promise, limit]).finally(function() { clearTimeout(timer); });
}

// The signed-in user as { id, failed }, no id when there is none to be had. `failed`
// says that a session may exist but could not be read. Never rejects.
async function readSessionUser() {
    try {
        const res = await withinReadLimit(supabase.auth.getSession());
        const session = res && res.data && res.data.session;
        return { id: (session && session.user && session.user.id) || null, failed: !!(res && res.error) };
    } catch (e) {
        return { id: null, failed: false };
    }
}

function saveTargets() {
    if (!cachedTargetsUserId) return;
    try {
        localStorage.setItem(TARGETS_KEY, JSON.stringify({ userId: cachedTargetsUserId, rows: cachedTargets }));
    } catch (e) { /* private mode */ }
}

// The rows this device saved for the user, or null.
function readSavedTargets(userId) {
    try {
        const saved = JSON.parse(localStorage.getItem(TARGETS_KEY));
        return saved && saved.userId === userId && Array.isArray(saved.rows) ? saved.rows : null;
    } catch (e) {
        return null;
    }
}

// After a failed read: the list in memory stays, or the saved one takes its place when
// memory has none or another user's. With no user to check against, memory is all there is.
// Returns whether the list is another one now.
function keepLastTargets(userId) {
    if (!userId || (targetsKnown && cachedTargetsUserId === userId)) return false;
    const saved = readSavedTargets(userId);
    const changed = targetsKnown || !!saved;
    cachedTargets = saved || [];
    cachedTargetsUserId = saved ? userId : null;
    targetsKnown = !!saved;
    stampTargetPurposes();
    return changed;
}

export async function loadInjectTargets() {
    const recovered = await readInjectTargets();
    // The purposes come first, as they do at boot.
    if (recovered) ensureRepoPurposes().then(announceTargetsLoaded);
    return cachedTargets;
}

// Reads the rows once. Resolves to true when it succeeded after a read that failed.
async function readInjectTargets() {
    stopTargetsRetry();
    const asked = readSessionUser();
    let rows = null;
    try {
        const res = await withinReadLimit(supabase
            .from('inject_targets')
            .select()
            .order('created_at'));
        if (!(res && res.error)) rows = (res && res.data) || [];
    } catch (e) { /* counts as failed */ }
    const user = await asked;
    // Without its session the read goes out signed out, and row level security then
    // answers with no rows instead of an error.
    if (rows && !rows.length && user.failed) rows = null;

    if (!rows) {
        setTargetsState('failed', keepLastTargets(user.id));
        scheduleTargetsRetry();
        return false;
    }
    const recovered = targetsState === 'failed';
    cachedTargets = rows;
    cachedTargetsUserId = user.id;
    targetsKnown = true;
    stampTargetPurposes();
    saveTargets();
    stopTargetsRetry();
    targetsRetries = 0;
    // Never await the allowlist here: loadInjectTargets is on the boot path
    // and inside the onboard poll, and making it wait on a Worker round-trip
    // would reorder everything downstream of it. initInjectTargets warms the
    // purposes BEFORE the first load precisely so this stamp already has an
    // answer; this only covers a caller that reached here first, or a boot
    // fetch that failed, by re-stamping a tick later.
    if (!cachedRepoPurposes) {
        ensureRepoPurposes().then(function() {
            if (!cachedRepoPurposes) return;
            stampTargetPurposes();
            saveTargets();
        });
    }
    setTargetsState('read');
    return recovered;
}

// What the Pipeline view and Inject settings say about the read of the repos: a line,
// and "Try again" once it failed. Returns { el, paint }. The line stays in the page when
// it is empty, since screen readers only announce text that lands in one that is there,
// and is left alone while its text stays the same, so a retry announces nothing.
//
// deps: readState(), isListKnown(), reload() → a promise that settles when that read has
// ended, and buttonClass.
export function createTargetsReadNote(deps) {
    const root = document.createElement('div');
    root.className = 'targetsReadNote';
    const line = document.createElement('p');
    line.className = 'targetsReadLine';
    line.setAttribute('role', 'status');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = deps.buttonClass;
    root.append(line);

    let trying = false;
    button.addEventListener('click', async function() {
        const hadFocus = document.activeElement === button;
        trying = true;
        paint();
        try {
            await deps.reload();
        } finally {
            trying = false;
            paint();
            // Disabling the button dropped its focus. Whatever took it since keeps it.
            if (hadFocus && button.isConnected && document.activeElement === document.body) button.focus();
        }
    });

    function lineText(state, known) {
        if (state === 'failed') {
            return known
                ? 'Couldn\'t reach your account. These are the last repos saved on this device.'
                : 'Couldn\'t reach your account, so your repos can\'t be shown yet.';
        }
        return state === 'reading' && !known ? 'Loading your repos…' : '';
    }

    function paint() {
        const state = deps.readState();
        const text = lineText(state, deps.isListKnown());
        if (line.textContent !== text) line.textContent = text;
        button.disabled = trying;
        button.textContent = trying ? 'Trying…' : 'Try again';
        if (state !== 'failed') button.remove();
        else if (!button.parentElement) root.append(button);
    }

    paint();
    return { el: root, paint: paint };
}

// Read-only snapshot of the inject-targets cache populated by loadInjectTargets.
// The chat workspace menu projects this list (mapped to each row's `repo`) as
// its single source of truth, so the menu and Inject settings never drift.
// Returns a shallow copy so callers can't mutate the cache in place.
export function getCachedTargets() {
    return Array.isArray(cachedTargets) ? cachedTargets.slice() : [];
}

// Tell any listener (the chat workspace menu) that the inject-targets set
// changed on a successful Supabase write, so it can re-project its repo list
// without a page reload. Coalesce a burst of mutations into a single event via
// a microtask hop — rapid add/edit/deletes repaint once rather than per write.
let injectTargetsChangedPending = false;
function notifyInjectTargetsChanged() {
    if (injectTargetsChangedPending) return;
    injectTargetsChangedPending = true;
    Promise.resolve().then(function() {
        injectTargetsChangedPending = false;
        try {
            document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        } catch (e) { /* defensive: non-DOM environment */ }
    });
}

async function insertInjectTarget(values) {
    try {
        const sessionResult = await supabase.auth.getSession();
        const session = sessionResult
            && sessionResult.data
            && sessionResult.data.session;
        if (!session) return { ok: false, reason: 'Not signed in' };
        const row = {
            user_id: session.user.id,
            nickname: values.nickname,
            repo: values.repo,
            file_path: values.file_path,
        };
        const res = await supabase.from('inject_targets').insert(row);
        if (res && res.error) return classifyTargetError(res.error);
        notifyInjectTargetsChanged();
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: 'Save failed' };
    }
}

// `values.shape` is present only when the edit changes it. Row level security
// turns a refused update into a success that touched nothing, so a shape write
// reads the row back and counts only when the new shape is on it.
async function updateInjectTarget(id, values) {
    try {
        const row = {
            nickname: values.nickname,
            repo: values.repo,
            file_path: values.file_path,
        };
        if (values.shape) row.shape = values.shape;
        const write = supabase.from('inject_targets').update(row).eq('id', id);
        const res = await (values.shape ? write.select() : write);
        if (res && res.error) return classifyTargetError(res.error);
        if (values.shape) {
            const saved = res && Array.isArray(res.data) ? res.data[0] : null;
            if (!saved || saved.shape !== values.shape) return { ok: false, reason: 'Shape not saved' };
        }
        notifyInjectTargetsChanged();
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: 'Save failed' };
    }
}

// Persist ONLY the `enabled` flag for a target. Kept separate from
// updateInjectTarget so the enable/disable toggle never touches the
// nickname/repo/file_path columns (and never sends user_id — the table's
// RLS gates on user_id = auth.uid() and the update must not overwrite it).
async function setInjectTargetEnabled(id, enabled) {
    try {
        const res = await supabase
            .from('inject_targets')
            .update({ enabled: enabled })
            .eq('id', id);
        if (res && res.error) return { ok: false, reason: 'Save failed' };
        notifyInjectTargetsChanged();
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: 'Save failed' };
    }
}

async function deleteInjectTarget(id) {
    try {
        const res = await supabase
            .from('inject_targets')
            .delete()
            .eq('id', id);
        if (res && res.error) return { ok: false, reason: 'Delete failed' };
        notifyInjectTargetsChanged();
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: 'Delete failed' };
    }
}

// Map a Supabase error into a repo-collision, a nickname-collision (so the
// sub-modal can surface either inline against the offending field) or a
// generic save failure. The unique indexes on (user_id, lower(repo)) and
// (user_id, nickname) are the source of truth for duplicate detection — we
// just translate their error shape.
export function classifyTargetError(err) {
    const code = err && err.code;
    const msg  = (err && err.message) || '';
    const details = (err && err.details) || '';
    if (/inject_targets_user_repo_ci/.test(msg + ' ' + details)) {
        return { ok: false, reason: 'duplicate-repo' };
    }
    if (code === '23505' || /duplicate|unique/i.test(msg)) {
        return { ok: false, reason: 'duplicate-nickname' };
    }
    return { ok: false, reason: 'Save failed' };
}

function validateTargetForm(values) {
    const errors = {};
    if (!values.nickname) errors.nickname = 'Nickname is required';
    if (!values.repo) {
        errors.repo = 'Repo is required';
    } else if (!/^[^\s/]+\/[^\s/]+$/.test(values.repo)) {
        errors.repo = 'Use the format owner/repository';
    }
    if (!values.file_path) errors.file_path = 'File path is required';
    return errors;
}

// Canonicalize a typed repo before validation: strip a pasted github.com
// URL prefix and a trailing `/` or `.git`. Casing is kept as typed — the
// Worker's resolveTarget matches on the stored string, and GitHub slugs are
// case-insensitive, so existing rows need no migration.
export function canonicalizeTargetRepo(raw) {
    let repo = String(raw || '').trim();
    repo = repo.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '');
    repo = repo.replace(/\/+$/, '');
    repo = repo.replace(/\.git$/i, '');
    repo = repo.replace(/\/+$/, '');
    return repo;
}

// Return the cached target already pointing at `repo` under any casing,
// skipping `excludeId` (the row being edited), or null when there is none.
export function findDuplicateTarget(repo, targets, excludeId) {
    if (!Array.isArray(targets)) return null;
    const key = normalizeOnboardRepo(repo);
    for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        if (!t || (excludeId && t.id === excludeId)) continue;
        if (normalizeOnboardRepo(t.repo) === key) return t;
    }
    return null;
}


// The shapes `inject_targets.shape` stores, under their long names. The Worker
// maps them to the short ones the onboard workflow takes.
const TARGET_SHAPES = [
    'build-pipeline', 'served-from-source', 'console', 'desktop',
    'maui', 'ios', 'sql', 'repo-only',
];

// ── TARGET SUB-MODAL ──
// Add / edit sub-modal mounted on top of the settings modal. Escape only
// closes this sub-modal — the parent settings modal stays open. Closes
// the same 3 ways as the parent (X / backdrop / Escape).
function showInjectTargetSubModal(options) {
    const opts = options || {};
    const existing = opts.target || null;
    const isEdit = !!existing;

    const prior = document.getElementById('injectTargetSubBackdrop');
    if (prior && prior.parentNode) prior.parentNode.removeChild(prior);

    const backdrop = document.createElement('div');
    backdrop.id = 'injectTargetSubBackdrop';

    const dialog = document.createElement('div');
    dialog.id = 'injectTargetSubModal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'injectTargetSubTitle');

    const header = document.createElement('div');
    header.id = 'injectTargetSubHeader';
    const title = document.createElement('div');
    title.id = 'injectTargetSubTitle';
    title.textContent = isEdit ? 'Edit inject target' : 'Add inject target';
    const closeX = document.createElement('button');
    closeX.id = 'injectTargetSubClose';
    closeX.type = 'button';
    closeX.setAttribute('aria-label', 'Close target editor');
    closeX.textContent = '×';
    header.appendChild(title);
    header.appendChild(closeX);

    const body = document.createElement('div');
    body.id = 'injectTargetSubBody';

    function makeField(labelText, inputId, placeholder, initial) {
        const wrap = document.createElement('label');
        wrap.className = 'injectFieldLabel';
        wrap.textContent = labelText;
        const input = document.createElement('input');
        input.id = inputId;
        input.className = 'injectTargetSubInput';
        input.type = 'text';
        input.autocomplete = 'off';
        input.spellcheck = false;
        if (placeholder) input.placeholder = placeholder;
        input.value = initial || '';
        const err = document.createElement('div');
        err.className = 'injectTargetSubError';
        err.id = inputId + 'Error';
        err.setAttribute('aria-live', 'polite');
        wrap.appendChild(input);
        wrap.appendChild(err);
        body.appendChild(wrap);
        return { input: input, err: err };
    }

    const nicknameField = makeField(
        'Nickname',
        'injectTargetNicknameInput',
        '',
        existing ? existing.nickname : ''
    );
    const repoField = makeField(
        'Repo',
        'injectTargetRepoInput',
        'owner/repository',
        existing ? existing.repo : ''
    );
    const filePathField = makeField(
        'File path',
        'injectTargetFilePathInput',
        '',
        existing ? existing.file_path : 'TODO.md'
    );

    // Shape decides which template files the repo is measured against, so a
    // change has to be previewed before it can be saved. The add flow has none
    // (onboarding writes the first one) and the `*` defaults row has no repo.
    const storedShape = (existing && existing.shape) || '';
    const shapeField = isEdit && existing.repo !== '*' ? buildShapeField(storedShape) : null;
    if (shapeField) body.appendChild(shapeField.node);

    const actions = document.createElement('div');
    actions.id = 'injectTargetSubActions';

    const cancelBtn = document.createElement('button');
    cancelBtn.id = 'injectTargetSubCancel';
    cancelBtn.type = 'button';
    cancelBtn.className = 'injectSettingsBtn';
    cancelBtn.textContent = 'Cancel';

    const saveBtn = document.createElement('button');
    saveBtn.id = 'injectTargetSubSave';
    saveBtn.type = 'button';
    saveBtn.className = 'injectSettingsBtn injectSettingsBtn--primary';
    saveBtn.textContent = 'Save';

    actions.appendChild(cancelBtn);
    actions.appendChild(saveBtn);

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(actions);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    function clearErrors() {
        nicknameField.err.textContent = '';
        repoField.err.textContent = '';
        filePathField.err.textContent = '';
        if (shapeField) shapeField.err.textContent = '';
    }

    function setError(field, msg) {
        field.err.textContent = msg || '';
    }

    let saving = false;
    // Stops the preview in flight, or null when none is.
    let stopPreview = null;
    // True while the panel shows a report for the selected shape and repo.
    let previewed = false;

    function shapeChanged() {
        return !!shapeField && shapeField.select.value !== storedShape;
    }

    function syncShapeControls() {
        const changed = shapeChanged();
        saveBtn.disabled = saving || (changed && !previewed);
        saveBtn.textContent = changed && previewed ? 'Change shape' : 'Save';
        if (!shapeField) return;
        shapeField.previewBtn.hidden = !changed;
        shapeField.previewBtn.disabled = !!stopPreview;
        shapeField.spinner.hidden = !stopPreview;
    }

    // Drop the preview, in flight or on screen: it only holds for the shape and
    // repo it was run with.
    function clearPreview() {
        if (stopPreview) stopPreview();
        stopPreview = null;
        previewed = false;
        if (shapeField) {
            shapeField.err.textContent = '';
            shapeField.panel.innerHTML = '';
            shapeField.panel.hidden = true;
        }
        syncShapeControls();
    }

    function onPreviewSettled(shape, result) {
        stopPreview = null;
        if (result.report) {
            renderShapePreview(shapeField.panel, shape, result.report);
            previewed = true;
        } else {
            renderPreflightVerdictError(shapeField.panel, result.reason, {
                onRetry: function() {
                    clearPreview();
                    if (!result.reread) {
                        startPreview();
                        return;
                    }
                    stopPreview = result.reread();
                    syncShapeControls();
                },
            });
        }
        syncShapeControls();
        if (typeof shapeField.panel.scrollIntoView === 'function') {
            shapeField.panel.scrollIntoView({ block: 'nearest' });
        }
    }

    function startPreview() {
        clearPreview();
        const repo = canonicalizeTargetRepo(repoField.input.value);
        const repoError = validateTargetForm({ repo: repo }).repo;
        setError(repoField, repoError);
        if (repoError) return;
        const shape = shapeField.select.value;
        stopPreview = watchPreflight(repo, shape, existing.purpose || 'personal', function(result) {
            onPreviewSettled(shape, result);
        });
        syncShapeControls();
    }

    if (shapeField) {
        shapeField.select.addEventListener('change', clearPreview);
        repoField.input.addEventListener('input', clearPreview);
        shapeField.previewBtn.addEventListener('click', startPreview);
        syncShapeControls();
    }

    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        if (stopPreview) stopPreview();
        document.removeEventListener('keydown', onKeydown, true);
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    }

    // Capture-phase keydown so Escape closes only the sub-modal and the
    // parent settings modal's Escape handler never fires for the same
    // event. stopPropagation prevents the bubble-phase parent handler.
    function onKeydown(event) {
        if (event.key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            close();
        }
    }

    closeX.addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    backdrop.addEventListener('click', function(event) {
        if (event.target === backdrop) close();
    });
    document.addEventListener('keydown', onKeydown, true);

    async function onSave() {
        clearErrors();
        const values = {
            nickname: nicknameField.input.value.trim(),
            repo: canonicalizeTargetRepo(repoField.input.value),
            file_path: filePathField.input.value.trim(),
        };
        const errors = validateTargetForm(values);
        if (errors.nickname || errors.repo || errors.file_path) {
            if (errors.nickname) setError(nicknameField, errors.nickname);
            if (errors.repo) setError(repoField, errors.repo);
            if (errors.file_path) setError(filePathField, errors.file_path);
            return;
        }
        if (shapeChanged()) values.shape = shapeField.select.value;
        saving = true;
        saveBtn.disabled = true;
        // Same repo under another spelling would save as a second row —
        // check a fresh load, never the (possibly stale) module cache.
        const freshTargets = await loadInjectTargets();
        const dup = findDuplicateTarget(values.repo, freshTargets, existing ? existing.id : null);
        if (dup) {
            saving = false;
            saveBtn.disabled = false;
            syncShapeControls();
            setError(repoField, 'Already a target: ' + (dup.nickname || dup.repo));
            return;
        }
        const result = isEdit
            ? await updateInjectTarget(existing.id, values)
            : await insertInjectTarget(values);
        saving = false;
        saveBtn.disabled = false;
        syncShapeControls();
        if (!result.ok) {
            if (values.shape) setError(shapeField, 'Shape not saved');
            if (result.reason === 'duplicate-repo') {
                setError(repoField, 'Already a target under another spelling');
            } else if (result.reason === 'duplicate-nickname') {
                setError(nicknameField, 'A target with this nickname already exists');
            } else if (!values.shape) {
                setError(nicknameField, result.reason || 'Save failed');
            }
            return;
        }
        close();
        if (typeof opts.onSaved === 'function') opts.onSaved();
        if (values.shape) {
            showInjectToast('Shape changed to ' + values.shape + '. Run Check to see what a refresh would do.');
        }
    }

    saveBtn.addEventListener('click', onSave);

    setTimeout(function() {
        try { nicknameField.input.focus(); } catch (e) { /* defensive */ }
    }, 0);
}

// The edit dialog's Shape controls: the select on `storedShape`, its helper
// line, the preview button and the (hidden) panel its report renders into. The
// dialog owns the behaviour.
function buildShapeField(storedShape) {
    const node = document.createElement('div');
    node.className = 'injectShapeField';

    const label = document.createElement('label');
    label.className = 'injectFieldLabel';
    label.textContent = 'Shape';
    const select = document.createElement('select');
    select.id = 'injectTargetShapeSelect';
    select.className = 'injectOnboardShapeSelect';
    select.setAttribute('aria-describedby', 'injectTargetShapeHint');
    // A stored name outside the list is shown as it is, so the select never
    // claims a shape the row doesn't have.
    const names = !storedShape || TARGET_SHAPES.includes(storedShape)
        ? TARGET_SHAPES
        : [storedShape].concat(TARGET_SHAPES);
    if (!storedShape) {
        const unset = document.createElement('option');
        unset.value = '';
        unset.textContent = 'not set';
        // Selected but disabled, so it can't be picked again once left.
        unset.disabled = true;
        select.appendChild(unset);
    }
    names.forEach(function(name) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        select.appendChild(opt);
    });
    select.value = storedShape;
    label.appendChild(select);

    const err = document.createElement('div');
    err.className = 'injectTargetSubError';
    err.id = 'injectTargetShapeError';
    err.setAttribute('aria-live', 'polite');
    label.appendChild(err);

    const hint = document.createElement('div');
    hint.id = 'injectTargetShapeHint';
    hint.className = 'injectShapeHint';
    hint.textContent = 'Changing the shape only updates this target. No file in the repo changes until you refresh.';

    const previewBtn = document.createElement('button');
    previewBtn.id = 'injectTargetShapePreview';
    previewBtn.type = 'button';
    previewBtn.className = 'injectSettingsBtn injectShapePreviewBtn';
    const spinner = document.createElement('span');
    spinner.className = 'injectOnboardSpinner';
    spinner.setAttribute('aria-hidden', 'true');
    previewBtn.appendChild(spinner);
    previewBtn.appendChild(document.createTextNode('Preview changes'));

    const panel = document.createElement('div');
    panel.id = 'injectTargetShapePanel';
    panel.className = 'injectShapePanel';
    panel.setAttribute('aria-live', 'polite');
    panel.hidden = true;

    node.appendChild(label);
    node.appendChild(hint);
    node.appendChild(previewBtn);
    node.appendChild(panel);
    return { node: node, select: select, err: err, previewBtn: previewBtn, spinner: spinner, panel: panel };
}

// What a refresh would do to the repo if it were `shape`: the files it would
// create, the edited files only "Refresh all" would replace, the ones it would
// refresh safely, then the report's warnings. Empty parts are left out. An
// unmeasured file counts as edited, as in preflightStaleEdits.
function renderShapePreview(panel, shape, report) {
    const create = report.create.filter(Boolean);
    const stale = (Array.isArray(report.stale) ? report.stale : [])
        .filter(function(s) { return s && s.file; });
    const warnings = Array.isArray(report.warnings) ? report.warnings.filter(Boolean) : [];
    const safe = stale.filter(function(s) { return s.local_edits === 'no'; });
    const edited = stale.filter(function(s) { return s.local_edits !== 'no'; });
    const files = function(n) { return n + (n === 1 ? ' file' : ' files'); };

    panel.innerHTML = '';
    panel.hidden = false;

    function addLine(text) {
        const line = document.createElement('div');
        line.textContent = text;
        panel.appendChild(line);
    }

    function addPart(text, paths, modifier) {
        if (!paths.length) return;
        addLine(text);
        const list = document.createElement('ul');
        list.className = 'injectShapePaths injectShapePaths--' + modifier;
        paths.forEach(function(path) {
            const item = document.createElement('li');
            item.textContent = String(path);
            list.appendChild(item);
        });
        panel.appendChild(list);
    }

    const fileOf = function(s) { return s.file; };
    addPart('As ' + shape + ', a refresh would create ' + files(create.length), create, 'create');
    addPart(edited.length === 1
        ? '1 of this repo’s own files differs from the ' + shape + ' template and carries local edits. Only Refresh all would replace it'
        : edited.length + ' of this repo’s own files differ from the ' + shape + ' template and carry local edits. Only Refresh all would replace them',
    edited.map(fileOf), 'edited');
    addPart(files(safe.length) + ' would be refreshed safely', safe.map(fileOf), 'safe');
    if (!create.length && !stale.length) addLine('Nothing in the repo would change.');
    warnings.forEach(function(text) {
        const row = document.createElement('div');
        row.className = 'injectOnboardVerdictWarning';
        row.textContent = String(text);
        panel.appendChild(row);
    });
}


// ── ONBOARD A NEW REPO ──
// In-flight onboarding requests keyed by lowercased repo. Each value is
// `{ repo, startedAt, failed }`. renderTargets renders a transient pending
// (or failed) placeholder row for any repo here that isn't yet a real
// target; the completion poll clears it once the server-side registry row
// appears. Module-level so it survives the settings modal closing and
// reopening mid-flight.
const pendingOnboards = new Map();

// Set by showInjectSettingsModal to its refreshTargets closure while the
// panel is mounted, cleared on close. The completion poll calls it (through
// refreshOnboardPanel) to swap a pending placeholder for the real row
// without reaching into the modal closure.
let onboardRefreshHook = null;

// Registered by main.js through setOnboardCreatedHook. Called with the new
// registry row once a "New repo" create's poll finds it, so the app can make
// and route the matching project. main.js owns it because it can import
// projectCreate.js without the cycle inject.js would form. A plain onboard
// never calls it.
let onboardCreatedHook = null;

export function setOnboardCreatedHook(fn) {
    onboardCreatedHook = typeof fn === 'function' ? fn : null;
}

const ONBOARD_POLL_INTERVAL_MS = 4000;
const ONBOARD_POLL_MAX_ATTEMPTS = 15; // ~60s total
// Creating the repo from a template, renaming the app and then onboarding it
// takes several times longer than an onboard alone.
const ONBOARD_CREATE_POLL_MAX_ATTEMPTS = 45; // ~3 min total

// ── ONBOARD RUN TRACKING ──
// Every dispatched onboard.yml run whose outcome is still wanted, keyed by
// normalizeOnboardRepo(repo), one per repo. Each value is `{ repo,
// correlationId, kind: 'refresh' | 'onboard', creating, level, startedAt,
// state, conclusion, failedStep, runUrl, finishedAt }`, where `state` is:
//   running    — still being polled
//   completed  — the Worker reported how it ended (`conclusion`)
//   expired    — nothing completed within ONBOARD_RUN_LIMIT_MS
//   untracked  — a refresh the Worker can't report on; memory only
// Mirrored to localStorage, so a closed modal or a reload picks the run back
// up. The poll is module-level for the same reason: it runs with the settings
// modal open or not.
const onboardRuns = new Map();
const ONBOARD_RUN_POLL_MS = 5000;
const ONBOARD_RUN_LIMIT_MS = 10 * 60 * 1000;
const ONBOARD_RUN_REQUEST_TIMEOUT_MS = 20000;
let onboardRunTimer = null;

// Set by showInjectSettingsModal while it is mounted, cleared on close. Called
// with a tracked run whenever its state changes so the row's status line
// updates in place — a repaint would throw away the other rows' Check results.
let onboardRunHook = null;

function isOnboardRunActive(run) {
    return !!run && run.state === 'running';
}

function onboardRunSucceeded(run) {
    return !!run && run.state === 'completed' && run.conclusion === 'success';
}

function saveOnboardRuns() {
    const stored = {};
    onboardRuns.forEach(function(run, key) {
        if (run.state !== 'untracked') stored[key] = run;
    });
    try {
        if (Object.keys(stored).length) localStorage.setItem(ONBOARD_RUNS_KEY, JSON.stringify(stored));
        else                            localStorage.removeItem(ONBOARD_RUNS_KEY);
    } catch (e) { /* private mode */ }
}

// Replace the map with what localStorage holds and resume polling whatever was
// still in flight. A new-repo run that hasn't succeeded gets its placeholder
// row back too: still pending, or failed until it is dismissed.
function loadOnboardRuns() {
    if (onboardRunTimer) clearTimeout(onboardRunTimer);
    onboardRunTimer = null;
    onboardRuns.clear();
    let stored = null;
    try {
        stored = JSON.parse(localStorage.getItem(ONBOARD_RUNS_KEY) || 'null');
    } catch (e) { /* private mode or a corrupt value */ }
    if (!stored || typeof stored !== 'object') return;
    Object.values(stored).forEach(function(run) {
        if (!run || !run.repo || !run.correlationId) return;
        const key = normalizeOnboardRepo(run.repo);
        onboardRuns.set(key, run);
        if (run.kind !== 'onboard' || onboardRunSucceeded(run)) return;
        pendingOnboards.set(key, {
            repo: run.repo,
            startedAt: run.startedAt,
            failed: !isOnboardRunActive(run),
            creating: !!run.creating,
        });
        if (isOnboardRunActive(run)) {
            startOnboardPoll(run.repo, run.creating
                ? { maxAttempts: ONBOARD_CREATE_POLL_MAX_ATTEMPTS }
                : undefined);
        }
    });
    scheduleOnboardRunPoll();
}

function trackOnboardRun(details) {
    const run = Object.assign({
        creating: false,
        level: 'none',
        startedAt: Date.now(),
        state: 'running',
        conclusion: '',
        failedStep: '',
        runUrl: '',
        finishedAt: 0,
    }, details);
    onboardRuns.set(normalizeOnboardRepo(run.repo), run);
    saveOnboardRuns();
    scheduleOnboardRunPoll();
    if (onboardRunHook) onboardRunHook(run);
}

// Drop a repo's tracked run along with any placeholder row built from it.
function forgetOnboardRun(repo) {
    const key = normalizeOnboardRepo(repo);
    pendingOnboards.delete(key);
    if (onboardRuns.delete(key)) saveOnboardRuns();
}

function scheduleOnboardRunPoll() {
    if (onboardRunTimer) return;
    if (!Array.from(onboardRuns.values()).some(isOnboardRunActive)) return;
    onboardRunTimer = setTimeout(async function() {
        onboardRunTimer = null;
        await Promise.all(Array.from(onboardRuns.values()).filter(isOnboardRunActive).map(pollOnboardRun));
        scheduleOnboardRunPoll();
    }, ONBOARD_RUN_POLL_MS);
}

// One poll of one run. The limit is checked after the answer, so a run picked
// back up long after it started still gets asked about once.
async function pollOnboardRun(run) {
    const key = normalizeOnboardRepo(run.repo);
    const res = await pollOnboardStatus(run.correlationId);
    // Dismissed, replaced by a newer dispatch, or settled meanwhile.
    if (onboardRuns.get(key) !== run || !isOnboardRunActive(run)) return;
    // An unreachable Worker is only a gap in the polling. Any other failure, or
    // an answer that isn't this route's, comes from a Worker without the route.
    if (!res.unreachable && (!res.ok || typeof res.found !== 'boolean')) {
        run.state = 'untracked';
        // A new repo's placeholder has its own timed rule to fall back to.
        if (run.kind === 'onboard') onboardRuns.delete(key);
        saveOnboardRuns();
        if (onboardRunHook) onboardRunHook(run);
        return;
    }
    if (res.found && res.runUrl) run.runUrl = String(res.runUrl);
    if (res.found && res.status === 'completed') {
        run.state = 'completed';
        run.conclusion = res.conclusion || '';
        run.failedStep = res.failed_step || '';
        run.finishedAt = Date.now();
    } else if (Date.now() - run.startedAt >= ONBOARD_RUN_LIMIT_MS) {
        run.state = 'expired';
        run.finishedAt = Date.now();
    }
    saveOnboardRuns();
    if (!isOnboardRunActive(run) && onboardRunHook) onboardRunHook(run);
}

// What a tracked run's status line says.
function onboardRunText(run) {
    const words = run.kind === 'refresh' ? ['Refreshing…', 'Refreshed', 'Refresh']
        : run.creating ? ['Creating…', 'Created', 'Creating']
            : ['Onboarding…', 'Onboarded', 'Onboarding'];
    if (run.state === 'untracked') return 'Refresh started — run Check again in about a minute to confirm.';
    if (run.state === 'expired') return 'No result yet';
    if (run.state !== 'completed') return words[0];
    if (run.conclusion === 'success') return words[1] + ' ' + relativeTime(run.finishedAt);
    if (run.conclusion === 'cancelled') return words[2] + ' cancelled';
    return words[2] + ' failed' + (run.failedStep ? ' at ' + run.failedStep : '');
}

// "Open run" link to the run's page, or null when the Worker never named one.
function buildOnboardRunLink(run) {
    if (!run || !/^https:\/\//i.test(run.runUrl || '')) return null;
    const link = document.createElement('a');
    link.className = 'injectTargetRunLink';
    link.href = run.runUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Open run';
    return link;
}

// Templates the "New repo" mode can start from, iOS first (the default). The
// Worker's create_from is the typed owner + '/' + `template`; a template with
// `needsAppName` also sends the app name the workflow renames the app to.
export const NEW_REPO_TEMPLATES = [
    { template: 'template-ios', label: 'iOS app', needsAppName: true },
    { template: 'template-served-from-source', label: 'Static site', needsAppName: false },
    { template: 'template-console', label: 'Console (.NET)', needsAppName: false },
    { template: 'template-desktop', label: 'Desktop (.NET)', needsAppName: false },
    { template: 'template-sql', label: 'SQL', needsAppName: false },
    { template: 'template-repo-only', label: 'Docs only', needsAppName: false },
];

// What the App name field starts as: the repo's name (the part after the
// slash), every character outside letters, digits and underscores made `_`.
export function appNameFromRepo(repo) {
    const text = String(repo || '').trim().replace(/\.git$/i, '');
    const name = text.indexOf('/') === -1 ? text : text.slice(text.lastIndexOf('/') + 1);
    return name.replace(/[^A-Za-z0-9_]/g, '_');
}

const APP_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
const APP_NAME_ERROR = 'Letters, digits and underscores, starting with a letter';

// Rocket glyph reused by the onboard card and the Onboard button. Inline SVG
// (no icon library, per CLAUDE.md) drawn to match the sub-modal's stroke look.
function onboardRocketSvg() {
    return '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.5c2.2 1.3 3.3 3.6 3.3 6.2 0 1.4-.4 2.7-1 3.8H5.7c-.6-1.1-1-2.4-1-3.8 0-2.6 1.1-4.9 3.3-6.2z"/><circle cx="8" cy="6.4" r="1.2"/><path d="M5.7 11.5l-1.8 1.1.6-2.7M10.3 11.5l1.8 1.1-.6-2.7M6.9 11.5v2.2M9.1 11.5v2.2"/></svg>';
}

// Normalize a repo string for case-insensitive comparison against the
// registry (`cachedTargets[i].repo`) and the pendingOnboards keys.
function normalizeOnboardRepo(repo) {
    return String(repo || '').trim().toLowerCase();
}

// Fire the Worker's onboard route for a new repo. Mirrors dispatchRun exactly:
// gates on isInjectConfigured() via postToWorker (Bearer-secret POST), spreads
// the Worker payload onto `{ ok: true }` on success — the onboard branch
// returns `{ ok: true, dispatched: true, ... }` — and returns `{ ok: false,
// reason }` via describeError on any failure, matching the inject button's
// error vocabulary. `shape` defaults to 'auto' (Worker auto-detects the repo
// shape) when omitted. `purpose` is a declared choice (not auto-detectable) —
// normalized to 'personal' | 'assignment', defaulting to 'personal'.
// `refresh` is the sub-modal's refresh level, normalized to 'none' | 'stale' |
// 'all' and defaulting to 'none' — anything else would leave the Worker to
// guess, and the safe never-overwrite level is the only acceptable guess.
// `create` (`{ createFrom, appName }`) turns the call into a create: the
// Worker makes the repo from the `createFrom` template first, so there is no
// shape to pick and nothing to refresh — shape goes as 'auto' and refresh as
// 'none'. Without it the payload carries no create keys at all.
// `correlationId` is forwarded to the workflow so pollOnboardStatus can find
// the run later.
export async function onboardRepo(targetRepo, shape, purpose, refresh, create, correlationId) {
    const creating = !!(create && create.createFrom);
    const payload = {
        onboard: true,
        target_repo: targetRepo,
        shape: creating ? 'auto' : (shape || 'auto'),
        purpose: purpose === 'assignment' ? 'assignment' : 'personal',
        refresh: creating ? 'none' : (refresh === 'stale' || refresh === 'all' ? refresh : 'none'),
    };
    if (creating) {
        payload.create_from = create.createFrom;
        if (create.appName) payload.app_name = create.appName;
    }
    if (correlationId) payload.correlation_id = correlationId;
    try {
        const res = await postToWorker(payload);
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Ask the Worker how a dispatched onboard.yml run is doing. Mirrors
// pollRunStatus; the answer is `{ found, status, conclusion, failed_step,
// runUrl }`, with `found: false` until GitHub lists the run. A failure carries
// `unreachable: true` when no response came back at all (offline, timed out,
// not configured), so the caller can tell that from a Worker that answered
// with an error. The correlation id is never shown in the UI.
export async function pollOnboardStatus(correlationId) {
    try {
        const res = await postToWorker(
            { onboard_status: true, correlation_id: correlationId },
            { timeoutMs: ONBOARD_RUN_REQUEST_TIMEOUT_MS });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e), unreachable: !(e && e.status) };
    }
}

// Fire the Worker's offboard route, which strips a repo's scaffold and
// secrets. Same postToWorker + describeError vocabulary as onboardRepo.
// `purge` also deletes the authored docs (CLAUDE.md, routine.md, style docs,
// briefs, TODO.md); `force` also deletes held files the script can't prove
// template-sourced. Both are coerced to literal booleans — the Worker only
// honours `true`, never a truthy string.
export async function offboardRepo(targetRepo, purge, force) {
    try {
        const res = await postToWorker({
            offboard: true,
            target_repo: targetRepo,
            purge: !!purge,
            force: !!force,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Offboard `target`'s repo and then delete the target row, outside the
// settings modal (the project delete confirm). Same order and local cleanup as
// the target row's Delete: dispatch first so a failed offboard leaves the
// target in place, then drop the row, clear the now-orphan target_id from
// every cached project (fromSync — the FK's ON DELETE SET NULL already did it
// server-side), refresh the settings panel if it's mounted (or just the
// cache), and re-evaluate the inject buttons. Resolves { ok } or
// { ok: false, reason }.
export async function offboardAndDeleteTarget(target, purge, force) {
    const o = await offboardRepo(target.repo, purge, force);
    if (!o.ok) return { ok: false, reason: o.reason || 'Offboard failed' };
    const r = await deleteInjectTarget(target.id);
    if (!r.ok) return { ok: false, reason: r.reason || 'Delete failed' };
    forgetOnboardRun(target.repo);
    listLogic.clearProjectTargetId(target.id, { fromSync: true });
    if (typeof onboardRefreshHook === 'function') await onboardRefreshHook();
    else await loadInjectTargets();
    refreshAllInjectButtons();
    return { ok: true };
}

// Fire the Worker's preflight route — the same `onboard.yml`, dispatched in
// report-only mode (ONBOARD_PREFLIGHT=1) so it writes nothing and returns what
// it *would* do: the resolved shape, the derived commands, a `create[]` list of
// missing scaffold files, and a `warnings[]` array. Mirrors onboardRepo's
// payload and error vocabulary, plus the `correlation_id` the caller mints so it
// can watch the run's `run_outputs` row over subscribeRunOutputs. `purpose` is
// sent explicitly rather than left to the Worker's `personal` default — an
// assignment repo expects five more scaffold files, so a defaulted purpose
// under-reports `create[]`. `shape` goes through as selected; 'auto' is valid.
export async function preflightRepo(targetRepo, shape, purpose, correlationId) {
    try {
        const res = await postToWorker({
            preflight: true,
            target_repo: targetRepo,
            shape: shape || 'auto',
            purpose: purpose === 'assignment' ? 'assignment' : 'personal',
            correlation_id: correlationId,
        });
        return Object.assign({ ok: true }, res || {});
    } catch (e) {
        return { ok: false, reason: describeError(e) };
    }
}

// Pull the preflight report object out of a terminal run's stdout. The workflow
// prints it as JSON, but a CI log can carry surrounding noise, so fall back to
// the outermost `{...}` slice before giving up. Returns null when there's
// nothing parseable — the caller renders a quiet failure rather than raw JSON.
function parsePreflightReport(stdout) {
    const text = String(stdout || '').trim();
    if (!text) return null;
    function asObject(candidate) {
        try {
            const parsed = JSON.parse(candidate);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch (e) {
            return null;
        }
    }
    const direct = asObject(text);
    if (direct) return direct;
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    return asObject(text.slice(start, end + 1));
}

// How long a Check waits for its `run_outputs` row before giving up on the
// realtime socket and reporting what it can. A preflight settles in a few
// seconds, so this only ever fires when the socket missed the event.
const PREFLIGHT_GIVE_UP_MS = 45000;

// Copy for a Check that ran out of patience. The two cases read differently and
// the distinction is the useful part: a non-terminal row means the run may yet
// finish, while no row at all means nothing was ever recorded for it.
function preflightGiveUpReason(row) {
    return row
        ? 'Check hasn’t reported back yet — the run may still be in flight'
        : 'Check didn’t report back — nothing was recorded for this run';
}

// Dispatch one report-only preflight and watch its `run_outputs` row the way a
// target row's Check does: the realtime channel, a direct read after the
// dispatch and whenever the tab comes back, and a give-up timer. Calls
// `onSettled` once, with `{ report }` or `{ reason }`. A run that never reported
// back adds `reread`, which looks for that same run's row again rather than
// dispatching a second one. Returns a stop function that drops the channel, the
// timer and the listener without settling; `reread` returns the same function.
function watchPreflight(repo, shape, purpose, onSettled) {
    const correlationId = mintEntryId();
    let live = true;
    let timer = null;
    let channel = null;

    function stop() {
        live = false;
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', onVisibility);
        if (channel) {
            try { supabase.removeChannel(channel); } catch (e) { /* best-effort teardown */ }
        }
        channel = null;
    }

    function settle(result) {
        if (!live) return;
        stop();
        onSettled(result);
    }

    // The report decides whether a shape may be saved, so one that doesn't list
    // what it would create is unreadable here, not "nothing to create".
    function onRow(row) {
        if (!isTerminalRunOutput(row)) return;
        const report = parsePreflightReport(row.stdout);
        settle(report && Array.isArray(report.create)
            ? { report: report }
            : { reason: 'Check didn’t return a readable report' });
    }

    async function read() {
        const row = await readRunOutput(correlationId);
        onRow(row);
        return row;
    }

    async function giveUp() {
        const row = await read();
        settle({ reason: preflightGiveUpReason(row), reread: reread });
    }

    function reread() {
        live = true;
        giveUp();
        return stop;
    }

    function onVisibility() {
        if (document.visibilityState !== 'hidden') read();
    }

    async function start() {
        const res = await preflightRepo(repo, shape, purpose, correlationId);
        if (!res || res.ok === false) {
            settle({ reason: (res && res.reason) || 'Check failed' });
            return;
        }
        if (!live) return;
        timer = setTimeout(giveUp, PREFLIGHT_GIVE_UP_MS);
        read();
    }

    // Subscribe before dispatching, so the row can't land before we listen.
    channel = subscribeRunOutputs(correlationId, onRow);
    document.addEventListener('visibilitychange', onVisibility);
    start();
    return stop;
}

// Re-render the settings panel's target rows if it's still mounted, so a
// resolved/failed onboard placeholder is replaced without reaching into the
// modal closure. No-op when the panel is closed — pendingOnboards still holds
// the state, so reopening the panel re-renders the in-flight row.
function refreshOnboardPanel() {
    if (typeof document === 'undefined') return;
    if (!document.getElementById('injectTargetsBody')) return;
    if (typeof onboardRefreshHook === 'function') onboardRefreshHook();
}

// After a successful onboard dispatch, poll the inject-targets registry until
// the server-side row for `repo` appears. onboard.sh inserts that row in CI
// (Supabase), so the client's injectTargetsChanged event never fires and the
// row won't show on its own — hence the poll. On appearance, drop the pending
// entry and refresh the panel so the real row replaces the placeholder. The
// entry flips to a failed state when its tracked run ends without succeeding
// or expires. The attempt cap (~60s) only decides once the run has succeeded
// without a row appearing, or when no run is tracked. Updates module
// state regardless of panel visibility; only touches the DOM through
// refreshOnboardPanel when the targets body is still mounted.
// `options.maxAttempts` overrides the attempt cap (a create waits longer);
// `options.created` marks a "New repo" create, whose found row is handed to
// the onboard-created hook before the inject buttons re-evaluate.
export function startOnboardPoll(repo, options) {
    const opts = options || {};
    const key = normalizeOnboardRepo(repo);
    const maxAttempts = opts.maxAttempts > 0 ? opts.maxAttempts : ONBOARD_POLL_MAX_ATTEMPTS;
    let attempts = 0;
    async function tick() {
        // Stop if the pending entry was dismissed/cleared meanwhile.
        if (!pendingOnboards.has(key)) return;
        attempts += 1;
        // Read before the registry: a run that succeeds during the read may have
        // added the row just after it, so it is worth one more look.
        const succeeded = onboardRunSucceeded(onboardRuns.get(key));
        const targets = await loadInjectTargets();
        const found = Array.isArray(targets) ? targets.find(function(t) {
            return t && normalizeOnboardRepo(t.repo) === key;
        }) : null;
        if (found) {
            pendingOnboards.delete(key);
            if (opts.created && typeof onboardCreatedHook === 'function') {
                try {
                    await onboardCreatedHook(found);
                } catch (e) {
                    console.warn('[onboard] created hook failed:', e);
                }
                refreshAllInjectButtons();
            }
            refreshOnboardPanel();
            return;
        }
        const run = onboardRuns.get(key);
        const waiting = isOnboardRunActive(run) || (onboardRunSucceeded(run) && !succeeded);
        const ended = !!run && !waiting && !onboardRunSucceeded(run);
        if (ended || (attempts >= maxAttempts && !waiting)) {
            const entry = pendingOnboards.get(key);
            if (entry) entry.failed = true;
            refreshOnboardPanel();
            return;
        }
        setTimeout(tick, ONBOARD_POLL_INTERVAL_MS);
    }
    setTimeout(tick, ONBOARD_POLL_INTERVAL_MS);
}


// ── PREFLIGHT VERDICT RENDERING (shared) ──
// Two surfaces render a preflight report: the onboard sub-modal's Check, which
// inspects a repo before it is touched, and the per-row Check on an INJECT
// TARGETS row, which asks the same question of an already-onboarded repo — what
// has gone missing since. Both show the same report, so the renderer lives here
// at module level rather than inside either closure, and neither host owns a
// second copy that could drift from the first.
//
// The onboard host renders the collapsible form: a summary strip that expands
// to the detail, taking the sub-modal over on a phone. The row host renders the
// expanded form only (`collapsible: false`) — a collapsed strip would just
// repeat the repo name the row already shows.

// Check glyph when the report is clean, warning triangle when it isn't.
// Inline SVG, no icon library (CLAUDE.md).
function preflightVerdictGlyph(clean) {
    const glyph = document.createElement('span');
    glyph.className = 'injectOnboardVerdictGlyph'
        + (clean ? ' injectOnboardVerdictGlyph--ok' : ' injectOnboardVerdictGlyph--warn');
    glyph.setAttribute('aria-hidden', 'true');
    glyph.innerHTML = clean
        ? '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.4l3.3 3.3L13 4.9"/></svg>'
        : '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.3l6 11.2H2z"/><path d="M8 6.5v3.2M8 11.5v.1"/></svg>';
    return glyph;
}

// Empty the host and reveal it. A host with extra state to restore (the onboard
// sub-modal's mobile takeover) passes its own `onReset`; every render path goes
// through here so a re-run replaces the prior verdict outright.
function resetPreflightVerdict(host, opts) {
    if (opts && typeof opts.onReset === 'function') {
        opts.onReset();
        return;
    }
    host.innerHTML = '';
    host.hidden = false;
}

// A non-interactive strip — used for the running and failed states, which have
// nothing to expand.
function renderPreflightVerdictStatic(host, leading, text, options) {
    resetPreflightVerdict(host, options);
    const strip = document.createElement('div');
    strip.className = 'injectOnboardVerdictStrip injectOnboardVerdictStrip--static';
    strip.appendChild(leading);
    const label = document.createElement('span');
    label.className = 'injectOnboardVerdictRepo';
    label.textContent = text;
    strip.appendChild(label);
    host.appendChild(strip);
    return strip;
}

// `options.onRetry` appends a Retry control to the strip. Only the give-up
// states pass one, and it always RE-READS the run's row rather than
// re-dispatching — a second preflight against the same correlation id 409s on
// the unique constraint, and the whole point of the give-up state is that the
// result probably already exists and simply never reached us.
function renderPreflightVerdictError(host, reason, options) {
    const opts = options || {};
    const strip = renderPreflightVerdictStatic(
        host, preflightVerdictGlyph(false), reason || 'Check didn’t complete', opts);
    if (typeof opts.onRetry === 'function') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'injectOnboardVerdictRetry';
        retry.textContent = 'Retry';
        retry.addEventListener('click', function() { opts.onRetry(); });
        strip.appendChild(retry);
    }
    return strip;
}

// One stale entry's detail text: the reason the preflight gave when it has
// one, else how far behind the file is. `lines` is null for a file that
// predates the current template outright, so there is no count to quote.
function preflightStaleDetail(entry) {
    if (entry.reason) return String(entry.reason);
    const lines = Number(entry.lines);
    if (entry.lines === null || entry.lines === undefined || !Number.isFinite(lines)) {
        return 'predates the current template';
    }
    return lines + ' lines behind';
}

// The src/test directories the preflight INFERRED for the repo while measuring
// the file. Rendered dimmer beside the row so a wrong inference — the usual
// reason a count looks nonsensical — is visible rather than silent.
function preflightStaleDirs(entry) {
    const parts = [];
    if (entry.src) parts.push('src ' + String(entry.src));
    if (entry.test) parts.push('test ' + String(entry.test));
    return parts.join(' · ');
}

// How onboard.sh's template-history walk judged the file's local state, as the
// phrase that trails the row. `local_edits` is 'no' | 'yes' | 'unknown'; an
// older onboard.sh omits the key entirely, which reads the same as 'unknown' —
// a refresh is never advertised as safe on a report that didn't measure it.
function preflightStaleEdits(entry) {
    const raw = entry && entry.local_edits;
    if (raw === 'no') return { state: 'no', text: 'no local edits — will refresh' };
    if (raw === 'yes') return { state: 'yes', text: 'has local edits — hand merge' };
    return { state: 'unknown', text: 'local edits unknown' };
}

// How many of a report's stale files a `refresh: 'stale'` run could provably
// overwrite — the ones the preflight measured as carrying no local edits.
function preflightRefreshableCount(report) {
    const stale = report && Array.isArray(report.stale) ? report.stale : [];
    return stale.filter(function(s) { return s && s.local_edits === 'no'; }).length;
}

// What the row's "Refresh all" confirm says: the files whose local edits the
// overwrite would lose, then one line counting everything else the run touches.
// An unmeasured file counts as edited, as in preflightStaleEdits. `stale` and
// `create` are the report's lists with empty entries already dropped.
function buildRefreshAllConfirm(repo, stale, create) {
    const files = function(n) { return n + (n === 1 ? ' file' : ' files'); };
    const edited = stale.filter(function(s) { return s.local_edits !== 'no'; });
    const others = stale.length - edited.length;

    const body = document.createElement('div');
    body.className = 'injectRefreshAllConfirm';

    const lead = document.createElement('div');
    lead.textContent = 'Local edits in ' + (edited.length === 1 ? 'this file' : 'these files') + ' will be lost:';
    body.appendChild(lead);

    const list = document.createElement('ul');
    list.className = 'injectRefreshAllConfirmList';
    edited.forEach(function(entry) {
        const item = document.createElement('li');
        const path = document.createElement('span');
        path.className = 'injectRefreshAllConfirmPath';
        path.textContent = String(entry.file);
        item.appendChild(path);
        item.appendChild(document.createTextNode(' — ' + preflightStaleDetail(entry)));
        list.appendChild(item);
    });
    body.appendChild(list);

    const rest = [];
    if (others > 0) {
        rest.push(others + ' other ' + (others === 1 ? 'file is' : 'files are') + ' brought up to date');
    }
    if (create.length > 0) {
        rest.push(create.length + ' missing ' + (create.length === 1 ? 'file is' : 'files are') + ' created');
    }
    if (rest.length) {
        const restLine = document.createElement('div');
        restLine.className = 'injectRefreshAllConfirmRest';
        restLine.textContent = rest.join(' and ') + '.';
        body.appendChild(restLine);
    }

    return {
        message: 'Overwrite ' + files(edited.length) + ' in ' + repo + ', local edits included?',
        confirmLabel: 'Overwrite ' + files(edited.length),
        body: body,
    };
}

// The terminal render: the report's warnings, the routine files that have
// fallen behind the template, and its missing-scaffold paths, behind a summary
// strip when `collapsible` is left on. Options:
//   onReset            — host-owned reset (see resetPreflightVerdict)
//   collapsible        — false renders the expanded section only, always open
//   fallbackRepo/Shape/Purpose — used when the report omits the field
//   cleanText          — copy for a report with nothing to report
//   note               — an extra caveat line above the findings
//   onMobileTakeover   — collapsible hosts only: told when expanding should
//                        replace the form rather than append to it
function renderPreflightVerdictReport(host, report, options) {
    const opts = options || {};
    const collapsible = opts.collapsible !== false;
    const warnings = Array.isArray(report.warnings) ? report.warnings.filter(Boolean) : [];
    const create = Array.isArray(report.create) ? report.create.filter(Boolean) : [];
    // Emitted by the template's preflight for the four checked `.claude/`
    // routine files. An older onboard.sh sends no `stale` key at all, which
    // reads here as an empty list — the report renders exactly as it used to.
    const stale = Array.isArray(report.stale)
        ? report.stale.filter(function(s) { return s && s.file; })
        : [];
    const isClean = warnings.length === 0 && stale.length === 0;
    resetPreflightVerdict(host, opts);

    let strip = null;
    if (collapsible) {
        strip = document.createElement('button');
        strip.type = 'button';
        strip.className = 'injectOnboardVerdictStrip';
        strip.setAttribute('aria-expanded', 'false');
        strip.appendChild(preflightVerdictGlyph(isClean));

        const repoName = document.createElement('span');
        repoName.className = 'injectOnboardVerdictRepo';
        repoName.textContent = String(report.repo || opts.fallbackRepo || '');
        strip.appendChild(repoName);

        // The Worker resolves `auto` to a real shape, so the report's value is
        // the interesting one; the selected value is only a fallback.
        const shapeChip = document.createElement('span');
        shapeChip.className = 'injectOnboardVerdictShape';
        shapeChip.textContent = String(report.shape || opts.fallbackShape || 'auto');
        strip.appendChild(shapeChip);

        const purposeText = document.createElement('span');
        purposeText.className = 'injectOnboardVerdictPurpose';
        purposeText.textContent = String(report.purpose || opts.fallbackPurpose || '');
        strip.appendChild(purposeText);

        if (warnings.length) {
            const warnCount = document.createElement('span');
            warnCount.className = 'injectOnboardVerdictCount injectOnboardVerdictCount--warn';
            warnCount.textContent = warnings.length + ' warn';
            strip.appendChild(warnCount);
        }
        if (stale.length) {
            const staleCount = document.createElement('span');
            staleCount.className = 'injectOnboardVerdictCount injectOnboardVerdictCount--stale';
            staleCount.textContent = stale.length + ' stale';
            strip.appendChild(staleCount);
        }
        if (create.length) {
            const missingCount = document.createElement('span');
            missingCount.className = 'injectOnboardVerdictCount injectOnboardVerdictCount--missing';
            missingCount.textContent = create.length + ' missing';
            strip.appendChild(missingCount);
        }
        host.appendChild(strip);
    }

    const expanded = document.createElement('div');
    expanded.className = 'injectOnboardVerdictExpanded';
    expanded.hidden = collapsible;

    // Only shown while the expanded verdict has taken its host over on a phone —
    // it's the way back to the form the desktop layout never hides.
    let backBtn = null;
    if (collapsible && typeof opts.onMobileTakeover === 'function') {
        backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'injectOnboardVerdictBack';
        backBtn.textContent = '‹ Back to the form';
        backBtn.hidden = true;
        expanded.appendChild(backBtn);
    }

    if (opts.note) {
        const note = document.createElement('div');
        note.className = 'injectOnboardVerdictNote';
        note.textContent = String(opts.note);
        expanded.appendChild(note);
    }

    warnings.forEach(function(text) {
        const row = document.createElement('div');
        row.className = 'injectOnboardVerdictWarning';
        row.textContent = String(text);
        expanded.appendChild(row);
    });
    // Its own section between the warnings and the missing chips: each entry
    // carries a path, how far behind it is, and the inferred directories, so
    // these are rows rather than the single-path chips below.
    stale.forEach(function(entry) {
        const row = document.createElement('div');
        row.className = 'injectOnboardVerdictStale';
        const label = document.createElement('span');
        label.textContent = String(entry.file) + ' — ' + preflightStaleDetail(entry);
        row.appendChild(label);
        const dirs = preflightStaleDirs(entry);
        if (dirs) {
            const dirsEl = document.createElement('span');
            dirsEl.className = 'injectOnboardVerdictStaleDirs';
            dirsEl.textContent = dirs;
            row.appendChild(dirsEl);
        }
        // Trailing verdict on whether an overwrite would be safe. Both hosts
        // render it — the onboard sub-modal, where the refresh opt-in acts on
        // it, and the target row's Check, which reports without acting.
        const edits = preflightStaleEdits(entry);
        const editsEl = document.createElement('span');
        editsEl.className = 'injectOnboardVerdictStaleEdits';
        editsEl.dataset.edits = edits.state;
        editsEl.textContent = edits.text;
        row.appendChild(editsEl);
        expanded.appendChild(row);
    });
    if (create.length) {
        const chips = document.createElement('div');
        chips.className = 'injectOnboardVerdictChips';
        create.forEach(function(path) {
            const chip = document.createElement('span');
            chip.className = 'injectOnboardVerdictChip';
            chip.textContent = String(path);
            chips.appendChild(chip);
        });
        expanded.appendChild(chips);
    }
    if (!warnings.length && !create.length && !stale.length) {
        const clean = document.createElement('div');
        clean.className = 'injectOnboardVerdictClean';
        clean.textContent = opts.cleanText || 'Nothing missing, nothing behind, and no warnings.';
        expanded.appendChild(clean);
    }
    host.appendChild(expanded);

    if (!collapsible) return;

    function setExpanded(on) {
        expanded.hidden = !on;
        strip.setAttribute('aria-expanded', on ? 'true' : 'false');
        if (!backBtn) return;
        const takeover = on && isMobileViewport();
        backBtn.hidden = !takeover;
        opts.onMobileTakeover(takeover);
    }
    strip.addEventListener('click', function() { setExpanded(expanded.hidden); });
    if (backBtn) backBtn.addEventListener('click', function() { setExpanded(false); });
}


// ── ONBOARD SUB-MODAL ──
// Sub-modal for onboarding a new repo into the pipeline, mounted on top of the
// settings modal. Structurally modeled on showInjectTargetSubModal: same
// backdrop/dialog/header-with-×/body/footer, and the same three close
// affordances (× / backdrop / capture-phase Escape) so Escape closes only this
// sub-modal, not the parent settings modal. `options.onDispatched` is invoked
// after a successful dispatch so the caller can render the pending placeholder.
function showOnboardModal(options) {
    const opts = options || {};

    const prior = document.getElementById('injectOnboardBackdrop');
    if (prior && prior.parentNode) prior.parentNode.removeChild(prior);

    const backdrop = document.createElement('div');
    backdrop.id = 'injectOnboardBackdrop';

    const dialog = document.createElement('div');
    dialog.id = 'injectOnboardModal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'injectOnboardTitle');

    const header = document.createElement('div');
    header.id = 'injectOnboardHeader';
    const title = document.createElement('div');
    title.id = 'injectOnboardTitle';
    title.textContent = 'Onboard a new repo';
    const closeX = document.createElement('button');
    closeX.id = 'injectOnboardClose';
    closeX.type = 'button';
    closeX.setAttribute('aria-label', 'Close onboard dialog');
    closeX.textContent = '×';
    header.appendChild(title);
    header.appendChild(closeX);

    const body = document.createElement('div');
    body.id = 'injectOnboardBody';

    // Mode switch: onboard a repo that exists, or create one from a template
    // and onboard it. Built like Purpose; Existing is the dialog as it always
    // was. Switching keeps the typed repository and the chosen purpose.
    let creating = false;
    const modeControl = document.createElement('div');
    modeControl.id = 'injectOnboardModeControl';
    modeControl.setAttribute('role', 'radiogroup');
    modeControl.setAttribute('aria-label', 'Onboard mode');
    const modeSegs = [
        { value: 'existing', text: 'Existing repo' },
        { value: 'new', text: 'New repo' },
    ].map(function(spec) {
        const seg = document.createElement('button');
        seg.type = 'button';
        seg.className = 'injectOnboardPurposeSeg';
        seg.dataset.mode = spec.value;
        seg.textContent = spec.text;
        seg.setAttribute('role', 'radio');
        modeControl.appendChild(seg);
        return seg;
    });
    body.appendChild(modeControl);

    // Repo field (required).
    const repoWrap = document.createElement('label');
    repoWrap.className = 'injectFieldLabel';
    const repoLabelText = document.createTextNode('Repository (owner/name)');
    repoWrap.appendChild(repoLabelText);
    const repoInput = document.createElement('input');
    repoInput.id = 'injectOnboardRepoInput';
    repoInput.className = 'injectTargetSubInput';
    repoInput.type = 'text';
    repoInput.autocomplete = 'off';
    repoInput.spellcheck = false;
    repoInput.placeholder = 'rsterenchak/my-repo';
    const repoErr = document.createElement('div');
    repoErr.className = 'injectTargetSubError';
    repoErr.id = 'injectOnboardRepoError';
    repoErr.setAttribute('aria-live', 'polite');
    repoWrap.appendChild(repoInput);
    repoWrap.appendChild(repoErr);
    body.appendChild(repoWrap);

    // New repo mode only: the template to start from, and — for a template
    // that needs one — the app name the workflow renames the app to.
    const templateWrap = document.createElement('label');
    templateWrap.className = 'injectFieldLabel';
    templateWrap.textContent = 'Start from';
    const templateSelect = document.createElement('select');
    templateSelect.id = 'injectOnboardTemplateSelect';
    templateSelect.className = 'injectOnboardShapeSelect';
    NEW_REPO_TEMPLATES.forEach(function(spec) {
        const opt = document.createElement('option');
        opt.value = spec.template;
        opt.textContent = spec.label;
        templateSelect.appendChild(opt);
    });
    templateSelect.value = NEW_REPO_TEMPLATES[0].template;
    templateWrap.appendChild(templateSelect);
    body.appendChild(templateWrap);

    const appNameWrap = document.createElement('label');
    appNameWrap.className = 'injectFieldLabel';
    appNameWrap.textContent = 'App name';
    const appNameInput = document.createElement('input');
    appNameInput.id = 'injectOnboardAppNameInput';
    appNameInput.className = 'injectTargetSubInput';
    appNameInput.type = 'text';
    appNameInput.autocomplete = 'off';
    appNameInput.spellcheck = false;
    appNameInput.placeholder = 'MyApp';
    const appNameErr = document.createElement('div');
    appNameErr.className = 'injectTargetSubError';
    appNameErr.id = 'injectOnboardAppNameError';
    appNameErr.setAttribute('aria-live', 'polite');
    appNameWrap.appendChild(appNameInput);
    appNameWrap.appendChild(appNameErr);
    body.appendChild(appNameWrap);

    // The App name follows the repo name until the user types in it.
    let appNameEdited = false;
    appNameInput.addEventListener('input', function() { appNameEdited = true; });
    repoInput.addEventListener('input', function() {
        if (!appNameEdited) appNameInput.value = appNameFromRepo(repoInput.value);
    });

    function selectedTemplateSpec() {
        return NEW_REPO_TEMPLATES.find(function(spec) {
            return spec.template === templateSelect.value;
        }) || NEW_REPO_TEMPLATES[0];
    }

    // Purpose field (declared — Personal by default). Unlike Shape, purpose
    // isn't inferable from the repo's files, so it's a segmented radio choice.
    // The selected value is held in the closure and forwarded to onboardRepo.
    let selectedPurpose = 'personal';
    const purposeWrap = document.createElement('div');
    purposeWrap.className = 'injectFieldLabel';
    const purposeLabel = document.createElement('span');
    purposeLabel.id = 'injectOnboardPurposeLabel';
    purposeLabel.textContent = 'Purpose';
    const purposeControl = document.createElement('div');
    purposeControl.id = 'injectOnboardPurposeControl';
    purposeControl.setAttribute('role', 'radiogroup');
    purposeControl.setAttribute('aria-labelledby', 'injectOnboardPurposeLabel');
    const purposeSegs = [
        { value: 'personal', text: 'Personal' },
        { value: 'assignment', text: 'Assignment' },
    ].map(function(spec) {
        const seg = document.createElement('button');
        seg.type = 'button';
        seg.className = 'injectOnboardPurposeSeg';
        seg.dataset.purpose = spec.value;
        seg.textContent = spec.text;
        seg.setAttribute('role', 'radio');
        purposeControl.appendChild(seg);
        return seg;
    });
    function applyPurpose(value) {
        selectedPurpose = value;
        purposeSegs.forEach(function(seg) {
            const on = seg.dataset.purpose === value;
            seg.classList.toggle('selected', on);
            seg.setAttribute('aria-checked', on ? 'true' : 'false');
        });
    }
    purposeSegs.forEach(function(seg) {
        seg.addEventListener('click', function() {
            applyPurpose(seg.dataset.purpose);
        });
    });
    applyPurpose('personal');
    purposeWrap.appendChild(purposeLabel);
    purposeWrap.appendChild(purposeControl);
    body.appendChild(purposeWrap);

    // Shape field (optional — auto-detected).
    const shapeWrap = document.createElement('label');
    shapeWrap.className = 'injectFieldLabel';
    shapeWrap.textContent = 'Shape (optional — auto-detected)';
    const shapeSelect = document.createElement('select');
    shapeSelect.id = 'injectOnboardShapeSelect';
    shapeSelect.className = 'injectOnboardShapeSelect';
    ['auto', 'build', 'served', 'console', 'desktop', 'maui', 'ios', 'sql', 'repo']
        .forEach(function(value) {
            const opt = document.createElement('option');
            opt.value = value;
            opt.textContent = value;
            shapeSelect.appendChild(opt);
        });
    shapeSelect.value = 'auto';
    shapeWrap.appendChild(shapeSelect);
    body.appendChild(shapeWrap);

    // Refresh level for the managed files the verdict lists, a segmented radio
    // built like Purpose. `none` on every open and never persisted: the
    // Worker's never-overwrite default is the safe one, so each refresh is a
    // deliberate choice made against the report currently on screen rather
    // than a setting left switched on.
    let selectedRefresh = 'none';
    const backfillWrap = document.createElement('div');
    backfillWrap.className = 'injectFieldLabel';
    const refreshLabel = document.createElement('span');
    refreshLabel.id = 'injectOnboardRefreshLabel';
    refreshLabel.textContent = 'Refresh managed files';
    const refreshControl = document.createElement('div');
    refreshControl.id = 'injectOnboardRefreshControl';
    refreshControl.setAttribute('role', 'radiogroup');
    refreshControl.setAttribute('aria-labelledby', 'injectOnboardRefreshLabel');
    const refreshHints = {
        none: 'Create what’s missing only',
        stale: 'Also overwrite stale files nobody edited',
        all: 'Overwrite every stale managed file, local edits included — authored files are never touched',
    };
    const refreshSegs = ['none', 'stale', 'all'].map(function(value) {
        const seg = document.createElement('button');
        seg.type = 'button';
        seg.className = 'injectOnboardRefreshSeg';
        seg.dataset.refresh = value;
        seg.textContent = value;
        seg.setAttribute('role', 'radio');
        refreshControl.appendChild(seg);
        return seg;
    });
    const refreshHint = document.createElement('div');
    refreshHint.id = 'injectOnboardRefreshHint';
    refreshHint.className = 'injectOnboardRefreshHint';
    function applyRefresh(value) {
        selectedRefresh = value;
        refreshSegs.forEach(function(seg) {
            const on = seg.dataset.refresh === value;
            seg.classList.toggle('selected', on);
            seg.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        refreshHint.textContent = refreshHints[value];
    }
    applyRefresh('none');
    backfillWrap.appendChild(refreshLabel);
    backfillWrap.appendChild(refreshControl);
    backfillWrap.appendChild(refreshHint);
    body.appendChild(backfillWrap);

    // Preflight verdict block — empty and hidden until Check runs. Sits below
    // the shape field so the report reads underneath the inputs that produced
    // it. Collapsed it's one strip; expanding reveals the warnings and the
    // missing-scaffold paths.
    const verdict = document.createElement('div');
    verdict.id = 'injectOnboardVerdict';
    verdict.hidden = true;
    body.appendChild(verdict);

    const actions = document.createElement('div');
    actions.id = 'injectOnboardActions';

    const cancelBtn = document.createElement('button');
    cancelBtn.id = 'injectOnboardCancel';
    cancelBtn.type = 'button';
    cancelBtn.className = 'injectSettingsBtn';
    cancelBtn.textContent = 'Cancel';

    // Secondary, non-destructive Check — dispatches the same onboard.yml in
    // report-only mode so a repo can be inspected before it's touched. Onboard
    // stays enabled regardless of what the verdict says.
    const checkBtn = document.createElement('button');
    checkBtn.id = 'injectOnboardCheck';
    checkBtn.type = 'button';
    checkBtn.className = 'injectSettingsBtn';
    checkBtn.textContent = 'Check';

    const onboardBtn = document.createElement('button');
    onboardBtn.id = 'injectOnboardSubmit';
    onboardBtn.type = 'button';
    onboardBtn.className = 'injectSettingsBtn injectSettingsBtn--primary';
    onboardBtn.innerHTML = onboardRocketSvg() + '<span>Onboard</span>';
    // Only this span's text changes on relabel — the rocket stays put.
    const onboardBtnText = onboardBtn.querySelector('span');

    actions.appendChild(cancelBtn);
    actions.appendChild(checkBtn);
    actions.appendChild(onboardBtn);

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(actions);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    // The watch on an in-flight Check: its realtime channel, the give-up timer
    // that bounds the wait when the socket misses the terminal event, and the
    // visibilitychange re-read that covers a backgrounded tab. All three are
    // owned here and torn down together on the terminal row, on a re-run, on a
    // dispatch failure, and on close() — the same discipline captureCard.js
    // follows, so a Check left mid-flight can't leak a subscription, a timer,
    // or a document listener when the sub-modal goes away.
    let preflightChannel = null;
    let lastCheckedRepo = '';
    let preflightCorrelationId = '';
    let preflightSettled = false;
    let preflightTimer = null;
    let preflightVisibilityBound = false;

    function bindPreflightVisibility() {
        if (preflightVisibilityBound || typeof document === 'undefined') return;
        document.addEventListener('visibilitychange', onPreflightVisibility);
        preflightVisibilityBound = true;
    }

    function disposePreflightChannel() {
        if (preflightTimer) {
            clearTimeout(preflightTimer);
            preflightTimer = null;
        }
        if (preflightVisibilityBound && typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onPreflightVisibility);
        }
        preflightVisibilityBound = false;
        if (!preflightChannel) return;
        try {
            if (supabase && typeof supabase.removeChannel === 'function') {
                supabase.removeChannel(preflightChannel);
            }
        } catch (e) { /* best-effort teardown */ }
        preflightChannel = null;
    }

    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        disposePreflightChannel();
        document.removeEventListener('keydown', onKeydown, true);
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    }

    // Capture-phase Escape so it closes only this sub-modal — the parent
    // settings modal's handler never fires for the same event.
    function onKeydown(event) {
        if (event.key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            close();
        }
    }

    closeX.addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    backdrop.addEventListener('click', function(event) {
        if (event.target === backdrop) close();
    });
    document.addEventListener('keydown', onKeydown, true);

    // Shared field validation for both actions: trim, strip a trailing `.git`,
    // require `owner/name` (one slash, no spaces). Returns '' and shows the
    // inline error when the field is unusable.
    function readValidRepo() {
        repoErr.textContent = '';
        const repo = repoInput.value.trim().replace(/\.git$/i, '');
        if (!repo) {
            repoErr.textContent = 'Repository is required';
            return '';
        }
        if (!/^[^\s/]+\/[^\s/]+$/.test(repo)) {
            repoErr.textContent = 'Use the format owner/name';
            return '';
        }
        return repo;
    }

    // ── PREFLIGHT VERDICT RENDERING ──

    // On a phone an expanded verdict — a warning row plus eight file chips —
    // would push #injectOnboardActions below the fold, so it replaces the form
    // instead of appending to it. Above the breakpoint the form stays put and
    // the verdict expands inline.
    let takeover = false;
    function setMobileTakeover(on) {
        takeover = on;
        verdict.classList.toggle('injectOnboardVerdict--full', on);
        syncFieldVisibility();
    }

    // Which fields show: the takeover hides the whole form; New repo mode
    // hides what only makes sense for a repo that exists (Shape, Refresh)
    // and shows the template fields, App name only for a template that needs
    // one.
    function syncFieldVisibility() {
        repoWrap.hidden = takeover;
        purposeWrap.hidden = takeover;
        shapeWrap.hidden = takeover || creating;
        backfillWrap.hidden = takeover || creating;
        templateWrap.hidden = takeover || !creating;
        appNameWrap.hidden = takeover || !creating || !selectedTemplateSpec().needsAppName;
    }

    // Empty the block, reveal it, and restore the form — every render path
    // starts here so a re-run replaces the prior verdict outright. A Check
    // that settles after a switch to New repo mode stays out of sight.
    function resetVerdict() {
        verdict.innerHTML = '';
        verdict.hidden = creating;
        setMobileTakeover(false);
    }

    // What the shared renderer needs from this host: the form's reset, the
    // fields' values as fallbacks when the report omits them, and the phone
    // takeover hook. The rendering itself is shared with the target rows'
    // Check — see renderPreflightVerdictReport.
    function verdictOptions() {
        return {
            onReset: resetVerdict,
            fallbackRepo: lastCheckedRepo,
            fallbackShape: shapeSelect.value,
            fallbackPurpose: selectedPurpose,
            onMobileTakeover: setMobileTakeover,
        };
    }

    // The `all` caveat for a report's stale files — every one of them is
    // overwritten at that level, local edits or not. Empty when it doesn't
    // apply, so the verdict renders without a note.
    function refreshNote(report) {
        const stale = report && Array.isArray(report.stale) ? report.stale : [];
        if (selectedRefresh !== 'all' || !stale.length) return '';
        return stale.length === 1
            ? 'Refresh all will overwrite this 1 stale file regardless of local edits.'
            : 'Refresh all will overwrite these ' + stale.length + ' stale files regardless of local edits.';
    }

    // The report currently on screen, or null whenever there isn't one — never
    // checked, a Check mid-flight, or a Check that errored. The Onboard button
    // only ever counts refreshable files from a report the user can see.
    let lastVerdictReport = null;

    // `Onboard + refresh N` when the visible verdict has files the selected
    // level would overwrite — the provably-safe ones at `stale`, every stale
    // file at `all`; otherwise plain `Onboard`.
    function syncOnboardLabel() {
        if (creating) {
            onboardBtnText.textContent = 'Create & onboard';
            return;
        }
        let refreshable = 0;
        if (selectedRefresh === 'stale') {
            refreshable = preflightRefreshableCount(lastVerdictReport);
        } else if (selectedRefresh === 'all' && lastVerdictReport
                && Array.isArray(lastVerdictReport.stale)) {
            refreshable = lastVerdictReport.stale.length;
        }
        onboardBtnText.textContent = refreshable
            ? 'Onboard + refresh ' + refreshable
            : 'Onboard';
    }

    // A level change relabels the button and, when it flips the `all` caveat
    // on or off, re-renders the visible verdict — keeping it expanded if it was.
    refreshSegs.forEach(function(seg) {
        seg.addEventListener('click', function() {
            const hadNote = !!refreshNote(lastVerdictReport);
            applyRefresh(seg.dataset.refresh);
            if (lastVerdictReport && hadNote !== !!refreshNote(lastVerdictReport)) {
                const strip = verdict.querySelector('.injectOnboardVerdictStrip');
                const wasOpen = !!strip && strip.getAttribute('aria-expanded') === 'true';
                renderVerdictReport(lastVerdictReport);
                const nextStrip = verdict.querySelector('.injectOnboardVerdictStrip');
                if (wasOpen && nextStrip) nextStrip.click();
            }
            syncOnboardLabel();
        });
    });

    function renderVerdictRunning() {
        const spinner = document.createElement('span');
        spinner.className = 'injectOnboardSpinner';
        spinner.setAttribute('aria-hidden', 'true');
        renderPreflightVerdictStatic(
            verdict, spinner, 'Checking ' + lastCheckedRepo + '…', verdictOptions());
        lastVerdictReport = null;
        syncOnboardLabel();
    }

    function renderVerdictError(reason, onRetry) {
        const opts = verdictOptions();
        opts.onRetry = onRetry;
        renderPreflightVerdictError(verdict, reason, opts);
        lastVerdictReport = null;
        syncOnboardLabel();
    }

    function renderVerdictReport(report) {
        const opts = verdictOptions();
        opts.note = refreshNote(report);
        renderPreflightVerdictReport(verdict, report, opts);
        lastVerdictReport = report;
        syncOnboardLabel();
    }

    // Render whatever a terminal row carries. Shared by every path that can
    // deliver one — the realtime event, the read after dispatch, the
    // visibilitychange re-read, and the give-up read.
    function renderVerdictForRow(row) {
        const report = parsePreflightReport(row && row.stdout);
        if (report) renderVerdictReport(report);
        else renderVerdictError('Check didn’t return a readable report');
    }

    // The single terminal funnel for one Check. The immediate read, a
    // visibilitychange re-read, the give-up timer, and a realtime event can all
    // deliver the same row, so the first one through wins and the rest are
    // ignored — no double render, no channel left behind.
    function settlePreflight(render) {
        if (preflightSettled) return;
        preflightSettled = true;
        disposePreflightChannel();
        checkBtn.disabled = false;
        render();
    }

    // Live `run_outputs` rows for the in-flight Check. `running` spins; the
    // terminal row carries the report on stdout, tears the watch down, and
    // re-enables Check. Any other status is ignored so a spurious event can't
    // blank a rendered verdict.
    function onPreflightRow(row) {
        if (!row || preflightSettled) return;
        if (row.status === 'running') {
            renderVerdictRunning();
            return;
        }
        if (!isTerminalRunOutput(row)) return;
        settlePreflight(function() { renderVerdictForRow(row); });
    }

    // Read the row directly rather than waiting on an event that may never
    // arrive. Terminal ⇒ settle; anything else ⇒ keep waiting on realtime.
    // Returns the row read (or null) so the give-up path can say which case it
    // is looking at. Guarded on the correlation id both sides of the await so a
    // re-run started mid-read can't be settled by the old Check's result.
    async function rereadPreflight(correlationId) {
        if (preflightSettled || correlationId !== preflightCorrelationId) return null;
        const row = await readRunOutput(correlationId);
        if (preflightSettled || correlationId !== preflightCorrelationId) return null;
        if (isTerminalRunOutput(row)) settlePreflight(function() { renderVerdictForRow(row); });
        return row;
    }

    // Returning to the tab is the moment a backgrounded socket is known to have
    // missed events, so re-read then rather than waiting out the give-up timer.
    function onPreflightVisibility() {
        if (typeof document === 'undefined') return;
        if (document.visibilityState === 'hidden') return;
        rereadPreflight(preflightCorrelationId);
    }

    // The give-up state's Retry re-READS the row; it never re-dispatches, since
    // a second run against the same correlation id 409s on the unique
    // constraint and the result we're missing already exists.
    async function retryPreflightRead(correlationId) {
        if (closed) return;
        renderVerdictRunning();
        const row = await readRunOutput(correlationId);
        if (closed) return;
        if (isTerminalRunOutput(row)) {
            renderVerdictForRow(row);
            return;
        }
        renderVerdictError(preflightGiveUpReason(row), function() {
            retryPreflightRead(correlationId);
        });
    }

    async function onPreflightGiveUp(correlationId) {
        const row = await rereadPreflight(correlationId);
        if (preflightSettled || correlationId !== preflightCorrelationId) return;
        settlePreflight(function() {
            renderVerdictError(preflightGiveUpReason(row), function() {
                retryPreflightRead(correlationId);
            });
        });
    }

    // Validate → subscribe → dispatch the report-only run. Nothing here touches
    // the repo, and Onboard is never disabled — Check is optional.
    async function onCheck() {
        const repo = readValidRepo();
        if (!repo) return;
        // A re-run replaces the prior verdict, including its subscription.
        disposePreflightChannel();
        lastCheckedRepo = repo;
        checkBtn.disabled = true;
        renderVerdictRunning();
        const correlationId = mintEntryId();
        preflightCorrelationId = correlationId;
        preflightSettled = false;
        // Subscribe BEFORE dispatching so the Worker's insert of the `running`
        // row can't land before we're listening.
        preflightChannel = subscribeRunOutputs(correlationId, onPreflightRow);
        bindPreflightVisibility();
        const res = await preflightRepo(repo, shapeSelect.value, selectedPurpose, correlationId);
        if (correlationId !== preflightCorrelationId) return;
        if (!res || res.ok === false) {
            settlePreflight(function() {
                renderVerdictError((res && res.reason) || 'Check failed');
            });
            return;
        }
        // The dispatch resolved, so the row exists. Start the give-up timer
        // that bounds the wait, then read the row once directly in case the run
        // already settled or its event was missed.
        preflightTimer = setTimeout(function() {
            onPreflightGiveUp(correlationId);
        }, PREFLIGHT_GIVE_UP_MS);
        await rereadPreflight(correlationId);
    }

    checkBtn.addEventListener('click', onCheck);

    // Switch modes. Nothing typed is cleared — the repository, purpose, and
    // any verdict from Existing mode come back as they were.
    function applyMode(mode) {
        creating = mode === 'new';
        modeSegs.forEach(function(seg) {
            const on = seg.dataset.mode === mode;
            seg.classList.toggle('selected', on);
            seg.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        repoLabelText.textContent = creating
            ? 'New repository (owner/name)'
            : 'Repository (owner/name)';
        repoErr.textContent = '';
        appNameErr.textContent = '';
        if (creating) {
            setMobileTakeover(false);
            if (!appNameEdited) appNameInput.value = appNameFromRepo(repoInput.value);
        }
        checkBtn.hidden = creating;
        verdict.hidden = creating || verdict.childNodes.length === 0;
        syncFieldVisibility();
        syncOnboardLabel();
    }
    modeSegs.forEach(function(seg) {
        seg.addEventListener('click', function() { applyMode(seg.dataset.mode); });
    });
    templateSelect.addEventListener('change', function() {
        appNameErr.textContent = '';
        syncFieldVisibility();
    });
    applyMode('existing');

    // New repo mode's checks on top of the shared shape check: the repo must
    // not already be a target, and a template that needs an app name needs a
    // valid one. Returns the create options, or null with the error shown.
    function readValidCreate(repo) {
        appNameErr.textContent = '';
        const key = normalizeOnboardRepo(repo);
        const taken = (cachedTargets || []).some(function(t) {
            return t && normalizeOnboardRepo(t.repo) === key;
        });
        if (taken) {
            repoErr.textContent = 'That repo is already onboarded';
            return null;
        }
        const spec = selectedTemplateSpec();
        const create = { createFrom: repo.split('/')[0] + '/' + spec.template };
        if (spec.needsAppName) {
            const appName = appNameInput.value.trim();
            if (!APP_NAME_PATTERN.test(appName)) {
                appNameErr.textContent = APP_NAME_ERROR;
                return null;
            }
            create.appName = appName;
        }
        return create;
    }

    // Validate → dispatch. Trim, strip a trailing `.git`, require `owner/name`
    // (one slash, no spaces). On invalid, show the inline error and don't
    // dispatch.
    async function onSubmit() {
        const repo = readValidRepo();
        if (!repo) return;
        const create = creating ? readValidCreate(repo) : null;
        if (creating && !create) return;
        onboardBtn.disabled = true;
        const correlationId = mintEntryId();
        const res = create
            ? await onboardRepo(repo, 'auto', selectedPurpose, 'none', create, correlationId)
            : await onboardRepo(repo, shapeSelect.value, selectedPurpose, selectedRefresh, null, correlationId);
        if (res && res.ok && res.dispatched) {
            close();
            showInjectToast(create
                ? "Creating the repo — it'll appear here when ready (~3 min)."
                : "Onboarding started — it'll appear here when ready (~30s).");
            const key = normalizeOnboardRepo(repo);
            pendingOnboards.set(key, {
                repo: repo, startedAt: Date.now(), failed: false, creating: !!create,
            });
            trackOnboardRun({
                repo: repo,
                correlationId: correlationId,
                kind: 'onboard',
                creating: !!create,
                level: create ? 'none' : selectedRefresh,
            });
            startOnboardPoll(repo, create
                ? { maxAttempts: ONBOARD_CREATE_POLL_MAX_ATTEMPTS, created: true }
                : undefined);
            if (typeof opts.onDispatched === 'function') opts.onDispatched();
            return;
        }
        onboardBtn.disabled = false;
        showInjectToast((res && res.reason) || (create ? 'Create failed' : 'Onboarding failed'), 'error');
    }

    onboardBtn.addEventListener('click', onSubmit);

    setTimeout(function() {
        try { repoInput.focus(); } catch (e) { /* defensive */ }
    }, 0);
}


// Body for a Delete confirm that can also offboard `target`'s repo: one
// "offboard" checkbox that, when checked, reveals the `purge` / `force`
// sub-options and relabels the confirm button "Delete + offboard". Everything
// starts off on every open and is never persisted — offboarding is a deliberate
// per-delete choice. Shared by the target row's Delete and the project delete
// confirm (which passes its own parent `label`). Returns the `node` for
// showConfirmModal's `body` plus a `read()` for the onConfirm handler.
export function buildOffboardChoice(target, opts) {
    const label = (opts && opts.label) || 'Also strip the repo’s scaffold and secrets (offboard)';
    const body = document.createElement('div');
    body.className = 'injectOffboardConfirm';

    function checkRow(id, text, sub) {
        const label = document.createElement('label');
        label.className = 'injectFieldLabel injectOffboardCheck' + (sub ? ' injectOffboardCheck--sub' : '');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.id = id;
        input.checked = false;
        const span = document.createElement('span');
        span.textContent = text;
        label.appendChild(input);
        label.appendChild(span);
        return { label: label, input: input };
    }

    const main = checkRow('injectOffboardCheck', label, false);
    const subs = document.createElement('div');
    subs.className = 'injectOffboardSubs';
    subs.hidden = true;
    const purge = checkRow('injectOffboardPurge', 'purge — also delete CLAUDE.md, routine.md, style docs, briefs, TODO.md', true);
    const force = checkRow('injectOffboardForce', 'force — also delete held files the script can’t prove template-sourced', true);
    subs.appendChild(purge.label);
    subs.appendChild(force.label);
    body.appendChild(main.label);
    body.appendChild(subs);

    main.input.addEventListener('change', function() {
        const on = main.input.checked;
        subs.hidden = !on;
        if (!on) {
            purge.input.checked = false;
            force.input.checked = false;
        }
        const dialog = body.closest('#confirmModal');
        const confirmBtn = dialog && dialog.querySelector('#confirmModalConfirm');
        if (confirmBtn) confirmBtn.textContent = on ? 'Delete + offboard' : 'Delete';
    });

    return {
        node: body,
        read: function() {
            const on = main.input.checked;
            return { offboard: on, purge: on && purge.input.checked, force: on && force.input.checked };
        },
    };
}


// ── SETTINGS MODAL ──
// Opens the per-device Inject settings dialog. Reads / writes the four
// localStorage keys above; Save and Clear both refresh every visible
// inject button so the row UI reflects new config immediately.
//
// `options.focusSection: 'projectRouting'` scrolls the Project routing
// section into view after the modal mounts. The inject button's
// no-target state passes this so a user clicking "Set inject target"
// lands directly on the row table they need to edit.
export function showInjectSettingsModal(options) {
    const openOpts = options || {};
    const prior = document.getElementById('injectSettingsBackdrop');
    if (prior && prior.parentNode) prior.parentNode.removeChild(prior);

    const backdrop = document.createElement('div');
    backdrop.id = 'injectSettingsBackdrop';

    const dialog = document.createElement('div');
    dialog.id = 'injectSettingsModal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'injectSettingsTitle');

    // Header
    const header = document.createElement('div');
    header.id = 'injectSettingsHeader';
    const title = document.createElement('div');
    title.id = 'injectSettingsTitle';
    title.textContent = 'Inject settings';
    const closeX = document.createElement('button');
    closeX.id = 'injectSettingsClose';
    closeX.type = 'button';
    closeX.setAttribute('aria-label', 'Close inject settings');
    closeX.textContent = '×';
    header.appendChild(title);
    header.appendChild(closeX);

    // ── Connection section (collapsible) ──
    // A single status pill lives in the section header alongside an edit
    // (pencil) icon. When the section is collapsed, the inputs + action
    // row are hidden behind that one-line summary; when expanded, both
    // appear below. Auto-expanded when not configured or when the last
    // test wasn't OK — the user shouldn't have to hunt for the edit icon
    // to fix a broken connection.
    const connSection = document.createElement('div');
    connSection.id = 'injectConnectionSection';
    connSection.className = 'injectSettingsSection';

    const connHeader = document.createElement('div');
    connHeader.className = 'injectSettingsSectionHeader';

    const connTitle = document.createElement('div');
    connTitle.className = 'injectSettingsSectionTitle';
    connTitle.textContent = 'Connection (this device)';

    const statusRow = document.createElement('div');
    statusRow.id = 'injectSettingsStatusRow';

    const editBtn = document.createElement('button');
    editBtn.id = 'injectConnectionEditBtn';
    editBtn.type = 'button';
    editBtn.className = 'injectSectionEditBtn';
    editBtn.setAttribute('aria-label', 'Edit connection');
    editBtn.title = 'Edit connection';
    editBtn.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5l2 2-7 7-2.5.5.5-2.5 7-7z"/></svg>';

    connHeader.appendChild(connTitle);
    connHeader.appendChild(statusRow);
    connHeader.appendChild(editBtn);

    function renderStatus() {
        statusRow.innerHTML = '';
        const pill = document.createElement('span');
        pill.className = 'injectStatusPill';
        if (!isInjectConfigured()) {
            pill.textContent = 'Not configured';
            pill.classList.add('injectStatusPill--unconfigured');
        } else {
            const lt = readLastTest();
            if (!lt.ts) {
                pill.textContent = 'Configured · never tested';
                pill.classList.add('injectStatusPill--idle');
            } else if (lt.result === 'ok') {
                const head = lt.nickname
                    ? 'Connected (target: ' + lt.nickname + ')'
                    : 'Connected';
                pill.textContent = head + ' · last tested ' + relativeTime(lt.ts);
                pill.classList.add('injectStatusPill--ok');
            } else {
                pill.textContent = lt.result + ' · ' + relativeTime(lt.ts);
                pill.classList.add('injectStatusPill--err');
            }
        }
        statusRow.appendChild(pill);
    }

    // Body — inputs
    const body = document.createElement('div');
    body.id = 'injectSettingsBody';

    const urlLabel = document.createElement('label');
    urlLabel.className = 'injectFieldLabel';
    urlLabel.textContent = 'Worker URL';
    const urlInput = document.createElement('input');
    urlInput.id = 'injectWorkerUrlInput';
    urlInput.type = 'url';
    urlInput.autocomplete = 'off';
    urlInput.spellcheck = false;
    urlInput.placeholder = 'https://your-worker.example.workers.dev';
    urlInput.value = cachedUrl;
    urlLabel.appendChild(urlInput);

    const secretLabel = document.createElement('label');
    secretLabel.className = 'injectFieldLabel';
    secretLabel.textContent = 'Shared secret';
    const secretWrap = document.createElement('div');
    secretWrap.className = 'injectSecretWrap';
    const secretInput = document.createElement('input');
    secretInput.id = 'injectSharedSecretInput';
    secretInput.type = 'password';
    secretInput.autocomplete = 'off';
    secretInput.spellcheck = false;
    secretInput.placeholder = '••••••••';
    secretInput.value = cachedSecret;
    const eyeBtn = document.createElement('button');
    eyeBtn.type = 'button';
    eyeBtn.className = 'injectEyeBtn';
    eyeBtn.setAttribute('aria-label', 'Show secret');
    eyeBtn.title = 'Show / hide secret';
    eyeBtn.textContent = '👁';
    eyeBtn.addEventListener('click', function() {
        if (secretInput.type === 'password') {
            secretInput.type = 'text';
            eyeBtn.setAttribute('aria-label', 'Hide secret');
        } else {
            secretInput.type = 'password';
            eyeBtn.setAttribute('aria-label', 'Show secret');
        }
    });
    secretWrap.appendChild(secretInput);
    secretWrap.appendChild(eyeBtn);
    secretLabel.appendChild(secretWrap);

    body.appendChild(urlLabel);
    body.appendChild(secretLabel);

    // Action row — Save, Test connection, Clear (Clear pushed right and
    // visually separated as a destructive action).
    const actions = document.createElement('div');
    actions.id = 'injectSettingsActions';

    const saveBtn = document.createElement('button');
    saveBtn.id = 'injectSettingsSave';
    saveBtn.type = 'button';
    saveBtn.className = 'injectSettingsBtn injectSettingsBtn--primary';
    saveBtn.textContent = 'Save';

    const testBtn = document.createElement('button');
    testBtn.id = 'injectSettingsTest';
    testBtn.type = 'button';
    testBtn.className = 'injectSettingsBtn';
    testBtn.textContent = 'Test connection';

    const spacer = document.createElement('div');
    spacer.className = 'injectSettingsActionsSpacer';

    const clearBtn = document.createElement('button');
    clearBtn.id = 'injectSettingsClear';
    clearBtn.type = 'button';
    clearBtn.className = 'injectSettingsBtn injectSettingsBtn--danger';
    clearBtn.textContent = 'Clear';

    actions.appendChild(saveBtn);
    actions.appendChild(testBtn);
    actions.appendChild(spacer);
    actions.appendChild(clearBtn);

    // The collapsible inner — body + actions hide together.
    const connBodyWrap = document.createElement('div');
    connBodyWrap.className = 'injectSettingsSectionBody';
    connBodyWrap.appendChild(body);
    connBodyWrap.appendChild(actions);

    connSection.appendChild(connHeader);
    connSection.appendChild(connBodyWrap);

    function setConnectionCollapsed(collapsed) {
        if (collapsed) {
            connSection.classList.add('injectSettingsSection--collapsed');
            editBtn.style.display = '';
        } else {
            connSection.classList.remove('injectSettingsSection--collapsed');
            editBtn.style.display = 'none';
        }
    }

    function shouldAutoCollapse() {
        if (!isInjectConfigured()) return false;
        const lt = readLastTest();
        return lt.ts > 0 && lt.result === 'ok';
    }

    editBtn.addEventListener('click', function() {
        setConnectionCollapsed(false);
        setTimeout(function() {
            try { urlInput.focus(); } catch (e) { /* defensive */ }
        }, 0);
    });

    // ── Inject targets section ──
    const targetsSection = document.createElement('div');
    targetsSection.id = 'injectTargetsSection';
    targetsSection.className = 'injectSettingsSection';

    const targetsHeader = document.createElement('div');
    targetsHeader.className = 'injectSettingsSectionHeader';
    const targetsTitle = document.createElement('div');
    targetsTitle.className = 'injectSettingsSectionTitle';
    targetsTitle.textContent = 'Inject targets';
    targetsHeader.appendChild(targetsTitle);

    const targetsBody = document.createElement('div');
    targetsBody.id = 'injectTargetsBody';
    targetsBody.className = 'injectSettingsSectionBody';

    const unattendedHint = document.createElement('p');
    unattendedHint.className = 'unattendedHint';
    unattendedHint.textContent = 'Auto starts the next entry marked for it, once an hour. A repo without a timer has no tag.';
    unattendedHint.hidden = true;

    const readNote = createTargetsReadNote({
        readState: targetsReadState,
        isListKnown: targetsLoaded,
        reload: loadInjectTargets,
        buttonClass: 'injectSettingsBtn',
    });

    targetsSection.appendChild(targetsHeader);
    targetsSection.appendChild(readNote.el);
    targetsSection.appendChild(unattendedHint);
    targetsSection.appendChild(targetsBody);

    const unattendedTags = createUnattendedTags({
        fetchUnattended: fetchUnattended,
        setUnattended: setUnattended,
        showToast: showInjectToast,
        isConnected: isInjectConfigured,
        hint: unattendedHint,
    });

    // Saves the connection, and has the tags read again when it is another one.
    function saveConnection(url, secret) {
        const changed = url !== cachedUrl || secret !== cachedSecret;
        saveInjectConfig(url, secret);
        if (changed) unattendedTags.reconnect();
    }

    // ── PER-ROW DRIFT CHECK ──
    // Every target row is an already-onboarded repo, so its Check asks a
    // different question than the onboard sub-modal's: not "what would
    // onboarding do", but "what has gone missing since". Same report-only
    // preflight run, same shared verdict renderer — mounted on the row.
    //
    // The realtime channels are per-row, so the disposal set is plural: every
    // live channel is tracked here and torn down on close() and on any repaint
    // that would destroy the row it renders into. Only one check runs at a time
    // (a second would leave the first row spinning forever with its verdict
    // host already gone), so every row's button consults `rowCheckInFlight` and
    // registers itself for the collective disable.
    const rowCheckChannels = new Set();
    const rowCheckButtons = new Set();
    let rowCheckInFlight = false;

    // Each mounted row's `{ reflectRun, startCheck }`, keyed by target id, so a
    // tracked run can update its own row without a repaint.
    const rowHandles = new Map();

    // A row's check owns more than its channel: a give-up timer and a
    // visibilitychange re-read, both per row. A repaint destroys the row those
    // belong to, and the channel set can't reach them, so each row registers a
    // teardown here for the collective disposal.
    const rowCheckWatchTeardowns = new Set();

    function disposeRowCheckChannel(channel) {
        if (!channel) return;
        rowCheckChannels.delete(channel);
        try {
            if (supabase && typeof supabase.removeChannel === 'function') {
                supabase.removeChannel(channel);
            }
        } catch (e) { /* best-effort teardown */ }
    }

    function disposeAllRowCheckChannels() {
        Array.from(rowCheckWatchTeardowns).forEach(function(teardown) {
            try { teardown(); } catch (e) { /* best-effort teardown */ }
        });
        rowCheckWatchTeardowns.clear();
        Array.from(rowCheckChannels).forEach(disposeRowCheckChannel);
        rowCheckInFlight = false;
    }

    // While a check runs, every Check button in the list is disabled — the one
    // that started it wears the spinner, the rest just wait their turn.
    function reflectRowCheckBusy() {
        rowCheckButtons.forEach(function(btn) { btn.disabled = rowCheckInFlight; });
    }

    // A tracked run changed state: update its row's status line where it stands.
    // A refresh that succeeded also re-checks the row, so the result under the
    // line shows what is left.
    function reflectOnboardRun(run) {
        const key = normalizeOnboardRepo(run.repo);
        const target = (cachedTargets || []).find(function(t) {
            return t && normalizeOnboardRepo(t.repo) === key;
        });
        const handle = target && rowHandles.get(target.id);
        if (!handle) return;
        handle.reflectRun();
        if (run.kind === 'refresh' && onboardRunSucceeded(run) && !rowCheckInFlight) handle.startCheck();
    }

    // Transient pending / failed onboard placeholder row, built from a
    // pendingOnboards entry. Rendered only for repos not yet in the registry
    // (a real row always wins). Failed rows carry a dismiss (×) that clears
    // the entry from pendingOnboards and its tracked run.
    function buildOnboardPlaceholderRow(entry, key) {
        const row = document.createElement('div');
        row.className = 'injectTargetRow injectTargetRow--pending';
        row.dataset.onboardRepo = entry.repo;

        const marker = document.createElement('span');
        if (entry.failed) {
            row.classList.add('injectTargetRow--onboard-failed');
            marker.className = 'injectOnboardFailGlyph';
            marker.setAttribute('aria-hidden', 'true');
            marker.textContent = '!';
        } else {
            marker.className = 'injectOnboardSpinner';
            marker.setAttribute('aria-hidden', 'true');
        }
        row.appendChild(marker);

        const info = document.createElement('div');
        info.className = 'injectTargetInfo';
        const nick = document.createElement('div');
        nick.className = 'injectTargetNickname';
        const detail = document.createElement('div');
        detail.className = 'injectTargetDetail';
        const run = onboardRuns.get(key);
        const runLink = entry.failed ? buildOnboardRunLink(run) : null;
        if (entry.failed) {
            // A run that ended badly names its step. One that succeeded without
            // its row appearing, or never reported, only "didn't complete".
            if (run && run.state === 'completed' && !onboardRunSucceeded(run)) {
                nick.textContent = onboardRunText(run);
            } else {
                nick.textContent = entry.creating
                    ? 'Creating didn’t complete — check the Actions run'
                    : 'Onboarding didn’t complete — check the Actions run';
            }
            detail.textContent = entry.repo;
        } else if (entry.creating) {
            nick.textContent = 'Creating…';
            detail.textContent = entry.repo + ' · from template + onboarding · ~3 min';
        } else {
            nick.textContent = 'Onboarding ' + entry.repo + '…';
            detail.textContent = 'scaffolding + configuring · ~30s';
        }
        info.appendChild(nick);
        info.appendChild(detail);
        if (runLink) info.appendChild(runLink);
        row.appendChild(info);

        if (entry.failed) {
            const dismiss = document.createElement('button');
            dismiss.type = 'button';
            dismiss.className = 'injectTargetIconBtn';
            dismiss.setAttribute('aria-label', 'Dismiss onboarding for ' + entry.repo);
            dismiss.title = 'Dismiss';
            dismiss.textContent = '×';
            dismiss.addEventListener('click', function() {
                forgetOnboardRun(entry.repo);
                renderTargets();
            });
            row.appendChild(dismiss);
        }
        return row;
    }

    // What the list and the routing on screen were built from.
    let paintedTargets = null;
    function targetsKey() {
        return JSON.stringify([targetsKnown, cachedTargets]);
    }

    // A read began to fail or to succeed. The rows are left alone when they are the same,
    // since a repaint ends the check one of them may be running.
    function onTargetsReadChanged() {
        readNote.paint();
        if (targetsKey() === paintedTargets) return;
        renderTargets();
        renderProjectRouting();
    }
    document.addEventListener('injectTargetsReadChanged', onTargetsReadChanged);

    function renderTargets() {
        paintedTargets = targetsKey();
        // A repaint destroys the rows an in-flight check would render into, so
        // its channel goes with them — otherwise the subscription outlives its
        // host and the button set holds detached nodes.
        disposeAllRowCheckChannels();
        rowCheckButtons.clear();
        rowHandles.clear();
        unattendedTags.clearRows();
        targetsBody.innerHTML = '';
        if (targetsKnown && cachedTargets.length === 0) {
            const empty = document.createElement('div');
            empty.id = 'injectTargetsEmpty';
            empty.className = 'injectTargetsEmpty';
            empty.textContent = 'No targets defined yet — add one to start routing';
            targetsBody.appendChild(empty);
        } else if (targetsKnown) {
            const list = document.createElement('div');
            list.id = 'injectTargetsList';
            list.className = 'injectTargetsList';
            cachedTargets.forEach(function(target) {
                list.appendChild(renderTargetRow(target));
            });
            targetsBody.appendChild(list);
        }
        // Pending / failed onboard placeholders, after the real rows and before
        // the Add button + onboard card. Skip any repo that's already a real
        // target (the registry row won the race).
        const presentRepos = new Set();
        (cachedTargets || []).forEach(function(t) {
            if (t && t.repo) presentRepos.add(normalizeOnboardRepo(t.repo));
        });
        pendingOnboards.forEach(function(entry, key) {
            if (presentRepos.has(key)) return;
            targetsBody.appendChild(buildOnboardPlaceholderRow(entry, key));
        });
        const addBtn = document.createElement('button');
        addBtn.id = 'injectAddTargetBtn';
        addBtn.type = 'button';
        addBtn.className = 'injectSettingsBtn injectSettingsBtn--primary';
        addBtn.textContent = '+ Add target';
        // A repo that is already linked could be added or onboarded a second time.
        addBtn.disabled = !targetsKnown;
        addBtn.addEventListener('click', function() {
            showInjectTargetSubModal({
                target: null,
                onSaved: refreshTargets,
            });
        });
        targetsBody.appendChild(addBtn);

        // Distinct, heavier onboard action — scaffolds, configures & registers
        // a brand-new repo through the Worker's onboard route, versus the
        // instant "+ Add target" row insert.
        const onboardCard = document.createElement('button');
        onboardCard.id = 'injectOnboardCard';
        onboardCard.type = 'button';
        onboardCard.className = 'injectOnboardCard';
        onboardCard.disabled = !targetsKnown;
        const cardIcon = document.createElement('span');
        cardIcon.className = 'injectOnboardCardIcon';
        cardIcon.setAttribute('aria-hidden', 'true');
        cardIcon.innerHTML = onboardRocketSvg();
        const cardText = document.createElement('span');
        cardText.className = 'injectOnboardCardText';
        const cardTitle = document.createElement('span');
        cardTitle.className = 'injectOnboardCardTitle';
        cardTitle.textContent = 'Onboard a new repo';
        const cardSub = document.createElement('span');
        cardSub.className = 'injectOnboardCardSub';
        cardSub.textContent = 'scaffold, configure & register — one tap';
        cardText.appendChild(cardTitle);
        cardText.appendChild(cardSub);
        onboardCard.appendChild(cardIcon);
        onboardCard.appendChild(cardText);
        onboardCard.addEventListener('click', function() {
            showOnboardModal({ onDispatched: renderTargets });
        });
        targetsBody.appendChild(onboardCard);
        unattendedTags.sync();
    }

    function renderTargetRow(target) {
        const row = document.createElement('div');
        row.className = 'injectTargetRow';
        row.dataset.targetId = target.id;

        // Leading enable/disable switch. `target.enabled` comes straight
        // off the fetched row (the panel selects all columns); dim the
        // whole row when off so dormant targets read as inactive.
        let enabled = target.enabled !== false;
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'injectTargetToggle';
        toggle.setAttribute('role', 'switch');
        const knob = document.createElement('span');
        knob.className = 'injectTargetToggleKnob';
        toggle.appendChild(knob);

        function reflectEnabled() {
            toggle.classList.toggle('on', enabled);
            toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
            toggle.setAttribute('aria-label',
                (enabled ? 'Disable' : 'Enable') + ' target ' + target.nickname);
            toggle.title = enabled ? 'Enabled' : 'Disabled';
            row.classList.toggle('injectTargetRow--disabled', !enabled);
            unattendedTags.redraw();
        }
        reflectEnabled();

        toggle.addEventListener('click', async function() {
            if (toggle.disabled) return;
            const next = !enabled;
            // Optimistically flip both the switch and the dimmed state,
            // then persist; revert the flip on failure.
            enabled = next;
            target.enabled = next;
            reflectEnabled();
            toggle.disabled = true;
            const r = await setInjectTargetEnabled(target.id, next);
            toggle.disabled = false;
            if (!r.ok) {
                enabled = !next;
                target.enabled = !next;
                reflectEnabled();
                showInjectToast('Could not update target', 'error');
                return;
            }
            unattendedTags.targetSaved(target);
        });

        const info = document.createElement('div');
        info.className = 'injectTargetInfo';
        const nick = document.createElement('div');
        nick.className = 'injectTargetNickname';
        nick.textContent = target.nickname;
        const detail = document.createElement('div');
        detail.className = 'injectTargetDetail';
        detail.textContent = target.repo + ' · ' + target.file_path;
        if (target.shape && target.repo !== '*') {
            const shape = document.createElement('span');
            shape.className = 'injectTargetShape';
            shape.textContent = target.shape;
            detail.append(' · ', shape);
        }
        info.appendChild(nick);
        info.appendChild(detail);

        // How the repo's last dispatched onboard.yml run went, on its own line
        // between the row's controls and the verdict strip.
        const runStatus = document.createElement('div');
        runStatus.className = 'injectTargetRunStatus';
        runStatus.setAttribute('role', 'status');

        function renderRunStatus() {
            const run = onboardRuns.get(normalizeOnboardRepo(target.repo));
            runStatus.innerHTML = '';
            runStatus.hidden = !run;
            runStatus.classList.toggle('injectTargetRunStatus--failed',
                !!run && run.state === 'completed' && !onboardRunSucceeded(run));
            if (!run) return;
            const active = isOnboardRunActive(run);
            if (active) {
                const spinner = document.createElement('span');
                spinner.className = 'injectOnboardSpinner';
                spinner.setAttribute('aria-hidden', 'true');
                runStatus.appendChild(spinner);
            }
            const text = document.createElement('span');
            text.className = 'injectTargetRunText';
            text.textContent = onboardRunText(run);
            runStatus.appendChild(text);
            if (active) return;
            const link = onboardRunSucceeded(run) ? null : buildOnboardRunLink(run);
            if (link) {
                text.appendChild(document.createTextNode(' '));
                text.appendChild(link);
            }
            const dismiss = document.createElement('button');
            dismiss.type = 'button';
            dismiss.className = 'injectTargetRunDismiss';
            dismiss.setAttribute('aria-label', 'Dismiss run status for ' + target.nickname);
            dismiss.title = 'Dismiss';
            dismiss.textContent = '×';
            dismiss.addEventListener('click', function() {
                forgetOnboardRun(target.repo);
                renderRunStatus();
            });
            runStatus.appendChild(dismiss);
        }
        renderRunStatus();

        // Drift check. The verdict renders into a full-width strip beneath the
        // row's controls but inside the row itself, so it reads as belonging to
        // that repo and can't be mistaken for the next one's.
        const verdictHost = document.createElement('div');
        verdictHost.className = 'injectTargetVerdict';
        verdictHost.hidden = true;

        const checkIcon = document.createElement('button');
        checkIcon.type = 'button';
        checkIcon.className = 'injectTargetIconBtn';
        checkIcon.setAttribute('aria-label', 'Check ' + target.nickname);
        checkIcon.title = 'Check for missing scaffold files';
        const checkGlyph = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.4 10.4L14 14"/></svg>';
        checkIcon.innerHTML = checkGlyph;
        rowCheckButtons.add(checkIcon);
        checkIcon.disabled = rowCheckInFlight;

        let rowChannel = null;
        let rowCorrelationId = '';
        let rowSettled = false;
        let rowTimer = null;
        let rowVisibilityBound = false;
        // The report the verdict strip shows, while its refresh buttons still
        // apply. Null once a refresh has made it out of date.
        let rowReport = null;

        function clearVerdict() {
            verdictHost.innerHTML = '';
            verdictHost.hidden = true;
            rowReport = null;
        }

        // A dismiss on the verdict, so a read report can be cleared without
        // re-running the check.
        function appendVerdictDismiss() {
            const dismiss = document.createElement('button');
            dismiss.type = 'button';
            dismiss.className = 'injectTargetVerdictDismiss';
            dismiss.setAttribute('aria-label', 'Dismiss check result for ' + target.nickname);
            dismiss.title = 'Dismiss';
            dismiss.textContent = '×';
            dismiss.addEventListener('click', clearVerdict);
            verdictHost.appendChild(dismiss);
        }

        // The row's Check swaps its own icon for the spinner rather than
        // rendering a running strip — the row is already the thing being
        // checked, so the strip only appears once there's a report to show.
        function setRowChecking(on) {
            rowCheckInFlight = on;
            checkIcon.innerHTML = on
                ? '<span class="injectOnboardSpinner" aria-hidden="true"></span>'
                : checkGlyph;
            reflectRowCheckBusy();
        }

        // The timer and the document listener this row's check owns alongside
        // its channel. Registered in rowCheckWatchTeardowns while live, so a
        // repaint that destroys the row takes them with it.
        function disposeRowWatch() {
            if (rowTimer) {
                clearTimeout(rowTimer);
                rowTimer = null;
            }
            if (rowVisibilityBound && typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onRowVisibility);
            }
            rowVisibilityBound = false;
            rowCheckWatchTeardowns.delete(disposeRowWatch);
        }

        function bindRowVisibility() {
            if (rowVisibilityBound || typeof document === 'undefined') return;
            document.addEventListener('visibilitychange', onRowVisibility);
            rowVisibilityBound = true;
            rowCheckWatchTeardowns.add(disposeRowWatch);
        }

        function finishRowCheck() {
            disposeRowWatch();
            disposeRowCheckChannel(rowChannel);
            rowChannel = null;
            setRowChecking(false);
        }

        function renderRowReport(report) {
            renderPreflightVerdictReport(verdictHost, report, {
                collapsible: false,
                fallbackRepo: target.repo,
                cleanText: 'Up to date — nothing missing, nothing behind.',
            });
            appendVerdictDismiss();
            rowReport = report;
            syncRefreshActions();
        }

        // The refresh buttons for the report on show, offered only while no run
        // is in flight for the repo: gone while one is, back if it fails.
        function syncRefreshActions() {
            const prior = verdictHost.querySelector('.injectTargetRefreshActions');
            if (prior) prior.remove();
            if (!rowReport || isOnboardRunActive(onboardRuns.get(normalizeOnboardRepo(target.repo)))) return;
            const actions = buildRefreshActions(rowReport);
            if (actions) verdictHost.insertBefore(actions, verdictHost.querySelector('.injectTargetVerdictDismiss'));
        }

        // The tracked run for this repo changed. One that succeeded, or that
        // can't be followed, leaves the report on show out of date.
        function reflectRun() {
            const run = onboardRuns.get(normalizeOnboardRepo(target.repo));
            if (run && (onboardRunSucceeded(run) || run.state === 'untracked')) rowReport = null;
            renderRunStatus();
            syncRefreshActions();
        }

        // Act on the verdict in place: one button per onboard refresh level,
        // each labelled by what it would do to this report. Same dispatch the
        // onboard sub-modal sends. The run is tracked for the row's status line,
        // with no registry poll, since the row already exists. Every level also
        // creates whatever is missing, so the titles say so where it applies.
        // Returns null when the report leaves nothing to refresh.
        // "Refresh all" is the one level that overwrites edited files, so it
        // alone confirms first; the other two dispatch on the press.
        function buildRefreshActions(report) {
            if (target.repo === '*') return null;
            const create = Array.isArray(report.create) ? report.create.filter(Boolean) : [];
            const stale = Array.isArray(report.stale)
                ? report.stale.filter(function(s) { return s && s.file; })
                : [];
            const safe = preflightRefreshableCount({ stale: stale });
            const held = stale.length - safe;
            const missingNote = create.length > 0
                ? '; also creates ' + create.length + ' missing'
                : '';
            const specs = [];
            if (create.length > 0) {
                specs.push({
                    level: 'none',
                    label: 'Create ' + create.length + ' missing',
                    title: 'Create ' + create.length + ' missing ' + (create.length === 1 ? 'file' : 'files') + '; overwrites nothing',
                });
            }
            if (safe > 0) {
                specs.push({
                    level: 'stale',
                    label: 'Refresh ' + safe + ' safe',
                    title: 'Refresh ' + safe + ' stale ' + (safe === 1 ? 'file' : 'files') + ' nobody edited' + missingNote,
                    variant: 'injectSettingsBtn--primary',
                });
            }
            if (stale.length > 0 && held > 0) {
                specs.push({
                    level: 'all',
                    label: 'Refresh all ' + stale.length,
                    title: 'Overwrites every stale file, local edits included.',
                    variant: 'injectSettingsBtn--danger',
                });
            }
            if (!specs.length) return null;

            const actions = document.createElement('div');
            actions.className = 'injectTargetRefreshActions';
            const buttons = specs.map(function(spec) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'injectSettingsBtn injectTargetRefreshBtn';
                if (spec.variant) btn.classList.add(spec.variant);
                btn.textContent = spec.label;
                btn.title = spec.title;
                btn.addEventListener('click', function() {
                    if (spec.level !== 'all') {
                        runRefresh(spec.level);
                        return;
                    }
                    showConfirmModal(Object.assign(
                        buildRefreshAllConfirm(target.repo, stale, create),
                        { onConfirm: function() { runRefresh('all'); } }));
                });
                actions.appendChild(btn);
                return btn;
            });

            async function runRefresh(level) {
                if (buttons.some(function(b) { return b.disabled; })) return;
                buttons.forEach(function(b) { b.disabled = true; });
                // Same shape/purpose fallbacks as the row's Check — see the
                // preflightRepo call below for why a defaulted purpose is wrong.
                const correlationId = mintEntryId();
                const res = await onboardRepo(
                    target.repo,
                    target.shape || 'auto',
                    target.purpose || 'personal',
                    level,
                    null,
                    correlationId);
                if (res && res.ok && res.dispatched) {
                    trackOnboardRun({
                        repo: target.repo,
                        correlationId: correlationId,
                        kind: 'refresh',
                        level: level,
                    });
                    showInjectToast('Refresh started for ' + target.nickname);
                    return;
                }
                showInjectToast((res && res.reason) || 'Refresh failed', 'error');
                buttons.forEach(function(b) { b.disabled = false; });
            }

            return actions;
        }

        function renderRowError(reason, onRetry) {
            renderPreflightVerdictError(verdictHost, reason, { onRetry: onRetry });
            appendVerdictDismiss();
        }

        function renderRowForRow(row) {
            const report = parsePreflightReport(row && row.stdout);
            if (report) renderRowReport(report);
            else renderRowError('Check didn’t return a readable report');
        }

        // The single terminal funnel for this row's check — the realtime event,
        // the read after dispatch, the visibilitychange re-read, and the
        // give-up read can all deliver the same row, so the first wins.
        function settleRowCheck(render) {
            if (rowSettled) return;
            rowSettled = true;
            finishRowCheck();
            render();
        }

        function onRowCheckRow(row) {
            if (!row || rowSettled) return;
            if (!isTerminalRunOutput(row)) return;
            settleRowCheck(function() { renderRowForRow(row); });
        }

        // See rereadPreflight in the onboard sub-modal — same contract, scoped
        // to this row's correlation id.
        async function rereadRowCheck(correlationId) {
            if (rowSettled || correlationId !== rowCorrelationId) return null;
            const row = await readRunOutput(correlationId);
            if (rowSettled || correlationId !== rowCorrelationId) return null;
            if (isTerminalRunOutput(row)) settleRowCheck(function() { renderRowForRow(row); });
            return row;
        }

        function onRowVisibility() {
            if (typeof document === 'undefined') return;
            if (document.visibilityState === 'hidden') return;
            rereadRowCheck(rowCorrelationId);
        }

        // Re-reads only — never a re-dispatch, for the same reason the onboard
        // sub-modal's retry doesn't.
        async function retryRowRead(correlationId) {
            const row = await readRunOutput(correlationId);
            if (isTerminalRunOutput(row)) {
                renderRowForRow(row);
                return;
            }
            renderRowError(preflightGiveUpReason(row), function() {
                retryRowRead(correlationId);
            });
        }

        async function onRowGiveUp(correlationId) {
            const row = await rereadRowCheck(correlationId);
            if (rowSettled || correlationId !== rowCorrelationId) return;
            settleRowCheck(function() {
                renderRowError(preflightGiveUpReason(row), function() {
                    retryRowRead(correlationId);
                });
            });
        }

        async function startRowCheck() {
            if (checkIcon.disabled || rowCheckInFlight) return;
            // A re-run replaces the prior verdict on this row outright, and is
            // what the line for a refresh that can't be followed asked for.
            clearVerdict();
            const run = onboardRuns.get(normalizeOnboardRepo(target.repo));
            if (run && run.state === 'untracked') {
                forgetOnboardRun(target.repo);
                renderRunStatus();
            }
            setRowChecking(true);
            const correlationId = mintEntryId();
            rowCorrelationId = correlationId;
            rowSettled = false;
            // Subscribe BEFORE dispatching so the Worker's insert of the
            // `running` row can't land before we're listening.
            rowChannel = subscribeRunOutputs(correlationId, onRowCheckRow);
            if (rowChannel) rowCheckChannels.add(rowChannel);
            bindRowVisibility();
            // The registry serializes the shape and purpose the repo was
            // onboarded with — pass them rather than 'auto'/'personal' so the
            // expected file set matches that onboarding and a detection step is
            // skipped. Purpose matters most: an assignment repo expects five
            // more scaffold files, so a defaulted purpose undercounts drift by
            // exactly those and reports clean when it isn't. Rows predating the
            // `purpose` column fall back to 'personal' as before.
            const res = await preflightRepo(
                target.repo,
                target.shape || 'auto',
                target.purpose || 'personal',
                correlationId);
            if (correlationId !== rowCorrelationId) return;
            if (!res || res.ok === false) {
                settleRowCheck(function() {
                    renderRowError((res && res.reason) || 'Check failed');
                });
                return;
            }
            // The dispatch resolved, so the row exists. Bound the wait, then
            // read once directly in case the run already settled.
            rowTimer = setTimeout(function() { onRowGiveUp(correlationId); }, PREFLIGHT_GIVE_UP_MS);
            rowCheckWatchTeardowns.add(disposeRowWatch);
            await rereadRowCheck(correlationId);
        }
        checkIcon.addEventListener('click', startRowCheck);
        rowHandles.set(target.id, { reflectRun: reflectRun, startCheck: startRowCheck });

        const editIcon = document.createElement('button');
        editIcon.type = 'button';
        editIcon.className = 'injectTargetIconBtn';
        editIcon.setAttribute('aria-label', 'Edit target ' + target.nickname);
        editIcon.title = 'Edit';
        editIcon.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5l2 2-7 7-2.5.5.5-2.5 7-7z"/></svg>';
        editIcon.addEventListener('click', function() {
            showInjectTargetSubModal({
                target: target,
                onSaved: refreshTargets,
            });
        });

        const trashIcon = document.createElement('button');
        trashIcon.type = 'button';
        trashIcon.className = 'injectTargetIconBtn injectTargetIconBtn--danger';
        trashIcon.setAttribute('aria-label', 'Delete target ' + target.nickname);
        trashIcon.title = 'Delete';
        trashIcon.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 4 13 4"/><path d="M5 4v-1a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1"/><path d="M4.5 4l.7 9a1 1 0 0 0 1 .9h3.6a1 1 0 0 0 1-.9l.7-9"/></svg>';
        trashIcon.addEventListener('click', function() {
            const offboard = buildOffboardChoice(target);
            showConfirmModal({
                message: 'Delete target `' + target.nickname + '`? Projects routing to it will become unrouted.',
                confirmLabel: 'Delete',
                body: offboard.node,
                onConfirm: async function() {
                    // Dispatch first, delete second: a failed offboard
                    // leaves the target in place, so nothing has changed
                    // yet and the user can retry from the same row.
                    const choice = offboard.read();
                    if (choice.offboard) {
                        const o = await offboardRepo(target.repo, choice.purge, choice.force);
                        if (!o.ok) {
                            showInjectToast(o.reason || 'Offboard failed', 'error');
                            return;
                        }
                    }
                    const r = await deleteInjectTarget(target.id);
                    if (!r.ok) {
                        showInjectToast(r.reason || 'Delete failed', 'error');
                        return;
                    }
                    // The DB-side FK is ON DELETE SET NULL, but the client
                    // cache still holds the now-orphan target_id on every
                    // project that pointed here — clear them locally so
                    // the routing dropdowns flip to "None" without
                    // waiting for the next page reload, and refresh the
                    // inject buttons so any "Ready" rows demote to
                    // "Set inject target".
                    // Pass fromSync so the local cache update doesn't
                    // also fire a redundant per-project Supabase update —
                    // the FK ON DELETE SET NULL has already nulled the
                    // target_id on the server side.
                    forgetOnboardRun(target.repo);
                    listLogic.clearProjectTargetId(target.id, { fromSync: true });
                    showInjectToast(choice.offboard ? 'Target deleted · offboard dispatched' : 'Target deleted');
                    refreshTargets();
                    renderProjectRouting();
                    refreshAllInjectButtons();
                },
            });
        });

        const unattended = unattendedTags.mountRow(target);

        row.appendChild(toggle);
        row.appendChild(info);
        row.appendChild(unattended.line);
        row.appendChild(checkIcon);
        row.appendChild(editIcon);
        row.appendChild(trashIcon);
        row.appendChild(unattended.note);
        row.appendChild(runStatus);
        row.appendChild(verdictHost);
        return row;
    }

    async function refreshTargets() {
        await loadInjectTargets();
        renderTargets();
        renderProjectRouting();
    }

    // Expose this panel's refresh to the module-level onboard completion poll
    // while the modal is mounted; cleared in close() so a late poll tick after
    // the panel closes only updates module state, never a stale DOM.
    onboardRefreshHook = refreshTargets;
    onboardRunHook = reflectOnboardRun;

    // ── Project routing section ──
    // One row per project the user owns; each row shows the project name
    // and a target dropdown ("None" + every defined target by nickname).
    // Dropdown change autosaves to Supabase via listLogic.setProjectTargetId
    // and shows a brief inline "Saved" confirmation. When no targets exist,
    // the section collapses to a one-line empty state directing the user
    // to define a target first.
    const routingSection = document.createElement('div');
    routingSection.id = 'injectProjectRoutingSection';
    routingSection.className = 'injectSettingsSection';

    const routingHeader = document.createElement('div');
    routingHeader.className = 'injectSettingsSectionHeader';
    const routingTitle = document.createElement('div');
    routingTitle.id = 'injectProjectRoutingTitle';
    routingTitle.className = 'injectSettingsSectionTitle';
    routingTitle.textContent = 'Project routing';
    routingHeader.appendChild(routingTitle);

    const routingBody = document.createElement('div');
    routingBody.id = 'injectProjectRoutingBody';
    routingBody.className = 'injectSettingsSectionBody';

    routingSection.appendChild(routingHeader);
    routingSection.appendChild(routingBody);

    function renderProjectRouting() {
        routingBody.innerHTML = '';
        if (!targetsKnown) return;
        if (cachedTargets.length === 0) {
            const empty = document.createElement('div');
            empty.id = 'injectProjectRoutingEmpty';
            empty.className = 'injectProjectRoutingEmpty';
            empty.textContent = 'Define a target first to enable project routing';
            routingBody.appendChild(empty);
            return;
        }
        const projectNames = listLogic.listProjectsArray();
        if (!projectNames || projectNames.length === 0) {
            const empty = document.createElement('div');
            empty.id = 'injectProjectRoutingEmpty';
            empty.className = 'injectProjectRoutingEmpty';
            empty.textContent = 'No projects yet — add one in the sidebar to route it';
            routingBody.appendChild(empty);
            return;
        }
        const table = document.createElement('div');
        table.id = 'injectProjectRoutingTable';
        table.className = 'injectProjectRoutingTable';
        projectNames.forEach(function(name) {
            table.appendChild(renderRoutingRow(name));
        });
        routingBody.appendChild(table);
    }

    function renderRoutingRow(projectName) {
        const row = document.createElement('div');
        row.className = 'injectProjectRoutingRow';
        row.dataset.projectName = projectName;

        const nameCell = document.createElement('div');
        nameCell.className = 'injectProjectRoutingName';
        nameCell.textContent = projectName;
        nameCell.title = projectName;

        const select = document.createElement('select');
        select.className = 'injectProjectRoutingSelect';
        select.setAttribute('aria-label', 'Inject target for project ' + projectName);

        const noneOpt = document.createElement('option');
        noneOpt.value = '';
        noneOpt.textContent = 'None';
        select.appendChild(noneOpt);
        cachedTargets.forEach(function(t) {
            const opt = document.createElement('option');
            opt.value = t.id;
            opt.textContent = t.nickname;
            select.appendChild(opt);
        });
        const current = listLogic.getProjectTargetId(projectName) || '';
        select.value = current;

        const savedNote = document.createElement('span');
        savedNote.className = 'injectProjectRoutingSaved';
        savedNote.setAttribute('aria-live', 'polite');
        savedNote.textContent = '';

        let savedTimer = null;
        select.addEventListener('change', function() {
            const newId = select.value || null;
            listLogic.setProjectTargetId(projectName, newId);
            // Inline "Saved" confirmation per the autosave UX — fades after
            // 1.5s so a fast operator routing several projects doesn't see
            // an accumulating wall of confirmations.
            savedNote.textContent = 'Saved';
            savedNote.classList.add('is-visible');
            if (savedTimer) clearTimeout(savedTimer);
            savedTimer = setTimeout(function() {
                savedNote.classList.remove('is-visible');
                savedNote.textContent = '';
            }, 1500);
            refreshAllInjectButtons();
            // Let the sidebar project-row thunderbolt indicators re-evaluate
            // their per-project target so a freshly routed (or unrouted)
            // project gains/loses its bolt without a reload.
            notifyInjectTargetsChanged();
        });

        row.appendChild(nameCell);
        row.appendChild(select);
        row.appendChild(savedNote);
        return row;
    }

    // The three stacked sections can exceed viewport height on phones —
    // wrap them in a scroll container so the modal caps at max-height and
    // the body scrolls instead of clipping the bottom rows.
    const scrollBody = document.createElement('div');
    scrollBody.id = 'injectSettingsScroll';
    scrollBody.appendChild(connSection);
    scrollBody.appendChild(targetsSection);
    scrollBody.appendChild(routingSection);

    dialog.appendChild(header);
    dialog.appendChild(scrollBody);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    renderStatus();
    setConnectionCollapsed(shouldAutoCollapse());
    renderTargets();
    renderProjectRouting();
    refreshTargets();

    if (openOpts.focusSection === 'projectRouting') {
        // Defer so the section is laid out before scrolling. The modal
        // body is the scroll container — scrollIntoView on the section
        // heading lands the user on the table row they came to edit.
        setTimeout(function() {
            try { routingTitle.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
            catch (e) { /* defensive */ }
        }, 0);
    }

    const previouslyFocused = document.activeElement;
    let closed = false;

    function close() {
        if (closed) return;
        closed = true;
        onboardRefreshHook = null;
        onboardRunHook = null;
        unattendedTags.close();
        disposeAllRowCheckChannels();
        document.removeEventListener('keydown', onKeydown, true);
        document.removeEventListener('injectTargetsReadChanged', onTargetsReadChanged);
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
        if (previouslyFocused &&
            typeof previouslyFocused.focus === 'function' &&
            document.contains(previouslyFocused)) {
            try { previouslyFocused.focus(); } catch (e) { /* defensive */ }
        }
    }

    function onKeydown(event) {
        // A confirm opened from this modal listens on the same node, and this
        // handler was registered first — leave the key to it so Escape closes
        // only the confirm.
        if (document.getElementById('confirmModalBackdrop')) return;
        if (event.key === 'Escape') {
            event.stopPropagation();
            close();
        }
    }

    closeX.addEventListener('click', close);
    backdrop.addEventListener('click', function(event) {
        if (event.target === backdrop) close();
    });
    document.addEventListener('keydown', onKeydown, true);

    saveBtn.addEventListener('click', function() {
        saveConnection(urlInput.value.trim(), secretInput.value);
        renderStatus();
        refreshAllInjectButtons();
        showInjectToast('Inject settings saved');
    });

    testBtn.addEventListener('click', async function() {
        // Test what's currently in the form, not necessarily what's saved —
        // intuitive for a user editing and verifying in one pass. Persists
        // the form values so the test result reflects the same config the
        // user will keep when they close the modal.
        const formUrl    = urlInput.value.trim();
        const formSecret = secretInput.value;
        if (!formUrl || !formSecret) {
            showInjectToast('Enter URL and secret first', 'error');
            return;
        }
        saveConnection(formUrl, formSecret);
        testBtn.disabled = true;
        const orig = testBtn.textContent;
        testBtn.textContent = 'Testing…';
        const r = await testConnection();
        testBtn.disabled = false;
        testBtn.textContent = orig;
        renderStatus();
        if (r.ok) {
            showInjectToast('Connection ok');
            setConnectionCollapsed(true);
        } else {
            showInjectToast('Test failed — ' + r.label, 'error');
        }
    });

    clearBtn.addEventListener('click', function() {
        if (!isInjectConfigured() && !urlInput.value && !secretInput.value) {
            showInjectToast('Nothing to clear');
            return;
        }
        showConfirmModal({
            message: 'Clear inject config? Both URL and shared secret will be erased from this device.',
            confirmLabel: 'Clear',
            onConfirm: function() {
                saveConnection('', '');
                try {
                    localStorage.removeItem(LAST_TESTED_KEY);
                    localStorage.removeItem(LAST_RESULT_KEY);
                    localStorage.removeItem(LAST_TESTED_NICK_KEY);
                } catch (e) { /* private mode */ }
                urlInput.value = '';
                secretInput.value = '';
                renderStatus();
                setConnectionCollapsed(false);
                refreshAllInjectButtons();
                showInjectToast('Inject config cleared');
            }
        });
    });

    setTimeout(function() {
        try { urlInput.focus(); } catch (e) { /* defensive */ }
    }, 0);
}


function relativeTime(ts) {
    const diff = Date.now() - ts;
    if (diff < 0) return 'just now';
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return sec + 's ago';
    const min = Math.floor(sec / 60);
    if (min < 60) return min + 'm ago';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + 'h ago';
    const d = Math.floor(hr / 24);
    return d + 'd ago';
}
