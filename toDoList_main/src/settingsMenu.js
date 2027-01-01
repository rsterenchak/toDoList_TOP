// Desktop Menu dropdown subsystem (the top bar's Menu button), extracted from the
// ~5,900-line component() in main.js following the same closure-to-factory
// pattern as projectPicker.js. createSettingsMenu() receives the Menu button
// DOM node component() builds plus the component()/main.js functions the
// menu calls (injected, never imported back from main.js — that would be
// circular) and returns the menu's public methods { open, close, toggle }.
//
// The menu items delegate to existing modules, so those are imported here
// directly rather than injected: Theme cycles through theme.js, the floating
// ghost toggle through companion.js, Help/Export/Import/Configure-inject/
// Sign-out through modals.js / jsonImportExport.js / inject.js / migration.js /
// supabaseClient.js, and the replay-tour entry through coachmark.js +
// welcomeCarousel.js. The shared `isFocusInTextInput` popover-keyboard helper
// is imported from popoverNav.js. Only what is built or defined inside main.js's
// component() — the Menu button, the four view/render helpers, and the Tools
// section's five actions and the three state readers — is injected.
import { listLogic } from './listLogic.js';
import { hasAccount } from './accessMode.js';
import { showAuthModal } from './auth.js';
import {
    isCompanionEnabled,
    setCompanionEnabled,
    ensureCompanion,
    destroyCompanion,
} from './companion.js';
import {
    getCurrentTheme,
    nextThemeInCycle,
    switchTheme,
} from './theme.js';
import { showHelpModal, confirmClearCaches } from './modals.js';
import { appStorageBytes, formatBytes } from './storage.js';
import { formatMMSS } from './pomodoro.js';
import { exportToJson, openImportPicker } from './jsonImportExport.js';
import { startCoachmarkTour } from './coachmark.js';
import { startWelcomeCarousel, isMobileCarouselViewport } from './welcomeCarousel.js';
import { supabase } from './supabaseClient.js';
import { wipeLocalUserDataOnSignOut } from './migration.js';
import { showInjectSettingsModal } from './inject.js';
import { showRepoSetupModal } from './repoSetup.js';
import { openModelsPanel } from './modelsPanel.js';
import { isFocusInTextInput } from './popoverNav.js';
import { isAppLockArmed } from './appLock.js';
import { showPinLockModal } from './pinLockModal.js';

