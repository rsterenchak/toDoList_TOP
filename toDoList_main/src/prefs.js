// Centralised localStorage accessors for user preferences.
//
// All keys live behind the `todoapp_` prefix (see CLAUDE.md "Persistence")
// and every getter/setter wraps the raw localStorage call in try/catch so
// private-browsing or quota-exceeded states don't take down the rest of the
// app — failures degrade silently to the documented default.
//
// Theme persistence stays alongside the theme module; everything else
// (completed section, queue width, changelog last-seen) is consolidated
// here so the persisted surface is auditable in one place.

import { safeSetItem, capBookNotesStore, CACHE_BYTE_BUDGET } from './storage.js';
import { hasAccount } from './accessMode.js';

export const COMPLETED_SECTION_KEY = 'todoapp_completedSectionOpen';
export const QUEUE_WIDTH_KEY = 'todoapp_queueWidth';
export const CHANGELOG_LAST_SEEN_KEY = 'todoapp_changelogLastSeen';
export const ACTIVE_VIEW_KEY = 'todoapp_active_view';
export const ONBOARDING_COMPLETE_KEY = 'todoapp_onboardingComplete';
export const SAMPLE_SEEDED_KEY = 'todoapp_sampleSeeded';
export const MUSIC_VISUALIZER_ENABLED_KEY = 'todoapp_musicVisualizerEnabled';
export const MUSIC_VISUALIZER_STYLE_KEY = 'todoapp_musicVisualizerStyle';
export const PHASE_FILTER_KEY = 'todoapp_phaseFilter';
export const BLOCKED_FILTER_KEY = 'todoapp_blockedFilter';
export const TASK_SORT_KEY = 'todoapp_taskSort';
export const ASSISTANT_PANE_OPEN_KEY = 'todoapp_assistantPaneOpen';
export const ASSISTANT_TAB_KEY = 'todoapp_assistantTab';
export const TODO_MD_SHOW_COMPLETED_KEY = 'todoapp_todoMdShowCompleted';
export const STRUCTURE_LENS_KEY = 'todoapp_structureLens';
export const COLLAPSED_FOLDERS_KEY = 'todoapp_collapsedFolders';
export const CORNER_GUARD_KEY = 'todoapp_cornerGuard';
export const STREAM_MODE_KEY = 'todoapp_streamMode';
export const IDEA_PROJECT_KEY = 'todoapp_ideaProject';

// ── completed section open/closed ──
export function isCompletedSectionOpen() {
    try {
        return localStorage.getItem(COMPLETED_SECTION_KEY) === 'true';
    } catch (e) {
        return false;
    }
}

