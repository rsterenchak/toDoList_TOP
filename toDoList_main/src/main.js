// The app shell: builds the page structure in component() and wires user actions to the data model and views.
// index.js mounts what this module returns; the feature modules it imports are
// handed their DOM refs and callbacks here at boot.

import './style.css';
// Pipeline verification no-op (entry 1ab046ed) — non-functional marker comment.
// reload-on-update test — safe to remove (entry ddbe5425) — non-functional marker comment.
// Pipeline verification no-op (entry ccda7890) — non-functional marker comment.
import { listLogic } from './listLogic.js';
import {
    isCompanionEnabled,
    setCompanionEnabled,
    ensureCompanion,
    destroyCompanion,
    onCompanionActivate,
    supportsDesktopCompanion,
} from './companion.js';
import {
    ensurePomodoro,
    nextSuggestedMode,
    createPomodoroUI,
} from './pomodoro.js';
import {
    ensureMusic,
    parseYouTubeUrl,
    createPomodoroSubscriber,
    createMusicUI,
} from './music.js';
import {
    ensureFocusMode,
    setFocusPipelineSource,
} from './focusMode.js';
import {
    isCompletedSectionOpen,
    setCompletedSectionOpen,
    getActiveView,
    setActiveView,
    getStartView,
    isOnboardingComplete,
    isChatPaneCollapsed,
    setChatPaneCollapsed,
    getTaskSort,
    setTaskSort,
    readQueueWidthPref,
    writeQueueWidthPref,
    getCollapsedFolders,
} from './prefs.js';
import {
    applyTheme,
    resolveInitialTheme,
    getCurrentTheme,
    THEME_KEY,
} from './theme.js';
import {
    showChangelogModal,
    showHelpModal,
    updateChangelogDot,
    notifyUpdateAvailable,
    applyPendingUpdate,
    hasPendingUpdate,
    isAnyModalOrPopoverOpen,
} from './modals.js';
import {
    createDrawerToggleRow,
    buildCompanionToggle as buildCompanionToggleRow,
} from './drawerRows.js';
import { startAppLockWatch } from './appLock.js';
import { mountClaudeSheet } from './claudeSheet.js';
import { hasAccount } from './accessMode.js';
import { mountBackupNudge } from './backupNudge.js';
import { syncClaudeSheetForProject, openChatWithTask, openIterateForEntry, setBookRefOpener } from './claudeSheet.js';
import { openSpendPanel } from './claudeSheet.js';
import { isRendered } from './popoverNav.js';
import { resolveRunTitle } from './claudeSheet.js';
import { getDisplayRunRecords, buildRunRow, onRunsChange } from './claudeSheet.js';
import { isClaudeUnavailable, showClaudeUnavailableTooltip, syncAssistantToggle } from './claudeSheet.js';
import { openClaudeSheet, isSheetPossessed, togglePossession, POSSESSION_EVENT } from './claudeSheet.js';
import { updateCompletedSection, updateEmptyState } from './emptyState.js';
import { applyProjectAccent } from './projectMenu.js';
import {
    attachProjectContextMenu,
    attachProjectDrag,
    attachProjectInjectIndicator,
    attachProjectRunSpinner,
    deleteProjectFlow,
    rowProjectName,
} from './projectRow.js';
import { createProjectPicker } from './projectPicker.js';
import { createProjectByName, selectProjectRow, routeCreatedRepoProject } from './projectCreate.js';
import { createProjRunSpinner } from './projRunSpinner.js';
import { syncSidebarFolders, isRowFolderCollapsed, setFolderToggleHook } from './sidebarFolders.js';
import { visibleProjectNames, projectNavHeaderState } from './projectNav.js';
import { createPipelineTabStatus, createTestingTabStatus, createViewSwitcher } from './viewSwitcher.js';
import { createTaskSort } from './taskSort.js';
import { createDesktopHeaderPlacement } from './desktopHeaderPlacement.js';
import { createFooterCounts } from './footerCounts.js';
import { createSettingsModal } from './settingsModal.js';
import { createSidebarDrawer } from './sidebarDrawer.js';
import { createMobileProjSwipeNav } from './mobileProjSwipeNav.js';
import { createSettingsMenu } from './settingsMenu.js';
import { createMobileUtilitySheet } from './mobileUtilitySheet.js';
import { createRunBanner } from './runBanner.js';
import { createPipelineView } from './pipelineView.js';
import { enabledTargets } from './pipelineBar.js';
import { createResultsView } from './resultsView.js';
import { createTestingView } from './testingView.js';
import { listChanges, listRepoBuilds, listRepoChecks, onTestChecksChange, startTestChecks } from './testChecks.js';
import { readRunHistory } from './runHistory.js';
import { createStreamSearch } from './streamSearch.js';
import { countReadyItems, derivePhase, listReviewItems, listWaitingItems } from './phase.js';
import { activeProjectNameForViewer, readActiveRun } from './runState.js';
import { isEntryRunBlocked, isProjectRunLocked } from './runLock.js';
import {
    addAllToDo_DOM,
    addToDos_restore,
    focusBlankToDoInput,
    focusBlankToDoInputIfDesktop,
    getOpenDetailTodoId,
    openDescEditorForTodoId,
    reopenDetailForTodoId,
    reorderToDoDOM,
    setDiscussTaskHandler,
    setIterateTaskHandler,
    setStuckReasonResolver,
    syncDetailPaneForViewport,
} from './toDoRow.js';
import { resetMobileCreateSession } from './mobileTaskCreate.js';
import { createMobileUpdatePill } from './mobileUpdatePill.js';
import { wireStatusLabelDelegation, setReviewBadgeTapHandler, setAgentRouteBadgeTapHandler } from './todoStatus.js';
import { buildTaskFilterBar, applyTaskFilter, acceptItems, firstFocusableInTaskFilterBar, taskFilterArrowTarget, setRunDeckHandler, addDraftCountListener, getDraftItems, getStuckItems, getHeldItems, triggerRunDeck } from './taskFilter.js';
import { openRunDeck, runEntryAfterCountdown } from './runDeck.js';
import { dropFocusIntoMainView, firstFocusableInTopBar } from './viewFocusNav.js';
import { updateAllProjectBadges, navigateToProjectByIndex, navigateToProjectByName } from './projectBadges.js';
import { prefersReducedMotion } from './dragDrop.js';
import { applyDueUrgency, updateDuePillLabel } from './dueDate.js';
import {
    startAgentQueueSubscription,
    startDispatchReconciler,
    loadAllQueueRows,
    getInFlightRuns,
    getQueueRowForTodo,
    getQueueRowForTodoAnywhere,
    getQueueRowForEntry,
    getWaitingQuestionCounts,
    onQueueChange,
    syncAgentAvailabilityForProject,
    startAgentWorkingWatch,
    stuckReasonText,
} from './agentQueueStore.js';
// Side-effect import: wires the extracted mockup / coverage / run-tracker
// subsystems to their board-side callbacks on boot. This wiring used to run as a
// module-load side effect of the (now-severed) Agent board; importing it here is
// what keeps those subsystems configured in the running app (see agentWiring.js).
import './agentWiring.js';
import { renderStructureView, captureStructureSnapshot, syncStructureCanvasForViewport, exitStructureLiveView, openStructureRef } from './structureView.js';
import { renderUnderstandingView, exitUnderstandingView, openBookRefInReader } from './understandingView.js';
import { setLocateTabSwitch } from './structureCanvas.js';
import { setSeedTasksStreamSwitch } from './seedTasksModal.js';
import { setAppReloader } from './aboutVersionCue.js';
import { attachDragDropImport } from './exportImport.js';
import { maybeStartFirstRunTour } from './coachmark.js';
import {
    initInjectConfig,
    initInjectTargets,
    getCachedTargets,
    loadInjectTargets,
    refreshShippedMarkers,
    refreshShippedMarkersForProject,
    hasMarkersForRepo,
    getPresentMarkersForRepo,
    resolveEntryRunState,
    fetchUnattended,
    markerReadState,
    findTargetById,
    targetsLoaded,
    targetsReadState,
    isInjectConfigured,
    showInjectSettingsModal,
    showInjectToast,
    setOnboardCreatedHook,
    TODO_RUN_STATUS_EVENT,
} from './inject.js';
import { appStorageSizes, formatBytes } from './storage.js';
import { placeViewerCard, setViewerCardTapHandler, setOverflowSheetController, openViewerAnchoredToEntry } from './todoMdViewer.js';
import { isMobileViewport } from './viewport.js';
import { openCompletedMobileSheet, openViewerMobileSheet, openOverflowMobileSheet, closeOverflowMobileSheet, isAnyMobileSheetOpen } from './mobileSheets.js';
import { buildClearCompletedPill } from './completedClearAll.js';
import button from './addProj_button.svg';

// Hydrate the inject config cache from localStorage before any inject
// button gets rendered — buildToDoRow / showDescEditorModal both call
// isInjectConfigured() at render time, which reads the cached values.
initInjectConfig();

// When the Onboard dialog's "New repo" create lands its registry row, make
// the project named after the repo and route it there. Registered here because
// inject.js can't import projectCreate.js without a cycle; inject.js refreshes
// the inject buttons after the hook runs.
setOnboardCreatedHook(routeCreatedRepoProject);

// The filter bar's "▶ N" button opens the run deck over the project's unrun
// entries. taskFilter.js keeps prefs as its only hard dependency, so the deck
// is handed to it here.
setRunDeckHandler(openRunDeck);

// Give the Structure canvas's "Locate" action a way back to Tasks View without
// making that leaf module import this heavy entry (which would form a cycle).
setLocateTabSwitch(function () { applyActiveView('projects'); });

// The "Seed tasks" dialog ends on the new tasks, and gets there the same way.
setSeedTasksStreamSwitch(function () { applyActiveView('projects'); });

// Same shape for the About → Version row's "Reload to finish" pill, which
// appears when another tab applied a service-worker update: aboutVersionCue.js
// stays a leaf and gets the reload handed to it here.
setAppReloader(requestAppReload);

// A localStorage write that throws (iOS Safari caps the origin at ~5MB) is
// swallowed by saveToStorage / safeSetItem and reported here. Once per session:
// toast the user and log every app key's size, largest first, so the next
// report says which key filled the quota.
const STORAGE_WARNED_KEY = 'todoapp_storageWarned';
listLogic.setStorageErrorHandler(function (err, key) {
    try {
        if (sessionStorage.getItem(STORAGE_WARNED_KEY)) return;
        sessionStorage.setItem(STORAGE_WARNED_KEY, '1');
    } catch (e) { /* sessionStorage unavailable — warn anyway */ }
    showInjectToast('Storage is full — tasks may not save on this device. Free space in Settings.', 'error');
    console.warn('[storage] ' + key + ' write failed; app key sizes:',
        appStorageSizes().map(function (e) { return e.key + ' ' + formatBytes(e.bytes); }));
});

// touch: verify SW revisioning 2026-05-31 //

// Apply the saved theme during import, before component() — sets data-theme
// on <html> before any rendering happens. See theme.js for the persistence
// key, the matchMedia fallback, and the toggle button factory.
applyTheme(resolveInitialTheme());


// The projects sidebar is a slide-in overlay drawer at every breakpoint
// (see component() and style.css). The legacy desktop "icon rail vs. full
// column" presentation and its `todoapp_sidebarRail` preference have been
// retired; drop the now-meaningless key on load so it doesn't linger in
// storage for existing users. The other two are the retired Ideas list's.
try {
    localStorage.removeItem('todoapp_sidebarRail');
    localStorage.removeItem('todoapp_streamMode');
    localStorage.removeItem('todoapp_ideaProject');
} catch (e) { /* ignore private-mode / quota */ }


// Sync the rail-mode initial chip and hover tooltip on a project row from
// its current name. The chip uses the first non-whitespace character
// uppercased; the title attribute holds the full name and drives the
// custom 300ms-delay tooltip via CSS. Empty / whitespace names fall back
// to "?" so the chip never collapses to zero width.
function applyProjectInitial(projChild, name) {
    if (!projChild) return;
    const trimmed = (name || '').trim();
    const initial = trimmed.length > 0 ? trimmed.charAt(0).toUpperCase() : '?';
    projChild.setAttribute('data-initial', initial);
    projChild.setAttribute('data-project-name', trimmed);
    projChild.setAttribute('title', trimmed);
}


