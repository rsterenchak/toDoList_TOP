import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Tests for the Onboard dialog's "New repo" mode — the form that has the
// Worker create a repo from a template, rename the app and onboard it — plus
// the longer completion poll and the hook that makes and routes the project.
//
//   • onboardRepo's payload in both modes, through a mocked fetch.
//   • the sub-modal in jsdom: mode switch, field visibility, validation and
//     the App name prefill.
//   • the poll, on fake timers, against a mocked inject_targets read.
//   • routeCreatedRepoProject's three cases, over a stand-in model.

let targetRows = [];
const targetReads = vi.fn();

vi.mock('../src/supabaseClient.js', () => {
    const query = {
        select: function () { return this; },
        insert: function () { return Promise.resolve({ data: null, error: null }); },
        update: function () { return this; },
        delete: function () { return this; },
        eq: function () { return Promise.resolve({ data: null, error: null }); },
        order: function () {
            targetReads();
            return Promise.resolve({ data: targetRows.slice(), error: null });
        },
    };
    return {
        supabase: {
            auth: {
                getSession: function () {
                    return Promise.resolve({ data: { session: null }, error: null });
                },
                onAuthStateChange: function () {
                    return { data: { subscription: { unsubscribe: function () {} } } };
                },
            },
            from: function () { return query; },
            channel: function () {
                return { on: function () { return this; }, subscribe: function () { return {}; } };
            },
            removeChannel: function () {},
        },
    };
});

import {
    onboardRepo,
    showInjectSettingsModal,
    initInjectConfig,
    loadInjectTargets,
    setOnboardCreatedHook,
    appNameFromRepo,
    NEW_REPO_TEMPLATES,
} from '../src/inject.js';
import { routeCreatedRepoProject } from '../src/projectCreate.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8');

const tick = () => new Promise((r) => setTimeout(r, 0));
async function flush(n = 4) { for (let i = 0; i < n; i++) await tick(); }

let fetchSpy;
let realFetch;

function onboardBodies() {
    return fetchSpy.mock.calls
        .map((c) => { try { return JSON.parse(c[1].body); } catch (e) { return null; } })
        .filter((b) => b && b.onboard);
}

// Onboarding is off until the repos are known, as they are once the app has started.
beforeAll(() => loadInjectTargets());

beforeEach(() => {
    localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
    localStorage.setItem('todoapp_injectSharedSecret', 'secret');
    initInjectConfig();
    realFetch = globalThis.fetch;
    fetchSpy = vi.fn(() => Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ dispatched: true }),
    }));
    globalThis.fetch = fetchSpy;
    targetRows = [];
    targetReads.mockClear();
    setOnboardCreatedHook(null);
    document.body.innerHTML = '';
});

afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = realFetch;
    localStorage.clear();
    initInjectConfig();
    setOnboardCreatedHook(null);
    document.body.innerHTML = '';
});

function openOnboardModal() {
    showInjectSettingsModal();
    document.getElementById('injectOnboardCard').click();
    return document.getElementById('injectOnboardModal');
}

function setMode(mode) {
    document.querySelector('#injectOnboardModeControl [data-mode="' + mode + '"]').click();
}

