// Keeps tappable controls out of the window's top right corner while a foldable iPhone draws its status items there.
//
// On a foldable's inner display in Split View, iOS paints the Focus icon, clock
// and wifi ring in a strip inside the installed app's window, longer while a video
// or music plays, and reports no safe-area inset for them, so nothing padded by `env(safe-area-inset-top)` moves out of the
// way. This module decides when that is happening and sets the class
// `cornerGuard` on <html>; style.css turns the class into the size of the box
// (`--corner-guard-w` / `--corner-guard-h`) that the full-height layers keep clear.
//
// Opened and held upright, the same iPhone reports a tall top inset instead, and its
// status items take only the right end of that band. The class `clockBand` is set then,
// and Stream puts the project's name in the rest of the band. The two are never on
// together.

import { getCornerGuardPref } from './prefs.js';
import { readSafeAreaInsets } from './viewport.js';

const GUARD_CLASS = 'cornerGuard';
const SHOW_CLASS = 'cornerGuardShow';
const BAND_CLASS = 'clockBand';
const BAND_SHOW_CLASS = 'clockBandShow';

// Wider than any non-folding iPhone in portrait; the mobile layout ends at 1023px.
const MIN_WIDTH = 440;
const DESKTOP_MIN_WIDTH = 1024;

// Taller than any non-folding iPhone in landscape.
const MIN_HEIGHT = 600;

// An iPad window reports at least this much for its status bar.
const STATUS_BAR_INSET = 20;

// Wider than Split View, and a taller inset than any iPhone that doesn't fold or iPad has.
const BAND_MIN_WIDTH = 600;
const BAND_MIN_INSET = 70;

// Read once at init, so a later rewrite of the address bar can't drop it.
let urlFlag = null;

// `?cornerGuard=show|clock|off` beats the saved preference; anything else is ignored.
function readUrlFlag() {
    const value = new URLSearchParams(window.location.search).get('cornerGuard');
    return ['show', 'clock', 'off'].includes(value) ? value : null;
}

export function shouldGuard({ pref, urlFlag, iosStandalone, width, height, topInset }) {
    if (urlFlag === 'show') return true;
    if (urlFlag) return false; // off, or the clock band instead
    if (pref === 'on') return true;
    if (pref === 'off') return false;
    return !!iosStandalone
        && width >= MIN_WIDTH && width < DESKTOP_MIN_WIDTH
        && height >= MIN_HEIGHT
        && (topInset || 0) < STATUS_BAR_INSET;
}

export function shouldUseClockBand({ pref, urlFlag, iosStandalone, width, height, topInset }) {
    if (urlFlag) return urlFlag === 'clock';
    return pref === 'auto'
        && !!iosStandalone
        && width >= BAND_MIN_WIDTH && width < DESKTOP_MIN_WIDTH
        && height >= MIN_HEIGHT
        && (topInset || 0) >= BAND_MIN_INSET;
}

// Re-decide and set or clear the classes. Called again by the Settings row after
// it writes the preference.
export function applyCornerGuard() {
    const iosStandalone = window.navigator.standalone === true;
    // Measuring the inset forces a layout, so skip it where it can't matter.
    const insets = iosStandalone ? readSafeAreaInsets() : null;
    const state = {
        pref: getCornerGuardPref(),
        urlFlag,
        iosStandalone,
        width: window.innerWidth,
        height: window.innerHeight,
        topInset: insets ? insets.top : null,
    };
    const root = document.documentElement;
    root.classList.toggle(GUARD_CLASS, shouldGuard(state));
    root.classList.toggle(SHOW_CLASS, urlFlag === 'show');
    root.classList.toggle(BAND_CLASS, shouldUseClockBand(state));
    root.classList.toggle(BAND_SHOW_CLASS, urlFlag === 'clock');
}

export function isCornerGuardOn() {
    return document.documentElement.classList.contains(GUARD_CLASS);
}

// iOS can change the top inset after the resize event that belongs to it, and
// fires no event of its own then. The probe's padding is the insets, so its
// border box changes size with them.
function watchInsets() {
    if (typeof window.ResizeObserver !== 'function') return;
    const probe = document.createElement('div');
    probe.className = 'safeAreaProbe';
    document.body.appendChild(probe);
    new window.ResizeObserver(applyCornerGuard).observe(probe, { box: 'border-box' });
}

export function initCornerGuard() {
    urlFlag = readUrlFlag();
    applyCornerGuard();
    window.addEventListener('resize', applyCornerGuard);
    window.addEventListener('orientationchange', applyCornerGuard);
    window.addEventListener('pageshow', applyCornerGuard);
    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'visible') applyCornerGuard();
    });
    watchInsets();
}