function component() {


    // GLOBAL VARIABLES


    console.log("Initialized DOM");

    const base = document.createElement('div');
    const nav = document.createElement('div');
    const main = document.createElement('div');
    const foot = document.createElement('div');

    const main1 = document.createElement('div');
    const main2 = document.createElement('div');

    const sideTitle = document.createElement('div');
    const sideMain = document.createElement('div');

    const addProj = document.createElement('div');
    const projButton = document.createElement('div');

    const mainList = document.createElement('div');

    const sidebarToggle  = document.createElement('button');
    const sidebarOverlay = document.createElement('div');

    base.id ='outerContainer';
    nav.id = 'navBar';
    main.id = 'mainSec';
    foot.id = 'footBar';

    main1.id = 'sideBar';
    main2.id = 'mainBar';
    // Seed the CSS routing attribute at creation so #mainBar never sits in
    // the DOM without a data-view value. Without this seed, there is a
    // window between component() returning and applyActiveView() running
    // where the attribute is unset; if any later code path checks the
    // attribute during that window, the mobile tab bar's .active class
    // and the data-view attribute can drift out of sync, leaving
    // #mobileProjHeader hidden by a non-projects [data-view]
    // rule even when the Projects tab is the active mobile tab.
    // applyActiveView() remains the canonical writer for subsequent flips.
    main2.dataset.view = 'projects';
    // Mirror the routing attribute onto <body> as well so any body-scoped
    // data-view hooks stay in lockstep with #mainBar. applyActiveView keeps
    // the two aligned on every flip.
    document.body.dataset.view = 'projects';

    sideTitle.id = 'sideTit';
    sideMain.id = 'sideMa';

    addProj.id = 'addProj';
    projButton.id = 'projButton';
    // tabindex makes the "+" reachable as a keyboard target when the user
    // arrow-navigates past the last project row (sideMa keydown handler
    // below) and so its own keydown listener can fire on Enter / ArrowUp.
    projButton.setAttribute('tabindex', '0');
    projButton.setAttribute('role', 'button');
    projButton.setAttribute('aria-label', 'Add new project');

    mainList.id = 'mainList';
    // Bridge description panels and the COMPLETED section so they can't
    // simultaneously expand and visually collide. See the helper for the
    // full contract — the listener attaches in capture phase so it can run
    // before the original descToggle / completedHeader click handlers.
    wireExclusiveCompletedDescCollapse(mainList);
    // Single delegated handler for the per-row status badges. One listener on
    // the list parent (rather than a per-row binding) avoids the double-fire
    // that module-level registration can hit under the entry-bundle re-eval.
    wireStatusLabelDelegation(mainList);

    sidebarToggle.id        = 'sidebarToggle';
    sidebarToggle.type      = 'button';
    sidebarToggle.innerHTML = '☰';
    sidebarToggle.setAttribute('aria-label', 'Toggle projects sidebar');

    sidebarOverlay.id = 'sidebarOverlay';

    // sidebarToggle lives in the nav so the global controls (hamburger left,
    // ghost right) share one horizontal band. The breadcrumb row below then
    // reads as a clean second row of project-scoped chrome. The sidebar is an
    // overlay drawer at every breakpoint, so the nav-anchored toggle slides
    // the same drawer in/out on desktop and mobile alike.

    // ── right end of the nav ──
    // One "Menu" button, #settingsToggle, whose dropdown (settingsMenu.js)
    // reaches the five tools built below from its Tools section. Their buttons
    // stay in the nav, holding each tool's state and click handler, but
    // style.css hides them on desktop; the timer's shows while a session is
    // running, paused or waiting to be acknowledged.

    // ── pomodoro clock icon (sits left of the Menu button) ──
    // Clock icon button, in the bar only while a session is in progress. Click
    // opens a small popover with mode tabs (Focus / Short / Long), an
    // inline-editable MM:SS countdown, and Start / Pause / Reset controls. While a session is running the icon
    // recolors to the accent and the SVG minute hand sweeps clockwise over
    // the session duration as ambient progress feedback. The popover follows
    // the same dismissal vocabulary as the settings menu (outside click,
    // Escape, icon re-click). The actual state machine + audio + favicon
    // swap + tab-title flash live in pomodoro.js.
    const pomodoroToggle = document.createElement('button');
    pomodoroToggle.id   = 'pomodoroToggle';
    pomodoroToggle.type = 'button';
    pomodoroToggle.setAttribute('aria-haspopup', 'dialog');
    pomodoroToggle.setAttribute('aria-expanded', 'false');
    pomodoroToggle.setAttribute('aria-label', 'Open Pomodoro timer');
    pomodoroToggle.title = 'Pomodoro';
    // Stroke-based stopwatch glyph: crown bar + top stem, an upper-right
    // side stem button, a circular dial, and a single minute hand. The hand
    // pivots around the dial center (12, 14) as the session progresses.
    pomodoroToggle.innerHTML =
        '<svg class="clockIcon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<line x1="10" y1="3" x2="14" y2="3"/>' +
        '<line x1="12" y1="3" x2="12" y2="7"/>' +
        '<line x1="17" y1="8.5" x2="18.5" y2="7"/>' +
        '<circle cx="12" cy="14" r="7"/>' +
        '<g class="clockIconHand" transform="rotate(0 12 14)">' +
        '<line x1="12" y1="14" x2="12" y2="9"/>' +
        '</g>' +
        '</svg>' +
        // Inline countdown, hidden until a session is running/paused (CSS keys
        // off the button's data-pomo-status). Populated by syncPomodoroIcon.
        '<span class="pomodoroCountdownInline" aria-hidden="true"></span>';

    function getPomodoroController() {
        return ensurePomodoro();
    }

    createPomodoroUI({ pomodoroToggle });

    // ── focus-music button (sits between pomodoro and focus mode) ──
    // 36×36 button with a 5-bar equalizer glyph that animates while playing
    // and settles flat when paused or idle. Click opens an anchored popover
    // hosting the YouTube IFrame Player iframe + station picker. The popover
    // is built once on first open and kept in the DOM (hidden via .open
    // class) on close so the iframe — and therefore the audio — survives.
    const musicToggle = document.createElement('button');
    musicToggle.id = 'musicToggle';
    musicToggle.type = 'button';
    musicToggle.setAttribute('aria-haspopup', 'dialog');
    musicToggle.setAttribute('aria-expanded', 'false');
    musicToggle.setAttribute('aria-label', 'Open focus music');
    musicToggle.title = 'Focus music';
    // Five bars rendered via inline spans — heights are fixed in the markup
    // so the visualizer reads even when the keyframe animation hasn't kicked
    // in (or is suppressed by prefers-reduced-motion). Animation is gated by
    // the parent button's data-music-status attribute via CSS.
    musicToggle.innerHTML =
        '<span class="musicVizBars" aria-hidden="true">' +
        '<span style="height:40%"></span>' +
        '<span style="height:80%"></span>' +
        '<span style="height:60%"></span>' +
        '<span style="height:90%"></span>' +
        '<span style="height:50%"></span>' +
        '</span>';

    function getMusicController() {
        return ensureMusic();
    }

    // Focus-music UI (now-playing strip + popover) lives in music.js alongside
    // the audio engine. The factory wires the toggle click, the controller
    // subscriptions, and the popover internally; it returns the now-playing
    // strip for component() to place in the layout below.
    const musicUI = createMusicUI({ musicToggle });

    // Pomodoro coordination stays here because it bridges two controllers:
    // pause music when an alert lands; resume on acknowledgment if the user
    // was playing before. Subscribed via the pure helper exported from
    // music.js so the coordination is independently testable.
    setTimeout(function() {
        const ctl = getMusicController();
        if (!ctl) return;
        const pomCtl = getPomodoroController();
        if (pomCtl) {
            pomCtl.subscribe(createPomodoroSubscriber(pomCtl, ctl));
        }
    }, 0);

    // ── focus-mode button (sits between music and API spend) ──
    // Clicking it enters focus mode: a calm, endlessly-drifting
    // space scene that hides the dashboard for distraction-free studying. The
    // scene + transition live in style.css; the controller (overlay DOM, the
    // music/pomodoro corner cluster, Esc/affordance exit) lives in
    // focusMode.js and is created lazily via the ensureFocusMode singleton.
    const focusModeToggle = document.createElement('button');
    focusModeToggle.id = 'focusModeToggle';
    focusModeToggle.type = 'button';
    focusModeToggle.setAttribute('aria-label', 'Enter focus mode');
    focusModeToggle.title = 'Focus mode';
    // Stroke-based "focus" glyph: a star/sparkle inside a soft frame, evoking
    // the calm starfield the mode opens into. currentColor ties it to the
    // button's themed color so it adapts across dark and light.
    focusModeToggle.innerHTML =
        '<svg class="focusModeIcon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M12 3l1.8 4.6L18 9l-4.2 1.4L12 15l-1.8-4.6L6 9l4.2-1.4z"/>' +
        '<circle cx="18" cy="17" r="1"/>' +
        '<circle cx="6.5" cy="16.5" r="0.8"/>' +
        '</svg>';

    function getFocusModeController() {
        return ensureFocusMode();
    }

    focusModeToggle.addEventListener('click', function(event) {
        event.stopPropagation();
        const ctl = getFocusModeController();
        if (ctl) ctl.activate();
    });

    // ── API-spend button (sits between focus mode and the assistant) ──
    // 36px button with a bar-chart glyph. Click opens the shared API-spend panel
    // (built in claudeSheet.js and opened from both here and the mobile chat
    // header). There is no pre-existing header stats icon to rebind — this is a
    // new, dedicated desktop entry point for the panel; the panel itself is the
    // single surface both entry points share.
    const spendToggle = document.createElement('button');
    spendToggle.id = 'usageSpendToggle';
    spendToggle.type = 'button';
    spendToggle.setAttribute('aria-haspopup', 'dialog');
    spendToggle.setAttribute('aria-label', 'Show API spend this month');
    spendToggle.title = 'API spend';
    // Stroke-based bar-chart glyph: a baseline with three rising bars. currentColor
    // ties it to the button's themed color so it adapts across dark and light.
    spendToggle.innerHTML =
        '<svg class="spendIcon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<line x1="4" y1="20" x2="20" y2="20"/>' +
        '<line x1="7" y1="20" x2="7" y2="13"/>' +
        '<line x1="12" y1="20" x2="12" y2="8"/>' +
        '<line x1="17" y1="20" x2="17" y2="11"/>' +
        '</svg>';
    spendToggle.addEventListener('click', function(event) {
        event.stopPropagation();
        openSpendPanel(spendToggle);
    });

    // ── Assistant button (sits between API spend and the menu trigger) ──
    // The desktop assistant pane's one door: a click opens it, another closes
    // it. aria-expanded and the "Open / Close assistant" label are written by
    // syncAssistantToggle, which reads body.chatPaneCollapsed. Phones open the
    // assistant from the Pipeline view.
    const assistantToggle = document.createElement('button');
    assistantToggle.id = 'assistantToggle';
    assistantToggle.type = 'button';
    assistantToggle.setAttribute('aria-controls', 'desktopChatPane');
    assistantToggle.textContent = '✦';
    // `anchor` is the button the note about an unavailable assistant hangs from.
    function toggleAssistantPane(anchor) {
        // On a project with no routed repo the pane is unavailable, not merely
        // closed: the click opens nothing and explains why instead.
        if (isClaudeUnavailable()) {
            showClaudeUnavailableTooltip(anchor);
            return;
        }
        applyChatPaneCollapsed(!document.body.classList.contains('chatPaneCollapsed'));
    }
    assistantToggle.addEventListener('click', function() { toggleAssistantPane(assistantToggle); });

    const settingsToggle = document.createElement('button');
    settingsToggle.id = 'settingsToggle';
    settingsToggle.type = 'button';
    settingsToggle.setAttribute('aria-haspopup', 'menu');
    settingsToggle.setAttribute('aria-expanded', 'false');
    settingsToggle.setAttribute('aria-label', 'Open menu');
    settingsToggle.title = 'Menu';
    // Three-line glyph and the word beside it, both in the button's own color.
    settingsToggle.innerHTML =
        '<svg class="settingsToggleGlyph" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">' +
        '<line x1="4" y1="6" x2="20" y2="6"/>' +
        '<line x1="4" y1="12" x2="20" y2="12"/>' +
        '<line x1="4" y1="18" x2="20" y2="18"/>' +
        '</svg>' +
        '<span class="settingsToggleLabel">Menu</span>';

    // Desktop Menu dropdown subsystem — extracted into settingsMenu.js
    // following the projectPicker.js closure-to-factory pattern. The Menu
    // button (settingsToggle, built just above) is passed in as a DOM node; the
    // view/render helpers and tool actions the menu items call live in main.js /
    // component() and are injected (importing them back from main.js would be
    // circular). The factory imports the rest of its dependencies (theme,
    // companion, modals, inject, etc.) directly.
    const settingsMenu = createSettingsMenu({
        settingsToggle,
        applyActiveView,
        isViewShown: function(view) { return getActiveView() === view; },
        applyCompanionGhostPreference,
        rebuildAfterImport,
        seedSampleTodosIntoActiveProjectIfEmpty,
        openTimer: function() { pomodoroToggle.click(); },
        openMusic: function() { musicToggle.click(); },
        enterFocusMode: function() { focusModeToggle.click(); },
        openApiSpend: function() { openSpendPanel(settingsToggle); },
        toggleAssistant: function() { toggleAssistantPane(settingsToggle); },
        getTimerState: function() { return getPomodoroController().getState(); },
        getMusicState: function() { return getMusicController().getState(); },
    });

    settingsToggle.addEventListener('click', function(event) {
        event.stopPropagation();
        settingsMenu.toggle();
    });

    nav.appendChild(sidebarToggle);
    nav.appendChild(pomodoroToggle);
    nav.appendChild(musicToggle);
    nav.appendChild(focusModeToggle);
    nav.appendChild(spendToggle);
    nav.appendChild(assistantToggle);
    nav.appendChild(settingsToggle);

    // Header arrow-key navigation. ArrowLeft / ArrowRight walk focus
    // across the header controls (sidebarToggle → pomodoroToggle
    // → musicToggle → focusModeToggle → spendToggle → assistantToggle
    // → settingsToggle), passing over any that are hidden, so keyboard
    // users can flow across the chrome without tabbing. Bails when any
    // popover/modal is open so the in-popover focus management owns the
    // keystrokes; bails on any modifier so OS-level chords pass through.
    // stopPropagation keeps the document-level cross-pane handler from
    // also re-routing focus to a project row or new-task input.
    nav.addEventListener('keydown', function(e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        const order = [sidebarToggle, pomodoroToggle, musicToggle, focusModeToggle, spendToggle, assistantToggle, settingsToggle];
        const idx = order.indexOf(e.target);
        if (idx === -1) return;
        const step = e.key === 'ArrowRight' ? 1 : -1;
        let nextIdx = idx + step;
        if (!order[nextIdx]) return;
        e.preventDefault();
        e.stopPropagation();
        while (order[nextIdx] && !isRendered(order[nextIdx])) nextIdx += step;
        const nextBtn = order[nextIdx];
        if (nextBtn) nextBtn.focus();
    });

    // sidebarToggle ArrowDown — drop focus into the projects sidebar by
    // landing on the first project row. Mirrors the inverse transition the
    // sideMain ArrowUp handler already implements (top project →
    // sidebarToggle), so the boundary is symmetric: arrow up out of the
    // sidebar reaches the toggle, arrow down out of the toggle reaches the
    // sidebar. Without this, the document-level todo arrow-nav handler
    // catches the keystroke and lands focus on the first todo row in the
    // main pane instead — wrong target since the sidebar sits directly
    // below the toggle. stopPropagation keeps that document handler from
    // also firing.
    sidebarToggle.addEventListener('keydown', function(e) {
        if (e.key !== 'ArrowDown') return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        e.preventDefault();
        e.stopPropagation();
        const first = Array.prototype.find.call(
            sideMain.querySelectorAll('#projChild'),
            function(r) { return !isRowFolderCollapsed(r); }
        );
        if (first) first.focus();
    });

    // D2 — desktop two-pane shell. At desktop widths (≥1024px) #mainSplit lays
    // the main task pane and a persistent Claude chat pane side by side; the
    // Claude content node is relocated into #desktopChatPane by the sheet's
    // placeChatContent(). At mobile widths #mainSplit is display:contents, so
    // #mainSec keeps its #outerContainer grid-row, the chat pane is hidden, and
    // the chat lives in the slide-up sheet exactly as before.
    const mainSplit = document.createElement('div');
    mainSplit.id = 'mainSplit';

    const desktopChatPane = document.createElement('div');
    desktopChatPane.id = 'desktopChatPane';
    desktopChatPane.setAttribute('aria-label', 'Claude assistant');

    // D3 — open/close for the desktop chat pane. The collapse `›` seats at the
    // top-left of the pane (ahead of the relocated chat content); the top bar's
    // assistantToggle opens and closes it. The pane rests closed until opened.
    // State rides body.chatPaneCollapsed and persists via prefs. Both controls
    // and the collapsed layout are desktop-only via CSS, so the class is inert at
    // mobile widths (the slide-up sheet ignores it). No resize handler is needed —
    // the media-query-scoped CSS does the breakpoint gating.
    const chatCollapseBtn = document.createElement('button');
    chatCollapseBtn.id = 'chatCollapseButton';
    chatCollapseBtn.type = 'button';
    chatCollapseBtn.setAttribute('aria-label', 'Collapse chat pane');
    chatCollapseBtn.textContent = '›';
    function applyChatPaneCollapsed(collapsed) {
        document.body.classList.toggle('chatPaneCollapsed', collapsed);
        setChatPaneCollapsed(collapsed);
        syncAssistantToggle(assistantToggle);
    }
    chatCollapseBtn.addEventListener('click', function() { applyChatPaneCollapsed(true); });
    // Seed the body class from the persisted pref before first paint so a
    // closed pane doesn't flash open on reload. The button is passed in because
    // the page shell isn't in the document yet.
    document.body.classList.toggle('chatPaneCollapsed', isChatPaneCollapsed());
    syncAssistantToggle(assistantToggle);

    desktopChatPane.appendChild(chatCollapseBtn);
    mainSplit.appendChild(main);
    mainSplit.appendChild(desktopChatPane);

    base.appendChild(nav);
    base.appendChild(musicUI.nowPlayingStrip);
    base.appendChild(mainSplit);
    base.appendChild(foot);
    base.appendChild(sidebarOverlay);

    // Claude assistant sheet — a bottom sheet on mobile, opened from the
    // Pipeline view, and the docked #desktopChatPane on wider viewports.
    // Offline (no-account) mode has no assistant: nothing is built, so the
    // sheet never reaches the Worker.
    if (hasAccount()) mountClaudeSheet(base);

    // ── Mobile bottom sheet utility surface ──
    // The persistent mobile tab bar — and, behind that module's own gate, the
    // bottom-anchored Pomodoro/music sheet — are built in mobileUtilitySheet.js
    // via the same closure-to-factory injection pattern settingsMenu.js /
    // projectPicker.js use. The factory appends #mobileTabBar (and #bottomSheet
    // only while its gate is on) into `base` itself and installs
    // window.bottomSheetRefreshVisibility / window.mobileTabBarRefreshVisibility,
    // so the call site stays a pure wire-up.
    const { setPipelineReady, setPipelineRunning, setToTest, fillTabBar } = createMobileUtilitySheet({
        base,
        main1,
        mainList,
        applyActiveView,
        getPomodoroController,
        getMusicController,
    });

    // The phone's running banner, pinned just above the tab bar. Offline mode has
    // no pipeline, so there is nothing to build.
    let refreshRunBanner = function() {};
    if (hasAccount()) {
        const runBanner = createRunBanner({
            getInFlightRuns,
            onQueueChange,
            resolveRunTitle,
            readActiveRun,
            getSelectedProjectName: activeProjectNameForViewer,
            switchProject: navigateToProjectByName,
            openPipeline: function() { applyActiveView('pipeline'); },
        });
        refreshRunBanner = runBanner.refresh;
        base.appendChild(runBanner.el);
    }

    // Footer — version label on the left, open/done counts for the selected
    // project on the right; the view switcher joins them in the middle once it
    // is built below. Counts are recomputed by a MutationObserver that
    // watches #mainList (todo add/remove, .completed toggle) and #sideMa
    // (project selection class change), so they stay in sync without needing
    // hand-wired calls at every mutation site.
    const footVersion = document.createElement('span');
    const footCounts  = document.createElement('div');
    const footOpen    = document.createElement('span');
    const footDone    = document.createElement('span');

    footVersion.id = 'footVersion';
    footVersion.setAttribute('role', 'button');
    footVersion.setAttribute('tabindex', '0');
    footVersion.setAttribute('aria-haspopup', 'dialog');
    footVersion.setAttribute('aria-label', 'Open changelog');

    const footVersionLabel = document.createElement('span');
    footVersionLabel.id = 'footVersionLabel';
    footVersionLabel.textContent = 'task management v1.1';

    const changelogDot = document.createElement('span');
    changelogDot.id = 'changelogDot';
    changelogDot.setAttribute('aria-hidden', 'true');

    footVersion.appendChild(footVersionLabel);
    footVersion.appendChild(changelogDot);

    footVersion.addEventListener('click', function () {
        if (applyPendingUpdate()) return;
        showChangelogModal();
    });
    footVersion.addEventListener('keydown', function(event) {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            if (applyPendingUpdate()) return;
            showChangelogModal();
        }
    });

    footCounts.id = 'footCounts';
    footOpen.id = 'footOpen';
    footDone.id = 'footDone';
    footOpen.textContent = '0 OPEN';
    footDone.textContent = '0 DONE';

    foot.appendChild(footVersion);

    footCounts.appendChild(footOpen);
    footCounts.appendChild(footDone);
    foot.appendChild(footCounts);

    // Initial unseen-indicator paint — deferred so the dot element is in the DOM.
    setTimeout(updateChangelogDot, 0);

    main.appendChild(main1);
    main.appendChild(main2);

    // Desktop detail pane — the right-hand column of #mainSec at ≥1024px that
    // hosts the open task's description panel (#descSibling) instead of
    // expanding the row inline (which pushes the rest of the queue off-screen).
    // At ≤1023px it is display:none and the panel mounts inline as a row sibling
    // exactly as before — placeDescPanel() in toDoRow.js resolves the host by
    // breakpoint, mirroring placeChatContent() for the chat surface. The split
    // is NESTED inside #mainSec (queue | detail), not a third #mainSplit child,
    // so it never competes with #desktopChatPane for flex space.
    const descDetailPane = document.createElement('div');
    descDetailPane.id = 'descDetailPane';
    descDetailPane.setAttribute('aria-label', 'Task detail');
    const descDetailEmpty = document.createElement('div');
    descDetailEmpty.className = 'descDetailEmpty';
    descDetailEmpty.textContent = 'Open a task to see its details here.';
    descDetailPane.appendChild(descDetailEmpty);
    // Draggable resize handle between the queue rail (#mainBar) and the detail
    // pane, living in its own narrow grid track (see #queueResizeHandle in the
    // desktop CSS). Inserted BEFORE the detail pane so DOM order is queue →
    // handle → detail, matching the visual left-to-right order. Pointer drag
    // widens the queue rail live and persists the chosen width; it is scoped to
    // this element so it never interferes with row clicks/drags inside #mainBar.
    const queueResizeHandle = document.createElement('div');
    queueResizeHandle.id = 'queueResizeHandle';
    queueResizeHandle.setAttribute('role', 'separator');
    queueResizeHandle.setAttribute('aria-orientation', 'vertical');
    queueResizeHandle.setAttribute('aria-label', 'Resize task queue');
    main.appendChild(queueResizeHandle);
    main.appendChild(descDetailPane);
    setupQueueResizeHandle(queueResizeHandle);
    applyStoredQueueWidth();
    // Re-place an open panel into the host matching the current breakpoint when
    // the viewport crosses 1024px, so a resize mid-open moves the panel between
    // the inline slot and the detail pane without losing its handlers or state.
    window.addEventListener('resize', syncDetailPaneForViewport);
    // The task filter runs the desktop phase predicate above 1024px and the
    // mobile status predicate below it; re-apply on resize so crossing the
    // breakpoint swaps predicates rather than leaving a stale filtered set.
    window.addEventListener('resize', applyTaskFilter);
    // The Structure view's block canvas lives in the detail column at desktop widths
    // and inline atop the tree on mobile; re-home it when a resize crosses 1024px so
    // it never strands in the now-hidden host.
    window.addEventListener('resize', syncStructureCanvasForViewport);

    // Sidebar layout (flex column):
    //   sideTitle  — top: empty drawer header on mobile (holds the close X
    //                button; hidden via CSS on desktop). The PROJECTS label
    //                that used to live here moved out — the view-switch
    //                pills now sit in the top nav, and the project list
    //                begins directly at the sidebar's top padding.
    //   sideMain   — middle: scrollable project rows
    //   addProj    — bottom: "+" add-project button. In rail mode the button
    //                renders with a dashed border; in full mode it stays a
    //                solid surface chip.
    // On mobile (≤1023px) the sidebar splits into two equal halves via the
    // #sidebarTop / #sidebarBottom wrappers so the projects block
    // bottom-anchors to the vertical midpoint instead of pinning to the
    // top — the View/Appearance/footer block then top-anchors at the
    // midpoint. Desktop treats #sidebarTop as a flex:1 1 auto growth
    // region and #sidebarBottom is visually inert (its children are
    // display:none above 1023px), so desktop layout is unchanged.
    const sidebarTop = document.createElement('div');
    const sidebarBottom = document.createElement('div');
    sidebarTop.id = 'sidebarTop';
    sidebarBottom.id = 'sidebarBottom';
    main1.appendChild(sidebarTop);
    main1.appendChild(sidebarBottom);

    sidebarTop.appendChild(sideTitle);
    sidebarTop.appendChild(sideMain);
    sidebarTop.appendChild(addProj);

    addProj.appendChild(projButton);

    // ── mobile project header (STACK layout) ──
    // On the ≤1023px breakpoint the layout shifts to a STACK pattern: the
    // active project name renders as a screen-level header above the todo
    // list, with a "PROJECT N OF M" label, open/done counts, and a
    // swipe-on-title gesture (flanked by ‹ / › chevron affordances) that
    // jumps between projects. Hidden on desktop via CSS — desktop relies on
    // the sidebar rail/full pattern to surface the active project name. The
    // header rebuilds via the same MutationObserver path that drives the
    // footer counts so its label, counts, and chevron enable state stay in
    // sync without explicit calls from mutation sites.
    const mobileProjHeader   = document.createElement('div');
    const mobileProjLabel    = document.createElement('div');
    const mobileProjTitleRow = document.createElement('div');
    const mobileProjPrev     = document.createElement('button');
    const mobileProjName     = document.createElement('div');
    const mobileProjNext     = document.createElement('button');
    const mobileProjStats    = document.createElement('div');
    const mobileProjCounts   = document.createElement('div');
    // Variant C wrappers: a left column stacking label / name-row / counts,
    // and a vertically-stacked ‹ / › chevron column seated to its right. Both
    // dissolve on desktop (display:contents / display:none) so the compact
    // pill layout is unaffected.
    const mobileProjMain     = document.createElement('div');
    const mobileProjChevCol  = document.createElement('div');

    mobileProjHeader.id   = 'mobileProjHeader';
    mobileProjLabel.id    = 'mobileProjLabel';
    mobileProjTitleRow.id = 'mobileProjTitleRow';
    mobileProjPrev.id     = 'mobileProjPrev';
    mobileProjName.id     = 'mobileProjName';
    mobileProjNext.id     = 'mobileProjNext';
    mobileProjStats.id    = 'mobileProjStats';
    mobileProjCounts.id   = 'mobileProjCounts';
    mobileProjMain.id     = 'mobileProjMain';
    mobileProjChevCol.id  = 'mobileProjChevCol';

    mobileProjPrev.type = 'button';
    mobileProjNext.type = 'button';
    mobileProjPrev.className = 'mobileProjChev';
    mobileProjNext.className = 'mobileProjChev';
    mobileProjPrev.textContent = '‹'; // ‹
    mobileProjNext.textContent = '›'; // ›
    mobileProjPrev.setAttribute('aria-label', 'Previous project');
    mobileProjNext.setAttribute('aria-label', 'Next project');

    // The PROJECT n OF m line is a positional eyebrow (mobile header line, and
    // the desktop two-line project block); it is decorative relative to the
    // project name, so keep it out of the pill's accessible name — the name
    // itself carries the meaningful label on both breakpoints.
    mobileProjLabel.setAttribute('aria-hidden', 'true');

    mobileProjStats.appendChild(mobileProjCounts);

    // Dense-mobile-header affordance (≤1023px only — hidden on desktop
    // via CSS): the ▾ chevron next to the project name advertises the
    // dropdown that opens the drawer (project picker). It lives in the
    // DOM at every viewport but the desktop styles keep it display:none
    // so the legacy ‹ › carousel pattern stays untouched above 1023px.
    const mobileProjChevron = document.createElement('span');
    mobileProjChevron.id = 'mobileProjChevron';
    mobileProjChevron.className = 'mobileProjDropdownChev';
    mobileProjChevron.setAttribute('aria-hidden', 'true');
    mobileProjChevron.textContent = '▾';

    // Mobile-header title pill: wrap the project name + ▾ chevron in one
    // container so they center as a single unit and the subtle pill border can
    // contain them together. Previously the chevron was a loose sibling of the
    // name in the title row, so a two-line wrap detached it to the row corner;
    // grouping them locks the ▾ immediately beside the (now one-line) name.
    // The wrapper is transparent at desktop (display:contents) so the desktop
    // project pill layout is unchanged. The pill itself has no click handler —
    // taps on its padding bubble to the #mobileProjHeader handler, which the
    // name/chevron own-handler guard deliberately does not skip for it, so a
    // tap anywhere on the pill opens the picker exactly once.
    // Icon-first desktop pill affordance: a small rounded "open/total" badge
    // (e.g. "7/19") that sits inline between the project name and the ▾
    // chevron. It replaces the separate open/done counts row at desktop
    // widths; on mobile it is hidden (the counts render as their own line in
    // the left column) so the same #mobileProjCounts writer isn't duplicated.
    const mobileProjCountBadge = document.createElement('span');
    mobileProjCountBadge.id = 'mobileProjCountBadge';
    mobileProjCountBadge.className = 'mobileProjCountBadge';
    mobileProjCountBadge.setAttribute('aria-hidden', 'true');

    const mobileProjPill = document.createElement('div');
    mobileProjPill.id = 'mobileProjPill';
    mobileProjPill.appendChild(mobileProjName);
    mobileProjPill.appendChild(mobileProjCountBadge);
    mobileProjPill.appendChild(mobileProjChevron);

    // Cross-device run indicator: a small purple spinner that trails the
    // project name + ▾ caret on both breakpoints (the pill is the project
    // trigger on desktop dropdown and mobile drawer alike). It spins only while
    // the active project's routed repo has an in-flight run, surfaced via the
    // Worker's `active_runs` probe — so a run started on another device shows
    // here. Decorative (the pill already names the project), so aria-hidden,
    // and pointer-events:none so it never blocks the pill's click-to-open.
    const mobileProjRunSpinner = document.createElement('span');
    mobileProjRunSpinner.id = 'mobileProjRunSpinner';
    mobileProjRunSpinner.className = 'mobileProjRunSpinner';
    mobileProjRunSpinner.setAttribute('aria-hidden', 'true');

    mobileProjTitleRow.appendChild(mobileProjPill);
    mobileProjTitleRow.appendChild(mobileProjRunSpinner);
    // Variant C: the left column stacks label · name-row · counts; the ‹ ›
    // carousel chevrons move into a vertical column seated to its right. The
    // ‹ › buttons keep their own click handlers and disabled wiring — only
    // their DOM home changes — and the swipe gesture stays on the title row.
    mobileProjChevCol.appendChild(mobileProjPrev);
    mobileProjChevCol.appendChild(mobileProjNext);
    mobileProjMain.appendChild(mobileProjLabel);
    mobileProjMain.appendChild(mobileProjTitleRow);
    mobileProjMain.appendChild(mobileProjStats);
    mobileProjHeader.appendChild(mobileProjMain);
    mobileProjHeader.appendChild(mobileProjChevCol);

    // Tap on name/chevron opens the drawer (the project picker on
    // mobile). Desktop ignores the gesture because the drawer pattern is
    // mobile-only, but the listener is harmless above 1023px. The backdrop is
    // shown alongside the drawer so the tasks pane dims behind it, exactly as
    // the hamburger's openSidebar() does.
    function openMobileDrawer() {
        if (!main1.classList.contains('sidebar-open')) {
            main1.classList.add('sidebar-open');
            sidebarOverlay.classList.add('visible');
            if (typeof window.bottomSheetRefreshVisibility === 'function') {
                window.bottomSheetRefreshVisibility();
            }
        }
    }

    // ── desktop project-picker dropdown (≥1024px) ──
    // At desktop widths the slide-in drawer is replaced by an anchored
    // dropdown menu that opens directly below the project pill. It reads
    // the SAME project list + counts the drawer uses (listLogic), so the
    // two surfaces never drift, and routes a row click through the same
    // project-selection path the drawer's rows use (navigateToProjectByIndex
    // → #projChild.click()). The drawer stays the mobile (<1024px) trigger,
    // untouched. The element lives on document.body and is positioned off
    // the pill's bounding rect each time it opens.
    const projectPickerDropdown = document.createElement('div');
    projectPickerDropdown.id = 'projectPickerDropdown';
    projectPickerDropdown.setAttribute('role', 'menu');
    projectPickerDropdown.setAttribute('aria-hidden', 'true');
    document.body.appendChild(projectPickerDropdown);

    // Footer/header count writer — behaviour-preserving extraction into
    // footerCounts.js. Instantiated here (ahead of the project picker below)
    // because updateFooterCounts is injected into that subsystem; the three DOM
    // refs it reads are already built above and updateMobileProjHeader is a
    // hoisted declaration defined later in this scope.
    const { updateFooterCounts } = createFooterCounts({
        sideMain,
        footOpen,
        footDone,
        updateMobileProjHeader,
    });
    // A drawer folder collapse toggle changes which projects the chevrons,
    // swipe and "PROJECT n OF m" label step through, so refresh the header
    // right away rather than waiting on a #sideMa mutation.
    setFolderToggleHook(updateFooterCounts);

    // Construct the desktop project-picker dropdown subsystem. The picker's
    // DOM nodes are built above and injected here, along with the component()
    // functions it calls (navigateToProjectByIndex / updateFooterCounts are
    // hoisted component() closures defined later; applyProjectInitial is
    // top-level in main.js). They are injected, never imported back from
    // main.js, so the module stays free of a circular dependency.
    const projectPicker = createProjectPicker({
        projectPickerDropdown,
        mobileProjName,
        mobileProjHeader,
        mobileProjChevron,
        sideMain,
        navigateToProjectByIndex,
        updateFooterCounts,
        applyProjectInitial,
        // The desktop dropdown's header "+ new project" button reveals an
        // inline name input in the dropdown; committing it routes here with the
        // typed name. createProjectByName drives the EXACT same #projButton
        // create+select path the mobile + button uses, so naming and the
        // post-create active-selection behave identically across both surfaces
        // — the dropdown just supplies the name instead of the sidebar drawer.
        onCreateProjectNamed: createProjectByName,
        // Renaming the open project in the dropdown redraws it under its new name.
        rebuildFromMemory,
    });

    // Single entry point for activating the project picker from the pill —
    // branches on viewport width so there is one click binding, not two:
    // desktop opens the anchored dropdown, mobile opens the slide-in drawer.
    function activateProjectPicker() {
        if (window.innerWidth >= 1024) {
            projectPicker.toggle();
        } else {
            openMobileDrawer();
        }
    }

    // Dismiss the dropdown on outside click (the pill itself is excluded — its
    // own handler toggles) and on Escape. The resize-to-mobile dismissal and the
    // open-state repositioning live inside the picker factory (which owns
    // positionProjectPicker); these two document-level dismissers route through
    // the picker's public API.
    document.addEventListener('click', function(e) {
        if (!projectPicker.isOpen()) return;
        if (projectPickerDropdown.contains(e.target)) return;
        if (mobileProjHeader.contains(e.target)) return;
        projectPicker.close();
    });
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Escape') return;
        if (!projectPicker.isOpen()) return;
        e.preventDefault();
        e.stopPropagation();
        // The inline create input owns Escape first: cancel + clear it without
        // collapsing the whole dropdown. Only when no inline input is open does
        // Escape dismiss the dropdown itself.
        if (projectPicker.cancelInlineCreate()) return;
        projectPicker.close();
    }, true);

    mobileProjName.addEventListener('click', activateProjectPicker);
    mobileProjChevron.addEventListener('click', activateProjectPicker);

    // Make the whole pill clickable, not just the name + ▾ glyphs. At desktop
    // the header is a padded pill (D1c) whose body looked clickable (cursor:
    // pointer) but had no handler, so clicks landing on the padding / pill
    // background did nothing. Bind activation to the header itself so the
    // padding works too. The ‹ › carousel chevrons navigate prev/next project
    // at mobile and must NOT activate the picker, so ignore clicks from them.
    //
    // #mobileProjName and #mobileProjChevron carry their OWN click→activate
    // handlers (above), and they bubble up to this header listener too. With
    // the desktop dropdown, activation toggles (open ↔ close), so letting both
    // the direct handler and this bubbled one fire would toggle twice for a
    // single click — opening then immediately closing it. That double fire was
    // the "only opens sometimes" race: clicks on the padding fired once and
    // opened, clicks on the text fired twice and cancelled out. Skip here when
    // the click originated on the name or the ▾ chevron so exactly one toggle
    // runs per click regardless of where on the pill the click lands.
    mobileProjHeader.addEventListener('click', function(event) {
        if (!event.target.closest) return activateProjectPicker();
        if (event.target.closest('.mobileProjChev')) return;
        if (event.target.closest('#mobileProjName, #mobileProjChevron')) return;
        activateProjectPicker();
    });

    // ── top-level view switcher ──
    // Pill bar centered in the footer line, between the version label
    // and the open/done counts, toggles between the Pipeline and Testing views.
    // Results, Understanding, Structure and Stream open from Menu, and Stream
    // has a pill only without an account. The active view is persisted in
    // localStorage under `todoapp_active_view` and restored on load;
    // the pill click handlers below route through applyActiveView so
    // the same code path runs for user clicks and the initial restore. The actual
    // show/hide is driven by a `data-view` attribute on #mainBar so
    // CSS can swap surfaces without per-element style writes. The
    // footer is this bar's one home: below 1024px both are hidden and
    // #mobileTabBar navigates.
    const viewSwitcher = document.createElement('div');
    viewSwitcher.id = 'viewSwitcher';
    viewSwitcher.setAttribute('role', 'tablist');
    viewSwitcher.setAttribute('aria-label', 'Switch view');
    foot.insertBefore(viewSwitcher, footCounts);

    // PIPELINE — the selected project's entries waiting to run.
    const viewPillPipeline = document.createElement('button');
    viewPillPipeline.id = 'viewPillPipeline';
    viewPillPipeline.type = 'button';
    viewPillPipeline.className = 'viewPill';
    viewPillPipeline.setAttribute('role', 'tab');
    viewPillPipeline.setAttribute('aria-pressed', 'false');
    viewPillPipeline.textContent = 'PIPELINE';
    const pipelinePillStatus = createPipelineTabStatus(viewPillPipeline, 'viewPill--running');

    // TESTING — the checks of merged changes to try by hand.
    const viewPillTesting = document.createElement('button');
    viewPillTesting.id = 'viewPillTesting';
    viewPillTesting.type = 'button';
    viewPillTesting.className = 'viewPill';
    viewPillTesting.setAttribute('role', 'tab');
    viewPillTesting.setAttribute('aria-pressed', 'false');
    viewPillTesting.textContent = 'TESTING';
    const setPillToTest = createTestingTabStatus(viewPillTesting);

    // RESULTS — how the runs of every linked repo went.
    const viewPillResults = document.createElement('button');
    viewPillResults.id = 'viewPillResults';
    viewPillResults.type = 'button';
    viewPillResults.className = 'viewPill';
    viewPillResults.setAttribute('role', 'tab');
    viewPillResults.setAttribute('aria-pressed', 'false');
    viewPillResults.textContent = 'RESULTS';

    const viewPillProjects = document.createElement('button');
    viewPillProjects.id = 'viewPillProjects';
    viewPillProjects.type = 'button';
    viewPillProjects.className = 'viewPill';
    viewPillProjects.setAttribute('role', 'tab');
    viewPillProjects.setAttribute('aria-pressed', 'false');
    viewPillProjects.textContent = 'STREAM';

    // The AGENT pill was retired: the blocked-on-you states (ASKING / DRAFTED /
    // STUCK / MOCKUP / REVIEW) now surface on the task row's phase badge and its
    // controls mount in the row's description panel (desktop) or the description-
    // editor modal (touch), so there is no AGENT tab to navigate to. The Agent
    // view is no longer reachable — main.js mounts no container for it and the
    // view switch no longer accepts 'agent'.

    const viewPillStructure = document.createElement('button');
    viewPillStructure.id = 'viewPillStructure';
    viewPillStructure.type = 'button';
    viewPillStructure.className = 'viewPill';
    viewPillStructure.setAttribute('role', 'tab');
    viewPillStructure.setAttribute('aria-pressed', 'false');
    viewPillStructure.textContent = 'STRUCTURE';
    // Same hollow "no-repo" marker as the AGENT pill, shown only while
    // body.agentUnavailable is set — a repo-less project can't be mapped.
    const viewPillStructureMarker = document.createElement('span');
    viewPillStructureMarker.className = 'agentNoRepoMarker';
    viewPillStructureMarker.setAttribute('aria-hidden', 'true');
    viewPillStructure.appendChild(viewPillStructureMarker);

    // UNDERSTANDING — the repo's code book, read as a shelf of chapters. Carries
    // the same no-repo marker as STRUCTURE, since the book needs a routed repo too.
    const viewPillUnderstanding = document.createElement('button');
    viewPillUnderstanding.id = 'viewPillUnderstanding';
    viewPillUnderstanding.type = 'button';
    viewPillUnderstanding.className = 'viewPill';
    viewPillUnderstanding.setAttribute('role', 'tab');
    viewPillUnderstanding.setAttribute('aria-pressed', 'false');
    viewPillUnderstanding.textContent = 'UNDERSTANDING';
    const viewPillUnderstandingMarker = document.createElement('span');
    viewPillUnderstandingMarker.className = 'agentNoRepoMarker';
    viewPillUnderstandingMarker.setAttribute('aria-hidden', 'true');
    viewPillUnderstanding.appendChild(viewPillUnderstandingMarker);

    // The bar's pills in order, the list the arrow keys walk. PIPELINE and TESTING
    // need a routed repo and the Worker, so an offline (no-account) shell has STREAM
    // alone. RESULTS, UNDERSTANDING and STRUCTURE are built but never placed: Menu
    // and the project drawer open them. The first pill is the tab stop until
    // applyActiveView marks the one on screen.
    const viewSwitcherPills = [];
    function fillViewSwitcher() {
        const pills = hasAccount()
            ? [viewPillPipeline, viewPillTesting]
            : [viewPillProjects];
        viewSwitcherPills.splice(0, viewSwitcherPills.length, ...pills);
        viewSwitcher.replaceChildren(...pills);
        pills.forEach(function(pill, i) { pill.setAttribute('tabindex', i === 0 ? '0' : '-1'); });
    }
    fillViewSwitcher();

    viewPillPipeline.addEventListener('click', function() {
        applyActiveView('pipeline');
    });
    viewPillTesting.addEventListener('click', function() {
        applyActiveView('testing');
    });
    viewPillResults.addEventListener('click', function() {
        applyActiveView('results');
    });
    viewPillProjects.addEventListener('click', function() {
        applyActiveView('projects');
    });
    viewPillUnderstanding.addEventListener('click', function() {
        applyActiveView('understanding');
    });
    viewPillStructure.addEventListener('click', function() {
        applyActiveView('structure');
    });

    // ArrowUp drop-in from the view pills into the visible main pane above them
    // lives in viewFocusNav.js (dropFocusIntoMainView).
    viewPillPipeline.addEventListener('keydown', dropFocusIntoMainView);
    viewPillTesting.addEventListener('keydown', dropFocusIntoMainView);
    viewPillResults.addEventListener('keydown', dropFocusIntoMainView);
    viewPillProjects.addEventListener('keydown', dropFocusIntoMainView);

    // Roving-tabindex ArrowLeft/ArrowRight navigation across the view
    // pills. The switcher is an ARIA tablist, so exactly one pill is in the Tab
    // order at a time (tabindex 0) while the others are tabindex -1; ArrowLeft /
    // ArrowRight move focus among them and hand the roving 0 to the newly-focused
    // pill. At either end the key is left to the footer's own handler, which
    // walks between the pills and the version label. The active pill's tabindex is
    // kept in sync by applyActiveView. Enter/Space activation is
    // left to native <button> behaviour, so the click handlers above keep
    // switching views on those keys.
    const { viewSwitcherArrowNav, footBarArrowNav } = createViewSwitcher({ viewSwitcherPills, footVersion });
    foot.addEventListener('keydown', footBarArrowNav);
    viewPillPipeline.addEventListener('keydown', viewSwitcherArrowNav);
    viewPillTesting.addEventListener('keydown', viewSwitcherArrowNav);
    viewPillResults.addEventListener('keydown', viewSwitcherArrowNav);
    viewPillProjects.addEventListener('keydown', viewSwitcherArrowNav);
    viewPillUnderstanding.addEventListener('keydown', viewSwitcherArrowNav);
    viewPillStructure.addEventListener('keydown', viewSwitcherArrowNav);

    // Empty container the structureView module owns at runtime —
    // renderStructureView() fills it with the selected project's repo label and
    // source tree.
    // Toggled via #mainBar's data-view attribute like the other surfaces, so
    // switching views never re-renders the others.
    const structureView = document.createElement('div');
    structureView.id = 'structureView';

    // Empty container the understandingView module owns at runtime —
    // renderUnderstandingView() fills it with the selected project's code-book
    // shelf. Toggled via #mainBar's data-view like the Structure container.
    const understandingView = document.createElement('div');
    understandingView.id = 'understandingView';

    const taskFilterBar = buildTaskFilterBar();

    // The Pipeline view, toggled by #mainBar's data-view like the two containers
    // below. It hears the same count of unrun entries as the Pipeline pill and
    // phone tab, so all three are hooked up before the first applyTaskFilter().
    if (hasAccount()) {
        addDraftCountListener(pipelinePillStatus.setReady);
        addDraftCountListener(setPipelineReady);
        const describeLastRun = function(row) {
            return { prUrl: row.pr_url, prNumber: row.pr_number, reason: stuckReasonText(row) };
        };
        // The projects routed to an enabled inject target, in sidebar order.
        const linkedProjects = function() {
            const targetIds = enabledTargets({ getTargets: getCachedTargets }).map(function(t) { return t.id; });
            return listLogic.listProjectsArray().filter(function(name) {
                return targetIds.includes(listLogic.getProjectTargetId(name));
            });
        };
        // What `list` picks from every one of them.
        const listInLinkedProjects = function(list) {
            return linkedProjects().flatMap(function(name) {
                return list(listLogic.listItems(name)).map(function(item) { return { item: item, project: name }; });
            });
        };
        // The merged tasks waiting for Accept, with the pull request where one is known: an
        // entry run with the whole backlog has no queue row.
        const listReviewTasks = function() {
            return listInLinkedProjects(listReviewItems).map(function(entry) {
                const row = getQueueRowForTodoAnywhere(entry.item.id) || {};
                return Object.assign(entry, {
                    repo: findTargetById(listLogic.getProjectTargetId(entry.project)).repo,
                    prUrl: row.pr_url,
                    prNumber: row.pr_number,
                });
            });
        };
        const pipelineView = createPipelineView({
            getReadyItems: getDraftItems,
            getStuckItems,
            stuckReason: function(item) { return stuckReasonText(getQueueRowForTodo(item.id)); },
            getHeldItems,
            heldInfo: function(item) { return describeLastRun(getQueueRowForTodo(item.id)); },
            getWaitingItems: function() {
                const selected = activeProjectNameForViewer();
                return listInLinkedProjects(listWaitingItems).filter(function(entry) {
                    return entry.project !== selected;
                }).map(function(entry) {
                    return Object.assign(entry, {
                        phase: derivePhase(entry.item, getQueueRowForTodoAnywhere),
                    }, describeLastRun(getQueueRowForTodoAnywhere(entry.item.id)));
                });
            },
            // What Testing lists is accepted there, together with what it replaces.
            getReviewItems: function() {
                const tasks = listReviewTasks();
                const inTesting = listChanges(tasks).flatMap(function(change) {
                    return change.replaces.map(function(task) { return task.item.entryId; }).concat(change.entryId);
                });
                return tasks.filter(function(entry) { return !inTesting.includes(entry.item.entryId); });
            },
            countInTesting: function() {
                return listChanges(listReviewTasks()).filter(function(change) { return change.entryId; }).length;
            },
            openTesting: function() { applyActiveView('testing'); },
            openResults: function() { applyActiveView('results'); },
            readHistory: readRunHistory,
            acceptItems,
            onReadyCount: addDraftCountListener,
            openRunDeck: triggerRunDeck,
            runEntry: runEntryAfterCountdown,
            isRunLocked: isEntryRunBlocked,
            isRunGoing: isProjectRunLocked,
            hasLinkedRepo: function() {
                return !!listLogic.getProjectTargetId(activeProjectNameForViewer());
            },
            openInjectSettings: showInjectSettingsModal,
            getInFlightRuns,
            onQueueChange,
            resolveRunTitle,
            readActiveRun,
            getSelectedProjectName: activeProjectNameForViewer,
            switchProject: navigateToProjectByName,
            isActive: function() { return getActiveView() === 'pipeline'; },
            onRunningChange: function(running) {
                pipelinePillStatus.setRunning(running);
                setPipelineRunning(running);
            },
            getRunRecords: getDisplayRunRecords,
            buildFinishedRow: buildRunRow,
            onRunsChange,
            refreshShippedMarkers: refreshShippedMarkersForProject,
            readyState: function() {
                const targetId = listLogic.getProjectTargetId(activeProjectNameForViewer());
                if (!targetId || !isInjectConfigured()) return 'known';
                if (!targetsLoaded()) return 'loading';
                const target = findTargetById(targetId);
                if (!target) return 'known';
                const read = markerReadState(target.repo);
                if (read === 'failed') return 'failed';
                return read === 'read' ? 'known' : 'loading';
            },
            retryMarkers: function(project) { return refreshShippedMarkersForProject(project, true); },
            openAssistant: openClaudeSheet,
            isAssistantUnavailable: isClaudeUnavailable,
            showAssistantUnavailable: showClaudeUnavailableTooltip,
            getTargets: getCachedTargets,
            reloadTargets: loadInjectTargets,
            targetsReadState,
            targetsLoaded,
            projectsForTarget: function(targetId) {
                return listLogic.listProjectsArray().filter(function(name) {
                    return listLogic.getProjectTargetId(name) === targetId;
                });
            },
            countReady: function(name) { return countReadyItems(listLogic.listItems(name)); },
            hasMarkersForRepo,
            getPresentMarkersForRepo,
            getOpenEntries: function(name) {
                return listLogic.listItems(name).filter(function(item) {
                    return resolveEntryRunState(item.entryId) === 'pending';
                });
            },
            wasNeverStarted: function(item) { return !getQueueRowForEntry(item.entryId); },
            getEntryRow: function(item) { return getQueueRowForEntry(item.entryId); },
            getShippedItems: function(name) {
                return listLogic.listItems(name).filter(function(item) { return !!item.shippedAt; });
            },
            listWaiting: function(name) {
                return listWaitingItems(listLogic.listItems(name)).map(function(item) {
                    const row = getQueueRowForTodoAnywhere(item.id);
                    return {
                        phase: derivePhase(item, getQueueRowForTodoAnywhere),
                        prNumber: row.pr_number,
                        endedAt: row.updated_at,
                    };
                });
            },
            listRepoBuilds,
            listRepoChecks: function(repo) { return listRepoChecks(listReviewTasks(), repo); },
            onTestChecksChange,
            fetchUnattended,
            refreshTargetMarkers: function(target) {
                if (isInjectConfigured()) refreshShippedMarkers(target);
            },
        });
        renderPipelineView = pipelineView.render;
        main2.appendChild(pipelineView.el);

        // Focus mode's Pipeline chip. It counts the selected project's held and stuck
        // entries too, since that project is out of sight behind the overlay.
        setFocusPipelineSource({
            getInFlightRuns,
            onQueueChange,
            resolveRunTitle,
            readActiveRun,
            getWaitingItems: function() {
                return listInLinkedProjects(listWaitingItems).map(function(entry) {
                    return Object.assign(entry, {
                        phase: derivePhase(entry.item, getQueueRowForTodoAnywhere),
                    });
                });
            },
            countReview: function() { return listReviewTasks().length; },
            countReady: function() {
                return linkedProjects().reduce(function(sum, name) {
                    return sum + countReadyItems(listLogic.listItems(name));
                }, 0);
            },
            openPipeline: function() { applyActiveView('pipeline'); },
        });

        const testingView = createTestingView({
            getTasks: listReviewTasks,
            onTasksChange: function(fn) {
                addDraftCountListener(fn);
                onQueueChange(fn);
            },
            acceptTasks: function(ids) {
                const accepted = listLogic.markEntriesReviewed(ids);
                document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));
                return accepted;
            },
            undoAccept: function(ids) {
                listLogic.clearEntriesReviewed(ids);
                document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));
            },
            onCount: function(n) {
                setPillToTest(n);
                setToTest(n);
            },
            isActive: function() { return getActiveView() === 'testing'; },
        });
        renderTestingView = testingView.render;
        main2.appendChild(testingView.el);

        const resultsView = createResultsView({
            getTargets: getCachedTargets,
            targetsLoaded,
            reloadTargets: loadInjectTargets,
            readHistory: readRunHistory,
            isActive: function() { return getActiveView() === 'results'; },
            openInjectSettings: showInjectSettingsModal,
            openPipeline: function() { applyActiveView('pipeline'); },
        });
        renderResultsView = resultsView.render;
        main2.appendChild(resultsView.el);
    }
    main2.appendChild(structureView);
    main2.appendChild(understandingView);

    // Stream's search over every project. A result opens its task as a tap on the
    // task's row does, once its project is the selected one.
    streamSearch = createStreamSearch({
        host: main2,
        getTasks: function() {
            return listLogic.listProjectsArray().flatMap(function(name) {
                return listLogic.listItems(name).map(function(item) { return { item: item, project: name }; });
            });
        },
        openTask: function(item, project) {
            if (project !== selectedProjectForView()) navigateToProjectByName(project);
            if (isMobileViewport()) openDescEditorForTodoId(item.id);
            else reopenDetailForTodoId(item.id);
        },
        getOpenTaskId: function() { return isMobileViewport() ? null : getOpenDetailTodoId(); },
        // With the clock band there is room for the field itself (style.css).
        isCompact: function() {
            const hasBand = document.documentElement.classList.contains('clockBand') && window.innerWidth >= 600;
            return isMobileViewport() && !hasBand;
        },
        onListBack: applyTaskFilter,
    });
    main2.appendChild(streamSearch.el);
    // Notes typed in the detail pane can bring or take a result. These are the events
    // the task takes them over on.
    descDetailPane.addEventListener('keyup', streamSearch.refresh);
    descDetailPane.addEventListener('focusout', streamSearch.refresh);

    const streamProjectsBtn = buildStreamProjectsBtn(activateProjectPicker);
    main2.appendChild(streamProjectsBtn);
    main2.appendChild(mobileProjHeader);
    // Status filter pills (ALL / Active / Ideas) sit above the list — below the
    // mobile project header, above the compose row inside #mainList. Built once
    // here and never cleared by the list's rebuild cycles; the render paths in
    // toDoRow.js call applyTaskFilter() after each rebuild to refresh counts and
    // row visibility.
    main2.appendChild(taskFilterBar);
    main2.appendChild(streamSearch.resultsEl);
    main2.appendChild(mainList);
    applyTaskFilter();
    // Offline devices keep tasks in this browser only — a quiet reminder row
    // at the top of the list asks for a periodic export. Mounted on every
    // boot: the shell is built behind the sign-in gate before the visitor
    // picks offline, and each refresh checks the access mode itself.
    mountBackupNudge(mainList);

    // Arrow-key nav for the status/sort filter bar, making it a two-way stop
    // between the top bar and the todo list. A focused control on that row
    // (a desktop phase pill, the mobile cycle pill, Accept all, the run deck
    // button, or a Sort trigger) escapes up to the top bar's first control on
    // ArrowUp and drops into the todo list on ArrowDown — reusing the same
    // list-only target the intra-list ArrowUp already agrees on. Delegated
    // on main2 because the desktop Sort trigger (#taskSortBtn) lives in the
    // sibling #bulkDescActions overlay, not in the bar. Its selector list must
    // stay identical to the Left/Right handler's below. Gated to PROJECTS (the
    // only view where the bar is visible), and stopPropagation keeps the
    // document-level todo arrow handler from also firing and clobbering the
    // focus we place.
    main2.addEventListener('keydown', function (e) {
        const isUp = e.key === 'ArrowUp';
        const isDown = e.key === 'ArrowDown';
        if (!isUp && !isDown) return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        if (getActiveView() !== 'projects') return;
        const control = e.target && e.target.closest &&
            e.target.closest('.taskPhaseFilterPill, .taskCyclePill, .taskFilterSeg, .taskAcceptAllBtn, .taskRunDeckBtn, #taskSortBtn, #taskSortBtnMobile');
        if (!control) return;
        const target = isUp
            ? firstFocusableInTopBar()
            : firstFocusableInActiveMainView();
        // With no top bar (below 1024px) ArrowUp stops here rather than falling
        // through to the todo rows.
        if (!target && !isUp) return;
        e.preventDefault();
        e.stopPropagation();
        if (target) target.focus();
    });

    // Left/Right roving focus between the status filter control and the Sort
    // trigger. Like the ArrowUp/Down stop above, this listener sits on main2,
    // the shared parent of #taskFilterBar and the #bulkDescActions overlay, to
    // reach a focused control on either side. Gated exactly like the
    // vertical handler — modifier-free, PROJECTS view only, no open
    // modal/popover — and only acts when a real filter/sort control is focused,
    // so Left/Right in the new-task input is left alone. Only the two horizontal
    // arrows are intercepted, so Enter/Space (activate) and the click-to-cycle /
    // click-to-open behaviours are untouched; preventDefault/stopPropagation
    // fire only on a real move so the document todo-arrow handler can't clobber
    // the focus we place. taskFilterArrowTarget clamps at both ends (no wrap).
    main2.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        if (getActiveView() !== 'projects') return;
        const control = e.target && e.target.closest &&
            e.target.closest('.taskPhaseFilterPill, .taskCyclePill, .taskFilterSeg, .taskAcceptAllBtn, .taskRunDeckBtn, #taskSortBtn, #taskSortBtnMobile');
        if (!control) return;
        const target = taskFilterArrowTarget(control, e.key);
        if (!target) return;
        e.preventDefault();
        e.stopPropagation();
        target.focus();
    });

    // ── mobile drawer close (X) button ──
    // Adds an explicit dismiss affordance to the sidebar drawer at the
    // ≤1023px breakpoint so the modal-style three-way close vocabulary
    // (X button, backdrop tap, Escape) is fully covered. Hidden on
    // desktop via CSS — the sidebar there is a persistent rail/full
    // pane, not a modal drawer.
    const mobileSidebarClose = document.createElement('button');
    mobileSidebarClose.id   = 'mobileSidebarClose';
    mobileSidebarClose.type = 'button';
    mobileSidebarClose.setAttribute('aria-label', 'Close projects drawer');
    mobileSidebarClose.innerHTML = '×';
    sideTitle.appendChild(mobileSidebarClose);

    // Bulk description control — single toggle anchored to the right end of
    // the top add-task row. Lives as an absolutely-positioned overlay inside
    // #mainBar so the list can scroll beneath it without dragging the button
    // along. Clicks are dispatched to each row's own #descToggle so the
    // per-row switcher state in wireDescToggle stays in sync with the DOM.
    //
    // The per-project "Sort by due" toggle rides in the same wrapper to
    // the LEFT of Expand All; it persists on the project record via
    // listLogic and re-renders the active project's rows on flip.
    // Task-list controls overlay anchored at the top-right of the list. Hosts
    // the Sort dropdown (None / Due date / Status). Hidden on mobile via CSS —
    // the drawer's "Expand all descriptions" toggle owns that surface there.
    const bulkDescActions = document.createElement('div');
    bulkDescActions.id = 'bulkDescActions';

    // ── Sort dropdown ──
    // Replaces the former per-project "Sort by due" checkbox and the "Expand
    // All" button. The choice is GLOBAL across projects (prefs todoapp_taskSort)
    // and a pure render concern: selecting a sort reorders the visible rows
    // only — the manual `pos` order is never touched, so picking None restores
    // the hand-arranged order. The menu reuses the #projContextMenu /
    // #settingsMenu visual vocabulary and closes three ways (item select,
    // outside click, Escape).
    const TASK_SORT_OPTIONS = [
        { key: 'none',   label: 'None' },
        { key: 'due',    label: 'Due date' },
        { key: 'status', label: 'Status', subtitle: 'In Progress · Active' },
    ];

    const taskSortBtn = document.createElement('button');
    taskSortBtn.type = 'button';
    taskSortBtn.id = 'taskSortBtn';
    taskSortBtn.className = 'bulkDescBtn taskSortBtn';
    taskSortBtn.setAttribute('aria-haspopup', 'menu');
    taskSortBtn.setAttribute('aria-expanded', 'false');
    const taskSortBtnLabel = document.createElement('span');
    taskSortBtnLabel.className = 'bulkDescLabel';
    const taskSortBtnCaret = document.createElement('span');
    taskSortBtnCaret.className = 'bulkDescCaret';
    taskSortBtnCaret.textContent = '▾';
    taskSortBtnCaret.setAttribute('aria-hidden', 'true');
    taskSortBtn.appendChild(taskSortBtnLabel);
    taskSortBtn.appendChild(taskSortBtnCaret);
    bulkDescActions.appendChild(taskSortBtn);
    main2.appendChild(bulkDescActions);

    // ── Mobile Sort trigger ──
    // The desktop Sort dropdown lives in #bulkDescActions, which is
    // display:none at the mobile breakpoint — leaving phones with no way to
    // change the task sort after the Expand-All→Sort refactor. This compact
    // trigger rides at the right end of the status-filter row (#taskFilterBar),
    // opposite the status filter tabs and separated from them by a vertical
    // divider, and is shown ONLY where #bulkDescActions is hidden (CSS-gated to
    // the mobile breakpoint), so exactly one Sort trigger is ever visible. On
    // mobile it opens a bottom SHEET (#taskSortSheet) rather than the desktop
    // dropdown, but drives the same getTaskSort/setTaskSort/applyTaskSortChoice/
    // syncTaskSortButton machinery, so desktop and mobile share one sort state.
    // Two-line on mobile: a "⇅ Sort" top line plus the current sort label
    // beneath it (green when a sort is active, dimmed "None" otherwise). The
    // desktop #taskSortBtn keeps its own inline label. An aria-label (kept
    // current by syncTaskSortButton) names the control + active sort.

    // Thin vertical divider between the three filter segments and the Sort
    // trigger. Mobile-only (CSS-gated). It sits at the far RIGHT of the filter
    // bar as its own bordered chip (see the mount below), no longer
    // fused into the segmented surface.
    const mobileSortBtn = document.createElement('button');
    mobileSortBtn.type = 'button';
    mobileSortBtn.id = 'taskSortBtnMobile';
    mobileSortBtn.className = 'bulkDescBtn taskSortBtn taskSortBtnMobile';
    mobileSortBtn.setAttribute('aria-haspopup', 'dialog');
    mobileSortBtn.setAttribute('aria-expanded', 'false');
    // Icon-only trigger: a single ⇅ sort glyph (no "Sort" word, no current-sort
    // label line). The glyph carries its own font-size so it survives the
    // ≤420px .bulkDescBtn font-size:0 label collapse. When a sort other than
    // None is active the glyph itself tints accent purple (CSS-gated on the
    // button's data-sort) — the old corner dot read as a notification badge and
    // was retired in favour of tinting the icon.
    const mobileSortBtnGlyph = document.createElement('span');
    mobileSortBtnGlyph.className = 'taskSortBtnMobileGlyph';
    mobileSortBtnGlyph.textContent = '⇅';
    mobileSortBtnGlyph.setAttribute('aria-hidden', 'true');
    mobileSortBtn.appendChild(mobileSortBtnGlyph);

    // Mount the Sort trigger directly onto the filter bar (not into the
    // segmented control) so hiding the segmented control on the mobile
    // breakpoint doesn't also hide Sort — the mobile block pushes it to the
    // row's far edge with margin-left:auto. The trigger stays display:none on
    // desktop (the #bulkDescActions overlay owns Sort there), so exactly one
    // Sort trigger is ever visible.
    const mobileSortHost = taskFilterBar;
    // ── Mobile refresh chip ──
    // Standalone (installed) mode has no browser chrome, so there is no way to
    // reload the app short of force-quitting it. This chip restores plain Safari
    // refresh semantics: a single tap re-runs window.location.reload(), with no
    // confirmation (Safari has none) — in-flight unsaved input is lost by design,
    // exactly as a browser refresh would.
    //
    // It joins the filter bar's RIGHT CLUSTER, appended before the Sort trigger
    // so the cluster reads blocked-count chip → refresh → Sort. That order is
    // load-bearing for the layout: the blocked chip's `margin-left: auto` is what
    // absorbs the bar's free space and anchors everything after it to the right
    // edge, so the refresh chip must sit between the chip and Sort to travel with
    // them. Mounted unconditionally (the bar is shared across breakpoints and
    // relocated by desktopHeaderPlacement.js) and gated by CSS, mirroring
    // #taskSortBtnMobile: display:none at base, revealed only in the ≤1023px
    // block. Visibility, not mounting, is the breakpoint gate.
    //
    // HARD BOUNDARY: this is a plain reload ONLY. It never messages the service
    // worker, never calls skipWaiting, and never touches the update-pill flow in
    // index.js / mobileUpdatePill.js — the update pill remains the sole path that
    // activates a waiting worker.
    const taskRefreshBtn = buildTaskRefreshBtn();
    mobileSortHost.appendChild(taskRefreshBtn);
    mobileSortHost.appendChild(mobileSortBtn);

    function taskSortButtonText(key) {
        if (key === 'due') return 'Sort: Due';
        if (key === 'status') return 'Sort: Status';
        return 'Sort';
    }

    function rerenderActiveProjectRows() {
        const activeName = activeProjectName();
        if (!activeName) return;
        const mainListDiv = document.getElementById('mainList');
        if (!mainListDiv) return;
        while (mainListDiv.firstChild) mainListDiv.removeChild(mainListDiv.firstChild);
        addAllToDo_DOM(listLogic.listItems(activeName), activeName);
    }

    // Shared three-affordance dismiss wiring for CLAUDE.md's modal rule (close
    // on Escape, backdrop click, and an explicit close control) plus focus
    // restoration on close. Consolidates the previously hand-rolled copies for
    // the task-sort dropdown, the task-sort bottom sheet, and the settings modal
    // so the three-way-dismiss contract can't silently drift between them. Every
    // affordance is optional: backdrop-style sheets/modals pass closeBtn +
    // backdrop, while the anchored dropdown passes only onClose + restoreFocusTo
    // and keeps its own outside-click / resize / scroll dismissal alongside.
    // onClose runs the caller's teardown at most once; restoreFocusTo (an
    // element or a function returning one) is focused afterwards when it is
    // still focusable and in the document. Returns { close, removeKeydown }:
    // close() is the guarded close the wired affordances share (call it from an
    // extra affordance such as a menu item), and removeKeydown() detaches the
    // capture-phase Escape listener from a caller's own teardown path, for hide
    // functions (the dropdown/sheet) that are also reachable without close().
    function wireDismissable(options) {
        const onClose = options.onClose;
        const closeBtn = options.closeBtn;
        const backdrop = options.backdrop;
        const restoreFocusTo = options.restoreFocusTo;
        const preventDefaultOnEscape = options.preventDefaultOnEscape;
        let closed = false;

        function removeKeydown() {
            document.removeEventListener('keydown', onKeydown, true);
        }

        function close() {
            if (closed) return;
            closed = true;
            removeKeydown();
            onClose();
            if (restoreFocusTo) {
                const target = typeof restoreFocusTo === 'function'
                    ? restoreFocusTo()
                    : restoreFocusTo;
                if (target && typeof target.focus === 'function' && document.contains(target)) {
                    try { target.focus(); } catch (_) { /* focus is best-effort */ }
                }
            }
        }

        function onKeydown(event) {
            if (event.key === 'Escape') {
                if (preventDefaultOnEscape) event.preventDefault();
                event.stopPropagation();
                close();
            }
        }

        document.addEventListener('keydown', onKeydown, true);
        if (closeBtn) closeBtn.addEventListener('click', close);
        if (backdrop) {
            backdrop.addEventListener('click', function(event) {
                if (event.target === backdrop) close();
            });
        }

        return { close: close, removeKeydown: removeKeydown };
    }

    // Whichever Sort trigger is currently on-screen anchors the menu and is
    // exempted from the outside-click dismissal. offsetParent is null for a
    // display:none element, so this resolves to the desktop overlay button on
    // wide layouts and the filter-row button on mobile.
    function activeSortTrigger() {
        if (mobileSortBtn.offsetParent !== null) return mobileSortBtn;
        return taskSortBtn;
    }

    function onTaskSortOutsideClick(event) {
        const menu = document.getElementById('taskSortMenu');
        if (!menu) return;
        if (menu.contains(event.target) ||
            taskSortBtn.contains(event.target) ||
            mobileSortBtn.contains(event.target)) return;
        hideTaskSortMenu();
    }

    function applyTaskSortChoice(key) {
        setTaskSort(key);
        syncTaskSortButton();
        // Re-render so the new order lands, then re-apply the status filter so
        // its hide-class settles on the now-correctly-ordered rows.
        rerenderActiveProjectRows();
        applyTaskFilter();
    }

    function toggleTaskSortMenu(event) {
        event.stopPropagation();
        if (document.getElementById('taskSortMenu')) {
            hideTaskSortMenu();
        } else {
            showTaskSortMenu();
        }
    }

    function toggleTaskSortSheet(event) {
        event.stopPropagation();
        if (document.getElementById('taskSortSheetBackdrop')) {
            hideTaskSortSheet();
        } else {
            showTaskSortSheet();
        }
    }

    // The five sort-surface functions were extracted into taskSort.js (a
    // behaviour-preserving move). The factory closes over the DOM triggers, the
    // sort get/label helpers, TASK_SORT_OPTIONS, the shared dismiss wiring, and
    // the two callbacks that reach back into this cluster (applyTaskSortChoice,
    // onTaskSortOutsideClick — both defined above, hoisted). The returned
    // functions are destructured so every call site below reads unchanged.
    const taskSort = createTaskSort({
        getTaskSort,
        taskSortButtonText,
        taskSortBtnLabel,
        taskSortBtn,
        mobileSortBtn,
        TASK_SORT_OPTIONS,
        wireDismissable,
        activeSortTrigger,
        applyTaskSortChoice,
        onTaskSortOutsideClick,
    });
    const {
        syncTaskSortButton,
        hideTaskSortMenu,
        showTaskSortMenu,
        hideTaskSortSheet,
        showTaskSortSheet,
    } = taskSort;
    syncTaskSortButton();

    taskSortBtn.addEventListener('click', toggleTaskSortMenu);
    mobileSortBtn.addEventListener('click', toggleTaskSortSheet);

    // ── bulk description expand/collapse state ──
    // Formerly owned by the on-screen "Expand All" button (retired in favour of
    // the Sort dropdown). The state now lives here as a module-scoped flag so
    // the two remaining entry points — the Ctrl+Enter chord and the mobile
    // drawer's "Expand all descriptions" toggle — share one source of truth.
    let bulkDescExpanded = false;
    function isBulkDescExpanded() {
        return bulkDescExpanded;
    }
    function toggleBulkDescriptions() {
        bulkDescExpanded = !bulkDescExpanded;
        if (bulkDescExpanded) expandAllDescriptions();
        else collapseAllDescriptions();
        return bulkDescExpanded;
    }

    // Desktop header consolidation — relocate the workspace pill
    // (#mobileProjHeader) and its open/done counts (#mobileProjStats) into the
    // top header (#navBar) at desktop widths, and return them to the stacked
    // project header inside #mainBar at mobile widths. The nodes are MOVED, not
    // duplicated, so their event wiring (drawer open on tap, ‹ › carousel,
    // swipe-to-navigate) and the single updateMobileProjHeader writer that
    // drives the counts all survive the move. Idempotent: a no-op when the
    // nodes already sit in the container matching the current breakpoint, so it
    // is safe to call on every resize. At desktop the pill + counts are inserted
    // just before #pomodoroToggle, the first of the header's right-hand controls.
    const { placeDesktopHeader } = createDesktopHeaderPlacement({
        nav,
        main2,
        pomodoroToggle,
        mobileProjHeader,
        mobileProjStats,
        mobileProjMain,
        taskFilterBar,
    });
    placeDesktopHeader();
    window.addEventListener('resize', placeDesktopHeader);

    function activeProjectName() {
        const selected = document.querySelector('.selectedProject');
        if (!selected) return '';
        const projInput = selected.querySelector('#projInput');
        return projInput ? (projInput.value || '').trim() : '';
    }

    // ── STACK mobile drawer settings entry + footer ──
    // The drawer's previous always-visible View / Appearance toggle rows
    // (Show completed, Expand all descriptions, Dark theme, Companion
    // ghost) reclaimed ~200px of vertical space. They now live behind a
    // single "Settings" button at the bottom of #sidebarBottom which
    // opens a modal grouping the same four toggles under VIEW and
    // APPEARANCE sub-headers. Each toggle preserves its original label,
    // state source, and click handler — only the rendering location
    // moves. The drawer footer (version label + project count) remains
    // visible in the sidebar, sitting beneath the Settings button.
    // Expand all descriptions — mirrors the bulk desc toggle in the main
    // column header. Routing through the button's click keeps the
    // .expanded class + Expand/Collapse label flip in one place. The
    // drawer-row factories (createDrawerToggleRow / createDrawerInfoRow /
    // createDrawerActionRow) and the other three toggle builders now live
    // in drawerRows.js; this builder stays here because it closes over the
    // main-local isBulkDescExpanded / toggleBulkDescriptions helpers.
    function buildExpandAllToggle() {
        return createDrawerToggleRow(
            'Expand all descriptions',
            function() { return isBulkDescExpanded(); },
            function() { toggleBulkDescriptions(); }
        );
    }

    // Companion ghost — the builder lives in drawerRows.js; it needs the
    // main-local applyCompanionGhostPreference (which mirrors the enabled
    // flag onto the body class), so we supply it here while keeping the
    // zero-arg call site unchanged.
    function buildCompanionToggle() {
        return buildCompanionToggleRow(applyCompanionGhostPreference);
    }

    // The phone's way to the views that have no tab with an account.
    const drawerViewBtns = document.createElement('div');
    drawerViewBtns.id = 'drawerViewBtns';
    const drawerViewBtnList = [
        ['drawerStreamBtn', 'Stream', 'projects'],
        ['drawerResultsBtn', 'Results', 'results'],
        ['drawerUnderstandingBtn', 'Understanding', 'understanding'],
        ['drawerStructureBtn', 'Structure', 'structure'],
    ].map(function([id, label, view]) {
        const btn = document.createElement('button');
        btn.id = id;
        btn.type = 'button';
        btn.className = 'drawerViewBtn';
        btn.dataset.view = view;
        btn.textContent = label;
        btn.addEventListener('click', function() {
            closeSidebar();
            applyActiveView(view);
        });
        return btn;
    });
    drawerViewBtns.append(...drawerViewBtnList);
    function syncDrawerViewBtns() {
        drawerViewBtnList.forEach(function(btn) { btn.hidden = !hasAccount(); });
    }

    // The tabs and the drawer's view buttons for the access mode as it is now. Set here for
    // the launch to run again: the shell is built behind the sign-in gate, before
    // the visitor picks offline.
    syncViewBarsToAccess = function() {
        fillViewSwitcher();
        fillTabBar();
        syncDrawerViewBtns();
    };
    syncDrawerViewBtns();

    const drawerSettingsBtn = document.createElement('button');
    drawerSettingsBtn.id = 'drawerSettingsBtn';
    drawerSettingsBtn.type = 'button';
    drawerSettingsBtn.setAttribute('aria-haspopup', 'dialog');
    drawerSettingsBtn.setAttribute('aria-expanded', 'false');

    const drawerSettingsBtnLabel = document.createElement('span');
    drawerSettingsBtnLabel.className = 'drawerSettingsBtnLabel';
    drawerSettingsBtnLabel.textContent = 'Settings';
    drawerSettingsBtn.appendChild(drawerSettingsBtnLabel);

    // Mobile-chrome service-worker update cue — the desktop footer's
    // #footVersion dot is hidden at ≤1023px, so the mobile gear/settings
    // entry point picks up an equivalent dot via the .hasUpdate class.
    // Mirrors the #changelogDot pattern on #footVersion. The dot is
    // painted by CSS; this element just exists so the class hook has
    // somewhere to apply paint. Toggled in lockstep with the same
    // appUpdateAvailable event the Settings modal listens for.
    const drawerSettingsBtnUpdateDot = document.createElement('span');
    drawerSettingsBtnUpdateDot.id = 'drawerSettingsBtnUpdateDot';
    drawerSettingsBtnUpdateDot.className = 'drawerSettingsBtnUpdateDot';
    drawerSettingsBtnUpdateDot.setAttribute('aria-hidden', 'true');
    drawerSettingsBtn.appendChild(drawerSettingsBtnUpdateDot);

    function refreshDrawerSettingsBtnUpdateCue() {
        if (hasPendingUpdate()) {
            drawerSettingsBtn.classList.add('hasUpdate');
            drawerSettingsBtn.setAttribute('data-has-update', 'true');
        } else {
            drawerSettingsBtn.classList.remove('hasUpdate');
            drawerSettingsBtn.removeAttribute('data-has-update');
        }
    }
    // Initial paint covers the rare second-load case where the worker
    // was already waiting at register-time and the event fired before
    // this listener was attached.
    refreshDrawerSettingsBtnUpdateCue();
    document.addEventListener('appUpdateAvailable', refreshDrawerSettingsBtnUpdateCue);

    // Lower-center mobile update-reload pill (see mobileUpdatePill.js). The
    // controller owns its own single-instance state; we hand it the three
    // collaborators it needs by injection.
    const { showMobileUpdatePill, removeMobileUpdatePill } = createMobileUpdatePill({
        isMobile,
        hasPendingUpdate,
        applyPendingUpdate,
    });

    // Surface on the update-available event, remove when the update is
    // applied from any surface, and check once at mount for the case where
    // the worker was already waiting before this wiring ran.
    document.addEventListener('appUpdateAvailable', showMobileUpdatePill);
    document.addEventListener('appUpdateApplied', removeMobileUpdatePill);
    showMobileUpdatePill();

    // Wrap the Settings button so flex centering can apply to the wrap
    // without rearranging the footer sibling inside #sidebarBottom.
    const drawerSettingsBtnWrap = document.createElement('div');
    drawerSettingsBtnWrap.id = 'drawerSettingsBtnWrap';
    drawerSettingsBtnWrap.appendChild(drawerViewBtns);
    drawerSettingsBtnWrap.appendChild(drawerSettingsBtn);

    const drawerFooter = document.createElement('div');
    drawerFooter.id = 'drawerFooter';
    const drawerFooterVersion = document.createElement('span');
    drawerFooterVersion.id = 'drawerFooterVersion';
    drawerFooterVersion.textContent = 'v1.1';
    const drawerFooterCount = document.createElement('span');
    drawerFooterCount.id = 'drawerFooterCount';
    drawerFooterCount.textContent = '0 projects';
    drawerFooter.appendChild(drawerFooterVersion);
    drawerFooter.appendChild(drawerFooterCount);

    sidebarBottom.appendChild(drawerSettingsBtnWrap);
    sidebarBottom.appendChild(drawerFooter);

    function refreshDrawerProjectCount() {
        const count = listLogic.listProjectsArray().length;
        drawerFooterCount.textContent = count + (count === 1 ? ' project' : ' projects');
    }

    function refreshDrawerSections() {
        // The four toggles now live inside the Settings modal which builds
        // its rows from scratch on every open, so per-toggle refresh calls
        // here would refresh detached buttons. The drawer footer's project
        // count is the only piece that still needs syncing on drawer open.
        refreshDrawerProjectCount();
        // Re-arrange rows under their folder headers so every open is current.
        syncSidebarFolders();
    }
    refreshDrawerProjectCount();

    // Settings modal — three-way close (X button, backdrop, Escape) per
    // CLAUDE.md. Lives in the same DOM at all viewports but only reachable
    // via #drawerSettingsBtn, which is itself drawer-bound and therefore
    // mobile-only via CSS. Behaviour-preserving extraction into
    // settingsModal.js: the two main-local toggle builders, wireDismissable,
    // the #drawerSettingsBtn node, and the top-level view/import/seed helpers
    // are injected (defined in this scope, so importing them back would cycle);
    // everything else the modal uses is imported directly by the module.
    const { showSettingsModal } = createSettingsModal({
        buildExpandAllToggle,
        buildCompanionToggle,
        wireDismissable,
        drawerSettingsBtn,
        applyActiveView,
        rebuildAfterImport,
        seedSampleTodosIntoActiveProjectIfEmpty,
    });

    drawerSettingsBtn.addEventListener('click', function() {
        showSettingsModal();
    });

    // ── sidebar toggle logic ──
    function isMobile() { return window.innerWidth < 1024; }

    // The projects sidebar is an overlay drawer at every breakpoint. open /
    // close / state all key off the `sidebar-open` class on #sideBar plus the
    // #sidebarOverlay backdrop — the same mechanism the mobile drawer has
    // always used, now unified across desktop too (no more persistent rail /
    // full column). Behaviour-preserving extraction into sidebarDrawer.js: the
    // two DOM nodes and refreshDrawerSections are passed directly; the
    // spinner-poll helpers are created later in this scope, so they are passed
    // as thunks and resolved lazily at open/close time (as the originals were).
    const { openSidebar, closeSidebar } = createSidebarDrawer({
        main1,
        sidebarOverlay,
        refreshDrawerSections,
        startDrawerSpinnerPoll: () => startDrawerSpinnerPoll(),
        stopDrawerSpinnerPoll: () => stopDrawerSpinnerPoll(),
    });

    function sidebarIsOpen() {
        return main1.classList.contains('sidebar-open');
    }

    // The hamburger slides the overlay drawer in/out at every breakpoint.
    sidebarToggle.addEventListener('click', function() {
        sidebarIsOpen() ? closeSidebar() : openSidebar();
    });

    sidebarOverlay.addEventListener('click', closeSidebar);

    // X-button close inside the drawer header. Mirrors the backdrop click
    // and the Escape handler below so the drawer satisfies CLAUDE.md's
    // three-way modal close vocabulary at all breakpoints.
    mobileSidebarClose.addEventListener('click', function() {
        closeSidebar();
        sidebarToggle.focus();
    });

    // Escape closes the drawer, completing the modal close vocabulary
    // (X button, backdrop tap, Escape). Capture phase so an open drawer
    // always wins over downstream Escape handlers (which would otherwise
    // consume the keystroke for popovers and modals mounted underneath the
    // drawer's backdrop). Bails when another modal/popover is already open so
    // its own Escape handling owns the keystroke. The drawer exists at every
    // breakpoint now, so there is no desktop bail.
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Escape') return;
        if (!sidebarIsOpen()) return;
        if (isAnyModalOrPopoverOpen()) return;
        e.preventDefault();
        e.stopPropagation();
        closeSidebar();
        sidebarToggle.focus();
    }, true);

    // STACK browse-and-decide: tapping a project row in the mobile drawer
    // updates the active project but deliberately keeps the drawer open so
    // the user can compare projects side by side. The drawer dismisses only
    // through the three-way close vocabulary (X button, backdrop, Escape).

    // Clear todo-active on all rows when clicking outside any todo row
    // and collapse any rows that were auto-expanded into mobile-read mode
    // by a tap (data-mobile-read="true"). Mobile-read collapse must respect
    // the descSibling — tapping inside the description input should not
    // collapse the row out from under the user mid-edit; only a tap that
    // lands outside both the row and its description triggers collapse.
    document.addEventListener('click', function(e) {
        const insideRow = e.target.closest('#toDoChild');
        const insideDesc = e.target.closest('#descSibling');
        const insideStats = e.target.closest('#statsSibling');
        if (!insideRow && !insideStats) {
            document.querySelectorAll('#toDoChild.todo-active').forEach(function(el) {
                el.classList.remove('todo-active');
            });
        }
        if (!insideRow && !insideDesc && !insideStats) {
            document.querySelectorAll('#toDoChild[data-mobile-read="true"]').forEach(function(el) {
                const dt = el.querySelector('#descToggle');
                if (dt && dt.classList.contains('open')) {
                    dt.click();
                }
            });
        }
    });

    // Global "Ctrl+Enter" (or Cmd+Enter) shortcut — toggle inline descriptions
    // on every open task at once. Routed through toggleBulkDescriptions() so the
    // chord and the mobile drawer's "Expand all descriptions" toggle share one
    // expand/collapse state (the on-screen Expand All button was retired in
    // favour of the Sort dropdown).
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Enter') return;
        if (!(e.ctrlKey || e.metaKey)) return;
        if (e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        if (streamSearch.isShowing()) return;
        toggleBulkDescriptions();
        e.preventDefault();
    });

    // Global "Ctrl+Backspace" (or Cmd+Backspace) shortcut — toggle the
    // sidebar exactly the way the hamburger does, so the whole chrome stays
    // reachable from the keyboard. Routed through `sidebarToggle.click()`
    // so the chord drives the unified overlay drawer at all breakpoints,
    // staying in lockstep with the on-screen control. Skipped while focus is
    // inside an editable
    // surface so Ctrl+Backspace still deletes the previous word while
    // typing in task titles or descriptions. The preventDefault below stops
    // the browser's default "go back" gesture from firing when we consume
    // the chord.
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Backspace') return;
        if (!(e.ctrlKey || e.metaKey)) return;
        if (e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
        sidebarToggle.click();
        e.preventDefault();
    });

    // Global "?" shortcut — open the help modal. Same guards as the "n"
    // shortcut: skip while typing in a text-entry surface or while another
    // modal/popover already has the user's attention. Modifier keys are
    // ignored so Shift+/ (which produces "?") still triggers, while the
    // browser's own Cmd-? / Ctrl-? bindings remain untouched.
    document.addEventListener('keydown', function(e) {
        if (e.key !== '?') return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
        if (isAnyModalOrPopoverOpen()) return;
        showHelpModal();
        e.preventDefault();
    });

    // Global "Ctrl+Delete" (or Cmd+Delete) shortcut — toggle the description
    // panel of the currently active todo row. Resolves the active row from
    // focus (preferred) and falls back to the `.todo-active` marker the
    // arrow-nav handler maintains. Skips the placeholder (its descToggle is
    // hidden via display:none). Chord-style means we don't need the typing-
    // surface guard — toggling a description while editing the title is a
    // feature, not a hazard. The bare `Delete` (no Ctrl) still routes to the
    // arrow-nav handler's confirm-delete path; that handler bails when any
    // modifier is held, so the two never collide.
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Delete') return;
        if (!(e.ctrlKey || e.metaKey)) return;
        if (e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        if (streamSearch.isShowing()) return;
        const ae = document.activeElement;
        let row = (ae && ae.closest) ? ae.closest('#toDoChild') : null;
        if (!row) {
            const mainListDiv = document.getElementById('mainList');
            if (mainListDiv) row = mainListDiv.querySelector('#toDoChild.todo-active');
        }
        if (!row) return;
        const descToggle = row.querySelector('#descToggle');
        if (!descToggle) return;
        if (descToggle.style.display === 'none') return; // placeholder row
        descToggle.click();
        e.preventDefault();
    });

    // ArrowLeft / ArrowRight cross-pane focus shortcuts. Left jumps focus to
    // the active project's rail icon; right jumps focus to the visible new-
    // task input (empty-state input when the project is empty, otherwise the
    // blank placeholder `#toDoInput`). Bails when focus is already inside an
    // editable input/textarea/contentEditable so the arrow keys still move
    // the caret while the user is typing — the shortcut only fires when
    // focus is on the body, on a project rail icon, or on any non-editable
    // element (e.g. a committed todo row in nav mode).
    //
    // Exception: ArrowLeft also fires when focus is in a placeholder new-task
    // input (the blank `#toDoInput` row or `#emptyStateInput`) AND the caret
    // is at position 0 with no selection. Lets the user "back out" of an
    // empty/just-started new-task field into the projects column without
    // first having to tab or click away.
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        // Gated to the Projects view. The Inbox view does not need these
        // cross-pane shortcuts — the sidebar is the same projects column
        // either way, but the right side has no new-task input to receive
        // ArrowRight.
        if (getActiveView() !== 'projects') return;
        if (streamSearch.isShowing()) return;
        const ae = document.activeElement;
        const isInputLike = !!(ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable));

        let allowFromPlaceholder = false;
        if (isInputLike && e.key === 'ArrowLeft' && ae.tagName === 'INPUT') {
            const atStart = ae.selectionStart === 0 && ae.selectionEnd === 0;
            if (atStart) {
                if (ae.id === 'emptyStateInput') {
                    allowFromPlaceholder = true;
                } else if (ae.id === 'toDoInput') {
                    const row = ae.closest && ae.closest('#toDoChild');
                    if (row && row.querySelector('#addGlyph')) allowFromPlaceholder = true;
                }
            }
        }
        if (isInputLike && !allowFromPlaceholder) return;

        if (e.key === 'ArrowLeft') {
            const target = document.querySelector('#projChild.selectedProject') ||
                           document.querySelector('#projChild');
            if (!target) return;
            target.focus();
            e.preventDefault();
            return;
        }
        focusBlankToDoInput();
        e.preventDefault();
    });

    // Delegated keyboard nav on the projects sidebar — only fires while a
    // project row itself has focus (i.e. the user arrived via ArrowLeft or
    // by clicking a rail icon). When focus is inside the row's `#projInput`
    // (rename mode), we skip so the existing input keydown logic owns
    // Enter/Arrow behavior.
    sideMain.addEventListener('keydown', function(e) {
        const row = e.target.closest('#projChild');
        if (!row) return;
        if (e.target !== row) return; // focus is in #projInput, leave alone
        if (e.key === 'Enter') {
            e.preventDefault();
            // Not yet selected: synthesize a click so the keyboard path goes
            // through the same selection + items render + focus path the
            // mouse does. Already selected: just jump focus to the placeholder
            // — clicking again would unlock the project name for editing,
            // which is the wrong outcome for "Enter to enter the project".
            if (!row.classList.contains('selectedProject')) {
                row.click();
            } else {
                focusBlankToDoInputIfDesktop();
            }
            return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            // stopPropagation so the document-level todo arrow-nav handler
            // doesn't also fire and yank focus to a todo row right after
            // we hand focus to the projButton (or to the next project row).
            // Mirrors the same guard the projButton's own keydown uses.
            e.stopPropagation();
            // Rows hidden inside a collapsed folder are skipped.
            const rows = Array.prototype.slice.call(sideMain.querySelectorAll('#projChild'))
                .filter(function(r) { return r === row || !isRowFolderCollapsed(r); });
            const idx = rows.indexOf(row);
            const next = e.key === 'ArrowDown' ? rows[idx + 1] : rows[idx - 1];
            if (!next) {
                // ArrowDown off the last project row falls through to the
                // "+" add-project button so the keyboard path can reach
                // new-project creation without grabbing the mouse. ArrowUp
                // off the first row jumps to the sidebarToggle in the
                // header so keyboard users can flow up into the header
                // chain — closes the loop with the projButton ->
                // footVersion bottom boundary so every chrome region is
                // reachable by arrows alone.
                if (e.key === 'ArrowDown') {
                    const projBtn = document.getElementById('projButton');
                    if (projBtn) projBtn.focus();
                } else {
                    const sidebarToggleEl = document.getElementById('sidebarToggle');
                    if (sidebarToggleEl) sidebarToggleEl.focus();
                }
                return;
            }
            next.focus();
            // Auto-select the project so its todos populate the main pane as
            // the user arrow-navigates. Synthesize a click — the click handler
            // owns the full selection + render dance, including
            // applyProjectAccent and addToDos_restore. Skip when already
            // selected (a click on a selected row unlocks its name for
            // editing, the wrong outcome for arrow nav).
            if (!next.classList.contains('selectedProject')) {
                next.click();
                // The click handler queues focusBlankToDoInputIfDesktop()
                // via setTimeout(0) which would steal focus to the
                // placeholder. Enqueue our own setTimeout AFTER it so focus
                // returns to the project row, letting the user keep
                // arrow-navigating without interruption.
                setTimeout(function() { next.focus(); }, 0);
            }
        }
    });

    // Arrow-key navigation, Enter to enter edit mode, Delete to confirm-delete
    // for committed todo rows in the active project. Up/Down move focus to the
    // previous/next committed row (no wrap — boundaries clamp). Enter focuses
    // the row's title input with the caret at the end. Delete fires the same
    // showConfirmModal flow as the row's `×` button. Backspace is accepted as
    // an alias for Delete so the keyboard shortcut works on Mac laptops,
    // whose only "Delete"-labeled key actually fires e.key === "Backspace"
    // (forward-delete from a full-size keyboard doesn't exist there).
    //
    // The blank placeholder row at index 0 is intentionally skipped — it's
    // already reachable via "n" and a direct click, and arrow nav is for
    // editing existing items, not creating new ones.
    //
    // Guards mirror the "n" / "?" shortcuts: any modal/popover open or the
    // user typing in a non-todo input absorbs the keystroke. Arrow keys are
    // additionally allowed when focus is in a #toDoInput inside #mainList so
    // a user mid-edit can still navigate rows; Enter and Delete defer to the
    // input's own keydown handlers in that case so character editing wins.
    document.addEventListener('keydown', function(e) {
        const isArrowUp   = e.key === 'ArrowUp';
        const isArrowDown = e.key === 'ArrowDown';
        const isArrow     = isArrowUp || isArrowDown;
        const isEnter     = e.key === 'Enter';
        const isDelete    = e.key === 'Delete' || e.key === 'Backspace';
        if (!isArrow && !isEnter && !isDelete) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (isAnyModalOrPopoverOpen()) return;
        // Gated to the Projects view. The Inbox view has its own
        // arrow-nav handler that walks its own surface; firing this one
        // on that view would yank focus to a stale .todo-active row in
        // the hidden #mainList.
        if (getActiveView() !== 'projects') return;

        const mainList = document.getElementById('mainList');
        if (!mainList) return;

        const ae = document.activeElement;
        // The rows are hidden behind the search's results. Delete still works on a
        // project's row in the sidebar.
        if (streamSearch.isShowing() && !(ae && ae.closest('#projChild'))) return;
        const isToDoInput = !!(ae && ae.id === 'toDoInput' && mainList.contains(ae));
        const isEmptyStateInput = !!(ae && ae.id === 'emptyStateInput' && mainList.contains(ae));
        const isInputLike = !!(ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable));

        // ArrowUp escape from the blank-placeholder #toDoInput (or
        // #emptyStateInput when the project is empty) back up to the
        // top bar, by way of the filter bar. Handled BEFORE
        // the isInputLike bail-out below so the #emptyStateInput branch
        // isn't filtered out by it. Without this escape, ArrowUp from
        // the placeholder falls through to the committed-list logic and
        // jumps to the last committed row — the wrong direction for a
        // user trying to return to the header chrome.
        if (isArrowUp && (isToDoInput || isEmptyStateInput)) {
            let onPlaceholderInput = false;
            if (isToDoInput && ae.closest) {
                const placeholderRow = ae.closest('#toDoChild');
                if (placeholderRow && placeholderRow.querySelector('#addGlyph')) {
                    onPlaceholderInput = true;
                }
            }
            if (onPlaceholderInput || isEmptyStateInput) {
                // Land on the status/sort filter bar first (it sits between the
                // list and the top bar); only a second ArrowUp from there
                // reaches the top bar. When the filter bar isn't showing we go
                // straight to it.
                const target = firstFocusableInTaskFilterBar() || firstFocusableInTopBar();
                if (target) {
                    e.preventDefault();
                    e.stopPropagation();
                    target.focus();
                    return;
                }
            }
        }

        if (isArrow) {
            if (isInputLike && !isToDoInput) return;
        } else {
            if (isInputLike) return;
        }

        // Delete on a focused project row routes to the project-deletion
        // confirmation flow instead of falling through to the todo path.
        // Without this gate, pressing Delete after clicking a project would
        // delete the first todo in the active list (whichever row carried
        // .todo-active at the time) rather than the project the user was
        // pointing at.
        if (isDelete) {
            const focusedProjRow = ae && ae.closest && ae.closest('#projChild');
            if (focusedProjRow) {
                // Backspace-only guard: require the keystroke to have
                // originated on the project row itself, not bubbled up from
                // a child. The projInput is already filtered by the
                // isInputLike bail-out above, but any future sub-control
                // that wires its own Backspace-to-row exit (mirroring the
                // todo-row pattern) would otherwise bubble here and fire
                // delete after focus moved. Delete (the literal forward-
                // delete key) keeps its from-anywhere behavior.
                if (e.key === 'Backspace' && e.target !== focusedProjRow) return;
                const projInput = focusedProjRow.querySelector('#projInput');
                deleteProjectFlow(focusedProjRow, projInput ? rowProjectName(focusedProjRow, projInput) : '');
                e.preventDefault();
                return;
            }
        }

        // Only committed rows participate — the blank placeholder at index 0
        // has no title yet and isn't a navigation target.
        const allRows = Array.from(mainList.querySelectorAll('#toDoChild'));
        const committed = allRows.filter(function(row) {
            const input = row.querySelector('#toDoInput');
            return !!(input && input.value && input.value.trim().length > 0);
        });
        if (committed.length === 0) return;

        let currentRow = null;
        if (ae && ae.closest) currentRow = ae.closest('#toDoChild');
        if (!currentRow) currentRow = mainList.querySelector('#toDoChild.todo-active');
        if (currentRow && committed.indexOf(currentRow) === -1) currentRow = null;

        if (isArrow) {
            const idx = currentRow ? committed.indexOf(currentRow) : -1;
            // ArrowUp off the top of the committed list lands in the blank
            // placeholder input above it — lets the user back into the new-
            // task field without grabbing the mouse.
            if (!isArrowDown && idx === 0) {
                const placeholderRow = allRows.find(function(row) {
                    return !!row.querySelector('#addGlyph');
                });
                const placeholderInput = placeholderRow ? placeholderRow.querySelector('#toDoInput') : null;
                if (placeholderInput) {
                    if (currentRow) currentRow.classList.remove('todo-active');
                    placeholderInput.focus();
                    placeholderInput.setSelectionRange(0, 0);
                    e.preventDefault();
                    return;
                }
            }
            let nextIdx;
            if (isArrowDown) {
                nextIdx = idx === -1 ? 0 : Math.min(idx + 1, committed.length - 1);
            } else {
                nextIdx = idx === -1 ? committed.length - 1 : Math.max(idx - 1, 0);
            }
            const target = committed[nextIdx];
            if (!target) return;
            mainList.querySelectorAll('#toDoChild.todo-active').forEach(function(el) {
                if (el !== target) el.classList.remove('todo-active');
            });
            target.classList.add('todo-active');
            // Focus the row element itself (tabindex="-1") rather than its
            // input — the user is in nav mode, not edit mode. Enter switches
            // to edit mode by handing focus to the input.
            target.focus();
            e.preventDefault();
            return;
        }

        if (!currentRow) return;

        if (isEnter) {
            // Mirror the Delete guard below: require focus to be genuinely
            // on a todo row. Without this, Enter pressed while focus is on
            // an unrelated control (header toggles, sidebar toggle, etc.)
            // falls through to the .todo-active fallback and routes the
            // keystroke to the active todo's input — silently stealing
            // focus and preventDefault-ing the focused button's own
            // activation (e.g. blocking Enter from opening the pomodoro
            // popover).
            const focusedTodoRow = ae && ae.closest && ae.closest('#toDoChild');
            if (!focusedTodoRow || committed.indexOf(focusedTodoRow) === -1) return;
            // Fire only when focus is on the row element itself (nav mode).
            // When focus is on a sub-control (checkbox, due pill button,
            // expand caret, delete X, description), Enter must activate
            // that sub-control's own keydown handler instead of yanking
            // focus to the title input. The row gets focus via the arrow-
            // nav handler above (`target.focus()`); sub-controls receive
            // focus via Tab.
            if (ae !== focusedTodoRow) return;
            const input = focusedTodoRow.querySelector('#toDoInput');
            if (!input) return;
            input.focus();
            const end = input.value.length;
            input.setSelectionRange(end, end);
            e.preventDefault();
            return;
        }

        if (isDelete) {
            // Require focus to be genuinely on a todo row. The .todo-active
            // fallback used by Arrow / Enter would otherwise route Delete to
            // the first active todo even when focus was elsewhere — see the
            // sibling project-row branch above for context.
            const focusedTodoRow = ae && ae.closest && ae.closest('#toDoChild');
            if (!focusedTodoRow || committed.indexOf(focusedTodoRow) === -1) return;
            // Backspace-only guard: each sub-control (checkbox, duePill,
            // descToggle, statsToggle, closeButtonToDo) wires its own
            // Backspace-to-row exit handler that focuses the row before the
            // event bubbles here. Without this check the bubbled keystroke
            // would fire delete on the row the user just bounced into,
            // surprising someone who pressed Backspace only to back out of
            // edit mode. Delete (the literal forward-delete key) keeps its
            // from-anywhere behavior so the existing shortcut path is
            // unchanged for users with full-size keyboards.
            if (e.key === 'Backspace' && e.target !== focusedTodoRow) return;
            const closeBtn = focusedTodoRow.querySelector('#closeButtonToDo');
            if (closeBtn) closeBtn.click();
            e.preventDefault();
        }
    });

    // *** HELPER: clears all toDo DOM elements from mainList (index 1 onward) ***
    function clearToDos_global() {
        const mainDiv = document.getElementById('mainList');
        while (mainDiv.firstChild) {
            mainDiv.removeChild(mainDiv.firstChild);
        }
    }

    // ********************** CLICK LISTENERS ********************** //

    // Click Listener: That adds new project element
    projButton.addEventListener("click", function(){

        console.log("Called projButton");

        // Creating a project implies the user wants the project view —
        // switch back from TODAY so the new row's todo list lands in
        // front of the user instead of behind the dashboard shell or a search.
        applyActiveView('projects');
        streamSearch.clear();

        // on click should temporarily disable ability to continue clicking
        projButton.style.pointerEvents = "none";


        // click ability returns dependent on if user successfully adds title to project

        // selects projects list div by ID
        const sideMaDiv = document.getElementById("sideMa");

        const projChild = document.createElement("div");

        const titleInput = document.createElement("input");
        const badge = document.createElement("div");
        const spacer = document.createElement("div");


        projChild.classList.add("unselectedProject");
        projChild.id = "projChild";
        // Until addProject has made one, the row stands for no project, whatever
        // name its field shows (see rowProjectName).
        projChild.dataset.noProject = 'true';
        // tabindex makes the row reachable by the global ArrowLeft shortcut
        // and by arrow-key navigation in the sideMa keydown handler.
        projChild.setAttribute('tabindex', '0');

        // First Project Input
        titleInput.type = "text";
        titleInput.autocomplete = "off";
        titleInput.id = "projInput";
        titleInput.placeholder = "New Project";
        titleInput.value = "";
        titleInput.style.border = "none";
        // new rows start unlocked — user needs to type a name immediately
        titleInput.style.pointerEvents = "auto";
        titleInput.style.cursor = "text";

        // Right-aligned incomplete-count pill. Stays empty (hidden via CSS)
        // until the row commits and updateAllProjectBadges runs against the
        // committed name; this keeps the in-progress new-project row from
        // showing a stray "0" while the user is still typing the name.
        badge.className = "projBadge";
        badge.setAttribute('aria-hidden', 'true');

        // Create element with textbox for input
        sideMaDiv.appendChild(projChild);
        projChild.appendChild(titleInput);
        projChild.appendChild(badge);
        projChild.appendChild(spacer);

        // spacer.style.border = "1px solid red";
        spacer.style.width = "12px";

        let currentProperty = "";
        let newProperty = "";
        let firstTime = 0;

        let projectArray = [];
        let projectName = "";

        // Set when Enter triggers the explicit blur on line ~2679 so the
        // blur handler below doesn't re-enter the commit path.
        let committingViaEnter = false;

        // ****** INPUT LISTENER ******
        // Press enter after Project title input to set element information
        titleInput.addEventListener("keydown", function(event) {

            console.log("Called projButton > titleInput");


            // Get Project names and store into an array using - logicList.js
            let projectsList = listLogic.listProjectsArray();

            let exists = 0;

            let count = 0;

            const mainDiv = document.querySelector('#mainList');

            var childNodes = mainDiv.childNodes;

            // querySelect all the projChild elements, change their classes to unselectedProject
            var projOnChild = document.querySelector('.selectedProject');

            let trimmedText = "";
            let projectItems = [];



            if (event.key === "Enter") {

                console.log("Clicked Enter");

                // Names are saved without outer spaces, so compare them that way too.
                trimmedText = titleInput.value.trim();
                newProperty = trimmedText;

                // console.log("You entered: " + trimmedText);
                committingViaEnter = true;

                // Empty rename on an already-committed project, or one to its
                // own name: refuse to commit and revert the input to its last
                // good name. Without this, the input keeps the empty value
                // visually while the data still lives under currentProperty —
                // re-selecting the project then reads "" and fails to render
                // any todos.
                if (firstTime !== 0 && (trimmedText.length === 0 || trimmedText === currentProperty)) {
                    titleInput.value = currentProperty;
                    titleInput.style.color = "";
                    titleInput.style.pointerEvents = "none";
                    titleInput.style.cursor = "default";
                    titleInput.blur();
                    committingViaEnter = false;
                    return;
                }

                // A rename to another project's name: red, and the field stays
                // open to correct it. Leaving it puts the saved name back.
                if (firstTime !== 0 && projectsList.indexOf(trimmedText) !== -1) {
                    titleInput.style.color = 'red';
                    committingViaEnter = false;
                    return;
                }

                titleInput.blur();
                // A field already left (the blur handler below sends its first
                // name here) fires no blur to clear this.
                committingViaEnter = false;

                // Spaces alone are no name: bring the placeholder back.
                if (trimmedText.length === 0) titleInput.value = "";


                // CHECKER - name variable set to switch on/off when a project name match occurs - variable
                while(count < projectsList.length){

                    if(projectsList[count] === trimmedText){


                        exists = 1;

                        titleInput.textContent = "INVALID";
                        titleInput.style.color = 'red';

                        return;
                    }

                    count++;

                }

            }



            // if title entered has a length > 0 characters & there are no project name matches
            if ((trimmedText.length > 0) && (exists === 0)){

                // projChild.style.backgroundColor = "none";
                titleInput.style.color = '';

                titleInput.textContent = trimmedText;
                titleInput.value = trimmedText;
                titleInput.style.fontSize = "14px";
                titleInput.style.pointerEvents = "none";
                titleInput.style.cursor = "default";


                const isNewProject = firstTime === 0;

                if(isNewProject){

                    // - send title to addProject() in listLogic.js to add property to allProjects array
                    projectItems = listLogic.addProject(trimmedText);
                    delete projChild.dataset.noProject;

                    projectArray = projectItems.array;
                    projectName = projectItems.string;


                    firstTime = 1;
                    currentProperty = titleInput.textContent;

                    selectProject(); // changes selection to element
                    clearToDos();

                    // function returns updated project array for DOM
                    projectItems = listLogic.listItems(projectName);

                }

                else{

                    // - send title to editToDo() in listLogic.js to edit currentProperty to allProjects array
                    projectItems = listLogic.editProject(currentProperty, newProperty);

                    projectArray = projectItems.array;
                    projectName = projectItems.string;

                    currentProperty = newProperty;

                    selectProject(); // changes selection to element
                    clearToDos();


                    // function returns updated project array for DOM
                    projectItems = listLogic.listItems(projectName);

                }

                // re-arm drag — the earlier blur() ran before addProject/editProject,
                // so attachProjectDrag's blur sync saw an uncommitted name
                projChild.setAttribute('draggable', 'true');

                // Sync the rail-mode initial chip + tooltip from the
                // committed name. Covers both first-time create and rename.
                applyProjectInitial(projChild, trimmedText);

                // Place the committed row (and any folder headers) in order.
                syncSidebarFolders();


                // Based on the designated allProjects array, take those items and add them to the DOM in
                // the form of toDo items
                addAllToDo_DOM(projectArray, projectName);
                focusBlankToDoInputIfDesktop();



                listLogic.listProjects();

                // A create or rename just rebuilt this row's committed name, so
                // re-derive its (and every row's) triage-question count from the
                // already-loaded all-projects cache. Explicit call — the paint is
                // deliberately not observer-driven (see updateAllProjectQuestionCounts).
                updateAllProjectQuestionCounts();


                // On Click - should bring back ability to use add projects button
                projButton.style.pointerEvents = "auto";

                // NOTE: projChild > titleInput


                // *** LISTENERS ***

                // when element is clicked change selection to that element.
                // Added once: a rename comes through here too, and a second
                // listener would take the tap that opens the project as the
                // one that edits its name.
                if (isNewProject) projChild.addEventListener("click", function(event){

                    console.log("called project selection");

                    // The view on screen stays, whichever it is, and is painted
                    // again below for the newly selected project.
                    const alreadySelected = projChild.classList.contains('selectedProject');

                    if (!alreadySelected) {
                        // deselect whatever is currently selected
                        const current = document.querySelector('.selectedProject');
                        if (current) {
                            const prevInput = current.querySelector('#projInput');
                            if (prevInput) {
                                prevInput.style.pointerEvents = "none";
                                prevInput.style.cursor = "default";
                                prevInput.blur();
                            }
                            current.classList.remove("selectedProject");
                            current.classList.add("unselectedProject");
                        }

                        projChild.classList.remove("unselectedProject");
                        projChild.classList.add("selectedProject");

                        var innerValue = titleInput.value;
                        var arrayValues = listLogic.listItems(innerValue);

                        clearToDos();
                        applyProjectAccent(document.getElementById('mainList'), listLogic.getProjectColor(innerValue));

                        if(arrayValues){
                            addAllToDo_DOM(arrayValues, innerValue);
                        }
                        focusBlankToDoInputIfDesktop();

                        // Re-point the assistant at this project; one with no
                        // repo configured shows its pane closed.
                        syncClaudeSheetForProject(innerValue);
                        // Recompute the shared repo-availability flag in lockstep —
                        // same repo test, one shared body flag as the Claude gate.
                        syncAgentAvailabilityForProject(innerValue);

                        repaintViewForSelection();

                        return;
                    }

                    // already selected — unlock the input for editing
                    titleInput.style.pointerEvents = "auto";
                    titleInput.style.cursor = "text";
                    titleInput.focus();

                });


                // *** FUNCTIONS ***

                // changes an elements selection — thin wrapper over the
                // selectProjectRow helper extracted to projectCreate.js; the
                // three DOM-node closures from this row-build scope are passed
                // as params so the call sites below stay unchanged.
                function selectProject(){
                    selectProjectRow(projOnChild, projChild, titleInput);
                }

                function clearToDos(){
                    clearToDos_global();
                }


            }



        }); // Ends "Enter" keydown function


        // ****** Focus/Shadow LISTENERS ******
        titleInput.addEventListener("focus", function() {
            if (firstTime !== 0) currentProperty = savedRowName(titleInput, currentProperty);
            if (titleInput.style.pointerEvents === "none") {
                titleInput.blur();
                return;
            }
            this.style.background = "rgba(0, 0, 0, 0)";
            projChild.style.boxShadow = "none";
            projChild.style.background = "var(--bg-active)";
        });

        // Click-away while the input is still in its initial unsubmitted
        // state: a non-empty value commits the project (same effect as
        // pressing Enter); an empty value silently discards the half-built
        // row so the user isn't left with a stranded, unselectable project.
        titleInput.addEventListener("blur", function() {
            if (committingViaEnter) {
                committingViaEnter = false;
                return;
            }
            // Once the row is committed, leaving the field renames the project.
            // An empty or listed name (its own included) puts the saved one back,
            // so the input stays in sync with the project's data key. This doesn't
            // go through Enter, which keeps a taken name in the open field, in red.
            if (firstTime !== 0) {
                const newName = titleInput.value.trim();
                const names = listLogic.listProjectsArray();
                if (newName.length === 0 || names.indexOf(newName) !== -1) {
                    titleInput.value = currentProperty;
                    titleInput.style.color = "";
                    return;
                }
                // Deleted or renamed elsewhere since: nothing left to rename.
                if (names.indexOf(currentProperty) === -1) return;

                listLogic.editProject(currentProperty, newName);
                currentProperty = newName;
                titleInput.value = newName;
                titleInput.style.color = "";
                titleInput.style.pointerEvents = "none";
                titleInput.style.cursor = "default";
                applyProjectInitial(projChild, newName);

                // The drawn tasks look their project up by the name they were
                // drawn with.
                if (projChild.classList.contains('selectedProject')) {
                    clearToDos_global();
                    addAllToDo_DOM(listLogic.listItems(newName), newName);
                    focusBlankToDoInputIfDesktop();
                }
                return;
            }

            const trimmed = titleInput.value.trim();
            if (trimmed.length === 0) {
                if (projChild.parentNode) {
                    projChild.parentNode.removeChild(projChild);
                }
                projButton.style.pointerEvents = "auto";
                return;
            }

            // Re-dispatch as Enter so the existing commit path (duplicate
            // check, addProject, selectProject, DOM wiring) runs once and
            // stays in one place.
            titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });

        projChild.addEventListener("mouseenter", function() {
            this.style.boxShadow = "0 4px 8px rgba(0, 0, 0, 0.2)";
            this.style.background = "var(--bg-hover)";
        });

        projChild.addEventListener("mouseleave", function() {
            this.style.boxShadow = "none";
            this.style.background = "transparent";
        });

        attachProjectContextMenu(projChild, titleInput);
        attachProjectDrag(projChild, titleInput);
        attachProjectInjectIndicator(projChild, titleInput);
        attachProjectRunSpinner(projChild, titleInput);

        // Focus the new input synchronously inside this same user-gesture
        // tick. iOS Safari only summons the soft keyboard when .focus() is
        // called during the tap's gesture; deferring it (setTimeout, await,
        // requestAnimationFrame) drops the keyboard silently.
        titleInput.focus();

    });

    // ********************** SHADOW LISTENERS ********************** //

    // addProj Shadow listener
    projButton.addEventListener("mouseenter", function() {
        this.style.boxShadow = "0 3px 8px rgba(0, 0, 0, 0.2)";
      });

    projButton.addEventListener("mouseleave", function() {
        this.style.boxShadow = "none";
    });

    // projButton keyboard nav. Enter triggers the add-project click flow
    // (same path the mouse uses), ArrowUp returns focus to the last
    // committed project row — closing the loop opened by the sideMa
    // ArrowDown handler above. stopPropagation keeps the document-level
    // todo arrow-nav handler from also firing and stealing focus to a
    // todo row when no project row is the current focus target.
    projButton.addEventListener('keydown', function(e) {
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            projButton.click();
            return;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            const rows = Array.prototype.filter.call(
                sideMain.querySelectorAll('#projChild'),
                function(r) { return !isRowFolderCollapsed(r); }
            );
            const last = rows[rows.length - 1];
            if (last) last.focus();
            return;
        }
        if (e.key === 'ArrowDown') {
            // ArrowDown off the bottom of the sidebar lands on the
            // version label area in the footer — the existing focusable
            // #footVersion button is queried fresh so the focus-visible
            // styling already wired for it (the dotted underline on
            // #footVersionLabel) lights up without new CSS.
            e.preventDefault();
            e.stopPropagation();
            const fv = document.getElementById('footVersion');
            if (fv) fv.focus();
        }
    });




    // The chevrons step through the visible order (collapsed folders'
    // projects skipped — see activeProjectIndex) and select by name.
    mobileProjPrev.addEventListener('click', function() {
        const { projects, idx: activeIdx } = activeProjectIndex();
        if (activeIdx > 0) navigateToProjectByName(projects[activeIdx - 1]);
    });
    mobileProjNext.addEventListener('click', function() {
        const { projects, idx: activeIdx } = activeProjectIndex();
        if (activeIdx >= 0 && activeIdx < projects.length - 1) navigateToProjectByName(projects[activeIdx + 1]);
    });

    // ── swipe-on-title gesture (mobile only) ──
    // Horizontal swipe on the title row navigates prev/next project,
    // mirroring the chevron clicks. Hard-stop at the ends with a small
    // rubber-band translate so the user feels the boundary. Vertical
    // dominant gestures fall through to native scroll — we never
    // preventDefault until we're sure the gesture is horizontal-dominant
    // and past a small intent threshold. Scoped to the title row only;
    // row swipe-to-delete already owns horizontal gestures over
    // #mainList below.
    // Swipe gesture state shared between the touchstart/move/cancel handlers
    // below and the extracted endSwipe (mobileProjSwipeNav.js); held in one
    // object so endSwipe's active/horizontal resets stay visible to the inline
    // handlers.
    const swipeState = { startX: 0, startY: 0, active: false, horizontal: false };
    const SWIPE_COMMIT_PX = 40;
    const SWIPE_INTENT_PX = 10;
    const RUBBER_BAND = 0.25;

    function clearSwipeTransform() {
        mobileProjTitleRow.style.transform = '';
        mobileProjTitleRow.style.transition = 'transform 160ms ease';
        setTimeout(function() {
            mobileProjTitleRow.style.transition = '';
        }, 200);
    }

    // The stepping order shared by the chevrons, the title swipe and the
    // header label: listLogic's flat order minus projects in a collapsed
    // folder, with the active project always kept in place.
    function visibleNavProjects(activeName) {
        const projects = (listLogic.listProjectsArray && listLogic.listProjectsArray()) || [];
        return visibleProjectNames(projects, listLogic.getProjectFolder, getCollapsedFolders(), activeName);
    }

    function activeProjectIndex() {
        const activeName = mobileProjName.textContent || '';
        const projects = visibleNavProjects(activeName);
        return { projects: projects, idx: activeName ? projects.indexOf(activeName) : -1 };
    }

    mobileProjTitleRow.addEventListener('touchstart', function(event) {
        if (event.touches.length !== 1) return;
        const t = event.touches[0];
        swipeState.startX = t.clientX;
        swipeState.startY = t.clientY;
        swipeState.active = true;
        swipeState.horizontal = false;
        mobileProjTitleRow.style.transition = '';
    }, { passive: true });

    mobileProjTitleRow.addEventListener('touchmove', function(event) {
        if (!swipeState.active || event.touches.length !== 1) return;
        const t = event.touches[0];
        const dx = t.clientX - swipeState.startX;
        const dy = t.clientY - swipeState.startY;
        if (!swipeState.horizontal) {
            if (Math.abs(dx) < SWIPE_INTENT_PX && Math.abs(dy) < SWIPE_INTENT_PX) return;
            if (Math.abs(dy) > Math.abs(dx)) {
                swipeState.active = false;
                return;
            }
            swipeState.horizontal = true;
        }
        const state = activeProjectIndex();
        const atStart = state.idx <= 0;
        const atEnd   = state.idx >= state.projects.length - 1;
        let translate = dx;
        if ((dx > 0 && atStart) || (dx < 0 && atEnd)) {
            translate = dx * RUBBER_BAND;
        }
        mobileProjTitleRow.style.transform = 'translateX(' + translate + 'px)';
        if (event.cancelable) event.preventDefault();
    }, { passive: false });

    // endSwipe (the touchend arm) extracted to mobileProjSwipeNav.js; the
    // shared swipeState, commit threshold, and two main-local helpers are
    // passed in so the touchend call site below stays unchanged.
    const { endSwipe } = createMobileProjSwipeNav({
        swipeState,
        SWIPE_COMMIT_PX,
        clearSwipeTransform,
        activeProjectIndex,
    });

    mobileProjTitleRow.addEventListener('touchend', endSwipe);
    mobileProjTitleRow.addEventListener('touchcancel', function() {
        if (swipeState.active) {
            swipeState.active = false;
            swipeState.horizontal = false;
            clearSwipeTransform();
        }
    });

    // Rebuild the mobile project header (label, name, counts, chevron
    // enable state) off the same observer signal updateFooterCounts
    // uses. The chevrons' disabled state is recomputed each pass since
    // project add / rename / delete don't reliably surface as a single
    // mutation on #sideMa alone — driving disabled off authoritative
    // state keeps the boundaries honest.
    function updateMobileProjHeader(activeName, open, done) {
        // style.css also reads it: with no project the filter bar is alone on top.
        streamProjectsBtn.hidden = listLogic.listProjectsArray().length === 0;
        streamSearch.sync(!streamProjectsBtn.hidden);
        const nav = projectNavHeaderState(visibleNavProjects(activeName), activeName);

        if (nav.label) {
            mobileProjLabel.textContent = nav.label;
            mobileProjName.textContent  = activeName;
            // Counts for both surfaces: mobile left-column line + desktop badge.
            mobileProjCounts.textContent = open + ' open · ' + done + ' done';
            mobileProjCountBadge.textContent = open + '/' + (open + done);
            mobileProjHeader.removeAttribute('data-empty');
            // Per-project accent flows into the title via --proj-accent on
            // the header; mobileProjName resolves it through CSS
            // var(--proj-accent, var(--accent)).
            applyProjectAccent(mobileProjHeader, listLogic.getProjectColor(activeName));
        } else {
            mobileProjLabel.textContent = '';
            mobileProjName.textContent  = '';
            mobileProjCounts.textContent = '';
            mobileProjCountBadge.textContent = '';
            mobileProjHeader.setAttribute('data-empty', 'true');
            applyProjectAccent(mobileProjHeader, null);
        }

        const atStart = nav.atStart;
        const atEnd   = nav.atEnd;
        mobileProjPrev.disabled = atStart;
        mobileProjNext.disabled = atEnd;
        mobileProjPrev.setAttribute('aria-disabled', atStart ? 'true' : 'false');
        mobileProjNext.setAttribute('aria-disabled', atEnd ? 'true' : 'false');

        // On a genuine active-project change, re-resolve the repo and re-probe
        // the cross-device run signal. updateMobileProjHeader is the single
        // header writer driven by the footer MutationObserver, so this rides
        // that existing path rather than adding a second observer; the
        // last-project guard keeps it from re-polling on every unrelated
        // mutation (todo add/complete) that also bumps the counts.
        if (activeName !== projRunSpinnerLastProject) {
            projRunSpinnerLastProject = activeName;
            // Recompute the AGENT tab's no-repo gate here too, so it stays live
            // on non-click active-project changes (cold boot, create/rename,
            // delete-reselect, re-hydrate) that don't route through a click.
            syncAgentAvailabilityForProject(activeName);
            // Clear any stale spin immediately — the new project may have no
            // routed repo or no in-flight run — then re-poll for the truth.
            mobileProjRunSpinner.classList.remove('mobileProjRunSpinner--active');
            refreshProjRunSpinner();
            // The running banner says whether a tap leaves this project.
            refreshRunBanner();
            // So does each row of the Pipeline view's Running strip.
            renderPipelineView();
            // Deleting the last project clears the list without a render, so recount
            // the Pipeline tab's ready entries here.
            if (!activeName) applyTaskFilter();
        }
    }

    // ── Cross-device run spinners ──
    // The active-project trigger spinner and the per-project drawer-row spinners
    // both live in projRunSpinner.js; the factory closes over the three DOM refs
    // it paints (mobileProjName, mobileProjRunSpinner, sideMain) and keeps its
    // own request-token / interval state. Only the entry points the rest of
    // main.js wires up are destructured back out here.
    let projRunSpinnerLastProject = null;
    const PROJ_RUN_SPINNER_INTERVAL_MS = 10000;

    const {
        refreshProjRunSpinner,
        startDrawerSpinnerPoll,
        stopDrawerSpinnerPoll,
    } = createProjRunSpinner({ mobileProjName, mobileProjRunSpinner, sideMain });

    // Light background cadence (~10s), and only while the tab is visible so it
    // never polls in the background; a fresh poll also fires the moment the tab
    // becomes visible again. Plus one poll on load.
    setInterval(function () {
        if (document.visibilityState === 'visible') refreshProjRunSpinner();
    }, PROJ_RUN_SPINNER_INTERVAL_MS);
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') refreshProjRunSpinner();
    });
    setTimeout(refreshProjRunSpinner, 0);

    const footObserver = new MutationObserver(updateFooterCounts);
    footObserver.observe(mainList, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
    });
    footObserver.observe(sideMain, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'value']
    });

    setTimeout(updateFooterCounts, 0);

    // Prime the all-projects agent-queue cache and paint the switcher's
    // per-project "triage question waiting" counts, then keep them live. The
    // store's realtime channel (idempotent to open here) refreshes the cache on
    // every `agent_queue` push, and onQueueChange repaints from that fresh cache
    // without a project switch or re-render. Row-set changes (create / rename /
    // restore) repaint via explicit updateAllProjectQuestionCounts() calls on
    // those paths — NOT via a sidebar MutationObserver, whose childList signal
    // the paint's own span insertion would re-trigger into a hang.
    startAgentQueueSubscription();
    loadAllQueueRows().then(updateAllProjectQuestionCounts).then(refreshRunBanner).then(renderPipelineView);
    onQueueChange(updateAllProjectQuestionCounts);

    // Start the persistent, mount-independent dispatch reconciler. It settles a
    // dispatched run — to shipped (with a PR link) or no_change (with the closing
    // summary) — regardless of which surface dispatched it or what is on screen,
    // and reconciles any stranded rows from earlier dispatches on startup. Like the
    // working watch it is guarded against double-init and is never torn down.
    startDispatchReconciler();

    // The desktop companion and its possession wiring are NOT mounted here:
    // component() runs before the session check, so mounting here put the
    // ghost on the sign-in screen. index.js mounts them through
    // ensureGhostForSession once a session exists.

    // Mirror the desktop companion-enabled flag onto a body class so the
    // mobile empty-state ghost spacer (Today + Projects views) can hide its
    // ghost when the user has turned the floating companion off. Deferred
    // by a tick so document.body exists (index.js appends the component
    // right after component() returns).
    setTimeout(applyCompanionGhostPreference, 0);

    // Start the persistent, mount-independent agent-working watch once the shell
    // is up. It toggles body.agentWorking (driving the nav "● Agent" dot) from a
    // slim always-on watch and is guarded against double-init internally, so a
    // second component() call (or a re-evaluated bundle) won't stack a second
    // channel/poller. Deferred a tick so document.body exists, matching the
    // applyCompanionGhostPreference call above.
    setTimeout(startAgentWorkingWatch, 0);

    // Start the app-lock idle watch. It installs the document-level activity
    // listeners that stamp last-activity and re-arm the single idle timer. The
    // boot-time lock (mounting the overlay when the app already sat idle past
    // the configured span) happens synchronously in index.js right after the
    // shell attaches, so no unlocked frame paints; this watch's own idle check
    // then short-circuits on the already-locked app, so the overlay is never
    // mounted twice. A no-op when the user never turned the lock on, and
    // guarded against double-init internally.
    setTimeout(startAppLockWatch, 0);

    // Window-level drag-and-drop import. Dropping a .json file anywhere on
    // the page routes through the same parse → validate → confirm → replace
    // pipeline as the file picker, with rebuildAfterImport as the
    // post-replace UI redraw. Pointer-coarse devices skip the listeners
    // entirely (the function early-returns).
    attachDragDropImport(rebuildAfterImport);

    return base;

};