function typeRepo(value) {
    const input = document.getElementById('injectOnboardRepoInput');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

function wrapOf(id) {
    return document.getElementById(id).closest('.injectFieldLabel');
}

describe('onboardRepo payload', () => {
    it('Existing mode sends no create keys', async () => {
        await onboardRepo('rsterenchak/app', 'served', 'personal', 'stale');
        const body = onboardBodies()[0];
        expect(body).toMatchObject({ target_repo: 'rsterenchak/app', shape: 'served', refresh: 'stale' });
        expect('create_from' in body).toBe(false);
        expect('app_name' in body).toBe(false);
    });

    it('a create sends create_from and app_name with shape auto and refresh none', async () => {
        await onboardRepo('rsterenchak/TrailNotes', 'served', 'personal', 'all', {
            createFrom: 'rsterenchak/template-ios', appName: 'TrailNotes',
        });
        expect(onboardBodies()[0]).toMatchObject({
            target_repo: 'rsterenchak/TrailNotes',
            create_from: 'rsterenchak/template-ios',
            app_name: 'TrailNotes',
            shape: 'auto',
            refresh: 'none',
        });
    });
});

describe('Onboard dialog modes', () => {
    it('defaults to Existing mode, unchanged', () => {
        openOnboardModal();
        const seg = document.querySelector('#injectOnboardModeControl [data-mode="existing"]');
        expect(seg.getAttribute('aria-checked')).toBe('true');
        expect(document.getElementById('injectOnboardModeControl').getAttribute('role')).toBe('radiogroup');
        expect(wrapOf('injectOnboardShapeSelect').hidden).toBe(false);
        expect(wrapOf('injectOnboardTemplateSelect').hidden).toBe(true);
        expect(wrapOf('injectOnboardAppNameInput').hidden).toBe(true);
        expect(document.getElementById('injectOnboardCheck').hidden).toBe(false);
        expect(document.getElementById('injectOnboardSubmit').textContent).toBe('Onboard');
        const shapes = Array.from(document.getElementById('injectOnboardShapeSelect').options).map((o) => o.value);
        expect(shapes.indexOf('ios')).toBe(shapes.indexOf('maui') + 1);
    });

    it('New repo mode swaps the fields and relabels the button', () => {
        openOnboardModal();
        setMode('new');
        expect(wrapOf('injectOnboardRepoInput').textContent).toContain('New repository (owner/name)');
        expect(wrapOf('injectOnboardShapeSelect').hidden).toBe(true);
        expect(document.getElementById('injectOnboardRefreshControl').closest('.injectFieldLabel').hidden).toBe(true);
        expect(document.getElementById('injectOnboardCheck').hidden).toBe(true);
        expect(document.getElementById('injectOnboardVerdict').hidden).toBe(true);
        expect(wrapOf('injectOnboardTemplateSelect').hidden).toBe(false);
        expect(wrapOf('injectOnboardAppNameInput').hidden).toBe(false);
        expect(document.getElementById('injectOnboardPurposeControl').closest('.injectFieldLabel').hidden).toBe(false);
        expect(document.getElementById('injectOnboardSubmit').textContent).toBe('Create & onboard');
        const select = document.getElementById('injectOnboardTemplateSelect');
        expect(select.value).toBe('template-ios');
        expect(Array.from(select.options).map((o) => o.value)).toEqual(NEW_REPO_TEMPLATES.map((t) => t.template));
    });

    it('App name shows only for a template that needs one', () => {
        openOnboardModal();
        setMode('new');
        const select = document.getElementById('injectOnboardTemplateSelect');
        select.value = 'template-sql';
        select.dispatchEvent(new Event('change'));
        expect(wrapOf('injectOnboardAppNameInput').hidden).toBe(true);
        select.value = 'template-ios';
        select.dispatchEvent(new Event('change'));
        expect(wrapOf('injectOnboardAppNameInput').hidden).toBe(false);
    });

    it('switching modes keeps the repository and purpose', () => {
        openOnboardModal();
        typeRepo('rsterenchak/kept');
        document.querySelector('.injectOnboardPurposeSeg[data-purpose="assignment"]').click();
        setMode('new');
        setMode('existing');
        expect(document.getElementById('injectOnboardRepoInput').value).toBe('rsterenchak/kept');
        expect(document.querySelector('[data-purpose="assignment"]').getAttribute('aria-checked')).toBe('true');
        expect(wrapOf('injectOnboardRepoInput').textContent).toContain('Repository (owner/name)');
        expect(wrapOf('injectOnboardRepoInput').textContent).not.toContain('New repository');
    });

    it('still closes by ×, backdrop and Escape in New repo mode', () => {
        openOnboardModal(); setMode('new');
        document.getElementById('injectOnboardClose').click();
        expect(document.getElementById('injectOnboardModal')).toBeNull();
        openOnboardModal(); setMode('new');
        const backdrop = document.getElementById('injectOnboardBackdrop');
        backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(document.getElementById('injectOnboardModal')).toBeNull();
        openOnboardModal(); setMode('new');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.getElementById('injectOnboardModal')).toBeNull();
    });
});

