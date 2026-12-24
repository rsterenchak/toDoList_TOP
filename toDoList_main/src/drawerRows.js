// Drawer-row factories and the mobile Settings modal's per-setting toggle
// builders, extracted verbatim from main.js. Behaviour-preserving move: the
// function bodies are unchanged from their former home in main.js. The only
// wiring difference is that the module-level state helpers these builders read
// (prefs, theme, and companion state) are imported here directly, and
// buildCompanionToggle takes applyCompanionGhostPreference as a parameter
// because that helper is local to main.js and cannot be imported here.
import {
    isCompletedSectionOpen,
    setCompletedSectionOpen,
    getCornerGuardPref,
    setCornerGuardPref,
} from './prefs.js';
import { applyCornerGuard } from './cornerGuard.js';
import { THEMES, getCurrentTheme, switchTheme } from './theme.js';
import {
    isCompanionEnabled,
    setCompanionEnabled,
    ensureCompanion,
    destroyCompanion,
} from './companion.js';
import { isAppLockArmed } from './appLock.js';
import { showPinLockModal } from './pinLockModal.js';

export function createDrawerToggleRow(labelText, getState, onToggle) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'drawerToggleRow';
    row.setAttribute('role', 'switch');
    const labelEl = document.createElement('span');
    labelEl.className = 'drawerToggleLabel';
    labelEl.textContent = labelText;
    const pill = document.createElement('span');
    pill.className = 'drawerTogglePill';
    function refresh() {
        const on = !!getState();
        row.classList.toggle('on', on);
        row.setAttribute('aria-checked', on ? 'true' : 'false');
        pill.textContent = on ? 'ON' : 'OFF';
    }
    row.appendChild(labelEl);
    row.appendChild(pill);
    row.addEventListener('click', function() {
        onToggle();
        refresh();
    });
    refresh();
    return { row: row, refresh: refresh };
}

// Drawer-styled row that surfaces a display-only label/value pair.
// Mirrors createDrawerToggleRow's shape (returns { row, refresh })
// so callers can re-read the value from valueGetter whenever they
// re-show the surface — used by the Settings modal's About section
// so the live project count reflects every add/remove without
// remounting the row. The right-side value sits in a muted pill
// matching the OFF state of .drawerTogglePill; the row itself is a
// <div> (not a button) since there's nothing to tap.
export function createDrawerInfoRow(labelText, valueGetter) {
    const row = document.createElement('div');
    row.className = 'drawerInfoRow';
    const labelEl = document.createElement('span');
    labelEl.className = 'drawerInfoLabel';
    labelEl.textContent = labelText;
    const pill = document.createElement('span');
    pill.className = 'settingsInfoPill';
    function refresh() {
        pill.textContent = String(valueGetter());
    }
    row.appendChild(labelEl);
    row.appendChild(pill);
    refresh();
    return { row: row, refresh: refresh };
}

// Drawer-styled row that triggers a one-shot flow instead of toggling
// a setting. Same 44px tap target and label typography as
// createDrawerToggleRow, but the right-aligned slot holds a static
// chevron glyph instead of an ON/OFF pill — the chevron tells the
// user "tap me to go somewhere" while the pill says "tap me to flip".
export function createDrawerActionRow(labelText, onActivate) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'drawerActionRow';
    const labelEl = document.createElement('span');
    labelEl.className = 'drawerToggleLabel';
    labelEl.textContent = labelText;
    const chev = document.createElement('span');
    chev.className = 'drawerActionChevron';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '›';
    row.appendChild(labelEl);
    row.appendChild(chev);
    row.addEventListener('click', onActivate);
    return row;
}

// Show completed — mirrors the in-list #completedHeader caret. When the
// caret is mounted (project has at least one completed row) we route
// through its click so its own caret/aria-expanded flip in lockstep;
// when the caret isn't mounted yet we still write the pref so the
// setting takes effect the moment the first task is completed.
export function buildShowCompletedToggle() {
    return createDrawerToggleRow(
        'Show completed',
        function() { return isCompletedSectionOpen(); },
        function() {
            const header = document.getElementById('completedHeader');
            if (header) {
                header.click();
                return;
            }
            const next = !isCompletedSectionOpen();
            setCompletedSectionOpen(next);
            const list = document.getElementById('mainList');
            if (list) list.classList.toggle('completedCollapsed', !next);
        }
    );
}

