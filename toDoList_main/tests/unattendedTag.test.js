import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The unattended-runs tag on each Inject settings target, driven through the real
// settings modal: a mocked supabaseClient holds the target rows, and a fetch spy
// answers `unattended_get` / `unattended_set` from `timers`, one entry per repo.

let targetRows;
let enableFails;

vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        auth: {
            getSession: () => Promise.resolve({ data: { session: null }, error: null }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        },
        from: (table) => ({
            select: () => ({
                order: () => Promise.resolve({
                    data: table === 'inject_targets' ? targetRows.map((t) => ({ ...t })) : [],
                    error: null,
                }),
            }),
            update: (values) => ({
                eq: (column, id) => {
                    if (enableFails) return Promise.resolve({ error: { message: 'no' } });
                    Object.assign(targetRows.find((t) => t.id === id), values);
                    return Promise.resolve({ data: null, error: null });
                },
            }),
            delete: () => ({
                eq: (column, id) => {
                    targetRows = targetRows.filter((t) => t.id !== id);
                    return Promise.resolve({ data: null, error: null });
                },
            }),
        }),
        channel: () => ({ on() { return this; }, subscribe() { return {}; } }),
        removeChannel() {},
    },
}));

import {
    fetchUnattended, setUnattended, loadInjectTargets, showInjectSettingsModal, initInjectConfig,
} from '../src/inject.js';

async function flush(n = 6) {
    for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

function target(id, repo, extra) {
    return { id, nickname: id, repo, file_path: 'TODO.md', enabled: true, ...extra };
}

const OFF = { state: 'off', off_by: 'person' };

let timers;
let requests;
let realFetch;

// An answer is a body, `{ fails: status, error }`, or a promise of either.
async function respond(answer) {
    const a = await answer;
    if (a.fails) return { ok: false, status: a.fails, json: async () => ({ error: a.error }) };
    return { ok: true, json: async () => ({ ok: true, ...a }) };
}

function sent(kind) {
    return requests.filter((b) => b[kind]);
}

const row = (id) => document.querySelector('.injectTargetRow[data-target-id="' + id + '"]');
const line = (id) => row(id).querySelector('.unattendedTagLine');
const tag = (id) => line(id).querySelector('button');
const note = (id) => row(id).querySelector('.unattendedNote');
const hint = () => document.querySelector('.unattendedHint');
const toast = () => { const t = document.getElementById('injectToast'); return t ? t.textContent : ''; };
const word = (id) => (line(id).hidden ? null : tag(id).textContent);

async function open() {
    await loadInjectTargets();
    showInjectSettingsModal();
    await flush();
}

function later() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
}

beforeEach(() => {
    localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
    localStorage.setItem('todoapp_injectSharedSecret', 'secret');
    initInjectConfig();
    enableFails = false;
    requests = [];
    timers = {};
    targetRows = [];
    realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((url, init) => {
        const body = JSON.parse(init.body);
        requests.push(body);
        const timer = timers[body.repo] || {};
        if (body.unattended_get) return respond(timer.get || { state: 'missing' });
        if (body.unattended_set) return respond(timer.set || (body.on ? { state: 'on' } : OFF));
        return respond({});
    });
});

afterEach(() => {
    const x = document.getElementById('injectSettingsClose');
    if (x) x.click();
    document.body.innerHTML = '';
    localStorage.clear();
    globalThis.fetch = realFetch;
});

describe('the Worker calls', () => {
    it('post the two routes and spread the answer onto ok', async () => {
        timers['a/on'] = { get: { state: 'on', off_by: null } };
        expect(await fetchUnattended(target('on', 'a/on'))).toEqual({ ok: true, state: 'on', off_by: null });
        await setUnattended(target('on', 'a/on'), false);
        expect(requests).toEqual([
            { unattended_get: true, repo: 'a/on', filePath: 'TODO.md' },
            { unattended_set: true, on: false, repo: 'a/on', filePath: 'TODO.md' },
        ]);
    });

    it('give a reason when they fail', async () => {
        timers['a/x'] = { get: { fails: 502, error: 'GitHub said no' } };
        expect(await fetchUnattended(target('x', 'a/x'))).toEqual({ ok: false, reason: 'GitHub said no (502)' });
    });
});