describe('App name prefill', () => {
    it('replaces anything outside letters, digits and underscores', () => {
        expect(appNameFromRepo('rsterenchak/trail-notes.app')).toBe('trail_notes_app');
        expect(appNameFromRepo('rsterenchak/TrailNotes')).toBe('TrailNotes');
    });

    it('follows the repo field until the user edits it', () => {
        openOnboardModal();
        setMode('new');
        const app = document.getElementById('injectOnboardAppNameInput');
        typeRepo('rsterenchak/my-app');
        expect(app.value).toBe('my_app');
        app.value = 'Custom';
        app.dispatchEvent(new Event('input', { bubbles: true }));
        typeRepo('rsterenchak/other');
        expect(app.value).toBe('Custom');
    });
});

describe('New repo validation', () => {
    async function submitWith(repo, appName) {
        openOnboardModal();
        setMode('new');
        typeRepo(repo);
        if (appName !== undefined) {
            const app = document.getElementById('injectOnboardAppNameInput');
            app.value = appName;
            app.dispatchEvent(new Event('input', { bubbles: true }));
        }
        document.getElementById('injectOnboardSubmit').click();
        await flush();
    }

    it('requires the owner/name shape', async () => {
        await submitWith('no-slash');
        expect(document.getElementById('injectOnboardRepoError').textContent).toBe('Use the format owner/name');
        expect(onboardBodies()).toHaveLength(0);
    });

    it('rejects a repo that is already a target', async () => {
        targetRows = [{ id: 't1', repo: 'rsterenchak/Existing' }];
        await loadInjectTargets();
        await submitWith('rsterenchak/existing');
        expect(document.getElementById('injectOnboardRepoError').textContent).toBe('That repo is already onboarded');
        expect(onboardBodies()).toHaveLength(0);
    });

    it('rejects an app name that does not start with a letter', async () => {
        await submitWith('rsterenchak/TrailNotes', '9lives');
        expect(document.getElementById('injectOnboardAppNameError').textContent)
            .toBe('Letters, digits and underscores, starting with a letter');
        expect(onboardBodies()).toHaveLength(0);
    });

    it('sends the iOS create payload for rsterenchak/TrailNotes', async () => {
        await submitWith('rsterenchak/TrailNotes');
        expect(onboardBodies()[0]).toMatchObject({
            target_repo: 'rsterenchak/TrailNotes',
            create_from: 'rsterenchak/template-ios',
            app_name: 'TrailNotes',
            shape: 'auto',
            refresh: 'none',
        });
    });

    it('Existing mode submit still sends no create keys', async () => {
        openOnboardModal();
        typeRepo('rsterenchak/plain');
        document.getElementById('injectOnboardSubmit').click();
        await flush();
        const body = onboardBodies()[0];
        expect(body.target_repo).toBe('rsterenchak/plain');
        expect('create_from' in body).toBe(false);
        expect('app_name' in body).toBe(false);
    });

    it('the app name input uses a 16px font', () => {
        expect(css).toMatch(/\.injectTargetSubInput\s*\{[^}]*font-size:\s*16px/);
    });
});