// Wipe the live project sidebar + todo list and rebuild from listLogic's
// current state. Called after a successful import once
// listLogic.replaceAllProjects has rewritten storage. Mirrors the boot
// sequence (clear, then restoreFromStorage) so any post-restore selection
// and accent logic still runs.
//
// Passes { fromSync: true } through restoreFromStorage so the post-import
// per-project sort that addToDos_restore triggers flags itself as
// reconciliation work and skips per-row Supabase mirror writes.
//
// Also passes { deferSave: true } so the per-project sort runs in memory
// but skips its own storage write — replaceAllProjects already sorted
// and persisted the imported tree upstream, so the rebuild's re-sort is
// a defensive no-op and its write is pure duplication.
function rebuildAfterImport() {

    const sideMaDiv = document.getElementById('sideMa');
    const mainListDiv = document.getElementById('mainList');

    if (sideMaDiv) {
        const existing = sideMaDiv.querySelectorAll('#projChild');
        existing.forEach(function(node) {
            if (node.parentNode) node.parentNode.removeChild(node);
        });
    }
    if (mainListDiv) {
        while (mainListDiv.firstChild) mainListDiv.removeChild(mainListDiv.firstChild);
    }

    restoreFromStorage({ fromSync: true, deferSave: true });
}


// Replay-tour helper: when the user has projects but the currently
// selected one holds only the blank placeholder, push the same starter
// todos seedSampleProject ships so the desktop coachmark steps that
// anchor against per-row chrome (#duePill, #descToggle) have a real
// titled row to point at. A no-op when no project is selected, when the
// active project already has any titled item, or when the seed itself
// declines (listLogic.seedSampleTodos returns false). Re-renders the
// main list in place so the new rows appear without touching the
// sidebar selection. The steps point at the task list, so Stream shows it.
function seedSampleTodosIntoActiveProjectIfEmpty() {
    applyActiveView('projects');
    const selected = document.querySelector('.selectedProject');
    if (!selected) return;
    const projInput = selected.querySelector('#projInput');
    const activeName = projInput ? projInput.value.trim() : '';
    if (!activeName) return;

    const items = listLogic.listItems(activeName) || [];
    const hasReal = items.some(function(it) { return it && it.tit !== ''; });
    if (hasReal) return;

    if (!listLogic.seedSampleTodos(activeName)) return;

    const mainListDiv = document.getElementById('mainList');
    if (!mainListDiv) return;
    while (mainListDiv.firstChild) mainListDiv.removeChild(mainListDiv.firstChild);
    addToDos_restore(listLogic.listItems(activeName), activeName);
}