describe('the words', () => {
    beforeEach(() => {
        targetRows = [
            target('on', 'a/on'),
            target('off', 'a/off'),
            target('paused', 'a/paused'),
            target('blocked', 'a/blocked'),
            target('broken', 'a/broken'),
            target('strange', 'a/strange'),
            target('none', 'a/none'),
            target('dormant', 'a/dormant', { enabled: false }),
            target('defaults', '*'),
        ];
        timers = {
            'a/on': { get: { state: 'on' } },
            'a/off': { get: OFF },
            'a/paused': { get: { state: 'off', off_by: 'github' } },
            'a/blocked': { get: { state: 'blocked' } },
            'a/broken': { get: { fails: 502, error: 'GitHub said no' } },
            'a/strange': { get: { state: 'sideways' } },
            'a/none': { get: { state: 'missing' } },
        };
    });

    it('show each state, and no tag for a missing timer, a dormant target or the defaults row', async () => {
        await open();
        const shown = Object.fromEntries(targetRows.map((t) => [t.id, word(t.id)]));
        expect(shown).toEqual({
            on: 'Auto on',
            off: 'Auto off',
            paused: 'Auto paused',
            blocked: 'Auto blocked',
            broken: 'Auto ?',
            strange: 'Auto ?',
            none: null,
            dormant: null,
            defaults: null,
        });
        expect(hint().hidden).toBe(false);
        expect(sent('unattended_get').map((b) => b.repo).sort())
            .toEqual(['a/blocked', 'a/broken', 'a/none', 'a/off', 'a/on', 'a/paused', 'a/strange']);
    });

    it('are a labelled switch for on and off, and a labelled button for the rest', async () => {
        await open();
        expect(tag('on').getAttribute('role')).toBe('switch');
        expect(tag('on').getAttribute('aria-checked')).toBe('true');
        expect(tag('on').getAttribute('aria-label')).toBe('Unattended runs for on');
        expect(tag('off').getAttribute('aria-checked')).toBe('false');
        for (const [id, label] of [['paused', 'paused by GitHub'], ['blocked', 'blocked'], ['broken', 'not read']]) {
            expect(tag(id).hasAttribute('role')).toBe(false);
            expect(tag(id).getAttribute('aria-expanded')).toBe('false');
            expect(tag(id).getAttribute('aria-label')).toBe('Unattended runs for ' + id + ', ' + label);
        }
    });

    it('sit between the name and the icons, with the note above the refresh line and the check result', async () => {
        await open();
        expect(Array.from(row('on').children).map((n) => n.className.split(' ')[0])).toEqual([
            'injectTargetToggle', 'injectTargetInfo', 'unattendedTagLine',
            'injectTargetIconBtn', 'injectTargetIconBtn', 'injectTargetIconBtn',
            'unattendedNote', 'injectTargetRunStatus', 'injectTargetVerdict',
        ]);
    });

    it('wait as "Auto …", which a tap does nothing to', async () => {
        const answer = later();
        timers['a/on'].get = answer.promise;
        await open();
        expect(word('on')).toBe('Auto …');
        expect(tag('on').getAttribute('aria-disabled')).toBe('true');
        tag('on').click();
        await flush();
        expect(note('on').textContent).toBe('');
        expect(sent('unattended_set')).toEqual([]);
        answer.resolve({ state: 'on' });
        await flush();
        expect(word('on')).toBe('Auto on');
        expect(tag('on').hasAttribute('aria-disabled')).toBe(false);
    });

    it('open a note with the reason instead of switching, one at a time', async () => {
        await open();
        tag('paused').click();
        expect(note('paused').textContent).toBe('GitHub paused this timer after 60 quiet days.Turn on');
        expect(tag('paused').getAttribute('aria-expanded')).toBe('true');

        tag('blocked').click();
        expect(note('paused').textContent).toBe('');
        expect(note('blocked').textContent).toContain(
            "Nothing can start: UNATTENDED_RUNS isn't on in GitHub. Once it is, this reads right after the next hourly check.");
        const link = note('blocked').querySelector('a');
        expect(link.textContent).toBe('Open GitHub');
        expect(link.href).toBe('https://github.com/a/blocked/settings/variables/actions');
        expect(link.target).toBe('_blank');
        expect(link.rel).toBe('noopener');

        tag('broken').click();
        expect(note('broken').textContent).toBe("Couldn't read this repo's timer. GitHub said no (502)Try again");
        tag('broken').click();
        expect(note('broken').textContent).toBe('');
        expect(tag('broken').getAttribute('aria-expanded')).toBe('false');

        tag('strange').click();
        expect(note('strange').textContent).toBe("Couldn't read this repo's timer.Try again");
        expect(sent('unattended_set')).toEqual([]);
    });

    it('are absent, with no timer request, while no Worker is connected', async () => {
        localStorage.clear();
        initInjectConfig();
        await open();
        expect(targetRows.every((t) => word(t.id) === null)).toBe(true);
        expect(hint().hidden).toBe(true);
        expect(sent('unattended_get')).toEqual([]);
    });

    it('come and go with the connection', async () => {
        localStorage.clear();
        initInjectConfig();
        await open();
        document.getElementById('injectWorkerUrlInput').value = 'https://worker.example/';
        document.getElementById('injectSharedSecretInput').value = 'secret';
        document.getElementById('injectSettingsSave').click();
        await flush();
        expect(word('on')).toBe('Auto on');
        const asked = sent('unattended_get').length;
        document.getElementById('injectSettingsSave').click();
        await flush();
        expect(sent('unattended_get').length).toBe(asked);
    });

    it('hide the explaining line when no repo has a timer', async () => {
        targetRows = [target('none', 'a/none')];
        await open();
        expect(hint().hidden).toBe(true);
    });
});

