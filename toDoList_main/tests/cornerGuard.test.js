import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Cover for the corner guard: when it turns on, that <html> follows the window,
// the saved preference and the URL flag, and that with it off the stylesheet
// resolves to a guard box of zero size.

const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');

let topInset = 0;
let registered = [];
let probeObservers = [];

// Stands in for the browser's ResizeObserver, which jsdom does not have. fire()
// is what the browser does once the watched box has a new size.
class StubResizeObserver {
    constructor(callback) {
        this.callback = callback;
        this.observed = [];
        probeObservers.push(this);
    }
    observe(node, options) { this.observed.push({ node, options }); }
    fire() { this.callback(); }
}

vi.mock('../src/viewport.js', async (importOriginal) => ({
    ...(await importOriginal()),
    readSafeAreaInsets: () => (topInset === null
        ? null
        : { top: topInset, right: 0, bottom: 0, left: 0 }),
}));

function setWindow({ width, height, standalone, search = '' }) {
    window.innerWidth = width;
    window.innerHeight = height;
    Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: standalone });
    window.history.replaceState(null, '', '/' + search);
}

// Fresh module state per test; the URL flag is remembered from init. The rows
// are imported from the same registry so both share one cornerGuard instance.
async function start() {
    vi.resetModules();
    const guard = await import('../src/cornerGuard.js');
    const rows = await import('../src/drawerRows.js');
    guard.initCornerGuard();
    return { guard, rows };
}

const root = document.documentElement;
const guarded = () => root.classList.contains('cornerGuard');
const shown = () => root.classList.contains('cornerGuardShow');
const banded = () => root.classList.contains('clockBand');
const bandShown = () => root.classList.contains('clockBandShow');

