// Behavioural regression for the stored view and the view a launch opens on.
//
// getActiveView gives the stored view, or PROJECTS for first-time visitors (and
// anyone whose localStorage has been cleared). getStartView is what the first
// render of a launch asks for: PIPELINE on a fresh launch, the stored view on a
// reload, before onboarding is complete, with no projects and in offline mode.

import {
    ACTIVE_VIEW_KEY,
    getActiveView,
    getStartView,
    setActiveView,
} from '../src/prefs.js';

describe('getActiveView — default landing view', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("returns 'projects' when the key is missing", () => {
        expect(localStorage.getItem(ACTIVE_VIEW_KEY)).toBeNull();
        expect(getActiveView()).toBe('projects');
    });

    it("falls back to 'projects' when a legacy 'inbox' value is persisted", () => {
        // The Inbox view was removed; a persisted 'inbox' is no longer a
        // live token and must fall through to the 'projects' default.
        localStorage.setItem(ACTIVE_VIEW_KEY, 'inbox');
        expect(getActiveView()).toBe('projects');
    });

    it("falls back to 'projects' when a legacy 'today' value is persisted", () => {
        localStorage.setItem(ACTIVE_VIEW_KEY, 'today');
        expect(getActiveView()).toBe('projects');
    });

    it("returns 'projects' when 'projects' is persisted", () => {
        setActiveView('projects');
        expect(getActiveView()).toBe('projects');
    });

    it("falls back to 'projects' when a legacy 'calendar' value is persisted", () => {
        localStorage.setItem(ACTIVE_VIEW_KEY, 'calendar');
        expect(getActiveView()).toBe('projects');
    });

    it("falls back to 'projects' when a retired 'agent' value is persisted", () => {
        // The Agent queue board is no longer reachable through the UI; a
        // persisted 'agent' token must fall through to the 'projects' default
        // rather than booting into a dead board with no way back.
        localStorage.setItem(ACTIVE_VIEW_KEY, 'agent');
        expect(getActiveView()).toBe('projects');
    });

    it("never persists 'agent' — setActiveView('agent') stores 'projects'", () => {
        setActiveView('agent');
        expect(localStorage.getItem(ACTIVE_VIEW_KEY)).toBe('projects');
        expect(getActiveView()).toBe('projects');
    });

    it("still persists 'structure' when selected", () => {
        setActiveView('structure');
        expect(getActiveView()).toBe('structure');
    });

    it("falls back to 'projects' for a stale or hand-edited pref", () => {
        localStorage.setItem(ACTIVE_VIEW_KEY, 'somethingElse');
        expect(getActiveView()).toBe('projects');
    });
});

describe("getActiveView — the 'understanding' view", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("persists and restores 'understanding'", () => {
        setActiveView('understanding');
        expect(localStorage.getItem(ACTIVE_VIEW_KEY)).toBe('understanding');
        expect(getActiveView()).toBe('understanding');
    });
});

describe("getActiveView — the 'pipeline' view", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("persists and restores 'pipeline'", () => {
        setActiveView('pipeline');
        expect(localStorage.getItem(ACTIVE_VIEW_KEY)).toBe('pipeline');
        expect(getActiveView()).toBe('pipeline');
    });

    it("still gives 'projects' in offline mode", () => {
        setActiveView('pipeline');
        localStorage.setItem('todoapp_accessMode', 'local');
        expect(getActiveView()).toBe('projects');
    });
});

describe("getActiveView — the 'results' view", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("persists and restores 'results'", () => {
        setActiveView('results');
        expect(localStorage.getItem(ACTIVE_VIEW_KEY)).toBe('results');
        expect(getActiveView()).toBe('results');
    });

    it("still gives 'projects' in offline mode", () => {
        setActiveView('results');
        localStorage.setItem('todoapp_accessMode', 'local');
        expect(getActiveView()).toBe('projects');
    });
});

describe("getActiveView — the 'testing' view", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("persists and restores 'testing', and still gives 'projects' in offline mode", () => {
        setActiveView('testing');
        expect(localStorage.getItem(ACTIVE_VIEW_KEY)).toBe('testing');
        expect(getActiveView()).toBe('testing');
        localStorage.setItem('todoapp_accessMode', 'local');
        expect(getActiveView()).toBe('projects');
    });
});

describe('getStartView — the view a launch opens on', () => {
    const launch = { navigationType: 'navigate', onboardingComplete: true, hasProjects: true };
    const VIEWS = ['projects', 'structure', 'understanding', 'pipeline', 'testing', 'results'];

    beforeEach(() => {
        localStorage.clear();
    });

    it("gives 'pipeline' on a fresh launch, whatever is stored", () => {
        expect(getStartView(launch)).toBe('pipeline');
        VIEWS.forEach((view) => {
            setActiveView(view);
            expect(getStartView(launch)).toBe('pipeline');
            // The choice is the caller's to store.
            expect(getActiveView()).toBe(view);
        });
    });

    it('counts a missing navigation type, and any type but reload, as a fresh launch', () => {
        setActiveView('structure');
        [null, undefined, 'back_forward', 'prerender'].forEach((navigationType) => {
            expect(getStartView({ ...launch, navigationType })).toBe('pipeline');
        });
    });

    it.each([
        ['on a reload', { navigationType: 'reload' }],
        ['before onboarding is complete', { onboardingComplete: false }],
        ['with no projects', { hasProjects: false }],
    ])('gives the stored view %s', (_, change) => {
        expect(getStartView({ ...launch, ...change })).toBe('projects');
        VIEWS.forEach((view) => {
            setActiveView(view);
            expect(getStartView({ ...launch, ...change })).toBe(view);
        });
    });

    it("gives 'projects' in offline mode", () => {
        setActiveView('pipeline');
        localStorage.setItem('todoapp_accessMode', 'local');
        expect(getStartView(launch)).toBe('projects');
    });
});