describe('switching', () => {
    beforeEach(() => {
        targetRows = [target('one', 'a/one'), target('two', 'a/two')];
        timers = { 'a/one': { get: { state: 'on' } }, 'a/two': { get: OFF } };
    });

    it('flips at once, holds the tag, and sends one request for that repo', async () => {
        const answer = later();
        timers['a/one'].set = answer.promise;
        await open();
        const button = tag('one');
        button.focus();
        button.click();
        expect(word('one')).toBe('Auto off');
        expect(button.getAttribute('aria-disabled')).toBe('true');
        button.click();
        await flush();
        expect(sent('unattended_set')).toEqual([{ unattended_set: true, on: false, repo: 'a/one', filePath: 'TODO.md' }]);
        expect(toast()).toBe('');

        answer.resolve(OFF);
        await flush();
        expect(toast()).toBe('Unattended runs are off for one. A run already going will finish.');
        expect(tag('one')).toBe(button);
        expect(document.activeElement).toBe(button);
        expect(word('two')).toBe('Auto off');
    });

    it('says when runs are on', async () => {
        await open();
        tag('two').click();
        await flush();
        expect(sent('unattended_set')[0].on).toBe(true);
        expect(word('two')).toBe('Auto on');
        expect(toast()).toBe('Unattended runs are on for two.');
    });

    it('brings the old word back when it is refused', async () => {
        timers['a/one'].set = { fails: 502, error: 'GitHub said no' };
        await open();
        tag('one').click();
        await flush();
        expect(word('one')).toBe('Auto on');
        expect(tag('one').hasAttribute('aria-disabled')).toBe(false);
        expect(toast()).toBe("Couldn't switch unattended runs for one — GitHub said no (502)");
    });

    it('shows what the answer says when it differs from the tap', async () => {
        timers['a/two'].set = { state: 'blocked' };
        await open();
        tag('two').click();
        await flush();
        expect(word('two')).toBe('Auto blocked');
        expect(toast()).toBe('');
    });

    it('leaves open check results alone', async () => {
        await open();
        for (const id of ['one', 'two']) {
            const verdict = row(id).querySelector('.injectTargetVerdict');
            verdict.hidden = false;
            verdict.textContent = 'result ' + id;
        }
        tag('one').click();
        await flush();
        expect(row('one').querySelector('.injectTargetVerdict').textContent).toBe('result one');
        expect(row('two').querySelector('.injectTargetVerdict').hidden).toBe(false);
    });

    it('turns a paused timer on from its note and moves the focus to the tag', async () => {
        timers['a/two'].get = { state: 'off', off_by: 'github' };
        await open();
        tag('two').click();
        const button = note('two').querySelector('button');
        button.focus();
        button.click();
        expect(note('two').textContent).toBe('');
        expect(document.activeElement).toBe(tag('two'));
        await flush();
        expect(sent('unattended_set')).toEqual([{ unattended_set: true, on: true, repo: 'a/two', filePath: 'TODO.md' }]);
        expect(word('two')).toBe('Auto on');
    });

    it('reads again from "Try again"', async () => {
        timers['a/two'].get = { fails: 500, error: 'down' };
        await open();
        tag('two').click();
        timers['a/two'].get = OFF;
        note('two').querySelector('button').click();
        expect(word('two')).toBe('Auto …');
        expect(note('two').textContent).toBe('');
        await flush();
        expect(word('two')).toBe('Auto off');
        expect(sent('unattended_get').filter((b) => b.repo === 'a/two').length).toBe(2);
    });

    it('drops an answer that comes after the modal closed', async () => {
        const answer = later();
        timers['a/one'].set = answer.promise;
        await open();
        tag('one').click();
        document.getElementById('injectSettingsClose').click();
        answer.resolve(OFF);
        await flush();
        expect(toast()).toBe('');
    });
});