export { component, restoreFromStorage, notifyUpdateAvailable, updateAllProjectQuestionCounts };


// The field a new task is typed into: the empty-state input when the project
// has no open tasks, otherwise the blank placeholder row's title.
function findNewTaskField() {
    const mainListDiv = document.getElementById('mainList');
    if (!mainListDiv) return null;
    return mainListDiv.querySelector('#emptyStateInput')
        || mainListDiv.querySelector('[data-original-blank="true"] #toDoInput');
}

// A blank row's keystrokes stay out of the model until Enter, so a rebuild has
// to carry them across itself. Returns null when there is nothing to carry.
function captureNewTaskDraft() {
    const field = findNewTaskField();
    if (!field) return null;
    const focused = document.activeElement === field;
    if (!focused && field.value === '') return null;
    return {
        focused: focused,
        value: field.value,
        start: field.selectionStart,
        end: field.selectionEnd,
    };
}

function restoreNewTaskDraft(draft) {
    const field = draft && findNewTaskField();
    if (!field) return;
    // Focus before the text goes in: the title's focus handler records the
    // current value as the one to snap back to when the field is left empty.
    if (draft.focused) field.focus({ preventScroll: true });
    if (draft.value === '') return;
    field.value = draft.value;
    // Arms the row's `+` button, which follows `input`.
    field.dispatchEvent(new Event('input', { bubbles: true }));
    if (draft.focused) field.setSelectionRange(draft.start, draft.end);
}

