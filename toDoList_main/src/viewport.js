// Shared viewport readings: the mobile-width check and the safe-area insets.
// Lives in its own tiny module so both main.js and mobileSheets.js can import
// it without forming a circular import. Keep the `< 1024` comparison exactly
// as-is — it's the invariant that keeps jsdom's 1024px default in desktop mode
// for tests.
export function isMobileViewport() {
    return typeof window !== 'undefined' && window.innerWidth < 1024;
}

// What `env(safe-area-inset-*)` resolves to right now, in px. CSS is the only
// place those values exist, so a throwaway element carries them as padding
// (the .safeAreaProbe rule in style.css) just long enough to be read back.
// Returns null when any side is unreadable, because a missing reading must not
// be mistaken for a genuine inset of zero.
export function readSafeAreaInsets() {
    let probe = null;
    try {
        probe = document.createElement('div');
        probe.className = 'safeAreaProbe';
        document.body.appendChild(probe);
        const style = window.getComputedStyle(probe);
        const insets = {
            top: parseFloat(style.paddingTop),
            right: parseFloat(style.paddingRight),
            bottom: parseFloat(style.paddingBottom),
            left: parseFloat(style.paddingLeft),
        };
        return Object.values(insets).every(Number.isFinite) ? insets : null;
    } catch (e) {
        return null;
    } finally {
        if (probe) probe.remove();
    }
}