describe('one state for each repo', () => {
    beforeEach(() => {
        targetRows = [target('one', 'a/shared'), target('two', 'A/Shared', { file_path: 'docs/TODO.md' })];
        timers = { 'a/shared': { get: { state: 'on' } }, 'A/Shared': { get: { state: 'on' } } };
    });

    it('two targets share one request and always say the same', async () => {
        await open();
        expect(sent('unattended_get').length).toBe(1);
        expect([word('one'), word('two')]).toEqual(['Auto on', 'Auto on']);
        tag('two').click();
        expect([word('one'), word('two')]).toEqual(['Auto off', 'Auto off']);
        await flush();
        expect(sent('unattended_set').map((b) => b.filePath)).toEqual(['docs/TODO.md']);
        expect([word('one'), word('two')]).toEqual(['Auto off', 'Auto off']);
    });

    it('the last enabled target to go off says its runs are still on, and sends no switch', async () => {
        await open();
        row('one').querySelector('.injectTargetToggle').click();
        await flush();
        expect([word('one'), word('two')]).toEqual([null, 'Auto on']);
        expect(toast()).toBe('');
        row('two').querySelector('.injectTargetToggle').click();
        await flush();
        expect([word('one'), word('two')]).toEqual([null, null]);
        expect(toast()).toBe('two is off as a target. Its unattended runs are still on.');
        expect(sent('unattended_set')).toEqual([]);
    });

    it('says nothing when the runs were already off', async () => {
        targetRows = [target('one', 'a/shared')];
        timers['a/shared'].get = OFF;
        await open();
        row('one').querySelector('.injectTargetToggle').click();
        await flush();
        expect(toast()).toBe('');
    });

    it('keeps the tag when the target could not be switched off', async () => {
        targetRows = [target('one', 'a/shared')];
        enableFails = true;
        await open();
        row('one').querySelector('.injectTargetToggle').click();
        expect(word('one')).toBe(null);
        await flush();
        expect(word('one')).toBe('Auto on');
        expect(toast()).toBe('Could not update target');
    });

    it('a target switched on reads its repo again', async () => {
        targetRows = [target('one', 'a/shared')];
        await open();
        const toggle = row('one').querySelector('.injectTargetToggle');
        toggle.click();
        await flush();
        timers['a/shared'].get = { fails: 404, error: 'Target not in allowlist' };
        toggle.click();
        await flush();
        expect(sent('unattended_get').length).toBe(2);
        expect(word('one')).toBe('Auto ?');
        expect(sent('unattended_set')).toEqual([]);
    });

    it('drops a read that comes after a newer tap', async () => {
        targetRows[1].enabled = false;
        await open();
        const slow = later();
        timers['A/Shared'].get = slow.promise;
        row('two').querySelector('.injectTargetToggle').click();
        await flush();
        expect(word('one')).toBe('Auto on');
        tag('one').click();
        await flush();
        slow.resolve({ state: 'on' });
        await flush();
        expect([word('one'), word('two')]).toEqual(['Auto off', 'Auto off']);
    });
});

describe('a repaint of the list', () => {
    it('draws from what is known, keeps an open note, and asks only for a repo that is new', async () => {
        targetRows = [target('one', 'a/one'), target('two', 'a/two'), target('gone', 'a/gone')];
        timers = {
            'a/one': { get: { state: 'on' } },
            'a/two': { get: { state: 'blocked' } },
            'a/new': { get: OFF },
        };
        await open();
        expect(sent('unattended_get').length).toBe(3);
        tag('two').click();

        // Deleting a target reloads the rows, which by then hold a new one.
        targetRows.push(target('new', 'a/new'));
        row('gone').querySelector('.injectTargetIconBtn--danger').click();
        document.getElementById('confirmModalConfirm').click();
        await flush();

        expect(row('gone')).toBe(null);
        expect([word('one'), word('two'), word('new')]).toEqual(['Auto on', 'Auto blocked', 'Auto off']);
        expect(note('two').textContent).toContain('Open GitHub');
        expect(sent('unattended_get').slice(3).map((b) => b.repo)).toEqual(['a/new']);
    });

    it('asks again when the modal is opened again', async () => {
        targetRows = [target('one', 'a/one')];
        timers = { 'a/one': { get: { state: 'on' } } };
        await open();
        document.getElementById('injectSettingsClose').click();
        await open();
        expect(sent('unattended_get').length).toBe(2);
    });
});