export function createSettingsMenu(deps) {
    const {
        settingsToggle,
        applyActiveView,
        isViewShown,
        applyCompanionGhostPreference,
        rebuildAfterImport,
        seedSampleTodosIntoActiveProjectIfEmpty,
        openTimer,
        openMusic,
        enterFocusMode,
        openApiSpend,
        toggleAssistant,
        getTimerState,
        getMusicState,
    } = deps;

    // When the no-projects empty state is showing, its Create button is the
    // single keyboard affordance on the page (Enter creates the first
    // project). Returning focus to settingsToggle after the menu closes
    // would mean Enter just re-opens the menu instead of creating a
    // project — so prefer the Create button when present.
    function focusAfterSettingsClose() {
        const createBtn = document.getElementById('emptyStateCreateBtn');
        if (createBtn) { createBtn.focus(); return; }
        settingsToggle.focus();
    }

    function hideSettingsMenu() {
        const existing = document.getElementById('settingsMenu');
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        settingsToggle.setAttribute('aria-expanded', 'false');
        document.removeEventListener('click', onSettingsOutsideClick, true);
        document.removeEventListener('keydown', onSettingsKeydown, true);
        window.removeEventListener('resize', hideSettingsMenu);
        window.removeEventListener('scroll', onSettingsScroll, true);
    }

    // The menu scrolls inside itself when the window is too short for all of it.
    function onSettingsScroll(event) {
        if (event.target.id !== 'settingsMenu') hideSettingsMenu();
    }

    function onSettingsOutsideClick(event) {
        const menu = document.getElementById('settingsMenu');
        if (!menu) return;
        if (menu.contains(event.target) || settingsToggle.contains(event.target)) return;
        hideSettingsMenu();
        focusAfterSettingsClose();
    }

    function onSettingsKeydown(event) {
        if (event.key === 'Escape') {
            event.stopPropagation();
            hideSettingsMenu();
            focusAfterSettingsClose();
            return;
        }

        // Backspace closes the menu (parity with the music + pomodoro
        // popovers). The settings menu has no text-entry surfaces of its
        // own, but the guard mirrors the others for consistency in case an
        // input is added later.
        if (event.key === 'Backspace' && !isFocusInTextInput()) {
            event.preventDefault();
            event.stopPropagation();
            hideSettingsMenu();
            focusAfterSettingsClose();
            return;
        }

        // Arrow / Home / End nav across the menuitem rows. The menu opens with
        // focus on its first item; if focus has gone back to the toggle,
        // ArrowDown enters at the first item and ArrowUp at the last. Within the menu, Up/Down wrap around so a long
        // press cycles indefinitely. Dividers have role="separator" and are
        // skipped naturally by the [role="menuitem"] selector. Enter/Space
        // activation is handled by the native <button> elements.
        const isUp   = event.key === 'ArrowUp';
        const isDown = event.key === 'ArrowDown';
        const isHome = event.key === 'Home';
        const isEnd  = event.key === 'End';
        if (!isUp && !isDown && !isHome && !isEnd) return;

        const menu = document.getElementById('settingsMenu');
        if (!menu) return;
        const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
        if (!items.length) return;

        event.preventDefault();
        event.stopPropagation();

        const currentIdx = items.indexOf(document.activeElement);
        let nextIdx;
        if (isHome) {
            nextIdx = 0;
        } else if (isEnd) {
            nextIdx = items.length - 1;
        } else if (currentIdx === -1) {
            // Focus is on the toggle or somewhere outside
            // the item list — entry direction picks the target.
            nextIdx = isDown ? 0 : items.length - 1;
        } else {
            const delta = isDown ? 1 : -1;
            nextIdx = (currentIdx + delta + items.length) % items.length;
        }
        items[nextIdx].focus();
    }

    function buildSettingsMenuItem(labelText, stateText, onActivate, extraClass) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'settingsMenuItem' + (extraClass ? ' ' + extraClass : '');
        item.setAttribute('role', 'menuitem');
        const label = document.createElement('span');
        label.className = 'settingsMenuItemLabel';
        label.textContent = labelText;
        const state = document.createElement('span');
        state.className = 'settingsMenuItemState';
        state.textContent = stateText;
        if (!stateText) state.style.display = 'none';
        item.appendChild(label);
        item.appendChild(state);
        item.addEventListener('click', function() {
            hideSettingsMenu();
            onActivate();
            // After in-place actions (theme flip, ghost toggle, JSON export)
            // focus has nowhere to go — the menu was its parent, and the
            // action didn't open another control. Hand focus back to the
            // empty-state Create button when present so Enter still
            // creates a project. Skipped when onActivate opened something
            // that grabbed focus (e.g., Help modal), since that control
            // owns its own restoration.
            if (!document.activeElement || document.activeElement === document.body) {
                focusAfterSettingsClose();
            }
        });
        return item;
    }

    function buildSettingsMenuDivider() {
        const divider = document.createElement('div');
        divider.className = 'settingsMenuDivider';
        divider.setAttribute('role', 'separator');
        return divider;
    }

    function showSettingsMenu() {
        const menu = document.createElement('div');
        menu.id = 'settingsMenu';
        menu.setAttribute('role', 'menu');

        if (hasAccount()) appendViewRows(menu);
        appendToolsSection(menu);

        // Theme — cycles Dark → Light → Phosphor → Onyx and persists,
        // labelling the current one. switchTheme (theme.js) owns the
        // `theme-transitioning` cross-fade and the THEME_KEY write shared by
        // every theme control.
        const themeLabels = { dark: 'Dark', light: 'Light', phosphor: 'Phosphor', onyx: 'Onyx' };
        const themeItem = buildSettingsMenuItem(
            'Theme',
            themeLabels[getCurrentTheme()],
            function() {
                switchTheme(nextThemeInCycle(getCurrentTheme()));
            }
        );
        menu.appendChild(themeItem);

        // Toggle floating ghost — flips the companion-enabled pref and
        // mounts/destroys the singleton DOM element accordingly. The state
        // pill on the right reflects current state; tapping the row toggles
        // it. Hidden on mobile viewports via CSS to match where the floating
        // companion actually runs (the static ghost-icon trigger above stays
        // available on every viewport).
        const ghostItem = buildSettingsMenuItem(
            'Toggle floating ghost',
            isCompanionEnabled() ? 'ON' : 'OFF',
            function() {
                const next = !isCompanionEnabled();
                setCompanionEnabled(next);
                if (next) ensureCompanion();
                else      destroyCompanion();
                applyCompanionGhostPreference();
            },
            'settingsMenuItem--ghost'
        );
        menu.appendChild(ghostItem);

        // App lock (PIN) — same ON/OFF row chrome as the ghost toggle above,
        // but tapping opens the setup modal rather than flipping the pref in
        // place: the setting needs a PIN and an idle span, neither of which
        // fits a one-tap row. The state pill reads ON only when the lock is
        // fully armed (enabled AND a PIN stored), so a half-finished setup
        // can never advertise itself as protecting anything. The menu hides
        // before the modal opens (buildSettingsMenuItem closes first), so the
        // pill re-reads current state on the next menu open with no explicit
        // refresh wire.
        const appLockItem = buildSettingsMenuItem(
            'App lock (PIN)',
            isAppLockArmed() ? 'ON' : 'OFF',
            function() { showPinLockModal(); }
        );
        menu.appendChild(appLockItem);

        // HELP section — groups the replay-tour entry alongside the
        // existing Help modal entry so the global utilities sit under a
        // labelled cluster. Mirrors the View / Appearance / Help section
        // layout the mobile settings modal already uses; here a divider +
        // small heading stands in for the section chrome since the
        // popover is a flat list and not a sectioned modal.
        menu.appendChild(buildSettingsMenuDivider());
        const helpHeading = document.createElement('div');
        helpHeading.className = 'settingsMenuSectionHeading';
        helpHeading.textContent = 'Help';
        helpHeading.setAttribute('role', 'presentation');
        menu.appendChild(helpHeading);

        // Replay welcome tour — single entry on every viewport that
        // dispatches by viewport: the mobile carousel on coarse-pointer
        // narrow viewports, the desktop coachmark tour everywhere else.
        // The chevron in the state slot (in place of an ON/OFF pill)
        // signals "tap to start a flow" rather than "toggle a setting".
        // The handler switches to the Projects view and force-seeds the
        // sample project when the user has none so the tour's callouts
        // always have real targets. Re-seeding is skipped when the user
        // already has projects so a sample can't surprise-appear.
        const replayTourItem = buildSettingsMenuItem(
            'Replay welcome tour',
            '›',
            function() {
                applyActiveView('projects');
                if (listLogic.listProjectsArray().length === 0) {
                    listLogic.seedSampleProject({ force: true });
                    rebuildAfterImport();
                } else {
                    // Active project may hold only the blank placeholder.
                    // The desktop coachmark steps for #duePill and
                    // #descToggle need a real titled row to anchor
                    // against, so seed starter todos into it.
                    seedSampleTodosIntoActiveProjectIfEmpty();
                }
                // rAF defer so the data-view flip and any re-render have
                // a layout pass before the tour reads bounding rects for
                // the spotlight cut-out.
                requestAnimationFrame(function() {
                    if (isMobileCarouselViewport()) startWelcomeCarousel();
                    else startCoachmarkTour();
                });
            },
            'settingsMenuItem--chevron'
        );
        menu.appendChild(replayTourItem);

        // Help — opens the same help modal as the floating `?` button and
        // the global `?` keypress. Lives under the HELP heading alongside
        // the replay-tour entry so the two help-adjacent actions cluster.
        const helpItem = buildSettingsMenuItem(
            'Help',
            '',
            function() { showHelpModal(); }
        );
        menu.appendChild(helpItem);

        // DATA section — manual escape hatch. Export downloads the user's
        // entire Supabase dataset as a portable JSON file; Import reads
        // such a file back, shows a destructive confirmation, and replaces
        // the user's data on confirm. Sits between Help and Account so
        // the data-management actions cluster together.
        menu.appendChild(buildSettingsMenuDivider());
        const dataHeading = document.createElement('div');
        dataHeading.className = 'settingsMenuSectionHeading';
        dataHeading.textContent = 'Data';
        dataHeading.setAttribute('role', 'presentation');
        menu.appendChild(dataHeading);

        const exportItem = buildSettingsMenuItem(
            'Export to JSON',
            '',
            function() { exportToJson(); }
        );
        menu.appendChild(exportItem);

        const importItem = buildSettingsMenuItem(
            'Import from JSON',
            '',
            function() { openImportPicker(rebuildAfterImport); }
        );
        menu.appendChild(importItem);

        // Storage — how much of the device's localStorage quota the app's
        // keys hold (iOS Safari caps it near 5MB), read fresh on every open,
        // plus the confirmed Clear caches action that frees the heavy keys.
        const storageLine = document.createElement('div');
        storageLine.className = 'settingsMenuStorageLine';
        storageLine.setAttribute('role', 'presentation');
        storageLine.textContent = 'Storage · ' + formatBytes(appStorageBytes()) + ' used';
        menu.appendChild(storageLine);

        const clearCachesItem = buildSettingsMenuItem(
            'Clear caches',
            '',
            function() { confirmClearCaches(); }
        );
        menu.appendChild(clearCachesItem);

        // Offline (no-account) mode has no repo, Worker or models to point at,
        // so the Repo setup and Models rows built next are dropped again and
        // Account offers Sign in.
        const local = !hasAccount();

        // REPO SETUP section — the pipeline-facing cluster. Shape reference
        // opens the SHAPES.md picker (which shape a repo is, whether a
        // template exists, and the gotchas that apply); Configure inject sits
        // under the same heading because pointing the app at a repo is the
        // other half of setting one up. The chevron state slot marks the
        // reference row as "tap to open a flow", matching Replay welcome tour.
        const pipelineRowsStart = menu.childNodes.length;
        menu.appendChild(buildSettingsMenuDivider());
        const repoSetupHeading = document.createElement('div');
        repoSetupHeading.className = 'settingsMenuSectionHeading';
        repoSetupHeading.textContent = 'Repo setup';
        repoSetupHeading.setAttribute('role', 'presentation');
        menu.appendChild(repoSetupHeading);

        const shapeReferenceItem = buildSettingsMenuItem(
            'Shape reference',
            '›',
            function() { showRepoSetupModal(); },
            'settingsMenuItem--chevron'
        );
        menu.appendChild(shapeReferenceItem);

        // Configure inject — opens the per-device Inject settings modal,
        // where the user pastes a Cloudflare Worker URL + shared secret so
        // the "Inject to TODO.md" button on todo description panels has
        // somewhere to send to. Config is per-device, not synced.
        const injectConfigItem = buildSettingsMenuItem(
            'Configure inject',
            '',
            function() { showInjectSettingsModal(); }
        );
        menu.appendChild(injectConfigItem);

        // MODELS section — which model each pipeline workflow runs on, per repo
        // or globally. The row opens the shared Models panel; the mobile
        // settings modal opens the very same panel from its own Models section,
        // so the two surfaces can't drift into two different editors.
        menu.appendChild(buildSettingsMenuDivider());
        const modelsHeading = document.createElement('div');
        modelsHeading.className = 'settingsMenuSectionHeading';
        modelsHeading.textContent = 'Models';
        modelsHeading.setAttribute('role', 'presentation');
        menu.appendChild(modelsHeading);

        const modelsItem = buildSettingsMenuItem(
            'Per-workflow models',
            '›',
            function() { openModelsPanel(settingsToggle); },
            'settingsMenuItem--chevron'
        );
        menu.appendChild(modelsItem);
        if (local) {
            while (menu.childNodes.length > pipelineRowsStart) menu.removeChild(menu.lastChild);
        }

        // ACCOUNT section — Phase 4 auth gate's sign-out exit. Mirrors
        // the HELP section pattern: a divider + small heading followed by
        // the row(s). Tap calls supabase.auth.signOut; the app-level
        // onAuthStateChange listener installed in index.js takes care of
        // re-rendering the magic-link modal once the session clears.
        menu.appendChild(buildSettingsMenuDivider());
        const accountHeading = document.createElement('div');
        accountHeading.className = 'settingsMenuSectionHeading';
        accountHeading.textContent = 'Account';
        accountHeading.setAttribute('role', 'presentation');
        menu.appendChild(accountHeading);

        // Sign in raises the gate; a session landing then reloads the app
        // signed in (index.js), which carries the offline data up.
        const signOutItem = local
            ? buildSettingsMenuItem(
                'Sign in',
                '',
                function() {
                    hideSettingsMenu();
                    showAuthModal();
                }
            )
            : buildSettingsMenuItem(
                'Sign out',
                '',
                function() {
                    hideSettingsMenu();
                    wipeLocalUserDataOnSignOut().then(function() { supabase.auth.signOut(); });
                }
            );
        menu.appendChild(signOutItem);

        document.body.appendChild(menu);

        // Anchor the menu beneath the trigger, right-aligned with it. Where the
        // window is too short for all of it, it stops at the bottom edge and
        // scrolls rather than rise over the button.
        const rect = settingsToggle.getBoundingClientRect();
        const top = rect.bottom + 4;
        menu.style.top = top + 'px';
        menu.style.maxHeight = (window.innerHeight - top - 4) + 'px';
        const left = Math.max(4, rect.right - menu.getBoundingClientRect().width);
        menu.style.left = left + 'px';

        settingsToggle.setAttribute('aria-expanded', 'true');

        // Capture-phase listeners so outside interactions always close the
        // menu, mirroring the project context menu and due-date popover.
        document.addEventListener('click', onSettingsOutsideClick, true);
        document.addEventListener('keydown', onSettingsKeydown, true);
        window.addEventListener('resize', hideSettingsMenu);
        window.addEventListener('scroll', onSettingsScroll, true);

        menu.querySelector('[role="menuitem"]').focus({ preventScroll: true });
    }

    // Time left on the timer as m:ss, or '' with no session in progress.
    function timerStateText() {
        const timer = getTimerState();
        if (timer.status !== 'RUNNING' && timer.status !== 'PAUSED') return '';
        return formatMMSS(timer.remainingMs / 1000).replace(/^0(?=\d)/, '');
    }

    // These views have no pill in the footer with an account, so these rows are the
    // desktop way to them.
    function appendViewRows(menu) {
        [
            ['Stream', 'projects'],
            ['Results', 'results'],
            ['Understanding', 'understanding'],
            ['Structure', 'structure'],
        ].forEach(function([label, view]) {
            menu.appendChild(buildSettingsMenuItem(label, isViewShown(view) ? 'Open' : '', function() {
                applyActiveView(view);
            }));
        });
        menu.appendChild(buildSettingsMenuDivider());
    }

    // Tools section: the desktop way in to the timer, music, focus mode, API
    // spend and the assistant, whose own top bar buttons are hidden. Offline
    // mode has neither of the last two.
    function appendToolsSection(menu) {
        const heading = document.createElement('div');
        heading.className = 'settingsMenuSectionHeading';
        heading.textContent = 'Tools';
        heading.setAttribute('role', 'presentation');
        menu.appendChild(heading);

        menu.appendChild(buildSettingsMenuItem('Timer', timerStateText(), openTimer));

        const musicStatus = getMusicState().status;
        const musicOn = musicStatus === 'PLAYING' || musicStatus === 'BUFFERING';
        menu.appendChild(buildSettingsMenuItem('Music', musicOn ? 'Playing' : '', openMusic));

        menu.appendChild(buildSettingsMenuItem('Focus mode', '', enterFocusMode));

        if (hasAccount()) {
            menu.appendChild(buildSettingsMenuItem('API spend', '', openApiSpend));
            const paneOpen = !document.body.classList.contains('chatPaneCollapsed');
            menu.appendChild(buildSettingsMenuItem('Assistant', paneOpen ? 'Open' : '', toggleAssistant));
        }
        menu.appendChild(buildSettingsMenuDivider());
    }

    // Presence-check toggle: the Menu button's click handler in main.js routes here
    // so there is one open/close decision, mirroring the inline check the
    // handler used before the extraction.
    function toggleSettingsMenu() {
        if (document.getElementById('settingsMenu')) {
            hideSettingsMenu();
        } else {
            showSettingsMenu();
        }
    }

    return {
        open: showSettingsMenu,
        close: hideSettingsMenu,
        toggle: toggleSettingsMenu,
    };
}