// The name the open project goes by now. A rename made on another device moves
// the project to a new key while the sidebar still shows the old one; the drawn
// rows keep their item objects across that, so they identify the project.
function resolveOpenProjectName(shownName) {
    const names = listLogic.listProjectsArray();
    if (!shownName || names.indexOf(shownName) !== -1) return shownName;
    const row = document.querySelector('#mainList #toDoChild');
    if (!row || !row.__item) return shownName;
    return names.find(function(name) {
        return (listLogic.listItems(name) || []).indexOf(row.__item) !== -1;
    }) || shownName;
}


// Redraw the sidebar and the open project from what listLogic holds, in place:
// the open project, the open task with its scroll position, and whatever is
// typed in the new-task field all survive. Clears the DOM and replays
// restoreFromStorage so the rebuild is mechanical — same code path as initial
// load, no special-case "diff and patch" logic to keep in sync with the
// renderer. Makes no Supabase read. Used after a full re-sync (onHydrate below)
// and by index.js when a row is pushed from elsewhere.
export function rebuildFromMemory() {
    const sideMaDiv = document.getElementById('sideMa');
    const mainListDiv = document.getElementById('mainList');
    // Preserve the user's current project across this in-session
    // re-render. restoreFromStorage's tail otherwise auto-selects the
    // first project — the right cold-boot default but wrong here, where
    // the periodic Supabase re-hydrate would snap the view away from the
    // project being worked in every few minutes. Capture the selection
    // by name (mirroring how restoreFromStorage addresses projects)
    // before the sidebar is cleared.
    let activeProject = '';
    const selectedRow = document.querySelector('#projChild.selectedProject');
    if (selectedRow) {
        const projInput = selectedRow.querySelector('#projInput');
        activeProject = resolveOpenProjectName(projInput ? (projInput.value || '').trim() : '');
    }
    // The rebuild clears the open task's panel; remember it to reopen.
    const openTodoId = getOpenDetailTodoId();
    const detailPane = document.getElementById('descDetailPane');
    const detailScrollTop = detailPane ? detailPane.scrollTop : 0;
    // On desktop a long description scrolls inside its own field.
    const openDescInput = document.getElementById('descInput');
    const descScrollTop = openDescInput ? openDescInput.scrollTop : 0;
    const listScrollTop = mainListDiv ? mainListDiv.scrollTop : 0;
    const draft = captureNewTaskDraft();
    if (sideMaDiv) {
        while (sideMaDiv.firstChild) sideMaDiv.removeChild(sideMaDiv.firstChild);
    }
    if (mainListDiv) {
        while (mainListDiv.firstChild) mainListDiv.removeChild(mainListDiv.firstChild);
    }
    try {
        restoreFromStorage({ fromSync: true, selectProject: activeProject || undefined });
        restoreNewTaskDraft(draft);
    } catch (e) {
        console.warn('[rebuildFromMemory] re-render failed:', e);
    }
    // The rest belongs to the open project, so it applies only while that
    // project survived the reconcile (otherwise the view fell back to a
    // different project).
    if (!activeProject || listLogic.listProjectsArray().indexOf(activeProject) === -1) return;
    // Hold the list where it was scrolled. The deferred pass undoes the scroll
    // restoreFromStorage's own deferred focus on the new-task field causes.
    if (mainListDiv && listScrollTop) {
        const holdListScroll = function() { mainListDiv.scrollTop = listScrollTop; };
        holdListScroll();
        setTimeout(holdListScroll, 0);
    }
    // Reopen the same task once its row is rebuilt. reopenDetailForTodoId is a
    // no-op when the task itself is gone, and never moves keyboard focus.
    if (openTodoId) {
        try {
            reopenDetailForTodoId(openTodoId);
            if (detailPane) detailPane.scrollTop = detailScrollTop;
            const descInput = document.getElementById('descInput');
            if (descInput) descInput.scrollTop = descScrollTop;
        } catch (e) {
            console.warn('[rebuildFromMemory] detail reopen failed:', e);
        }
    }
}


