import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

// Tests for how a new repo's placeholder row in Inject settings ends: the
// tracked onboard.yml run decides, not the registry wait. Driven in jsdom on
// fake timers — the Onboard dialog submitted, the Worker's `onboard_status`
// answers steered through a fetch spy, and the registry read mocked.

let targetRows = [];

vi.mock('../src/supabaseClient.js', () => {
    const query = {
        select: function () { return this; },
        insert: function () { return Promise.resolve({ data: null, error: null }); },
        update: function () { return this; },
        delete: function () { return this; },
        eq: function () { return Promise.resolve({ data: null, error: null }); },
        order: function () { return Promise.resolve({ data: targetRows.slice(), error: null }); },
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

import { showInjectSettingsModal, initInjectConfig, loadInjectTargets } from '../src/inject.js';

const RUNS_KEY = 'todoapp_injectOnboardRuns';
const RUN_URL = 'https://github.com/rsterenchak/pipeline/actions/runs/7';
const RUNNING = { ok: true, found: true, status: 'in_progress', runUrl: RUN_URL };
const DONE = { ok: true, found: true, status: 'completed', runUrl: RUN_URL };

let fetchSpy;
let realFetch;
let statusAnswer;

function bodies(flag) {
    return fetchSpy.mock.calls.map((c) => JSON.parse(c[1].body)).filter((b) => b[flag]);
}

// Onboarding is off until the repos are known, as they are once the app has started.
beforeAll(() => loadInjectTargets());

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
    localStorage.setItem('todoapp_injectSharedSecret', 'secret');
    initInjectConfig();
    targetRows = [];
    statusAnswer = RUNNING;
    realFetch = globalThis.fetch;
    fetchSpy = vi.fn((url, init) => {
        const body = JSON.parse(init.body);
        if (body.onboard_status && statusAnswer.httpStatus) {
            return Promise.resolve({ ok: false, status: statusAnswer.httpStatus, json: () => Promise.resolve({ error: 'Missing entry' }) });
        }
        const answer = body.onboard_status ? statusAnswer : { dispatched: true };
        return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) });
    });
    globalThis.fetch = fetchSpy;
    document.body.innerHTML = '';
});