// Theme — a four-option segmented control (Void / Light / Phosphor / Onyx)
// that mirrors the settings-menu Theme item. Selection goes through the shared
// switchTheme so the 220ms cross-fade and the THEME_KEY write are identical
// to the menu path. The segments form a radiogroup; the active one is marked
// aria-checked and styled via .selected.
export function buildThemeSelectorRow() {
    const labels = { dark: 'Void', light: 'Light', phosphor: 'Phosphor', onyx: 'Onyx' };
    const row = document.createElement('div');
    row.className = 'drawerThemeRow';
    const labelEl = document.createElement('span');
    labelEl.className = 'drawerToggleLabel';
    labelEl.id = 'drawerThemeLabel';
    labelEl.textContent = 'Theme';
    const control = document.createElement('div');
    control.className = 'drawerThemeControl';
    control.setAttribute('role', 'radiogroup');
    control.setAttribute('aria-labelledby', 'drawerThemeLabel');
    const segs = THEMES.map(function(theme) {
        const seg = document.createElement('button');
        seg.type = 'button';
        seg.className = 'drawerThemeSeg';
        seg.setAttribute('role', 'radio');
        seg.dataset.theme = theme;
        seg.textContent = labels[theme];
        seg.addEventListener('click', function() {
            if (getCurrentTheme() !== theme) switchTheme(theme);
            refresh();
        });
        control.appendChild(seg);
        return seg;
    });
    function refresh() {
        const current = getCurrentTheme();
        segs.forEach(function(seg) {
            const on = seg.dataset.theme === current;
            seg.classList.toggle('selected', on);
            seg.setAttribute('aria-checked', on ? 'true' : 'false');
        });
    }
    row.appendChild(labelEl);
    row.appendChild(control);
    refresh();
    return { row: row, refresh: refresh };
}

// Corner spacing — Auto / On / Off for the corner guard (cornerGuard.js), in the
// same segmented radiogroup chrome as the Theme row. A choice is saved and
// applied at once.
export function buildCornerGuardRow() {
    const labels = { auto: 'Auto', on: 'On', off: 'Off' };
    const row = document.createElement('div');
    row.className = 'drawerThemeRow';
    const labelEl = document.createElement('span');
    labelEl.className = 'drawerToggleLabel';
    labelEl.id = 'drawerCornerGuardLabel';
    labelEl.textContent = 'Corner spacing';
    const control = document.createElement('div');
    control.className = 'drawerThemeControl drawerCornerGuardControl';
    control.setAttribute('role', 'radiogroup');
    control.setAttribute('aria-labelledby', 'drawerCornerGuardLabel');
    const segs = Object.keys(labels).map(function(pref) {
        const seg = document.createElement('button');
        seg.type = 'button';
        seg.className = 'drawerThemeSeg';
        seg.setAttribute('role', 'radio');
        seg.dataset.cornerGuard = pref;
        seg.textContent = labels[pref];
        seg.addEventListener('click', function() {
            setCornerGuardPref(pref);
            applyCornerGuard();
            refresh();
        });
        control.appendChild(seg);
        return seg;
    });
    function refresh() {
        const current = getCornerGuardPref();
        segs.forEach(function(seg) {
            const on = seg.dataset.cornerGuard === current;
            seg.classList.toggle('selected', on);
            seg.setAttribute('aria-checked', on ? 'true' : 'false');
        });
    }
    row.appendChild(labelEl);
    row.appendChild(control);
    refresh();
    return { row: row, refresh: refresh };
}

// Companion ghost — mirrors the settings-menu Toggle floating ghost.
// applyCompanionGhostPreference is main.js-local (it mirrors the enabled
// flag onto the body class for the mobile empty-state spacers), so it is
// passed in rather than imported.
export function buildCompanionToggle(applyCompanionGhostPreference) {
    return createDrawerToggleRow(
        'Companion ghost',
        function() { return isCompanionEnabled(); },
        function() {
            const next = !isCompanionEnabled();
            setCompanionEnabled(next);
            if (next) ensureCompanion();
            else      destroyCompanion();
            applyCompanionGhostPreference();
        }
    );
}

// App lock (PIN) — the mobile counterpart to the settings-menu row of the
// same name. Same toggle-row chrome as the rows above, but activating it
// opens the PIN setup modal instead of flipping a pref in place: the setting
// carries a PIN and an idle span, neither of which fits a one-tap row. The
// pill therefore reports state rather than being the control, so the row also
// advertises aria-haspopup="dialog" — "tap me to open something", not "tap me
// to flip". The settings modal stays open behind the dialog, so the returned
// refresh() is handed to the modal as its onChange hook to repaint the pill
// once a save or turn-off lands.
export function buildAppLockToggle() {
    const toggle = createDrawerToggleRow(
        'App lock (PIN)',
        // ON only when the lock is fully armed (enabled AND a PIN stored), so
        // a half-finished setup can't advertise itself as protecting anything.
        function() { return isAppLockArmed(); },
        function() { showPinLockModal({ onChange: function() { toggle.refresh(); } }); }
    );
    toggle.row.setAttribute('aria-haspopup', 'dialog');
    return toggle;
}