// Phase 5: one-shot full re-render hook for Supabase hydration. The
// boot path calls restoreFromStorage off the local cache so the UI
// has something to show immediately; listLogic.hydrateFromSupabase
// then reconciles against the backend in the background and
// dispatches this event when the in-memory tree has been replaced.
// The webpack entry was collapsed to a single bundle, so main.js's module
// body evaluates exactly once at boot and this listener registers a single
// time — no double-eval guard is needed.
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    document.addEventListener('listLogicHydrated', function onHydrate() {
        rebuildFromMemory();
        // Warm the inject_targets cache now that the user's session is
        // ready — without it the inject buttons can't tell "no target
        // mapped" from "targets just not loaded yet" and stick on the
        // no-target call-to-action even when a route exists.
        try {
            initInjectTargets();
        } catch (e) {
            console.warn('[listLogicHydrated] initInjectTargets failed:', e);
        }
        // The checks to try by hand need the session too. Only the first call does anything.
        startTestChecks();
    });
}

// Reorder the active project's rows whenever a due-date edit lands while the
// global sort is set to Due. Without this, the row stayed in its original DOM
// slot after the user picked a new date and the new ordering only surfaced on
// the next sort change or page reload. reorderToDoDOM re-parents existing rows
// via appendChild so event listeners + open description/stats panels survive
// the reorder.
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    document.addEventListener('todoDueDateChanged', function onDueChange(evt) {
        const project = evt && evt.detail && evt.detail.project;
        if (!project) return;
        if (getTaskSort() !== 'due') return;
        try {
            reorderToDoDOM(project);
        } catch (e) {
            console.warn('[todoDueDateChanged] reorder failed:', e);
        }
    });
}

// Center-screen confirmation flash for the mobile swipe-to-complete gesture.
// toDoRow.js dispatches `todoSwipeRightComplete` from its swipe onRight handler
// when the row goes uncompleted → completed (swiping right to un-complete an
// already-completed row stays silent). The listener is registered once at
// module-eval time (the single-entry bundle evaluates main.js exactly once).
// Each fire spawns a short-lived DOM node that removes itself when the
// animation ends, so rapid-fire swipes never leak overlapping overlays.
function playSwipeCompleteCheckmark() {
    if (prefersReducedMotion()) return;
    if (typeof document === 'undefined' || !document.body) return;
    const flash = document.createElement('div');
    flash.className = 'swipeCompleteFlash';
    flash.setAttribute('aria-hidden', 'true');
    const ripple = document.createElement('div');
    ripple.className = 'swipeCompleteFlashRipple';
    const check = document.createElement('div');
    check.className = 'swipeCompleteFlashCheck';
    check.textContent = '✓';
    flash.appendChild(ripple);
    flash.appendChild(check);
    document.body.appendChild(flash);
    setTimeout(function() {
        if (flash.parentNode) flash.parentNode.removeChild(flash);
    }, 1200);
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    document.addEventListener('todoSwipeRightComplete', playSwipeCompleteCheckmark);
}


// Bulk open/close every committed row's description panel. Clicks the row's
// own #descToggle so the closure-scoped `switcher` inside wireDescToggle
// stays in sync with the DOM — individual per-row toggles keep working
// after a bulk action. Blank placeholder rows hide their #descToggle
// (display: none), so filtering on that skips them.
//
// The dataset.bulkDescToggle marker tells the exclusive-collapse listener
// (see wireExclusiveCompletedDescCollapse) that synthetic clicks emitted
// from this loop are an explicit user override and should NOT auto-collapse
// the COMPLETED section. The marker is cleared in a finally so an
// in-iteration throw can't leave it stuck on.
function expandAllDescriptions() {
    const mainListDiv = document.getElementById('mainList');
    if (!mainListDiv) return;
    mainListDiv.dataset.bulkDescToggle = '1';
    try {
        mainListDiv.querySelectorAll('#descToggle').forEach(function(toggle) {
            if (toggle.style.display === 'none') return;
            if (!toggle.classList.contains('open')) toggle.click();
        });
    } finally {
        delete mainListDiv.dataset.bulkDescToggle;
    }
}

function collapseAllDescriptions() {
    const mainListDiv = document.getElementById('mainList');
    if (!mainListDiv) return;
    mainListDiv.dataset.bulkDescToggle = '1';
    try {
        mainListDiv.querySelectorAll('#descToggle').forEach(function(toggle) {
            if (toggle.classList.contains('open')) toggle.click();
        });
    } finally {
        delete mainListDiv.dataset.bulkDescToggle;
    }
}