describe('Completion poll', () => {
    async function submitAndPoll(mode, repo) {
        openOnboardModal();
        if (mode === 'new') setMode('new');
        typeRepo(repo);
        vi.useFakeTimers();
        document.getElementById('injectOnboardSubmit').click();
        await vi.advanceTimersByTimeAsync(0);
        targetReads.mockClear();
    }

    function panelText() {
        return document.getElementById('injectTargetsBody').textContent;
    }

    it('a create polls 45 times and shows "Creating…" meanwhile', async () => {
        await submitAndPoll('new', 'rsterenchak/SlowOne');
        expect(panelText()).toContain('Creating…');
        await vi.advanceTimersByTimeAsync(4000 * 44);
        expect(targetReads).toHaveBeenCalledTimes(44);
        expect(panelText()).toContain('Creating…');
        await vi.advanceTimersByTimeAsync(4000);
        expect(panelText()).toContain('Creating didn’t complete');
        const reads = targetReads.mock.calls.length;
        await vi.advanceTimersByTimeAsync(4000 * 10);
        expect(targetReads.mock.calls.length).toBe(reads);
    });

    it('a plain onboard still polls 15 times', async () => {
        await submitAndPoll('existing', 'rsterenchak/plain-slow');
        await vi.advanceTimersByTimeAsync(4000 * 14);
        expect(targetReads).toHaveBeenCalledTimes(14);
        expect(panelText()).toContain('Onboarding rsterenchak/plain-slow…');
        await vi.advanceTimersByTimeAsync(4000);
        expect(panelText()).toContain('Onboarding didn’t complete');
    });

    it('calls the created hook with the target for a create only', async () => {
        const hook = vi.fn();
        setOnboardCreatedHook(hook);
        await submitAndPoll('new', 'rsterenchak/Fresh');
        targetRows = [{ id: 'tid-1', repo: 'rsterenchak/Fresh' }];
        await vi.advanceTimersByTimeAsync(4000);
        expect(hook).toHaveBeenCalledTimes(1);
        expect(hook.mock.calls[0][0]).toMatchObject({ id: 'tid-1', repo: 'rsterenchak/Fresh' });
    });

    it('does not call the hook for a plain onboard', async () => {
        const hook = vi.fn();
        setOnboardCreatedHook(hook);
        await submitAndPoll('existing', 'rsterenchak/Plain');
        targetRows = [{ id: 'tid-2', repo: 'rsterenchak/Plain' }];
        await vi.advanceTimersByTimeAsync(4000);
        expect(hook).not.toHaveBeenCalled();
    });
});

describe('routeCreatedRepoProject', () => {
    function model(initial) {
        const projects = Object.assign({}, initial);
        return {
            projects,
            logic: {
                listProjectsArray: () => Object.keys(projects),
                getProjectTargetId: (n) => (projects[n] && projects[n].target_id) || null,
                setProjectTargetId: vi.fn((n, id) => { projects[n].target_id = id; }),
            },
            createProject: vi.fn((n) => { projects[n] = { target_id: null }; return true; }),
        };
    }
    const target = { id: 'tid', repo: 'rsterenchak/TrailNotes' };

    it('creates and routes a project when none has the repo name', () => {
        const m = model({});
        routeCreatedRepoProject(target, m);
        expect(m.createProject).toHaveBeenCalledWith('TrailNotes');
        expect(m.projects.TrailNotes.target_id).toBe('tid');
    });

    it('routes an existing unrouted project without creating one', () => {
        const m = model({ TrailNotes: { target_id: null } });
        routeCreatedRepoProject(target, m);
        expect(m.createProject).not.toHaveBeenCalled();
        expect(m.projects.TrailNotes.target_id).toBe('tid');
    });

    it('leaves a same-named project routed elsewhere alone', () => {
        const m = model({ TrailNotes: { target_id: 'other' } });
        routeCreatedRepoProject(target, m);
        expect(m.createProject).not.toHaveBeenCalled();
        expect(m.logic.setProjectTargetId).not.toHaveBeenCalled();
        expect(m.projects.TrailNotes.target_id).toBe('other');
    });
});