beforeEach(() => {
    topInset = 0;
    registered = [];
    localStorage.clear();
    root.className = '';
    document.body.innerHTML = '';
    probeObservers = [];
    [window, document].forEach((target) => {
        const add = target.addEventListener.bind(target);
        vi.spyOn(target, 'addEventListener').mockImplementation((type, fn, opts) => {
            registered.push([target, type, fn, opts]);
            add(type, fn, opts);
        });
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    registered.forEach(([target, type, fn, opts]) => target.removeEventListener(type, fn, opts));
    delete document.visibilityState;
    setWindow({ width: 1024, height: 768, standalone: undefined });
    root.className = '';
});

describe('shouldGuard', () => {
    let shouldGuard;
    beforeEach(async () => {
        ({ shouldGuard } = await import('../src/cornerGuard.js'));
    });

    const base = {
        pref: 'auto', urlFlag: null, iosStandalone: true, width: 469, height: 669, topInset: 0,
    };

    it.each([
        ['a normal iPhone in portrait', { width: 430, height: 932, topInset: 59 }, false],
        ['a normal iPhone in landscape', { width: 932, height: 430 }, false],
        ['a foldable in Split View', {}, true],
        ['a foldable across the inner display', { width: 951, height: 669 }, true],
        ['an unreadable inset', { topInset: null }, true],
        ['an iPad window with a status bar inset', { width: 507, height: 1180, topInset: 24 }, false],
        ['an inset right at the status bar height', { topInset: 20 }, false],
        ['not installed', { iosStandalone: false }, false],
        ['the narrowest guarded width', { width: 440 }, true],
        ['just under it', { width: 439 }, false],
        ['the widest guarded width', { width: 1023 }, true],
        ['desktop width', { width: 1024 }, false],
        ['the shortest guarded height', { height: 600 }, true],
        ['just under it', { height: 599 }, false],
    ])('auto: %s', (_name, over, expected) => {
        expect(shouldGuard({ ...base, ...over })).toBe(expected);
    });

    it('on and off win over the window', () => {
        const desktop = { iosStandalone: false, width: 1300, height: 900 };
        expect(shouldGuard({ ...base, ...desktop, pref: 'on' })).toBe(true);
        expect(shouldGuard({ ...base, pref: 'off' })).toBe(false);
    });

    it('the URL flag wins over the preference', () => {
        expect(shouldGuard({ ...base, pref: 'off', urlFlag: 'show' })).toBe(true);
        expect(shouldGuard({ ...base, pref: 'on', urlFlag: 'off' })).toBe(false);
        expect(shouldGuard({ ...base, pref: 'on', urlFlag: 'clock' })).toBe(false);
    });
});

describe('shouldUseClockBand', () => {
    let shouldUseClockBand;
    let shouldGuard;
    beforeEach(async () => {
        ({ shouldUseClockBand, shouldGuard } = await import('../src/cornerGuard.js'));
    });

    const base = {
        pref: 'auto', urlFlag: null, iosStandalone: true, width: 669, height: 951, topInset: 82,
    };

    it.each([
        ['an opened foldable held upright', {}, true],
        ['the smallest inset', { topInset: 70 }, true],
        ['just under it', { topInset: 69 }, false],
        ['an unreadable inset', { topInset: null }, false],
        ['a normal iPhone in portrait', { width: 430, height: 932, topInset: 62 }, false],
        ['an iPad', { width: 820, height: 1180, topInset: 24 }, false],
        ['a foldable in Split View', { width: 469, height: 669, topInset: 0 }, false],
        ['a closed foldable held sideways', { width: 867, height: 594, topInset: 0 }, false],
        ['the narrowest width', { width: 600 }, true],
        ['just under it', { width: 599 }, false],
        ['the widest width', { width: 1023 }, true],
        ['desktop width', { width: 1024 }, false],
        ['the shortest height', { height: 600 }, true],
        ['just under it', { height: 599 }, false],
        ['not installed', { iosStandalone: false }, false],
        ['On in the setting', { pref: 'on' }, false],
        ['Off in the setting', { pref: 'off' }, false],
        ['the clock flag, anywhere', { urlFlag: 'clock', pref: 'off', iosStandalone: false, width: 1300, topInset: 0 }, true],
        ['another flag', { urlFlag: 'show' }, false],
        ['the off flag', { urlFlag: 'off' }, false],
    ])('%s', (_name, over, expected) => {
        const state = { ...base, ...over };
        expect(shouldUseClockBand(state)).toBe(expected);
        expect(shouldUseClockBand(state) && shouldGuard(state)).toBe(false);
    });
});

describe('initCornerGuard', () => {
    it.each(['resize', 'orientationchange'])('follows the window on %s', async (event) => {
        setWindow({ width: 430, height: 932, standalone: true });
        await start();
        expect(guarded()).toBe(false);

        setWindow({ width: 469, height: 669, standalone: true });
        window.dispatchEvent(new Event(event));
        expect(guarded()).toBe(true);
        expect(shown()).toBe(false);

        setWindow({ width: 430, height: 932, standalone: true });
        window.dispatchEvent(new Event(event));
        expect(guarded()).toBe(false);
    });

    it('reads the live top inset', async () => {
        topInset = 24;
        setWindow({ width: 507, height: 1180, standalone: true });
        await start();
        expect(guarded()).toBe(false);
    });

    it('stays off in a browser tab', async () => {
        setWindow({ width: 469, height: 669, standalone: false });
        await start();
        expect(guarded()).toBe(false);
    });

    it('?cornerGuard=show forces it on with the stand-in, without saving', async () => {
        localStorage.setItem('todoapp_cornerGuard', 'off');
        setWindow({ width: 1300, height: 900, search: '?cornerGuard=show' });
        await start();
        expect(guarded()).toBe(true);
        expect(shown()).toBe(true);
        expect(localStorage.getItem('todoapp_cornerGuard')).toBe('off');

        // The flag outlives a later rewrite of the address bar.
        setWindow({ width: 1300, height: 900 });
        window.dispatchEvent(new Event('resize'));
        expect(guarded()).toBe(true);
    });

    it('?cornerGuard=off forces it off', async () => {
        localStorage.setItem('todoapp_cornerGuard', 'on');
        setWindow({ width: 469, height: 669, standalone: true, search: '?cornerGuard=off' });
        await start();
        expect(guarded()).toBe(false);
        expect(shown()).toBe(false);
    });

    it('?cornerGuard=clock forces the clock band on with its stand-in, without saving', async () => {
        localStorage.setItem('todoapp_cornerGuard', 'on');
        setWindow({ width: 1300, height: 900, search: '?cornerGuard=clock' });
        await start();
        expect([banded(), bandShown(), guarded(), shown()]).toEqual([true, true, false, false]);
        expect(localStorage.getItem('todoapp_cornerGuard')).toBe('on');

        setWindow({ width: 1300, height: 900 });
        window.dispatchEvent(new Event('resize'));
        expect(banded()).toBe(true);
    });
});

describe('a top inset that changes after the resize event', () => {
    // Full screen on the inner display, then Split View beside another app.
    const FULL = { width: 669, height: 951, standalone: true };
    const SPLIT = { width: 469, height: 669, standalone: true };

    function resizeTo(size) {
        setWindow(size);
        window.dispatchEvent(new Event('resize'));
    }

    it('turns the guard on once the inset has gone, and off once it is back', async () => {
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        topInset = 82;
        setWindow(FULL);
        await start();
        expect(probeObservers).toHaveLength(1);
        const [observer] = probeObservers;
        expect(guarded()).toBe(false);

        resizeTo(SPLIT);
        expect(guarded()).toBe(false);
        topInset = 0;
        observer.fire();
        expect(guarded()).toBe(true);

        resizeTo(FULL);
        expect(guarded()).toBe(true);
        topInset = 82;
        observer.fire();
        expect(guarded()).toBe(false);
    });

    it('swaps the clock band for the guard and back', async () => {
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        topInset = 82;
        setWindow(FULL);
        await start();
        expect([banded(), guarded(), bandShown()]).toEqual([true, false, false]);

        resizeTo(SPLIT);
        expect(banded()).toBe(false);
        topInset = 0;
        probeObservers[0].fire();
        expect([banded(), guarded()]).toEqual([false, true]);

        resizeTo(FULL);
        topInset = 82;
        probeObservers[0].fire();
        expect([banded(), guarded()]).toEqual([true, false]);
    });

    it('watches the border box of one probe that stays in the page', async () => {
        // The insets are the probe's padding, so its content box never changes.
        vi.stubGlobal('ResizeObserver', StubResizeObserver);
        setWindow(SPLIT);
        await start();
        resizeTo(FULL);
        const probes = document.querySelectorAll('.safeAreaProbe');
        expect(probes).toHaveLength(1);
        expect(probeObservers.map((o) => o.observed)).toEqual([
            [{ node: probes[0], options: { box: 'border-box' } }],
        ]);
    });

    it.each([
        ['pageshow', () => window.dispatchEvent(new Event('pageshow'))],
        ['the page becoming visible', () => document.dispatchEvent(new Event('visibilitychange'))],
    ])('decides again on %s, in a browser without ResizeObserver too', async (_name, happen) => {
        vi.stubGlobal('ResizeObserver', undefined);
        topInset = 82;
        setWindow(FULL);
        await start();
        resizeTo(SPLIT);
        expect(guarded()).toBe(false);

        topInset = 0;
        happen();
        expect(guarded()).toBe(true);
    });

    it('does not decide while the page is being hidden', async () => {
        topInset = 82;
        setWindow(SPLIT);
        await start();
        topInset = 0;
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        expect(guarded()).toBe(false);
    });
});

describe('the Corner spacing setting', () => {
    it('defaults to Auto, saves a choice and applies it at once', async () => {
        setWindow({ width: 390, height: 844, standalone: true });
        const { rows } = await start();
        const { row } = rows.buildCornerGuardRow();
        const segs = Array.from(row.querySelectorAll('[role="radiogroup"] [role="radio"]'));
        const checked = () => segs.filter((s) => s.getAttribute('aria-checked') === 'true')
            .map((s) => s.textContent);
        expect(segs.map((s) => s.textContent)).toEqual(['Auto', 'On', 'Off']);
        expect(checked()).toEqual(['Auto']);

        segs[1].click();
        expect(guarded()).toBe(true);
        expect(localStorage.getItem('todoapp_cornerGuard')).toBe('on');
        expect(checked()).toEqual(['On']);

        segs[2].click();
        expect(guarded()).toBe(false);
        expect(localStorage.getItem('todoapp_cornerGuard')).toBe('off');

        segs[0].click();
        expect(guarded()).toBe(false);
        expect(localStorage.getItem('todoapp_cornerGuard')).toBe('auto');
    });

    it('reads an unknown stored value as auto', async () => {
        localStorage.setItem('todoapp_cornerGuard', 'sideways');
        const { getCornerGuardPref } = await import('../src/prefs.js');
        expect(getCornerGuardPref()).toBe('auto');
    });
});

describe('style.css', () => {
    it(':root sizes the clock band at zero, and only its classes raise it', () => {
        expect(css.match(/^:root \{[\s\S]*?^\}/m)[0]).toMatch(/--clock-band-h:\s*0px;/);
        expect(css).toMatch(/^html\.clockBand \{ --clock-band-h: env\(safe-area-inset-top, 0px\); \}/m);
        expect(css).toMatch(/^html\.clockBandShow \{ --clock-band-h: 82px; \}/m);
        expect(css.match(/--clock-band-h:/g)).toHaveLength(3);
    });

    it(':root sizes the guard at zero and only html.cornerGuard raises it', () => {
        const rootRule = css.match(/^:root \{[\s\S]*?^\}/m)[0];
        expect(rootRule).toMatch(/--corner-guard-w:\s*0px;/);
        expect(rootRule).toMatch(/--corner-guard-h:\s*0px;/);

        const onRule = css.match(/^html\.cornerGuard \{[\s\S]*?^\}/m)[0];
        expect(onRule).toMatch(/--corner-guard-w:\s*80px;/);
        expect(onRule).toMatch(/--corner-guard-h:\s*112px;/);

        expect(css.match(/--corner-guard-w:/g)).toHaveLength(2);
        expect(css.match(/--corner-guard-h:/g)).toHaveLength(2);
    });

    it('the stand-in is the size of the status strip and fits the guard', () => {
        const rule = css.match(/^html\.cornerGuardShow::after \{[\s\S]*?^\}/m)[0];
        const px = (name) => Number(rule.match(new RegExp('\\n\\s*' + name + ':\\s*(\\d+)px;'))[1]);
        expect([px('top'), px('right'), px('width'), px('height')]).toEqual([14, 22, 57, 186]);
        expect(px('right') + px('width')).toBeLessThanOrEqual(80);
    });
});