// Mutually-exclusive collapse between todo description panels and the
// COMPLETED section. Without this guard, an open description panel and an
// expanded Completed block can visually collide because both regions claim
// the same vertical space in the list — the prior CSS-reflow fix wasn't
// enough on its own. The contract: only one of {any open description, the
// COMPLETED section} is allowed to be expanded at a time. Opening one
// auto-collapses the other.
//
// Wired in capture phase on #mainList so we run BEFORE the original
// descToggle / completedHeader click handlers. That lets us synthesize a
// click on the "other" affordance (header.click() to collapse Completed, or
// the bulk collapseAllDescriptions helper) before the just-clicked target
// flips, reusing the existing animation/state writers rather than
// introducing a separate "exclusive accordion" abstraction.
//
// The bulk EXPAND ALL control sets mainListDiv.dataset.bulkDescToggle for
// the duration of its iteration; this listener bails when the marker is
// present so "expand everything" remains an explicit user override that
// does not nuke the open Completed section. The same marker protects
// against synthetic re-entry from the synthesized header.click() /
// collapseAllDescriptions() calls below.
function wireExclusiveCompletedDescCollapse(mainListDiv) {
    if (!mainListDiv) return;
    mainListDiv.addEventListener('click', function(event) {
        if (mainListDiv.dataset.bulkDescToggle === '1') return;
        const target = event.target;
        if (!target || typeof target.closest !== 'function') return;

        const dt = target.closest('#descToggle');
        if (dt && mainListDiv.contains(dt)) {
            // descToggle.click that is about to OPEN (not currently .open).
            // Blank placeholder rows hide their descToggle (display: none)
            // so a click can only reach this branch on a committed row.
            if (!dt.classList.contains('open') && isCompletedSectionOpen()) {
                const header = mainListDiv.querySelector('#completedHeader');
                if (header) {
                    mainListDiv.dataset.bulkDescToggle = '1';
                    try { header.click(); }
                    finally { delete mainListDiv.dataset.bulkDescToggle; }
                }
            }
            return;
        }

        // The header's "Clear all" pill is its own control, not a toggle.
        if (target.closest('.completedClearAllBtn')) return;

        const ch = target.closest('#completedHeader');
        if (ch && mainListDiv.contains(ch)) {
            // Mobile: the inline accordion fails to render the completed
            // list reliably on touch (the Rendered / Raw viewer tabs end up
            // unreachable). Replace the inline toggle with a slide-up
            // bottom sheet — the rest of this handler is for the desktop
            // accordion path, so stop the click here on mobile.
            if (isMobileViewport()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                openCompletedMobileSheet();
                return;
            }
            // completedHeader click that is about to OPEN (current persisted
            // flag is false). Close every open description so the expanded
            // Completed block can sit cleanly below the open todo rows.
            if (!isCompletedSectionOpen()) {
                collapseAllDescriptions();
            }
        }
    }, true);
}

// Mount the "Clear all" pill at the right end of the inline #completedHeader.
// emptyState.js rebuilds that header from scratch on every render pass and then
// fires mainListRendered, so re-add the pill each time. CSS hides it below
// 1024px, where tapping the header opens the mobile sheet (which carries its
// own pill) instead of the accordion.
document.addEventListener('mainListRendered', function() {
    const header = document.querySelector('#mainList #completedHeader');
    if (!header || header.querySelector('.completedClearAllBtn')) return;
    header.appendChild(buildClearCompletedPill());
});

// Wire the viewer card's mobile tap-to-open-sheet behavior. The viewer card
// is built in todoMdViewer.js but the mobile-sheet machinery (and its state)
// lives in mobileSheets.js, so the card-tap logic is registered as a handler
// rather than imported — preserving the exact tap behavior without a circular
// import.
setViewerCardTapHandler(function(card, event) {
    if (!isMobileViewport()) return;
    if (event.target.closest('button, [role="tab"], a, input, label')) return;
    const mainListDiv = document.getElementById('mainList');
    if (!mainListDiv || !mainListDiv.contains(card)) return;
    // Bail when either mobile sheet is already open — a second sheet on
    // top would be redundant and strand the card in the wrong overlay.
    if (isAnyMobileSheetOpen()) return;
    openViewerMobileSheet(card);
});

// Wire the tasks-surface `⌁ REVIEW` badge to open the project's TODO.md viewer
// anchored to the shipped entry (instead of stamping the acknowledgement from
// the row). todoStatus.js owns the badge but must not import todoMdViewer.js /
// main.js (module-cycle + inject.js isolation), so it invokes this registered
// handler with the entry's marker id + project name. On touch the inline card is
// cramped, so open the mobile bottom sheet first (moving the card into it), then
// anchor; on desktop openViewerAnchoredToEntry expands the inline card and
// scrolls. The anchor no-ops gracefully when the marker isn't in the body, so
// the viewer still opens.
setReviewBadgeTapHandler(function(entryId, projectName) {
    if (isMobileViewport()) {
        const card = document.querySelector('#mainList #todoMdViewerCard');
        if (card && !isAnyMobileSheetOpen()) openViewerMobileSheet(card);
    }
    openViewerAnchoredToEntry(entryId);
});

// Wire the todo row's "Discuss" action to open the Claude sheet scoped to the
// task. toDoRow.js owns the button but must not import claudeSheet.js (that
// would close the toDoRow → claudeSheet → modals → toDoRow cycle), so it invokes
// this registered handler with the todo id.
setDiscussTaskHandler(function(todoId) {
    openChatWithTask(todoId);
});

// Wire a chapter-scoped chat reply's code chips: the Understanding reader's code
// pane / sheet when that view is showing the chip's repo, Structure's viewer
// otherwise. claudeSheet.js imports neither view, so it calls this opener.
setBookRefOpener(function(ref) {
    if (!openBookRefInReader(ref)) openStructureRef(ref);
});

// Wire the todo row's ACCEPT-face "Iterate" action to open the Claude chat in
// iterate mode seeded from the task's shipped entry, scoped to that task's repo.
// toDoRow.js owns the button but must not import claudeSheet.js (the same
// toDoRow → claudeSheet → modals → toDoRow cycle Discuss avoids), so it invokes
// this registered handler with the entry id and repo.
setIterateTaskHandler(function(entryId, repo) {
    openIterateForEntry(entryId, repo);
});

// Wire the tasks-surface phase badges (`⌁ ASKING` / `⌁ DRAFTED` / `⌁ STUCK` /
// `⌁ MOCKUP` / `⌁ REVIEW`) to open the mobile description-editor modal on touch —
// todoStatus.js routes here only on `(pointer: coarse)`, where the modal mounts the
// asking / dispatch / review blocks the inline `#descSibling` panel would otherwise
// host (an accordion the mobile design never intended). todoStatus.js owns the
// badges but must not import modals.js / toDoRow.js's opener (module-cycle +
// inject.js isolation), so it invokes this registered handler with (todoId,
// projectName). openDescEditorForTodoId resolves the live #mainList row by item
// identity and opens the modal through the same path a direct row-body tap uses;
// no board switch and no repo gate — the modal is available for any committed row.
setAgentRouteBadgeTapHandler(function(todoId, projectName) {
    openDescEditorForTodoId(todoId);
});

// The desktop description panel's STUCK failure-reason block reuses the exact
// copy resolver the Agent view and the mobile modal use (stuckReasonText, now
// owned by agentQueueStore.js). The row layer avoids importing it directly to keep
// its import surface minimal, so register the single resolver here through the seam.
setStuckReasonResolver(stuckReasonText);

// Wire the viewer's "⋯" overflow button to open a mobile bottom-sheet menu
// instead of the anchored dropdown on touch. The viewer (todoMdViewer.js)
// owns the menu element + its item handlers and decides mobile-vs-desktop;
// it DOM-moves the menu into / out of the sheet, so the controller is just
// the sheet open/close pair — registered here to avoid a circular import.
setOverflowSheetController({
    open: openOverflowMobileSheet,
    close: closeOverflowMobileSheet,
});


// ── Per-project "triage question waiting" count in the switcher ──
// Walk every committed sidebar project row and stamp an amber count of the
// project's `agent_queue` rows parked in `needs_words` (the ASKING triage
// state), so a question waiting in a project that's off-screen still reaches the
// user without switching to it. A project with none shows nothing (the
// `.hasQuestionCount` class both reveals the badge and reserves its grid column,
// so a zero-count row keeps its normal layout). The count is separate from the
// purple `.projBadge` incomplete-todo count and, unlike it, is live off
// `agent_queue` realtime pushes rather than todo mutations.
//
// This paint is driven EXPLICITLY from the paths that (re)build project rows —
// the create/rename commit, the initial/rehydrate/import restore, and every
// realtime `agent_queue` push (via onQueueChange). It is NEVER wired to a
// `childList`/`subtree` MutationObserver on the sidebar: the paint mutates that
// subtree (it inserts the badge span and toggles a class), so such an observer
// would re-trigger the paint on its own writes and hang the tab — exactly the
// regression that reverted the first attempt.
//
// Two independent defences make a stray re-entry a bounded no-op rather than a
// hang:
//   1. A module-level in-flight guard: a recursive call returns immediately.
//   2. Idempotency: a paint whose counts already match the DOM performs ZERO
//      writes (no textContent set, no class toggle), so it can't feed a mutation
//      signal back to any caller.
//
// HARD REQUIREMENT: the count must never be able to break the switcher's render.
// All counts are resolved into a plain name→count map ONCE, before the row loop,
// inside a try/catch that falls back to an empty map; the loop then only reads
// that map with a default of zero and never calls into the store or listLogic.
// The count needs no todo data — it derives entirely from `agent_queue` rows and
// their `project_id` (see getWaitingQuestionCounts).
let _questionCountPaintInFlight = false;
function updateAllProjectQuestionCounts() {
    // Re-entrancy guard — cheap insurance against a future caller triggering this
    // recursively. Set on entry, cleared in `finally`, so a second call while one
    // is running returns immediately instead of hanging the tab.
    if (_questionCountPaintInFlight) return;
    _questionCountPaintInFlight = true;
    try {
        const sideMain = document.getElementById('sideMa');
        if (!sideMain) return;
        let counts;
        try {
            counts = getWaitingQuestionCounts() || {};
        } catch (e) {
            counts = {};
        }
        const rows = sideMain.querySelectorAll('#projChild');
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const input = row.querySelector('#projInput');
            const name = input ? input.value.trim() : '';
            const count = name ? (counts[name] || 0) : 0;
            let badge = row.querySelector('.projQuestionCount');
            if (count > 0) {
                const text = String(count);
                if (!badge) {
                    badge = document.createElement('span');
                    badge.className = 'projQuestionCount';
                    // Sit just before the trailing incomplete-count pill.
                    const projBadge = row.querySelector('.projBadge');
                    if (projBadge) row.insertBefore(badge, projBadge);
                    else row.appendChild(badge);
                }
                // Idempotent writes — skip each DOM mutation whose result already
                // matches, so a paint that changes nothing performs zero writes.
                if (badge.textContent !== text) badge.textContent = text;
                const label = count + ' triage '
                    + (count === 1 ? 'question' : 'questions') + ' waiting on you';
                if (badge.getAttribute('aria-label') !== label) {
                    badge.setAttribute('aria-label', label);
                }
                if (badge.title !== 'Triage questions waiting on you') {
                    badge.title = 'Triage questions waiting on you';
                }
                if (!row.classList.contains('hasQuestionCount')) {
                    row.classList.add('hasQuestionCount');
                }
            } else {
                if (badge && badge.textContent !== '') badge.textContent = '';
                if (row.classList.contains('hasQuestionCount')) {
                    row.classList.remove('hasQuestionCount');
                }
            }
        }
    } finally {
        _questionCountPaintInFlight = false;
    }
}

// How this document was navigated to; null when the browser doesn't say, which
// counts as a fresh launch.
function readNavigationType() {
    try {
        return performance.getEntriesByType('navigation')[0].type;
    } catch (e) {
        return null;
    }
}

// restoreFromStorage — call this AFTER component() is appended to document.body
// so that getElementById calls resolve against the live DOM.
//
// `opts.fromSync: true` is threaded through to the auto-selected project's
// addToDos_restore call so the per-project sort fires as reconciliation
// work and skips its Supabase mirror writes. The user-triggered re-render
// paths reached later (project click, rename commit) keep their existing
// behaviour because they don't read opts.
//
// `opts.launch: true` marks the boot render, the only one that picks the start
// view (getStartView). Every other caller keeps the view on screen.
//
// Returns whether THIS call seeded the sample project, which is the same
// signal the desktop coachmark gates on below. index.js threads it into
// maybeStartFirstRunCarousel so mobile can't play the first-run carousel
// over a returning user's real projects. The { fromSync: true } callers
// ignore the return value.
function restoreFromStorage(opts) {

    // First-run seeding: both the desktop spotlight tour and the mobile
    // welcome carousel anchor against the seeded sample project, so seed
    // on every viewport when onboarding hasn't completed. The seed itself
    // is idempotent — todoapp_sampleSeeded keeps it once-per-install.
    let sampleJustSeeded = false;
    if (!isOnboardingComplete()) {
        sampleJustSeeded = listLogic.seedSampleProject();
    }

    const savedProjects = listLogic.listProjectsArray();

    if (opts && opts.launch) {
        syncViewBarsToAccess();
        setActiveView(getStartView({
            navigationType: readNavigationType(),
            onboardingComplete: isOnboardingComplete(),
            hasProjects: savedProjects.length > 0,
        }));
    }

    if (savedProjects.length === 0) {
        updateEmptyState(document.getElementById('mainList'));
        applyActiveView(getActiveView());
        // First-run tour — reaches here only when seeding was skipped
        // (mobile, already-seeded, or onboarding done); the function
        // itself gates on the persisted onboarding flag.
        maybeStartFirstRunTour();
        return sampleJustSeeded;
    }

    savedProjects.forEach(function(projectName) {

        const sideMaDiv = document.getElementById("sideMa");
        const mainListDiv = document.getElementById("mainList");
        const projButton  = document.getElementById("projButton");

        const projChild   = document.createElement("div");
        const titleInput  = document.createElement("input");
        const badge       = document.createElement("div");
        const spacer      = document.createElement("div");

        projChild.classList.add("unselectedProject");
        projChild.id = "projChild";
        // tabindex makes the row reachable by the global ArrowLeft shortcut
        // and by arrow-key navigation in the sideMa keydown handler.
        projChild.setAttribute('tabindex', '0');
        applyProjectAccent(projChild, listLogic.getProjectColor(projectName));
        applyProjectInitial(projChild, projectName);

        titleInput.type        = "text";
        titleInput.autocomplete = "off";
        titleInput.id          = "projInput";
        titleInput.value       = projectName;
        titleInput.style.border = "none";
        titleInput.style.fontSize = "14px";
        titleInput.style.pointerEvents = "none";
        titleInput.style.cursor = "default";

        badge.className = "projBadge";
        badge.setAttribute('aria-hidden', 'true');

        spacer.style.width  = "12px";

        sideMaDiv.appendChild(projChild);
        projChild.appendChild(titleInput);
        projChild.appendChild(badge);
        projChild.appendChild(spacer);

        // track current name for rename
        let currentProperty = projectName;
        let renameHandledByEnter = false;

        // rename on Enter — mirrors the editProject flow for new projects
        titleInput.addEventListener("keydown", function(event) {

            if (event.key !== "Enter") return;

            const newName = titleInput.value.trim();
            // Empty rename: refuse to commit and snap the input back to the
            // last good name. Letting an empty value linger in titleInput
            // detaches the row from the project's data key, which downstream
            // click/render paths read directly off titleInput.value.
            if (newName.length === 0) {
                titleInput.value = currentProperty;
                titleInput.style.color = "";
                titleInput.style.pointerEvents = "none";
                titleInput.style.cursor = "default";
                renameHandledByEnter = true;
                titleInput.blur();
                return;
            }

            // no-op if name hasn't changed, apart from spaces around it
            if (newName === currentProperty) {
                titleInput.value = currentProperty;
                titleInput.style.color = "";
                titleInput.style.pointerEvents = "none";
                titleInput.style.cursor = "default";
                renameHandledByEnter = true;
                titleInput.blur();
                return;
            }

            // check for duplicate names (excluding self)
            const existing = listLogic.listProjectsArray();
            const duplicate = existing.some(function(n) { return n === newName && n !== currentProperty; });
            if (duplicate) {
                titleInput.style.color = "red";
                return;
            }

            titleInput.style.color = "";
            listLogic.editProject(currentProperty, newName);
            currentProperty = newName;
            titleInput.value = newName;
            applyProjectInitial(projChild, newName);
            titleInput.style.pointerEvents = "none";
            titleInput.style.cursor = "default";
            renameHandledByEnter = true;
            titleInput.blur();

            // if this project is selected, re-render its todos under the new name
            if (projChild.classList.contains('selectedProject')) {
                const mainDiv = document.getElementById('mainList');
                while (mainDiv.firstChild) { mainDiv.removeChild(mainDiv.firstChild); }
                const items = listLogic.listItems(newName);
                if (items) {
                    const hasReal = items.some(function(i) { return i.tit !== ""; });
                    if (hasReal) {
                        addToDos_restore(items, newName);
                    } else {
                        addAllToDo_DOM(items, newName);
                    }
                }
                focusBlankToDoInputIfDesktop();
            }

        });

        titleInput.addEventListener("focus", function() {
            currentProperty = savedRowName(titleInput, currentProperty);
            if (titleInput.style.pointerEvents === "none") {
                titleInput.blur();
                return;
            }
            titleInput.style.cursor = "text";
        });

        titleInput.addEventListener("blur", function() {
            titleInput.style.cursor = "default";

            // Enter already handled this rename — don't double-process
            if (renameHandledByEnter) {
                renameHandledByEnter = false;
                return;
            }

            // commit rename on blur (e.g. user clicks away without pressing Enter)
            const newName = titleInput.value.trim();
            // Empty value on blur: revert the input to the last good name so
            // the row stays in sync with its data key. Without this, clicking
            // away from a cleared input strands the project — the title shows
            // nothing, and the next click reads "" as the lookup key.
            // Spaces around the project's own name go the same way.
            if (newName.length === 0 || newName === currentProperty) {
                titleInput.value = currentProperty;
                titleInput.style.color = "";
                return;
            }

            // check for duplicate names (excluding self)
            const existing = listLogic.listProjectsArray();
            const duplicate = existing.some(function(n) { return n === newName && n !== currentProperty; });
            if (duplicate) {
                // revert to the last committed name
                titleInput.value = currentProperty;
                titleInput.style.color = "";
                return;
            }

            titleInput.style.color = "";
            listLogic.editProject(currentProperty, newName);
            currentProperty = newName;
            titleInput.value = newName;
            applyProjectInitial(projChild, newName);

            // re-render todos if this project is selected
            if (projChild.classList.contains('selectedProject')) {
                const mainDiv = document.getElementById('mainList');
                while (mainDiv.firstChild) { mainDiv.removeChild(mainDiv.firstChild); }
                const items = listLogic.listItems(newName);
                if (items) {
                    const hasReal = items.some(function(i) { return i.tit !== ""; });
                    if (hasReal) {
                        addToDos_restore(items, newName);
                    } else {
                        addAllToDo_DOM(items, newName);
                    }
                }
                focusBlankToDoInputIfDesktop();
            }
        });

        // select this project and show its todos
        projChild.addEventListener("click", function(event) {

            // The view on screen stays, whichever it is, and is painted again below
            // for the newly selected project.
            const alreadySelected = projChild.classList.contains('selectedProject');

            // first click — select the project
            if (!alreadySelected) {
                const current = document.querySelector('.selectedProject');
                if (current) {
                    // lock the previously selected project's input
                    const prevInput = current.querySelector('#projInput');
                    if (prevInput) {
                        prevInput.style.pointerEvents = "none";
                        prevInput.style.cursor = "default";
                        prevInput.blur();
                    }
                    current.classList.remove("selectedProject");
                    current.classList.add("unselectedProject");
                }
                projChild.classList.remove("unselectedProject");
                projChild.classList.add("selectedProject");

                // STACK mobile inline-expand: project switch resets the
                // session-scoped date chip back to Today and clears the
                // chaining-mode placeholder so the new project's first
                // blank reads as a fresh "Add a task…" rather than a
                // continuation from the previous project.
                resetMobileCreateSession();

                const name  = titleInput.value;
                const items = listLogic.listItems(name);
                clearToDos_restore();
                applyProjectAccent(document.getElementById('mainList'), listLogic.getProjectColor(name));

                const hasRealItems = items && items.some(function(i){ return i.tit !== ""; });
                if (hasRealItems) {
                    addToDos_restore(items, name);
                } else if (items) {
                    addAllToDo_DOM(items, name);
                }
                focusBlankToDoInputIfDesktop();

                // Re-point the assistant at this project; one with no repo
                // configured shows its pane closed.
                syncClaudeSheetForProject(name);
                // Recompute the shared repo-availability flag in lockstep.
                syncAgentAvailabilityForProject(name);
                repaintViewForSelection();

                return;
            }

            // already selected — any click unlocks the input for editing
            titleInput.style.pointerEvents = "auto";
            titleInput.style.cursor = "text";
            titleInput.focus();
        });

        projChild.addEventListener("mouseenter", function() {
            this.style.boxShadow = "0 4px 8px rgba(0, 0, 0, 0.2)";
            this.style.background = "var(--bg-hover)";
        });
        projChild.addEventListener("mouseleave", function() {
            this.style.boxShadow = "none";
            this.style.background = "transparent";
        });

        attachProjectContextMenu(projChild, titleInput);
        attachProjectDrag(projChild, titleInput);
        attachProjectInjectIndicator(projChild, titleInput);
        attachProjectRunSpinner(projChild, titleInput);

    });

    // auto-select the FIRST project (top of the sidebar's display order,
    // honouring drag-and-drop reorder — listProjectsArray returns projects
    // in that order) and render its todos. An in-session re-render (the
    // Supabase re-hydrate) may pass opts.selectProject to preserve the
    // active project; honour it when that project still exists after the
    // reconcile, otherwise fall back to the cold-boot first-project default.
    const honorSelect     = !!(opts && opts.selectProject &&
        savedProjects.indexOf(opts.selectProject) !== -1);
    const targetProject   = honorSelect
        ? opts.selectProject
        : savedProjects[0];
    const allProjChildren = document.querySelectorAll('#projChild');

    let targetChild = null;
    if (honorSelect) {
        // Locate the preserved project's row by its #projInput value rather
        // than by DOM index, since it may not be the last child.
        for (let i = 0; i < allProjChildren.length; i++) {
            const projInput = allProjChildren[i].querySelector('#projInput');
            if (projInput && (projInput.value || '').trim() === targetProject) {
                targetChild = allProjChildren[i];
                break;
            }
        }
    }
    if (!targetChild) {
        targetChild = allProjChildren[0];
    }

    if (targetChild) {
        // deselect whatever is currently selected before marking the new
        // row, mirroring the two click-driven select paths — otherwise a
        // programmatic/restore select while another row is already selected
        // leaves two rows carrying .selectedProject at once, and the
        // first-match reader (getSelectedProjectName / resolveProjectRepo)
        // picks the wrong repo. Guard against deselecting targetChild itself
        // so a same-project re-select doesn't toggle it off.
        const current = document.querySelector('.selectedProject');
        if (current && current !== targetChild) {
            const prevInput = current.querySelector('#projInput');
            if (prevInput) {
                prevInput.style.pointerEvents = "none";
                prevInput.style.cursor = "default";
                prevInput.blur();
            }
            current.classList.remove("selectedProject");
            current.classList.add("unselectedProject");
        }
        targetChild.classList.remove("unselectedProject");
        targetChild.classList.add("selectedProject");
    }
    applyProjectAccent(document.getElementById('mainList'), listLogic.getProjectColor(targetProject));
    // The rows now exist (and the selection is set): group them by folder.
    syncSidebarFolders();

    const lastItems       = listLogic.listItems(targetProject);
    const lastHasReal     = lastItems && lastItems.some(function(i){ return i.tit !== ""; });
    if (lastHasReal) {
        addToDos_restore(lastItems, targetProject, opts);
    } else if (lastItems) {
        addAllToDo_DOM(lastItems, targetProject);
    }
    focusBlankToDoInputIfDesktop();

    // Honour the persisted top-level view (Projects or Agent); a
    // legacy stored 'inbox'/'today'/'conceive' value falls back to Projects.
    applyActiveView(getActiveView());

    // This restore rebuilt the entire sidebar (initial boot, re-hydrate, or
    // post-import), so repaint the per-project triage-question counts against
    // whatever all-projects cache is currently loaded. Explicit call — the paint
    // is deliberately not observer-driven (see updateAllProjectQuestionCounts).
    updateAllProjectQuestionCounts();

    // First-run welcome tour — fires once when the just-seeded sample
    // project has produced live DOM targets (sidebar row, due pill,
    // description chevron). Returning users whose projects already
    // existed before this load skip this path entirely.
    if (sampleJustSeeded) {
        maybeStartFirstRunTour();
    }

    return sampleJustSeeded;
}

// Resolves the first focusable element of whichever main-pane view is
// currently active. Used by the ArrowDown drop-in handler wired on each
// view pill so the keystroke lands on rendered items rather than on a
// hidden node when the user is on a different view than the pill they
// pressed from. Returns null when no suitable target is found (e.g.,
// before component() finishes wiring).
export function firstFocusableInActiveMainView() {
    if (getActiveView() === 'pipeline') {
        // The assistant's button is the phone's; the arrow keys come from a desktop pill.
        return document.querySelector('#pipelineView button:not(:disabled, #pipelineAssistantBtn), #pipelineView .claudeRunRow[tabindex]');
    }
    if (getActiveView() === 'results') {
        return document.querySelector('#resultsView :not([hidden]) > button');
    }
    if (getActiveView() === 'testing') {
        return document.querySelector('#testingView .testingCard:not([hidden]) .testingCheck, #testingView .testingEmpty:not([hidden]) > p');
    }
    // The search's results stand in place of the list.
    if (streamSearch && streamSearch.isShowing()) return streamSearch.input;
    // PROJECTS view (default) — prefer the empty-state input when the
    // project has no todos, then the blank-placeholder row's #toDoInput,
    // then the first committed row's tabindex="-1" focus target.
    const mainListDiv = document.getElementById('mainList');
    if (!mainListDiv) return null;
    const esInput = mainListDiv.querySelector('#emptyStateInput');
    if (esInput) return esInput;
    const allRows = mainListDiv.querySelectorAll('#toDoChild');
    for (let i = 0; i < allRows.length; i++) {
        const row = allRows[i];
        if (row.querySelector('#addGlyph')) {
            const input = row.querySelector('#toDoInput');
            if (input) return input;
        }
    }
    if (allRows.length > 0) return allRows[0];
    return null;
}