afterEach(() => {
    const close = document.getElementById('injectSettingsClose');
    if (close) close.click();
    globalThis.fetch = realFetch;
    localStorage.clear();
    initInjectConfig();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

const wait = (seconds) => vi.advanceTimersByTimeAsync(seconds * 1000);

async function submit(repo, create) {
    showInjectSettingsModal();
    document.getElementById('injectOnboardCard').click();
    if (create) document.querySelector('#injectOnboardModeControl [data-mode="new"]').click();
    const input = document.getElementById('injectOnboardRepoInput');
    input.value = repo;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('injectOnboardSubmit').click();
    await wait(0);
}

const placeholder = (repo) => document.querySelector('[data-onboard-repo="' + repo + '"]');
const title = (repo) => placeholder(repo).querySelector('.injectTargetNickname').textContent;
const link = (repo) => placeholder(repo).querySelector('a.injectTargetRunLink');

describe('new repo placeholder — run outcome', () => {
    it('sends a correlation id and stores the run', async () => {
        await submit('rsterenchak/one');
        const id = bodies('onboard')[0].correlation_id;
        expect(id).toBeTruthy();
        expect(JSON.parse(localStorage.getItem(RUNS_KEY))['rsterenchak/one'])
            .toMatchObject({ correlationId: id, kind: 'onboard', state: 'running' });
        await wait(5);
        expect(bodies('onboard_status')[0].correlation_id).toBe(id);
    });

    it('stays pending past the registry wait while the run is in flight', async () => {
        await submit('rsterenchak/slow');
        await wait(300);
        expect(title('rsterenchak/slow')).toBe('Onboarding rsterenchak/slow…');
        // The row still turns up when the registry has it.
        targetRows = [{ id: 't1', nickname: 'slow', repo: 'rsterenchak/slow', file_path: 'TODO.md' }];
        await wait(4);
        expect(placeholder('rsterenchak/slow')).toBeNull();
        expect(document.querySelector('.injectTargetRow[data-target-id="t1"] .injectTargetRunText').textContent).toBe('Onboarding…');
    });

    it('fails as soon as the run does, naming the step and linking the run', async () => {
        await submit('rsterenchak/bad');
        statusAnswer = { ...DONE, conclusion: 'failure', failed_step: 'Onboard (non-interactive)' };
        await wait(9);
        expect(title('rsterenchak/bad')).toBe('Onboarding failed at Onboard (non-interactive)');
        expect(link('rsterenchak/bad').href).toBe(RUN_URL);
        expect(link('rsterenchak/bad').rel).toBe('noopener');
        // Dismissing it drops the stored run too, so a reload can't revive it.
        placeholder('rsterenchak/bad').querySelector('button').click();
        expect(placeholder('rsterenchak/bad')).toBeNull();
        expect(localStorage.getItem(RUNS_KEY)).toBeNull();
    });

    it('words a create as a create, without the step when there is none', async () => {
        await submit('rsterenchak/Made', true);
        statusAnswer = { ...DONE, conclusion: 'failure', failed_step: null };
        await wait(9);
        expect(title('rsterenchak/Made')).toBe('Creating failed');
    });

    it('gives up at the ten minute limit', async () => {
        await submit('rsterenchak/stuck');
        await wait(596);
        expect(title('rsterenchak/stuck')).toBe('Onboarding rsterenchak/stuck…');
        await wait(8);
        expect(title('rsterenchak/stuck')).toBe('Onboarding didn’t complete — check the Actions run');
        expect(link('rsterenchak/stuck').href).toBe(RUN_URL);
    });

    it('keeps the "didn’t complete" text, with a link, when the run succeeded but no row appeared', async () => {
        await submit('rsterenchak/ghosted');
        statusAnswer = { ...DONE, conclusion: 'success' };
        await wait(55);
        expect(title('rsterenchak/ghosted')).toBe('Onboarding rsterenchak/ghosted…');
        await wait(6);
        expect(title('rsterenchak/ghosted')).toBe('Onboarding didn’t complete — check the Actions run');
        expect(link('rsterenchak/ghosted').href).toBe(RUN_URL);
    });

    it('falls back to the 60 second rule, with no link, on an older Worker', async () => {
        statusAnswer = { httpStatus: 400 };
        await submit('rsterenchak/older');
        await wait(56);
        expect(title('rsterenchak/older')).toBe('Onboarding rsterenchak/older…');
        await wait(5);
        expect(title('rsterenchak/older')).toBe('Onboarding didn’t complete — check the Actions run');
        expect(link('rsterenchak/older')).toBeNull();
        expect(bodies('onboard_status')).toHaveLength(1);
        expect(document.querySelector('.injectToast--error')).toBeNull();
        expect(localStorage.getItem(RUNS_KEY)).toBeNull();
    });

    it('brings the placeholder back after a reload and follows the run to its end', async () => {
        localStorage.setItem(RUNS_KEY, JSON.stringify({
            'rsterenchak/reloaded': {
                repo: 'rsterenchak/Reloaded', correlationId: 'kept', kind: 'onboard', creating: true,
                level: 'none', startedAt: Date.now() - 60000, state: 'running',
            },
        }));
        initInjectConfig();
        showInjectSettingsModal();
        await wait(0);
        expect(title('rsterenchak/Reloaded')).toBe('Creating…');
        statusAnswer = { ...DONE, conclusion: 'failure', failed_step: 'Rename the app' };
        await wait(9);
        expect(bodies('onboard_status')[0].correlation_id).toBe('kept');
        expect(title('rsterenchak/Reloaded')).toBe('Creating failed at Rename the app');
    });
});
