// Tests for what src/index.js does with a session that arrives after a
// sign-out on the same page.
//
// Signing out empties the lists and drops the live updates, and bootApp is
// latched, so a later session can't load them again in place: the page reloads
// once instead. Pinned here:
//
//   • start signed in, sign out, sign in (same or other account) → one reload
//   • a first sign-in on a freshly opened page                   → no reload
//   • a refreshed or repeated session with no sign-out           → no reload
//   • an offline device                                          → as before
//
// index.js is the entry module, so everything it imports except accessMode.js is
// mocked and it is re-imported per test. The auth listener is captured so a test
// can fire events the way Supabase would.

import { vi } from 'vitest';

const h = vi.hoisted(() => ({
    session: null,
    authListener: null,
    restoreFromStorage: vi.fn(() => false),
    handleSignOut: vi.fn(),
    hydrateFromSupabase: vi.fn(() => Promise.resolve()),
    showAuthModal: vi.fn(),
    hideAuthModal: vi.fn(),
}));

vi.mock('../src/main.js', () => ({
    component: () => document.createElement('div'),
    restoreFromStorage: (...args) => h.restoreFromStorage(...args),
    rebuildFromMemory: () => {},
    notifyUpdateAvailable: () => {},
    ensureGhostForSession: () => {},
    releaseGhostForSignOut: () => {},
}));
vi.mock('../src/modals.js', () => ({ SW_UPDATE_INITIATOR_KEY: 'todoapp_swUpdateInitiator' }));
vi.mock('../src/listLogic.js', () => ({
    listLogic: {
        hydrateFromSupabase: (...args) => h.hydrateFromSupabase(...args),
        subscribeToRealtime: () => {},
        resubscribeToRealtime: () => {},
        handleSignOut: (...args) => h.handleSignOut(...args),
    },
}));
vi.mock('../src/welcomeCarousel.js', () => ({ maybeStartFirstRunCarousel: () => {} }));
vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        auth: {
            getSession: () => Promise.resolve({ data: { session: h.session } }),
            onAuthStateChange: (fn) => {
                h.authListener = fn;
                return { data: { subscription: { unsubscribe() {} } } };
            },
        },
    },
}));
vi.mock('../src/auth.js', () => ({
    showAuthModal: (...args) => h.showAuthModal(...args),
    hideAuthModal: (...args) => h.hideAuthModal(...args),
}));
vi.mock('../src/migration.js', () => ({
    maybeMigrateLocalToSupabase: () => Promise.resolve(),
    maybeSkipFirstRunForCloudUser: () => Promise.resolve(false),
}));
vi.mock('../src/viewportHeal.js', () => ({ initViewportHeal: () => {} }));
vi.mock('../src/inject.js', () => ({ initInjectTargets: () => Promise.resolve() }));
vi.mock('../src/entryScreenshot.js', () => ({ isScreenshotPickInFlight: () => false }));
vi.mock('../src/mobileTaskCreate.js', () => ({ isCreatePanelOpen: () => false }));
vi.mock('../src/appLock.js', () => ({ enforceAppLockIdle: () => {} }));

const sessionOf = (id) => ({ user: { id } });
const fire = (event, session) => h.authListener(event, session);

async function flush(n = 8) {
    for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

describe('a session after a sign-out — src/index.js', () => {
    let accessMode;
    let reload;

    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        h.session = null;
        h.authListener = null;
        document.body.innerHTML = '';
        delete document.documentElement.dataset.access;
        localStorage.clear();
        accessMode = await import('../src/accessMode.js');
        reload = vi.fn();
        accessMode.setAccessModeReloader(reload);
    });

    async function open(session) {
        h.session = session;
        await import('../src/index.js');
        fire('INITIAL_SESSION', session);
        await flush();
    }

    it('reloads once when the same account signs in again', async () => {
        await open(sessionOf('user-1'));
        fire('SIGNED_OUT', null);
        await flush();
        expect(h.handleSignOut).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();

        fire('SIGNED_IN', sessionOf('user-1'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem('todoapp_accessMode')).toBe('account');
    });

    it('reloads once when another account signs in, and loads nothing into the old page', async () => {
        await open(sessionOf('user-1'));
        expect(h.hydrateFromSupabase).toHaveBeenCalledTimes(1);
        fire('SIGNED_OUT', null);
        fire('SIGNED_IN', sessionOf('user-2'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
        expect(h.restoreFromStorage).toHaveBeenCalledTimes(1);
        expect(h.hydrateFromSupabase).toHaveBeenCalledTimes(1);
    });

    it('keeps the sign-in screen over the emptied app until the reload', async () => {
        await open(sessionOf('user-1'));
        fire('SIGNED_OUT', null);
        h.hideAuthModal.mockClear();
        fire('SIGNED_IN', sessionOf('user-1'));
        await flush();
        expect(h.showAuthModal).toHaveBeenCalledTimes(1);
        expect(h.hideAuthModal).not.toHaveBeenCalled();
    });

    it('reloads at most once for two session events in a row', async () => {
        await open(sessionOf('user-1'));
        fire('SIGNED_OUT', null);
        fire('SIGNED_IN', sessionOf('user-1'));
        fire('TOKEN_REFRESHED', sessionOf('user-1'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads after a sign-out on a page whose first session came from the sign-in screen', async () => {
        await open(null);
        fire('SIGNED_IN', sessionOf('user-1'));
        await flush();
        expect(reload).not.toHaveBeenCalled();

        fire('SIGNED_OUT', null);
        fire('SIGNED_IN', sessionOf('user-1'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does not reload for the first sign-in on a freshly opened page', async () => {
        await open(null);
        expect(h.showAuthModal).toHaveBeenCalled();

        fire('SIGNED_IN', sessionOf('user-1'));
        await flush();
        expect(reload).not.toHaveBeenCalled();
        expect(h.hideAuthModal).toHaveBeenCalled();
        expect(h.restoreFromStorage).toHaveBeenCalledTimes(1);
    });

    it('does not reload for a refreshed or repeated session without a sign-out', async () => {
        await open(sessionOf('user-1'));
        fire('TOKEN_REFRESHED', sessionOf('user-1'));
        fire('SIGNED_IN', sessionOf('user-1')); // Supabase repeats this on coming back to the tab
        await flush();
        expect(reload).not.toHaveBeenCalled();
    });

    it('leaves an offline device alone when told there is no session', async () => {
        localStorage.setItem('todoapp_accessMode', 'local');
        await open(null);
        fire('SIGNED_OUT', null);
        await flush();
        expect(h.restoreFromStorage).toHaveBeenCalledTimes(1);
        expect(h.handleSignOut).not.toHaveBeenCalled();
        expect(h.showAuthModal).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
    });

    it('reloads once when the device went offline between the sign-out and the sign-in', async () => {
        await open(sessionOf('user-1'));
        fire('SIGNED_OUT', null);
        accessMode.chooseLocalMode();
        fire('SIGNED_IN', sessionOf('user-1'));
        fire('TOKEN_REFRESHED', sessionOf('user-1'));
        await flush();
        expect(reload).toHaveBeenCalledTimes(1);
    });
});