export function setCompletedSectionOpen(open) {
    try {
        localStorage.setItem(COMPLETED_SECTION_KEY, open ? 'true' : 'false');
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── desktop queue-rail width (Stream view split) ──
// At ≥1024px the STREAM view nests a queue|detail split inside #mainSec. A
// draggable handle between the two lets the user widen the queue rail; the
// chosen width persists here so a resized split is restored on reload.
// readQueueWidthPref returns NaN when nothing is stored or the value can't be
// parsed, and callers fall back to the responsive CSS default in that case.
export function readQueueWidthPref() {
    try {
        return parseInt(localStorage.getItem(QUEUE_WIDTH_KEY), 10);
    } catch (e) {
        return NaN;
    }
}

export function writeQueueWidthPref(width) {
    try {
        localStorage.setItem(QUEUE_WIDTH_KEY, String(width));
    } catch (e) { /* ignore quota/private-mode */ }
}

export function hasQueueWidthPref() {
    try {
        return localStorage.getItem(QUEUE_WIDTH_KEY) !== null;
    } catch (e) {
        return false;
    }
}

// ── active top-level view (pipeline / results / projects / understanding / structure) ──
// The main panel hosts five top-level views: the Pipeline view, the Results view, the project view,
// the Understanding tab and the Structure tab. The pill bar in the footer line and the phone's tab bar switch
// between them, except the project view, Stream: it opens from Menu and the project
// drawer, or has the one tab without an account.
// This pref restores the active view across reloads (a fresh launch picks its
// own, see getStartView). Default is 'projects'
// so first-time users (or anyone whose storage was cleared) land on the
// project list; any stored value other than the known tokens also falls
// back to 'projects' so a stale or hand-edited pref (including a legacy
// 'inbox'/'today' value from the retired Inbox view, a legacy 'calendar'
// value from the retired Calendar view, a legacy 'conceive' value from the
// retired Conceive incubator, or a legacy 'agent' value from the retired
// Agent queue board) can't desync the renderer.
export function getActiveView() {
    // Offline (no-account) mode has only the Stream — a persisted repo or
    // Pipeline view falls back to it.
    if (!hasAccount()) return 'projects';
    try {
        const v = localStorage.getItem(ACTIVE_VIEW_KEY);
        if (v === 'projects') return 'projects';
        if (v === 'structure') return 'structure';
        if (v === 'understanding') return 'understanding';
        if (v === 'pipeline') return 'pipeline';
        if (v === 'results') return 'results';
        return 'projects';
    } catch (e) {
        return 'projects';
    }
}

export function setActiveView(view) {
    try {
        let stored = 'projects';
        if (view === 'structure') stored = 'structure';
        if (view === 'understanding') stored = 'understanding';
        if (view === 'pipeline') stored = 'pipeline';
        if (view === 'results') stored = 'results';
        localStorage.setItem(ACTIVE_VIEW_KEY, stored);
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── stream mode (tasks / ideas) ──
// Which of its two lists Stream shows: the selected project's tasks, or the ideas
// of every project. Anything but 'ideas' reads as 'tasks'.
export function getStreamMode() {
    try {
        return localStorage.getItem(STREAM_MODE_KEY) === 'ideas' ? 'ideas' : 'tasks';
    } catch (e) {
        return 'tasks';
    }
}

export function setStreamMode(mode) {
    try {
        localStorage.setItem(STREAM_MODE_KEY, mode === 'ideas' ? 'ideas' : 'tasks');
    } catch (e) { /* ignore quota/private-mode */ }
}

// The project the last new idea was filed in, '' before the first one.
export function getIdeaProject() {
    try {
        return localStorage.getItem(IDEA_PROJECT_KEY) || '';
    } catch (e) {
        return '';
    }
}

export function setIdeaProject(name) {
    try {
        localStorage.setItem(IDEA_PROJECT_KEY, name);
    } catch (e) { /* ignore quota/private-mode */ }
}

// The view the first render of a launch opens on: Pipeline, where entries are
// run from. The stored view is kept on a reload, before onboarding is complete
// (the tour and the welcome carousel anchor on Stream), with no projects, and
// in offline mode, which has only Stream.
export function getStartView({ navigationType, onboardingComplete, hasProjects }) {
    if (navigationType === 'reload' || !onboardingComplete || !hasProjects || !hasAccount()) {
        return getActiveView();
    }
    return 'pipeline';
}

// ── task filter (ALL / IN PROGRESS / DONE) ──
// The filter bar above the task list filters visible rows by a mix of manual
// status and DERIVED pipeline phase (see phase.js). It is now the SINGLE filter
// vocabulary at BOTH breakpoints — the desktop three-pill control and the mobile
// cycle pill share this one key rather than each owning its own — so crossing the
// breakpoint keeps the same filter active. 'all' shows every uncompleted task,
// 'inprogress' shows in-progress or in-flight work (status `in_progress` or phase
// `draft`/`running`), 'done' shows finished work (phase `done` and not checked
// off). Any stored value other than the three known tokens falls back to 'all' —
// this also MIGRATES the retired 'active'/'running'/'ideas' tokens (from the old
// desktop four-pill set AND the old mobile ALL/Active/Ideas status filter) to
// 'all' so a reload after deploy lands on a populated list rather than an empty
// filtered view.
export function getPhaseFilter() {
    try {
        const v = localStorage.getItem(PHASE_FILTER_KEY);
        if (v === 'inprogress' || v === 'done') return v;
        return 'all';
    } catch (e) {
        return 'all';
    }
}

export function setPhaseFilter(filter) {
    try {
        const stored = (filter === 'inprogress' || filter === 'done') ? filter : 'all';
        localStorage.setItem(PHASE_FILTER_KEY, stored);
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── blocked-on-you filter (on / off) ──
// A separate amber toggle beside the status filter that, when active, shows only
// tasks whose derived phase is blocked on the user (REVIEW / ASKING / DRAFTED).
// It shares the filter bar with the status pill but keys off a derived state, so
// it persists under its own key rather than joining the manual-status token set.
// Only the string 'true' reads as active; anything else (including a stale value)
// reads as off, and a stored-active preference whose blocked count is zero on
// boot auto-releases so a reload can never land in an empty filtered view.
export function getBlockedFilter() {
    try {
        return localStorage.getItem(BLOCKED_FILTER_KEY) === 'true';
    } catch (e) {
        return false;
    }
}

export function setBlockedFilter(active) {
    try {
        localStorage.setItem(BLOCKED_FILTER_KEY, active ? 'true' : 'false');
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── task sort order (None / Due date / Status) ──
// The Sort dropdown above the task list reorders visible rows for render only;
// the underlying manual `pos` order is never touched, so selecting 'none'
// restores the user's hand-arranged order intact. The choice is GLOBAL across
// projects (mirroring getPhaseFilter/setPhaseFilter) and persists so a sorted
// session is restored on reload. 'due' sorts ascending by due date; 'status'
// groups in_progress → active → idea. Any stored value other than the three
// known tokens falls back to 'none' so a stale or hand-edited pref can't
// desync the list.
export function getTaskSort() {
    try {
        const v = localStorage.getItem(TASK_SORT_KEY);
        if (v === 'due' || v === 'status') return v;
        return 'none';
    } catch (e) {
        return 'none';
    }
}

export function setTaskSort(sort) {
    try {
        const stored = (sort === 'due' || sort === 'status') ? sort : 'none';
        localStorage.setItem(TASK_SORT_KEY, stored);
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── corner guard (auto / on / off) ──
// Whether the full-height layers keep the window's top right corner clear for
// the status items a foldable iPhone draws there. 'auto' leaves the decision to
// cornerGuard.js; any stored value other than the known tokens reads as 'auto'.
export function getCornerGuardPref() {
    try {
        const v = localStorage.getItem(CORNER_GUARD_KEY);
        if (v === 'on' || v === 'off') return v;
        return 'auto';
    } catch (e) {
        return 'auto';
    }
}

export function setCornerGuardPref(pref) {
    try {
        const stored = (pref === 'on' || pref === 'off') ? pref : 'auto';
        localStorage.setItem(CORNER_GUARD_KEY, stored);
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── changelog last-seen marker ──
export function readChangelogLastSeen() {
    try {
        return localStorage.getItem(CHANGELOG_LAST_SEEN_KEY);
    } catch (e) {
        return null;
    }
}

export function writeChangelogLastSeen(dateStr) {
    try {
        localStorage.setItem(CHANGELOG_LAST_SEEN_KEY, dateStr);
    } catch (e) {
        // localStorage can throw in private-browsing or quota-exceeded states;
        // the dot re-appears next load, which is acceptable.
    }
}

// ── first-run coachmark tour flag ──
// The spotlight tour runs once on the first load when no projects exist.
// Setting this flag prevents it from auto-running again; the settings menu
// exposes a "Replay welcome tour" entry that clears the flag and restarts
// the tour on demand.
export function isOnboardingComplete() {
    try {
        return localStorage.getItem(ONBOARDING_COMPLETE_KEY) === 'true';
    } catch (e) {
        return false;
    }
}

export function setOnboardingComplete(complete) {
    try {
        if (complete) {
            localStorage.setItem(ONBOARDING_COMPLETE_KEY, 'true');
        } else {
            localStorage.removeItem(ONBOARDING_COMPLETE_KEY);
        }
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── sample-project seeded flag ──
// Tracks whether the first-run "Getting started" sample project has been
// seeded for this install. Gates the seeding side of the welcome flow so a
// user who deletes the sample project doesn't get it back on the next load;
// the tour's replay path also reads this so a manual replay can't re-seed.
export function isSampleSeeded() {
    try {
        return localStorage.getItem(SAMPLE_SEEDED_KEY) === 'true';
    } catch (e) {
        return false;
    }
}

export function setSampleSeeded(seeded) {
    try {
        if (seeded) {
            localStorage.setItem(SAMPLE_SEEDED_KEY, 'true');
        } else {
            localStorage.removeItem(SAMPLE_SEEDED_KEY);
        }
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── desktop assistant pane open/closed ──
// At desktop widths (≥1024px) the assistant pane sits beside the task pane, and
// it rests closed: only a stored 'true' opens it, so a fresh install and any
// stale or hand-edited value start with the task pane at full width. The mobile
// slide-up sheet ignores this preference.
export function isChatPaneCollapsed() {
    try {
        return localStorage.getItem(ASSISTANT_PANE_OPEN_KEY) !== 'true';
    } catch (e) {
        return true;
    }
}

export function setChatPaneCollapsed(collapsed) {
    try {
        localStorage.setItem(ASSISTANT_PANE_OPEN_KEY, collapsed ? 'false' : 'true');
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── assistant tab (Runs vs. Chat) ──
// The assistant surface reopens on the tab the user last picked. Default is
// 'runs'; a missing or unknown value reads as 'runs' too. COVERAGE is never
// stored, because that tab only exists on some projects.
export function getAssistantTab() {
    try {
        return localStorage.getItem(ASSISTANT_TAB_KEY) === 'chat' ? 'chat' : 'runs';
    } catch (e) {
        return 'runs';
    }
}

export function setAssistantTab(tab) {
    try {
        localStorage.setItem(ASSISTANT_TAB_KEY, tab === 'chat' ? 'chat' : 'runs');
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── TODO.md viewer: show completed entries ──
// The read-only TODO.md viewer card hides completed (`- [x]`) entries by
// default so the active backlog isn't buried under shipped work; a header
// toggle reveals them. Default is OFF (completed hidden) on first load and
// after a localStorage clear, so only `true` reads as "show completed". This
// is a render-side control only — the file on disk and the pipeline's
// server-side read of it are untouched.
export function isTodoMdShowCompleted() {
    try {
        return localStorage.getItem(TODO_MD_SHOW_COMPLETED_KEY) === 'true';
    } catch (e) {
        return false;
    }
}

export function setTodoMdShowCompleted(show) {
    try {
        localStorage.setItem(TODO_MD_SHOW_COMPLETED_KEY, show ? 'true' : 'false');
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Structure tab lens (Code vs. UI vs. Map) ──
// The Structure tab swaps between renderings of a repo: the Code lens (its
// published source map), the UI lens (a live map of the running app's
// on-screen regions) and the Map lens (its code-map areas, when the manifest
// carries them). The choice persists so the tab reopens on the lens you
// last used. Default is 'ui' — reference-in-chat is the reason to open the tab,
// so the UI lens leads. Any stored value other than the known tokens falls
// back to 'ui' so a stale or hand-edited pref can't desync the view.
export function getStructureLens() {
    try {
        const v = localStorage.getItem(STRUCTURE_LENS_KEY);
        if (v === 'code' || v === 'map') return v;
        return 'ui';
    } catch (e) {
        return 'ui';
    }
}

export function setStructureLens(lens) {
    try {
        const stored = lens === 'code' || lens === 'map' ? lens : 'ui';
        localStorage.setItem(STRUCTURE_LENS_KEY, stored);
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Project-picker collapsed folders ──
// The desktop project dropdown groups projects under folder headers that can
// be collapsed. Collapse state is per device (never synced), stored as a JSON
// array of folder names. Folders default to expanded, so a missing, unparsable
// or non-array value reads as "nothing collapsed".
export function getCollapsedFolders() {
    try {
        const parsed = JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS_KEY) || '[]');
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(function(n) { return typeof n === 'string' && n.length > 0; });
    } catch (e) {
        return [];
    }
}

export function setFolderCollapsed(name, collapsed) {
    if (typeof name !== 'string' || name.length === 0) return;
    const current = getCollapsedFolders().filter(function(n) { return n !== name; });
    if (collapsed) current.push(name);
    try {
        localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify(current));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Focus mode scene theme (stars / matrix / rainforest / aurora) ──
// Focus mode's ambient scene comes in three variants picked from its corner
// cluster. The choice persists so focus mode reopens on the scene you last
// used; it is read once when the overlay is built. Default is 'stars' — any
// stored value other than the known tokens falls back to it.
export const FOCUS_THEME_KEY = 'todoapp_focusTheme';
export const FOCUS_THEMES = ['stars', 'matrix', 'rainforest', 'aurora'];

export function getFocusTheme() {
    try {
        const v = localStorage.getItem(FOCUS_THEME_KEY);
        return FOCUS_THEMES.indexOf(v) !== -1 ? v : 'stars';
    } catch (e) {
        return 'stars';
    }
}

export function setFocusTheme(theme) {
    try {
        const stored = FOCUS_THEMES.indexOf(theme) !== -1 ? theme : 'stars';
        localStorage.setItem(FOCUS_THEME_KEY, stored);
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Structure tab open/closed tree state (per repo + lens) ──
// The Structure tab's tree (Code-lens folders, published-map file groups, live-
// map regions) otherwise resets to its default expansion on every reload. We
// remember the set of "exception" node keys per repo + lens so the tree comes
// back the way it was left: open folder paths (Code lens), open region selectors
// (live UI map), or collapsed file names (published UI map — which defaults every
// header to expanded, so the exceptions it records are the collapsed ones). The
// whole thing is one object keyed by `<repo>:<lens>`, LRU-ordered (freshest entry
// last) and capped so it can't grow unbounded as repos and lenses accumulate.
export const STRUCTURE_TREE_KEY = 'todoapp_structureTree';
const STRUCTURE_TREE_MAX_ENTRIES = 24;

function readStructureTreeStore() {
    try {
        const raw = localStorage.getItem(STRUCTURE_TREE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
        return {};
    }
}

// The stored array of node keys for repo + lens, or null when none is stored
// (the caller then falls back to that lens's default expansion on first open).
export function getStructureTreeState(repo, lens) {
    if (!repo || !lens) return null;
    const store = readStructureTreeStore();
    const val = store[repo + ':' + lens];
    return Array.isArray(val) ? val.slice() : null;
}

// Persist the array of node keys for repo + lens, re-inserting the entry at the
// tail (most-recently-used) and pruning the oldest entries past the cap.
export function setStructureTreeState(repo, lens, keys) {
    if (!repo || !lens) return;
    try {
        const store = readStructureTreeStore();
        const k = repo + ':' + lens;
        // Delete-then-reassign moves the key to the tail of iteration order, so
        // the freshest entry is last and the oldest sit at the front for pruning.
        delete store[k];
        store[k] = Array.isArray(keys) ? keys.slice() : [];
        const allKeys = Object.keys(store);
        if (allKeys.length > STRUCTURE_TREE_MAX_ENTRIES) {
            allKeys.slice(0, allKeys.length - STRUCTURE_TREE_MAX_ENTRIES)
                .forEach(function (old) { delete store[old]; });
        }
        localStorage.setItem(STRUCTURE_TREE_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Structure tab code tours (progress + START HERE card) ──
// Per-repo tour progress, `{ [tourId]: { step, done } }`, kept in one object
// keyed by repo so every tour surface (the START HERE card, the area rows, the
// All tours sheet and the player) reads the same record. `step` is the index the
// player last showed (the recap is `steps.length`), so Continue resumes there.
export const TOUR_PROGRESS_KEY = 'todoapp_tourProgress';
// Repos whose START HERE card the user dismissed with its ×.
export const TOUR_CARD_HIDDEN_KEY = 'todoapp_tourCardHidden';

function readJsonObject(key) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
        return {};
    }
}

// The repo's progress map, or {} when nothing is stored. Entries that aren't
// `{ step, done }` shaped are dropped so a hand-edited value can't break a card.
export function getTourProgress(repo) {
    if (!repo) return {};
    const val = readJsonObject(TOUR_PROGRESS_KEY)[repo];
    if (!val || typeof val !== 'object') return {};
    const out = {};
    Object.keys(val).forEach(function (id) {
        const p = val[id];
        if (!p || typeof p !== 'object') return;
        const step = Number(p.step);
        out[id] = { step: Number.isFinite(step) && step > 0 ? Math.floor(step) : 0, done: p.done === true };
    });
    return out;
}

export function setTourProgress(repo, map) {
    if (!repo) return;
    try {
        const store = readJsonObject(TOUR_PROGRESS_KEY);
        store[repo] = (map && typeof map === 'object') ? map : {};
        localStorage.setItem(TOUR_PROGRESS_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

export function isTourCardHidden(repo) {
    if (!repo) return false;
    return readJsonObject(TOUR_CARD_HIDDEN_KEY)[repo] === true;
}

export function setTourCardHidden(repo, hidden) {
    if (!repo) return;
    try {
        const store = readJsonObject(TOUR_CARD_HIDDEN_KEY);
        if (hidden) store[repo] = true;
        else delete store[repo];
        localStorage.setItem(TOUR_CARD_HIDDEN_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Understanding tab reading position ──
// Per-repo `{ chapterId, paraIndex, pct, updatedAt }`, kept in one object keyed
// by repo like TOUR_PROGRESS_KEY. bookProgress.js owns the record and mirrors it
// to Supabase; this is only the local copy.
export const BOOK_PROGRESS_KEY = 'todoapp_bookProgress';

// The repo's reading record, or null when none is stored or it is malformed.
export function getBookProgress(repo) {
    if (!repo) return null;
    const val = readJsonObject(BOOK_PROGRESS_KEY)[repo];
    if (!val || typeof val !== 'object' || typeof val.chapterId !== 'string' || !val.chapterId) return null;
    const para = Number(val.paraIndex);
    const pct = Number(val.pct);
    return {
        chapterId: val.chapterId,
        paraIndex: Number.isFinite(para) && para > 0 ? Math.floor(para) : 0,
        pct: Number.isFinite(pct) ? Math.min(1, Math.max(0, pct)) : 0,
        updatedAt: typeof val.updatedAt === 'string' ? val.updatedAt : '',
    };
}

export function setBookProgress(repo, record) {
    if (!repo) return;
    try {
        const store = readJsonObject(BOOK_PROGRESS_KEY);
        if (record && typeof record === 'object') store[repo] = record;
        else delete store[repo];
        localStorage.setItem(BOOK_PROGRESS_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Understanding tab bookmarks ──
// Per-repo arrays of `{ repo, chapterId, paraIndex, label, createdAt, synced?,
// deleted? }`, kept in one object keyed by repo. bookBookmarks.js owns the
// records and mirrors them to Supabase; this is only the local copy.
export const BOOK_BOOKMARKS_KEY = 'todoapp_bookBookmarks';

// The repo's stored bookmark records (malformed ones dropped), or [].
export function getBookBookmarks(repo) {
    if (!repo) return [];
    const val = readJsonObject(BOOK_BOOKMARKS_KEY)[repo];
    if (!Array.isArray(val)) return [];
    return val.filter(function (b) {
        return b && typeof b === 'object' && typeof b.chapterId === 'string' && b.chapterId &&
            Number.isFinite(Number(b.paraIndex));
    }).map(function (b) {
        const rec = {
            repo: repo,
            chapterId: b.chapterId,
            paraIndex: Math.max(0, Math.floor(Number(b.paraIndex))),
            label: typeof b.label === 'string' ? b.label : '',
            createdAt: typeof b.createdAt === 'string' ? b.createdAt : '',
        };
        if (b.synced === true) rec.synced = true;
        if (b.deleted === true) rec.deleted = true;
        return rec;
    });
}

export function setBookBookmarks(repo, list) {
    if (!repo) return;
    try {
        const store = readJsonObject(BOOK_BOOKMARKS_KEY);
        if (Array.isArray(list) && list.length) store[repo] = list;
        else delete store[repo];
        localStorage.setItem(BOOK_BOOKMARKS_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Understanding tab reader flags ──
// Per-repo arrays of `{ repo, chapterId, paraIndex, excerpt, refs, kind, note,
// bookSha, createdAt, resolvedAt, synced?, dirty?, deleted? }`, kept in one
// object keyed by repo. bookFlags.js owns the records and mirrors them to
// Supabase; this is only the local copy.
export const BOOK_FLAGS_KEY = 'todoapp_bookFlags';

// The repo's stored flag records (malformed ones dropped), or [].
export function getBookFlags(repo) {
    if (!repo) return [];
    const val = readJsonObject(BOOK_FLAGS_KEY)[repo];
    if (!Array.isArray(val)) return [];
    return val.filter(function (f) {
        return f && typeof f === 'object' && typeof f.chapterId === 'string' && f.chapterId &&
            Number.isFinite(Number(f.paraIndex));
    }).map(function (f) {
        const rec = {
            repo: repo,
            chapterId: f.chapterId,
            paraIndex: Math.max(0, Math.floor(Number(f.paraIndex))),
            excerpt: typeof f.excerpt === 'string' ? f.excerpt : '',
            refs: Array.isArray(f.refs) ? f.refs.filter(function (r) { return r && typeof r === 'object'; }) : [],
            kind: typeof f.kind === 'string' ? f.kind : '',
            note: typeof f.note === 'string' ? f.note : '',
            bookSha: typeof f.bookSha === 'string' ? f.bookSha : '',
            createdAt: typeof f.createdAt === 'string' ? f.createdAt : '',
            resolvedAt: typeof f.resolvedAt === 'string' && f.resolvedAt ? f.resolvedAt : null,
        };
        if (f.synced === true) rec.synced = true;
        if (f.dirty === true) rec.dirty = true;
        if (f.deleted === true) rec.deleted = true;
        return rec;
    });
}

export function setBookFlags(repo, list) {
    if (!repo) return;
    try {
        const store = readJsonObject(BOOK_FLAGS_KEY);
        if (Array.isArray(list) && list.length) store[repo] = list;
        else delete store[repo];
        localStorage.setItem(BOOK_FLAGS_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── Understanding tab reader notes ──
// Per-repo arrays of `{ repo, chapterId, paraIndex, filePath, lineStart, lineEnd,
// body, source, excerpt, refs, bookSha, createdAt, updatedAt, synced?, dirty?,
// deleted? }` — a note anchored to a chapter paragraph (`chapterId`/`paraIndex`)
// or to a line range of a file (`filePath`/`lineStart`/`lineEnd`), the other
// pair null. bookNotes.js owns the records and mirrors them to Supabase; this
// is only the local copy.
export const BOOK_NOTES_KEY = 'todoapp_bookNotes';

function noteInt(v) {
    const n = Number(v);
    return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? Math.floor(n) : null;
}

// The repo's stored note records (malformed ones dropped), or [].
export function getBookNotes(repo) {
    if (!repo) return [];
    const val = readJsonObject(BOOK_NOTES_KEY)[repo];
    if (!Array.isArray(val)) return [];
    const out = [];
    val.forEach(function (n) {
        if (!n || typeof n !== 'object' || typeof n.createdAt !== 'string' || !n.createdAt) return;
        const para = typeof n.chapterId === 'string' && n.chapterId && noteInt(n.paraIndex) !== null;
        const start = noteInt(n.lineStart);
        const end = noteInt(n.lineEnd);
        const code = typeof n.filePath === 'string' && n.filePath && start !== null && start >= 1 && end !== null && end >= start;
        if (!para && !code) return;
        const rec = {
            repo: repo,
            chapterId: para ? n.chapterId : null,
            paraIndex: para ? Math.max(0, noteInt(n.paraIndex)) : null,
            filePath: para ? null : n.filePath,
            lineStart: para ? null : start,
            lineEnd: para ? null : end,
            body: typeof n.body === 'string' ? n.body : '',
            source: n.source === 'answer' ? 'answer' : 'user',
            excerpt: typeof n.excerpt === 'string' ? n.excerpt : '',
            refs: Array.isArray(n.refs) ? n.refs.filter(function (r) { return r && typeof r === 'object'; }) : [],
            bookSha: typeof n.bookSha === 'string' ? n.bookSha : '',
            createdAt: n.createdAt,
            updatedAt: typeof n.updatedAt === 'string' && n.updatedAt ? n.updatedAt : n.createdAt,
        };
        if (n.synced === true) rec.synced = true;
        if (n.dirty === true) rec.dirty = true;
        if (n.deleted === true) rec.deleted = true;
        out.push(rec);
    });
    return out;
}

export function setBookNotes(repo, list) {
    if (!repo) return;
    try {
        const store = readJsonObject(BOOK_NOTES_KEY);
        if (Array.isArray(list) && list.length) store[repo] = list;
        else delete store[repo];
        // Capped on write: past the byte budget the least recently updated
        // synced notes go first (they re-merge from Supabase); unsynced ones
        // are never evicted.
        safeSetItem(BOOK_NOTES_KEY, JSON.stringify(capBookNotesStore(store, CACHE_BYTE_BUDGET)));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── checks to try by hand ──
// The rows last read, and by check key the marks not sent yet. testChecks.js owns them.
export const TEST_CHECKS_KEY = 'todoapp_testChecks';

export function getTestChecks() {
    const { rows, builds, waiting } = readJsonObject(TEST_CHECKS_KEY);
    return { rows: rows || [], builds: builds || [], waiting: waiting || {} };
}

export function setTestChecks(store) {
    safeSetItem(TEST_CHECKS_KEY, JSON.stringify(store));
}

// ── Understanding tab abandoned chapters ──
// Per-repo `{ [chapterId]: { chapter_id, para_index, pct } }` — the chapters the
// reader left part-read and didn't come back to in that session. bookProgress.js
// owns the rule; local only, never synced.
export const BOOK_ABANDON_KEY = 'todoapp_bookAbandon';

// The repo's abandoned chapters by id (malformed entries dropped), or {}.
export function getBookAbandon(repo) {
    if (!repo) return {};
    const val = readJsonObject(BOOK_ABANDON_KEY)[repo];
    if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
    const out = {};
    Object.keys(val).forEach(function (id) {
        const e = val[id];
        if (!e || typeof e !== 'object' || !id) return;
        const para = Number(e.para_index);
        const pct = Number(e.pct);
        out[id] = {
            chapter_id: id,
            para_index: Number.isFinite(para) && para > 0 ? Math.floor(para) : 0,
            pct: Number.isFinite(pct) ? Math.min(1, Math.max(0, pct)) : 0,
        };
    });
    return out;
}

// Store `map` for `repo`, or drop the repo's slot when it is empty.
export function setBookAbandon(repo, map) {
    if (!repo) return;
    try {
        const store = readJsonObject(BOOK_ABANDON_KEY);
        if (map && typeof map === 'object' && Object.keys(map).length) store[repo] = map;
        else delete store[repo];
        localStorage.setItem(BOOK_ABANDON_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── chat book scope (Ask about this chapter) ──
// Per-repo `{ chapter: { id, title, index, total }, prose, refs }` — the chapter
// a Claude chat is scoped to, kept in one object keyed by repo like the chat's
// task scope, so a reload mid-conversation keeps it. claudeSheet.js owns it.
export const CHAT_BOOK_SCOPE_KEY = 'todoapp_claudeBookScope';

// The repo's stored book scope, or null when none is stored or it is malformed.
export function getChatBookScope(repo) {
    if (!repo) return null;
    const val = readJsonObject(CHAT_BOOK_SCOPE_KEY)[repo];
    if (!val || typeof val !== 'object' || !val.chapter || typeof val.chapter !== 'object') return null;
    if (typeof val.chapter.id !== 'string' || !val.chapter.id) return null;
    const out = {
        chapter: val.chapter,
        prose: Array.isArray(val.prose) ? val.prose : [],
        refs: Array.isArray(val.refs) ? val.refs : [],
    };
    if (Array.isArray(val.index)) out.index = val.index;
    // Where a kept answer is pinned (`{ chapterId, paraIndex, excerpt, refs, bookSha }`).
    if (val.anchor && typeof val.anchor === 'object') out.anchor = val.anchor;
    return out;
}

// Store `scope` for `repo`, or drop the repo's slot when `scope` is null.
export function setChatBookScope(repo, scope) {
    if (!repo) return;
    try {
        const store = readJsonObject(CHAT_BOOK_SCOPE_KEY);
        if (scope && typeof scope === 'object') store[repo] = scope;
        else delete store[repo];
        localStorage.setItem(CHAT_BOOK_SCOPE_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── chat selection scope (Ask about these lines) ──
// Per-repo `{ file, start, end, chapter, prose, refs, index? }` — the code-viewer
// line range a Claude chat is scoped to (`file` repo-relative, the rest the
// `book_scope` payload it rides as). Kept beside the book scope and owned by
// claudeSheet.js the same way.
export const CHAT_SELECTION_SCOPE_KEY = 'todoapp_claudeSelectionScope';

// The repo's stored selection scope, or null when none is stored or it is malformed.
export function getChatSelectionScope(repo) {
    if (!repo) return null;
    const val = readJsonObject(CHAT_SELECTION_SCOPE_KEY)[repo];
    if (!val || typeof val !== 'object' || typeof val.file !== 'string' || !val.file) return null;
    const start = Number(val.start);
    const end = Number(val.end);
    if (!(start >= 1) || !(end >= start)) return null;
    if (!val.chapter || typeof val.chapter !== 'object' || typeof val.chapter.id !== 'string' || !val.chapter.id) return null;
    const out = {
        file: val.file,
        start: start,
        end: end,
        chapter: val.chapter,
        prose: Array.isArray(val.prose) ? val.prose : [],
        refs: Array.isArray(val.refs) ? val.refs : [],
    };
    if (Array.isArray(val.index)) out.index = val.index;
    // Where a kept answer is pinned (`{ filePath, lineStart, lineEnd, excerpt, refs }`).
    if (val.anchor && typeof val.anchor === 'object') out.anchor = val.anchor;
    return out;
}

// Store `scope` for `repo`, or drop the repo's slot when `scope` is null.
export function setChatSelectionScope(repo, scope) {
    if (!repo) return;
    try {
        const store = readJsonObject(CHAT_SELECTION_SCOPE_KEY);
        if (scope && typeof scope === 'object') store[repo] = scope;
        else delete store[repo];
        localStorage.setItem(CHAT_SELECTION_SCOPE_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── code viewer line notes on/off ──
// Per-repo `true` while the code viewer's Notes toggle is on for that repo's
// files. Absent means off, so a repo nobody has annotated reads as before.
export const CODE_NOTES_ON_KEY = 'todoapp_codeNotesOn';

export function isCodeNotesOn(repo) {
    if (!repo) return false;
    return readJsonObject(CODE_NOTES_ON_KEY)[repo] === true;
}

export function setCodeNotesOn(repo, on) {
    if (!repo) return;
    try {
        const store = readJsonObject(CODE_NOTES_ON_KEY);
        if (on) store[repo] = true;
        else delete store[repo];
        localStorage.setItem(CODE_NOTES_ON_KEY, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── reader notes shown on/off (Marks) ──
// Per-repo `false` while the code viewer's Marks toggle (or the reader's Marks
// chip) hides the reader's own notes. Absent means on, so notes show by default.
export const CODE_MARKS_ON_KEY = 'todoapp_codeMarksOn';
export const BOOK_MARKS_ON_KEY = 'todoapp_bookMarksOn';

function readMarksOn(key, repo) {
    if (!repo) return true;
    return readJsonObject(key)[repo] !== false;
}

function writeMarksOn(key, repo, on) {
    if (!repo) return;
    try {
        const store = readJsonObject(key);
        if (on) delete store[repo];
        else store[repo] = false;
        localStorage.setItem(key, JSON.stringify(store));
    } catch (e) { /* ignore quota/private-mode */ }
}

export function isCodeMarksOn(repo) { return readMarksOn(CODE_MARKS_ON_KEY, repo); }
export function setCodeMarksOn(repo, on) { writeMarksOn(CODE_MARKS_ON_KEY, repo, on); }
export function isBookMarksOn(repo) { return readMarksOn(BOOK_MARKS_ON_KEY, repo); }
export function setBookMarksOn(repo, on) { writeMarksOn(BOOK_MARKS_ON_KEY, repo, on); }

// ── music visualizer (focus-music popover) ──
// The visualizer is a decorative overlay that covers the YouTube iframe
// footprint inside the music popover. Useful when YouTube video is
// blocked (corporate networks) and the embed renders as an inert black
// rectangle. Defaults are intentionally conservative: disabled by default
// so first-time users keep the existing iframe-only behavior, with
// "starfield" pre-selected when they do enable it.
const VALID_VISUALIZER_STYLES = ['starfield', 'blobs', 'rings', 'bars', 'ghost'];

export function isMusicVisualizerEnabled() {
    try {
        return localStorage.getItem(MUSIC_VISUALIZER_ENABLED_KEY) === 'true';
    } catch (e) {
        return false;
    }
}

export function setMusicVisualizerEnabled(enabled) {
    try {
        localStorage.setItem(MUSIC_VISUALIZER_ENABLED_KEY, enabled ? 'true' : 'false');
    } catch (e) { /* ignore quota/private-mode */ }
}

export function getMusicVisualizerStyle() {
    try {
        const v = localStorage.getItem(MUSIC_VISUALIZER_STYLE_KEY);
        if (VALID_VISUALIZER_STYLES.indexOf(v) !== -1) return v;
        return 'starfield';
    } catch (e) {
        return 'starfield';
    }
}

export function setMusicVisualizerStyle(style) {
    try {
        const stored = VALID_VISUALIZER_STYLES.indexOf(style) !== -1 ? style : 'starfield';
        localStorage.setItem(MUSIC_VISUALIZER_STYLE_KEY, stored);
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── monthly API-spend budget ──
// The API-spend panel fills a progress bar against this monthly budget (USD).
// It is a plain user setting with a sensible non-zero default so the bar has
// something to fill on first open; a stored 0 (or a hand-cleared/unset value the
// user deliberately zeroes) is honored as "no budget" by the panel, which then
// shows the total with no bar rather than dividing by zero. Any non-finite or
// negative stored value falls back to the default so a stale/hand-edited pref
// can't break the panel.
export const USAGE_BUDGET_KEY = 'todoapp_usageBudget';
const DEFAULT_USAGE_BUDGET = 20;

export function getUsageBudget() {
    try {
        const raw = localStorage.getItem(USAGE_BUDGET_KEY);
        if (raw === null) return DEFAULT_USAGE_BUDGET;
        const n = parseFloat(raw);
        return (isFinite(n) && n >= 0) ? n : DEFAULT_USAGE_BUDGET;
    } catch (e) {
        return DEFAULT_USAGE_BUDGET;
    }
}

export function setUsageBudget(amount) {
    try {
        const n = parseFloat(amount);
        if (isFinite(n) && n >= 0) {
            localStorage.setItem(USAGE_BUDGET_KEY, String(n));
        }
    } catch (e) { /* ignore quota/private-mode */ }
}

// ── proposal review modal size ──
// The desktop Proposal review modal is corner-drag resizable; the chosen size
// comes back on the next open. Stored as `{ width, height }` in px. Anything
// that doesn't parse to two positive finite numbers reads as null (the modal
// then opens at its CSS default size); clamping to the live viewport is the
// modal's job, not the pref's.
export const PROPOSAL_REVIEW_MODAL_SIZE_KEY = 'todoapp_proposalReviewModalSize';

export function getProposalReviewModalSize() {
    try {
        const raw = localStorage.getItem(PROPOSAL_REVIEW_MODAL_SIZE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        const width = parsed && Number(parsed.width);
        const height = parsed && Number(parsed.height);
        if (!isFinite(width) || !isFinite(height) || width <= 0 || height <= 0) return null;
        return { width: width, height: height };
    } catch (e) {
        return null;
    }
}

export function setProposalReviewModalSize(size) {
    try {
        const width = size && Number(size.width);
        const height = size && Number(size.height);
        if (!isFinite(width) || !isFinite(height) || width <= 0 || height <= 0) return;
        localStorage.setItem(PROPOSAL_REVIEW_MODAL_SIZE_KEY,
            JSON.stringify({ width: Math.round(width), height: Math.round(height) }));
    } catch (e) { /* ignore quota/private-mode */ }
}