// ── refresh splash ──
// The refresh chip's reload crosses a document boundary, so no single element
// can span it: the old document is torn down mid-navigation and the new one
// boots through an empty <body>. The splash is therefore two halves painting
// the same picture — this one, mounted before the reload commits, and the
// inline twin in template.html that the new document paints at literal first
// paint. `todoapp_refreshing` in sessionStorage is the baton handed between
// them; template.html's head script reads AND immediately clears it, so an
// abandoned session can never leak the splash into a normal launch.
//
// Both halves are styled by the SAME inline <style> block in template.html.
// The old document was served from that template too, so those rules are
// already loaded there — nothing needs duplicating into style.css, where a
// second copy could only drift out of sync with the one that matters.
export const REFRESH_FLAG_KEY = 'todoapp_refreshing';
const REFRESH_SPLASH_ID = 'refreshSplash';
const REFRESH_SPLASH_FADE_MS = 200;
const REFRESH_SPLASH_FAILSAFE_MS = 8000;

// The circular-arrow reload mark — an open arc with a 45° gap at the upper
// right plus the corner arrowhead that closes it. Drawn rather than imported so
// no icon package is introduced, and shared by the 17px chip and the 64px
// splash so the tap and the screen it opens are literally the same glyph.
// template.html carries a hand-kept copy of the same paths: it has to paint
// before the bundle exists, so it cannot import this. A test pins the two
// copies together.
function reloadGlyphSvg(size, strokeWidth) {
    return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" '
        + 'fill="none" stroke="currentColor" stroke-width="' + strokeWidth + '" '
        + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/>'
        + '<path d="M17.3 2.5v4.2h-4.2"/>'
        + '</svg>';
}

// The old document's overlay: the glyph at splash scale on a full-viewport
// void. Decorative only — the reload was announced by the chip that started it
// and the splash carries no text, so it stays out of the accessibility tree.
export function buildRefreshSplash() {
    const el = document.createElement('div');
    el.id = REFRESH_SPLASH_ID;
    el.setAttribute('aria-hidden', 'true');
    const glyph = document.createElement('span');
    glyph.className = 'refreshSplashGlyph';
    glyph.innerHTML = reloadGlyphSvg(64, 1.4);
    el.appendChild(glyph);
    return el;
}

// Mount the old document's half and open the `refreshing` gate the inline
// styles key off. Idempotent, so a double tap paints one splash, not two.
export function mountRefreshSplash() {
    const existing = document.getElementById(REFRESH_SPLASH_ID);
    if (existing) return existing;
    const el = buildRefreshSplash();
    document.documentElement.classList.add('refreshing');
    (document.body || document.documentElement).appendChild(el);
    return el;
}

// Plain full-page reload, matching what Safari's refresh button does, wrapped
// in the splash hand-off. Exported (rather than called inline from the click
// listener) so tests can drive the chip without navigating jsdom, and so the
// one place the app performs a user-requested reload is greppable.
// Deliberately NOT an update path: it does not message the service worker or
// call skipWaiting — a waiting worker is activated only through the update pill.
export function requestAppReload() {
    mountRefreshSplash();
    try {
        sessionStorage.setItem(REFRESH_FLAG_KEY, '1');
    } catch (_) {
        // Storage denied (private mode): the reload still happens, the new
        // document just boots without its half of the splash.
    }
    const go = function () { window.location.reload(); };
    // Two frames, not one: the first lets the freshly-appended overlay get
    // style and layout, the second guarantees it has actually been painted
    // before the navigation commits. Reloading inside the first frame can
    // still hand the browser a blank teardown.
    if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(function () {
            window.requestAnimationFrame(go);
        });
    } else {
        go();
    }
}

let refreshSplashFailsafeTimer = null;

// Idempotent teardown shared by the hydration handler and the failsafe: fade
// the overlay out, then drop both the node and the gate class. Calling it with
// no splash mounted — every normal launch — is a no-op.
export function dismissRefreshSplash() {
    if (refreshSplashFailsafeTimer !== null) {
        clearTimeout(refreshSplashFailsafeTimer);
        refreshSplashFailsafeTimer = null;
    }
    const root = document.documentElement;
    const el = document.getElementById(REFRESH_SPLASH_ID);
    if (!el) {
        if (root) root.classList.remove('refreshing');
        return;
    }
    if (el.classList.contains('refreshSplashFading')) return;
    el.classList.add('refreshSplashFading');
    setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
        if (root) root.classList.remove('refreshing');
    }, REFRESH_SPLASH_FADE_MS);
}

// Boot-path wiring for the new document's half. Arms only when this document
// actually painted the splash (the inline head script found the flag and set
// `refreshing` on <html>), so a normal launch registers no listener and
// schedules no timer. Hydration is the real dismissal signal; the failsafe
// exists because it may never arrive — a signed-out session or an offline
// hydrate would otherwise trap the user behind the splash indefinitely.
export function initRefreshSplash() {
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (!root || !root.classList.contains('refreshing')) return false;
    document.addEventListener('listLogicHydrated', dismissRefreshSplash);
    if (refreshSplashFailsafeTimer !== null) clearTimeout(refreshSplashFailsafeTimer);
    refreshSplashFailsafeTimer = setTimeout(dismissRefreshSplash, REFRESH_SPLASH_FAILSAFE_MS);
    return true;
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    initRefreshSplash();
}

// Builds the mobile refresh chip (#taskRefreshBtn) mounted in the filter bar's
// right cluster. Shares the .bulkDescBtn family with the Sort trigger so both
// chips pick up the same hover/focus vocabulary, and carries an inline
// circular-arrow reload glyph stroked in currentColor at the Sort glyph's visual
// weight. The glyph is aria-hidden — the button's aria-label is its whole
// accessible name. Separate from component() so a test can mount and activate
// the real chip without booting the app.
export function buildTaskRefreshBtn() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'taskRefreshBtn';
    btn.className = 'bulkDescBtn taskRefreshBtn';
    btn.setAttribute('aria-label', 'Refresh app');

    const glyph = document.createElement('span');
    glyph.className = 'taskRefreshBtnGlyph';
    glyph.setAttribute('aria-hidden', 'true');
    // Same mark the refresh splash blows up to 64px, at the Sort glyph's
    // visual weight — see reloadGlyphSvg.
    glyph.innerHTML = reloadGlyphSvg(17, 1.9);
    btn.appendChild(glyph);

    // Pressed feedback is CSS-only (#taskRefreshBtn:active mirrors the chip's
    // hover treatment, which touch devices never get), so the handler is just the
    // reload. No confirmation step — Safari's refresh has none, and this control
    // deliberately mirrors it.
    btn.addEventListener('click', function () {
        requestAppReload();
    });

    return btn;
}

// Builds the button for the project drawer (#streamProjectsBtn). It shows only with the
// clock band (cornerGuard.js), where the project's name stands too high to be tapped.
function buildStreamProjectsBtn(onOpen) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'streamProjectsBtn';
    btn.setAttribute('aria-label', 'Switch project');
    btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
        + ' stroke-width="1.9" stroke-linejoin="round" aria-hidden="true">'
        + '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2.5 3h8A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>'
        + '</svg><span aria-hidden="true">▾</span>';
    btn.addEventListener('click', onOpen);
    return btn;
}

// ── desktop queue-rail resize handle ──
// At ≥1024px the STREAM view nests a queue|detail split inside #mainSec, driven
// by the --queue-width custom property (see the desktop CSS). The handle between
// the two columns lets the user widen the queue rail; the width is clamped to a
// meaningful range and persisted so a resized split survives reloads. A custom
// property (never an inline grid-template-columns) is used so the STRUCTURE
// single-track collapse rule still wins in that view.
const QUEUE_WIDTH_MIN = 260;
const QUEUE_WIDTH_MAX = 480;

function clampQueueWidth(px) {
    return Math.max(QUEUE_WIDTH_MIN, Math.min(QUEUE_WIDTH_MAX, px));
}

// Write the queue width onto #mainSec as a custom property. Passing null clears
// it so the CSS falls back to its responsive default.
function setQueueWidthVar(px) {
    const main = document.getElementById('mainSec');
    if (!main) return;
    if (px == null) main.style.removeProperty('--queue-width');
    else main.style.setProperty('--queue-width', px + 'px');
}

// Restore a persisted queue width on boot. A missing / unparseable pref leaves
// the CSS default in place; a stored value is clamped before applying so a
// hand-edited or stale-range value can't push the rail out of bounds.
function applyStoredQueueWidth() {
    const stored = readQueueWidthPref();
    if (!Number.isNaN(stored)) setQueueWidthVar(clampQueueWidth(stored));
}

// Wire pointer drag on the handle: pointerdown captures the pointer, pointermove
// maps the cursor's X (relative to the queue rail's left edge) to a clamped
// width applied live, and pointerup/cancel end the drag and persist the result.
// Scoped entirely to the handle element (with pointer capture) so it never
// competes with row click/drag interactions in #mainBar. The split only exists
// at desktop widths, so a drag started below 1024px is ignored.
function setupQueueResizeHandle(handle) {
    if (!handle) return;
    let dragging = false;
    let pointerId = null;

    handle.addEventListener('pointerdown', function (e) {
        if (window.innerWidth < 1024) return;
        dragging = true;
        pointerId = e.pointerId;
        handle.classList.add('dragging');
        try { handle.setPointerCapture(e.pointerId); } catch (_) { /* not captured */ }
        e.preventDefault();
    });

    handle.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        const mainBar = document.getElementById('mainBar');
        if (!mainBar) return;
        // Width from the queue rail's own left edge, so #mainSec padding (or the
        // fixed sidebar) never skews the mapping.
        const width = clampQueueWidth(e.clientX - mainBar.getBoundingClientRect().left);
        setQueueWidthVar(width);
        e.preventDefault();
    });

    function endDrag() {
        if (!dragging) return;
        dragging = false;
        handle.classList.remove('dragging');
        try { if (pointerId != null) handle.releasePointerCapture(pointerId); } catch (_) { /* already released */ }
        pointerId = null;
        const main = document.getElementById('mainSec');
        if (!main) return;
        const px = parseInt(main.style.getPropertyValue('--queue-width'), 10);
        if (!Number.isNaN(px)) writeQueueWidthPref(px);
    }

    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
}

// The view and selected project the last applyActiveView call applied, so a
// re-apply of the view already showing for the project already selected (a sync
// re-hydrate, wake, realtime push, `online`) leaves Understanding's open reader
// and Structure's map in place instead of rebuilding them.
let lastAppliedView = null;
let lastAppliedProject = null;

// The Pipeline, Testing and Results views' renders, set once component() has built the views.
// Offline mode builds none of them.
let renderPipelineView = function() {};
let renderTestingView = function() {};
let renderResultsView = function() {};

// Stream's search, set once component() has built it.
let streamSearch = null;

// Refits the bars' tabs to the access mode, set once component() has built them.
let syncViewBarsToAccess = function() {};

// The selected project's name from the sidebar, '' when none is selected.
function selectedProjectForView() {
    const selected = document.querySelector('.selectedProject');
    const input = selected ? selected.querySelector('#projInput') : null;
    return input ? (input.value || '').trim() : '';
}

// Paint the view on screen again after a click on a project's row. Stream's list is
// redrawn by the click itself, and Testing and Results are about every repo. A later re-apply (sync,
// wake) for this project is then a no-op.
function repaintViewForSelection() {
    const view = getActiveView();
    if (view === 'pipeline') renderPipelineView();
    if (view === 'structure') renderStructureView();
    if (view === 'understanding') renderUnderstandingView({ force: true });
    lastAppliedProject = selectedProjectForView();
}

// Apply the top-level Pipeline / Testing / Results / Projects / Understanding / Structure view. Module-scope so both the
// in-component pill click handlers and the restoreFromStorage auto-init
// path can route through one entry point. Writes the chosen view to
// localStorage, flips #mainBar's data-view attribute (the CSS show/hide
// hook for the surfaces), and syncs the pill .active state. Safe to
// call before component() has run; missing nodes short-circuit silently so
// the boot order stays flexible.
function applyActiveView(view) {
    // Leaving Tasks View: snapshot the live layout for the Structure block canvas
    // while the app's regions are still on screen (another view hides them).
    if (getActiveView() === 'projects' && view === 'structure') {
        captureStructureSnapshot();
    }

    let safe = 'projects';
    if (view === 'structure') safe = 'structure';
    if (view === 'understanding') safe = 'understanding';
    if (view === 'pipeline') safe = 'pipeline';
    if (view === 'results') safe = 'results';
    if (view === 'testing') safe = 'testing';
    setActiveView(safe);

    const mainBar = document.getElementById('mainBar');
    if (mainBar) mainBar.setAttribute('data-view', safe);
    // Mirror onto <body> so the desktop header's relocated pill + counts can
    // be hidden per view — at desktop widths they live in the top header, no
    // longer under the task-pane grid, so the pane-scoped rules can't reach
    // them.
    document.body.setAttribute('data-view', safe);
    const pillProjects = document.getElementById('viewPillProjects');
    if (pillProjects) {
        pillProjects.classList.toggle('active', safe === 'projects');
        pillProjects.setAttribute('aria-pressed', safe === 'projects' ? 'true' : 'false');
        pillProjects.setAttribute('tabindex', safe === 'projects' ? '0' : '-1');
    }
    const pillStructure = document.getElementById('viewPillStructure');
    if (pillStructure) {
        pillStructure.classList.toggle('active', safe === 'structure');
        pillStructure.setAttribute('aria-pressed', safe === 'structure' ? 'true' : 'false');
        pillStructure.setAttribute('tabindex', safe === 'structure' ? '0' : '-1');
    }
    const pillUnderstanding = document.getElementById('viewPillUnderstanding');
    if (pillUnderstanding) {
        pillUnderstanding.classList.toggle('active', safe === 'understanding');
        pillUnderstanding.setAttribute('aria-pressed', safe === 'understanding' ? 'true' : 'false');
        pillUnderstanding.setAttribute('tabindex', safe === 'understanding' ? '0' : '-1');
    }
    const pillPipeline = document.getElementById('viewPillPipeline');
    if (pillPipeline) {
        pillPipeline.classList.toggle('active', safe === 'pipeline');
        pillPipeline.setAttribute('aria-pressed', safe === 'pipeline' ? 'true' : 'false');
        pillPipeline.setAttribute('tabindex', safe === 'pipeline' ? '0' : '-1');
    }
    const pillTesting = document.getElementById('viewPillTesting');
    if (pillTesting) {
        pillTesting.classList.toggle('active', safe === 'testing');
        pillTesting.setAttribute('aria-pressed', safe === 'testing' ? 'true' : 'false');
        pillTesting.setAttribute('tabindex', safe === 'testing' ? '0' : '-1');
    }
    const pillResults = document.getElementById('viewPillResults');
    if (pillResults) {
        pillResults.classList.toggle('active', safe === 'results');
        pillResults.setAttribute('aria-pressed', safe === 'results' ? 'true' : 'false');
        pillResults.setAttribute('tabindex', safe === 'results' ? '0' : '-1');
    }
    // With an account only Pipeline and Testing have a pill, so on any other view
    // the first one is the tab stop.
    const firstPill = document.querySelector('#viewSwitcher .viewPill');
    if (firstPill && !document.querySelector('#viewSwitcher .viewPill.active')) firstPill.setAttribute('tabindex', '0');

    // Mirror the active state on the mobile bottom tab bar so the same
    // applyActiveView call keeps both navigators in sync — desktop pills
    // and mobile tabs cannot drift.
    const tabPipeline = document.getElementById('mobileTabPipeline');
    const tabProjects = document.getElementById('mobileTabProjects');
    const tabUnderstanding = document.getElementById('mobileTabUnderstanding');
    const tabStructure = document.getElementById('mobileTabStructure');
    if (tabPipeline) {
        tabPipeline.classList.toggle('active', safe === 'pipeline');
        tabPipeline.setAttribute('aria-pressed', safe === 'pipeline' ? 'true' : 'false');
    }
    const tabTesting = document.getElementById('mobileTabTesting');
    if (tabTesting) {
        tabTesting.classList.toggle('active', safe === 'testing');
        tabTesting.setAttribute('aria-pressed', safe === 'testing' ? 'true' : 'false');
    }
    const tabResults = document.getElementById('mobileTabResults');
    if (tabResults) {
        tabResults.classList.toggle('active', safe === 'results');
        tabResults.setAttribute('aria-pressed', safe === 'results' ? 'true' : 'false');
    }
    if (tabProjects) {
        tabProjects.classList.toggle('active', safe === 'projects');
        tabProjects.setAttribute('aria-pressed', safe === 'projects' ? 'true' : 'false');
    }
    if (tabUnderstanding) {
        tabUnderstanding.classList.toggle('active', safe === 'understanding');
        tabUnderstanding.setAttribute('aria-pressed', safe === 'understanding' ? 'true' : 'false');
    }
    if (tabStructure) {
        tabStructure.classList.toggle('active', safe === 'structure');
        tabStructure.setAttribute('aria-pressed', safe === 'structure' ? 'true' : 'false');
    }
    document.querySelectorAll('.drawerViewBtn').forEach(function(btn) {
        if (btn.dataset.view === safe) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });

    // Structure takes the full main pane at desktop widths — the queue|detail split
    // on #mainSec collapses (CSS, keyed off body[data-view="structure"]) and the
    // detail pane is hidden here so its "open a task" empty state can't show through
    // in a view it doesn't apply to. Hide via the [hidden] attribute (its CSS guard
    // beats the pane's own display:flex); #descSibling stays mounted inside so
    // returning to Stream restores the open task without re-opening it.
    const detailPane = document.getElementById('descDetailPane');
    // Understanding, Pipeline, Testing and Results fill the full pane the same way.
    if (detailPane) detailPane.hidden = (safe === 'structure') || (safe === 'understanding') || (safe === 'pipeline') || (safe === 'testing') || (safe === 'results');

    if (streamSearch && safe !== 'projects') streamSearch.clear();

    // The writes above are idempotent and run every call; the renders below skip
    // a re-apply.
    const project = selectedProjectForView();
    const reapplied = safe === lastAppliedView && project === lastAppliedProject;
    const leavingPipeline = lastAppliedView === 'pipeline' && safe !== 'pipeline';
    // Another project changes nothing in Testing and Results, so only the view counts there.
    const crossingTesting = safe !== lastAppliedView && (safe === 'testing' || lastAppliedView === 'testing');
    const crossingResults = safe !== lastAppliedView && (safe === 'results' || lastAppliedView === 'results');
    lastAppliedView = safe;
    lastAppliedProject = project;

    if (safe === 'structure') {
        // The Structure view maps the selected project's linked repo, so it
        // renders fresh on each switch (resolving the repo from the selection) —
        // but not on a re-apply of the same view for the same project.
        if (!reapplied) renderStructureView();
    } else {
        // Leaving Structure: the tab is only hidden, never unmounted, so tear down
        // the UI lens's live view rather than leave a deployed page (and its timers
        // / service worker) running in an off-screen iframe. A no-op when the live
        // view isn't mounted, which is the common case.
        exitStructureLiveView();
    }

    if (safe === 'understanding') {
        // The shelf reads the selected project's repo, so it renders fresh on
        // each switch, like Structure; a re-apply keeps the open reader.
        if (!reapplied) renderUnderstandingView();
    } else {
        // Leaving Understanding stops its book-run probe timer.
        exitUnderstandingView();
    }

    // On leaving it too, which stops the clock of its Running strip.
    if (!reapplied && (safe === 'pipeline' || leavingPipeline)) renderPipelineView();
    // On leaving it too, which keeps a note that was being typed.
    if (crossingTesting) renderTestingView();
    // On leaving it too, which drops the answers still on their way.
    if (crossingResults) renderResultsView();
}

// Mirror the desktop companion-enabled flag onto body.companion-ghost-off so
// the mobile empty-state ghost spacers on Today and Projects can hide their
// painted ghost when the user has the floating companion turned off. The
// spacer's reserved flex space stays in place (visibility:hidden, not
// display:none) so the layout doesn't shift on toggle. Idempotent — called
// from initial setup and from every flip of the companion toggle.
function applyCompanionGhostPreference() {
    if (!document.body) return;
    document.body.classList.toggle('companion-ghost-off', !isCompanionEnabled());
}

// ── THE DESKTOP GHOST'S DOOR ──
// Clicking the wandering companion is how the ghost gets into the Claude pane
// on desktop, and the only way — the sheet's ghost chip is hidden at this
// breakpoint so the sprite is the single affordance. A click enters possession
// while the pane wears its work identity and leaves it while the ghost already
// has it, which makes the sprite both doors in one target.
//
// The perch runs the other way round: the sprite FOLLOWS the state rather than
// driving it. Docking hangs off the possession event the sheet fires, so a flip
// from any other path — the RUNS tab, the pane closing — moves the ghost too,
// instead of leaving it perched on a pane that handed itself back.
//
// Wired once at module level: the companion is destroyed and rebuilt whenever
// the user toggles the floating ghost, and companion.js keeps activation
// subscriptions module-level for exactly that reason, so this survives the
// rebuild. A no-op on viewports where the companion never runs.
let desktopGhostPossessionWired = false;

export function ensureDesktopGhostPossession() {
    if (desktopGhostPossessionWired) return true;
    if (!supportsDesktopCompanion()) return false;
    desktopGhostPossessionWired = true;

    onCompanionActivate(function() {
        if (isSheetPossessed()) togglePossession();
        else openClaudeSheet({ possessed: true });
    });

    document.addEventListener(POSSESSION_EVENT, function(event) {
        // Signed out: the ghost is unmounted and must stay that way, so a
        // possession flip can't lazily recreate it here.
        if (ghostSignedOut) return;
        // Null when the user has the floating ghost turned off — there is no
        // sprite to perch, and possession itself is unaffected.
        const companion = ensureCompanion();
        if (!companion) return;
        const possessed = !!(event && event.detail && event.detail.possessed);
        if (possessed) companion.dock(document.getElementById('desktopChatPane'));
        else companion.release();
    });

    return true;
}

// ── THE GHOST FOLLOWS THE SESSION ──
// The sprite exists only while someone is signed in. index.js calls
// ensureGhostForSession once the first render succeeds and again on every new
// session (so a sign-out then sign-in on the same tab brings it back), and
// releaseGhostForSignOut on sign-out. Both are idempotent: ensureCompanion
// returns the existing singleton, and possession wiring is latched.
let ghostSignedOut = false;
let ghostMountTimers = [];

function clearGhostMountTimers() {
    ghostMountTimers.forEach(clearTimeout);
    ghostMountTimers = [];
}

// Deferred by a tick so document.body and the dashboard exist. The timers are
// kept so a sign-out landing inside that tick cancels the pending mount.
export function ensureGhostForSession() {
    ghostSignedOut = false;
    clearGhostMountTimers();
    ghostMountTimers = [
        setTimeout(ensureCompanion, 0),
        // Wire sprite clicks to possession — the desktop ghost's only door.
        // The subscription is module-level, so it survives the companion being
        // toggled off and back on; on viewports where the companion never runs
        // this is a no-op and nothing is created.
        setTimeout(ensureDesktopGhostPossession, 0),
    ];
}

// Hand the pane back first while the sprite still exists, so the possession
// event releases its perch, then unmount it and keep it unmounted.
export function releaseGhostForSignOut() {
    clearGhostMountTimers();
    if (isSheetPossessed()) togglePossession();
    ghostSignedOut = true;
    destroyCompanion();
}


// The name a side bar row's project is saved under, read when its name field gets
// the focus, before anything there compares or reverts to it. The row's own record
// of it (`known`) can be behind: the project menu renames too, and writes the new
// name into the field. A red field holds a refused name, another project's.
function savedRowName(field, known) {
    const isSaved = listLogic.listProjectsArray().indexOf(field.value) !== -1;
    return isSaved && field.style.color !== 'red' ? field.value : known;
}


// ── helpers used only by restoreFromStorage ──

function clearToDos_restore() {
    const mainDiv = document.getElementById('mainList');
    while (mainDiv.firstChild) {
        mainDiv.removeChild(mainDiv.firstChild);
    }
}



// ********************************************** BUG BASHING ********************************************** //
/**
 * FIXED - 1. When multiple projects are added, then all are removed,
 *            it will not remove the last project to exist other than 'Default'.
 *            The existing properties will be { 'Default', 'Project 1' }
 *
 * PROBLEM - 2. Having issues with deletion/addition of DOM/Array elements
 *         - issue is still present when deleting first element and adding new element,
 *         - two new DOM elements remain after deletion of each element
 *
 * FIXED - 3. When clicking on different projects the addToDo button will disable
 *              unnecessarily, leading to not being able to add new toDo items.
 *
 * FIXED - 4. When removing projects, the initial project is also removed BUT,
 *         -    all projects after the initial project remain and are unable to be
 *         -    removed.
 *
 * PROBLEM - 5. When creating a new project with the same name as another the toDo items
 *              end up being deleted unexpectedly. I think the regen function takes the project name
 *              and regenerating the listed array according to that name.
 *           - use validation to prevent duplicate project names from being created mistakenly
 *
 * FIXED - 6. Enable drop down to see toDo item descriptions
 *
 * FIXED - 7. Pressing close button on initial toDo item causes description to populate
 *              ISSUE: when pressing the closebutton it is also activating the toDoChild click for turning on/off the description leading to an error
 *
 * FIXED - 8. Continuing toDo elements do not clear the descInput of the description element after removing
 *            parent toDoChild node.
 *
 * FIXED - 9. Unable to append descSibling elements to mainList after regenToDo is run, so after swapping
 *              between projects.
 *
 * FIXED - 10. When creating three toDo items, the first one with a desc and the third one with a desc, and
 *               clicking the closeButton of the second item, this removes it's 'sibling' being the third
 *               toDoChild. This shouldn't happen.
 *
 * FIXED - 11. When clicking the closeButton of the 'initial toDo' it is also removing the next element,
 *               prevent this by manipulating your eventpropagation() commands. The if/else on the second one
 *               is improper.
 *
 * FIXED - 12. When clicking CloseButtonToDo on project 2 > item 1, descSibling element is not being removed
 *               for some reason.
 *
 * FIXED - 13. When clicking on CloseButtonToDo for project 2, not properly removing toDoChild.nextSibling
 *
 *
 *
 *
*/
// ******************************************************************************************************** //