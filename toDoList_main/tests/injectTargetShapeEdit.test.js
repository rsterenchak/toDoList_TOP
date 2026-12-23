import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Tests for the Shape field in the Edit inject target dialog: a new shape has
// to be previewed (the report-only preflight, run as that shape) before it can
// be saved, and a save only counts when the row comes back carrying it.
//
// Same harness as injectTargetDriftCheck.test.js, with a mocked supabaseClient
// that also records `inject_targets` updates and answers the read-back.

let capturedOnRow = null;
const returnedChannel = { id: 'ch-shape-preview' };
const removeChannel = vi.fn();
const channelFor = vi.fn();

let targets = [];
let updates = [];
// What an update answers. `readBack` null means "the updated row", as the real
// table would return it.
let updateError = null;
let readBack = null;
// The `run_outputs` row a direct read finds, or null for none.
let runOutput = null;

const FIXTURE_TARGETS = [
    {
        id: 't1', nickname: 'Anchor_Habits', repo: 'rsterenchak/Anchor_Habits',
        file_path: 'TODO.md', enabled: true, shape: 'repo-only', purpose: 'assignment',
    },
    {
        id: 't2', nickname: 'unshaped', repo: 'rsterenchak/unshaped',
        file_path: 'TODO.md', enabled: true, shape: null,
    },
    {
        id: 't3', nickname: 'defaults', repo: '*',
        file_path: 'TODO.md', enabled: true, shape: 'console',
    },
];

vi.mock('../src/supabaseClient.js', () => {
    function query(table) {
        return {
            select: function () {
                if (table === 'inject_targets') {
                    return {
                        order: function () {
                            return Promise.resolve({ data: targets.map((t) => ({ ...t })), error: null });
                        },
                    };
                }
                return {
                    eq: function () { return this; },
                    order: function () { return Promise.resolve({ data: [], error: null }); },
                    limit: function () {
                        return Promise.resolve({ data: runOutput ? [runOutput] : [], error: null });
                    },
                };
            },
            insert: function () { return Promise.resolve({ data: null, error: null }); },
            update: function (row) {
                return {
                    eq: function (column, id) {
                        updates.push({ id, row });
                        const applied = !updateError && !readBack;
                        if (applied) targets = targets.map((t) => (t.id === id ? { ...t, ...row } : t));
                        const plain = Promise.resolve({ data: null, error: updateError });
                        plain.select = function () {
                            return Promise.resolve({
                                data: updateError ? null : (readBack || targets.filter((t) => t.id === id)),
                                error: updateError,
                            });
                        };
                        return plain;
                    },
                };
            },
            delete: function () { return this; },
        };
    }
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
            from: function (table) { return query(table); },
            channel: function (name) {
                channelFor(name);
                return {
                    on: function (event, filter, cb) { capturedOnRow = cb; return this; },
                    subscribe: function () { return returnedChannel; },
                };
            },
            removeChannel: function (...a) { return removeChannel(...a); },
        },
    };
});

import { showInjectSettingsModal, initInjectConfig } from '../src/inject.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8');

const tick = () => new Promise((r) => setTimeout(r, 0));
async function flush(n = 6) { for (let i = 0; i < n; i++) await tick(); }

let fetchSpy;
let realFetch;

function bodies(key) {
    return fetchSpy.mock.calls
        .map((c) => { try { return JSON.parse(c[1].body); } catch (e) { return {}; } })
        .filter((b) => b[key]);
}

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

    targets = FIXTURE_TARGETS.map((t) => ({ ...t }));
    updates = [];
    updateError = null;
    readBack = null;
    runOutput = null;
    capturedOnRow = null;
    removeChannel.mockClear();
    channelFor.mockClear();
    document.body.innerHTML = '';
});

afterEach(() => {
    vi.useRealTimers();
    ['injectTargetSubClose', 'injectSettingsClose'].forEach((id) => {
        const btn = document.getElementById(id);
        if (btn) btn.click();
    });
    globalThis.fetch = realFetch;
    localStorage.clear();
    initInjectConfig();
    document.body.innerHTML = '';
});

const $ = (id) => document.getElementById(id);
const select = () => $('injectTargetShapeSelect');
const save = () => $('injectTargetSubSave');
const previewBtn = () => $('injectTargetShapePreview');
const panel = () => $('injectTargetShapePanel');

async function openSettings() {
    showInjectSettingsModal();
    await flush();
}

async function openEdit(nickname) {
    await openSettings();
    document.querySelector('[aria-label="Edit target ' + nickname + '"]').click();
    await flush();
}

function pick(shape) {
    select().value = shape;
    select().dispatchEvent(new Event('change', { bubbles: true }));
}

function editRepo(value) {
    $('injectTargetRepoInput').value = value;
    $('injectTargetRepoInput').dispatchEvent(new Event('input', { bubbles: true }));
}

async function startPreview() {
    previewBtn().click();
    await flush();
}

async function emitReport(report) {
    capturedOnRow({ new: { status: 'done', stdout: JSON.stringify(report) } });
    await flush();
}

async function previewAs(shape, report) {
    pick(shape);
    await startPreview();
    await emitReport(report);
}

function listed(modifier) {
    return Array.from(panel().querySelectorAll('.injectShapePaths--' + modifier + ' li'))
        .map((li) => li.textContent);
}

// From a dry run of the check on Anchor_Habits as `ios`.
const EDITED = [
    '.github/workflows/test.yml',
    '.github/workflows/testflight.yml',
    'scripts/xcode-test.sh',
    'scripts/testflight-upload.sh',
];
const IOS_REPORT = {
    repo: 'rsterenchak/Anchor_Habits',
    shape: 'ios',
    purpose: 'personal',
    warnings: [],
    create: ['scripts/ios-config.sh'],
    stale: EDITED.map((file) => ({ file, lines: 5, local_edits: 'yes' })),
};

describe('inject target row — shape', () => {
    it('shows the stored shape after the file path, and nothing extra without one or on the * row', async () => {
        await openSettings();
        const details = Array.from(document.querySelectorAll('#injectTargetsList .injectTargetDetail'))
            .map((el) => el.textContent);
        expect(details).toEqual([
            'rsterenchak/Anchor_Habits · TODO.md · repo-only',
            'rsterenchak/unshaped · TODO.md',
            '* · TODO.md',
        ]);
    });
});

describe('edit dialog — Shape field', () => {
    it('offers the eight stored names under File path, preselected to the row\'s shape', async () => {
        await openEdit('Anchor_Habits');
        expect(Array.from(select().options).map((o) => o.value)).toEqual([
            'build-pipeline', 'served-from-source', 'console', 'desktop',
            'maui', 'ios', 'sql', 'repo-only',
        ]);
        expect(select().value).toBe('repo-only');
        expect($('injectTargetFilePathInput').compareDocumentPosition(select())
            & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect($('injectTargetShapeHint').textContent).toBe(
            'Changing the shape only updates this target. No file in the repo changes until you refresh.');
        expect(save().disabled).toBe(false);
        expect(save().textContent).toBe('Save');
        expect(previewBtn().hidden).toBe(true);
        expect(panel().hidden).toBe(true);
    });

    it('is absent from the add flow and from the * row', async () => {
        await openEdit('defaults');
        expect(select()).toBeNull();
        expect(save().disabled).toBe(false);
        $('injectTargetSubClose').click();
        $('injectAddTargetBtn').click();
        expect($('injectTargetSubModal')).toBeTruthy();
        expect(select()).toBeNull();
    });

    it('starts a row with no stored shape on a "not set" option that cannot be picked again', async () => {
        await openEdit('unshaped');
        expect(select().value).toBe('');
        expect(select().options[0].textContent).toBe('not set');
        expect(select().options[0].disabled).toBe(true);
        expect(select().options.length).toBe(9);
        expect(save().disabled).toBe(false);
    });

    it('saves an edit that leaves the shape alone without sending a shape', async () => {
        await openEdit('Anchor_Habits');
        $('injectTargetNicknameInput').value = 'Habits';
        save().click();
        await flush();
        expect(updates).toEqual([{
            id: 't1',
            row: { nickname: 'Habits', repo: 'rsterenchak/Anchor_Habits', file_path: 'TODO.md' },
        }]);
        expect($('injectTargetSubModal')).toBeNull();
    });
});

describe('edit dialog — shape preview', () => {
    it('disables Save and offers the preview once the shape differs', async () => {
        await openEdit('Anchor_Habits');
        pick('ios');
        expect(save().disabled).toBe(true);
        expect(save().textContent).toBe('Save');
        expect(previewBtn().hidden).toBe(false);
        expect(previewBtn().textContent).toBe('Preview changes');
        expect(bodies('preflight')).toEqual([]);
    });

    it('runs the check as the new shape with the row\'s purpose, spinning until the report lands', async () => {
        await openEdit('Anchor_Habits');
        pick('ios');
        await startPreview();
        const sent = bodies('preflight');
        expect(sent.length).toBe(1);
        expect(sent[0]).toMatchObject({
            target_repo: 'rsterenchak/Anchor_Habits', shape: 'ios', purpose: 'assignment',
        });
        expect(channelFor).toHaveBeenCalledWith('run_outputs:' + sent[0].correlation_id);
        const spinner = previewBtn().querySelector('.injectOnboardSpinner');
        expect(spinner.hidden).toBe(false);
        expect(previewBtn().disabled).toBe(true);
        expect(save().disabled).toBe(true);

        await emitReport(IOS_REPORT);
        expect(spinner.hidden).toBe(true);
        expect(previewBtn().disabled).toBe(false);
        expect(removeChannel).toHaveBeenCalledWith(returnedChannel);
        expect(save().disabled).toBe(false);
        expect(save().textContent).toBe('Change shape');
    });

    it('falls back to the personal purpose for a row without one', async () => {
        await openEdit('unshaped');
        pick('console');
        await startPreview();
        expect(bodies('preflight')[0]).toMatchObject({ shape: 'console', purpose: 'personal' });
    });

    it('lists the created and edited files of the Anchor_Habits report', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', IOS_REPORT);
        expect(panel().hidden).toBe(false);
        expect(panel().textContent).toContain('As ios, a refresh would create 1 file');
        expect(panel().textContent).toContain('4 of this repo’s own files differ from the ios template '
            + 'and carry local edits. Only Refresh all would replace them');
        expect(listed('create')).toEqual(['scripts/ios-config.sh']);
        expect(listed('edited')).toEqual(EDITED);
        expect(panel().querySelector('.injectShapePaths--safe')).toBeNull();
        expect(panel().textContent).not.toContain('refreshed safely');
        expect(panel().textContent).not.toContain('Nothing in the repo would change.');
    });

    it('splits safe files from edited ones, counts an unmeasured file as edited, and ends on the warnings', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', {
            create: [],
            stale: [
                { file: 'a.yml', local_edits: 'no' },
                { file: 'b.yml', local_edits: 'yes' },
                { file: 'c.yml' },
                { file: 'd.yml', local_edits: 'no' },
            ],
            warnings: ['No test script defined'],
        });
        expect(listed('edited')).toEqual(['b.yml', 'c.yml']);
        expect(listed('safe')).toEqual(['a.yml', 'd.yml']);
        expect(panel().textContent).toContain('2 files would be refreshed safely');
        expect(panel().textContent).not.toContain('would create');
        expect(panel().lastElementChild.className).toBe('injectOnboardVerdictWarning');
        expect(panel().lastElementChild.textContent).toBe('No test script defined');
    });

    it('says so when nothing in the repo would change', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', { create: [], stale: [], warnings: [] });
        expect(panel().textContent).toBe('Nothing in the repo would change.');
        expect(save().textContent).toBe('Change shape');
    });

    it('clears the panel and disables Save again when another shape is picked or the repo is edited', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', IOS_REPORT);
        pick('maui');
        expect(panel().hidden).toBe(true);
        expect(panel().textContent).toBe('');
        expect(save().disabled).toBe(true);
        expect(save().textContent).toBe('Save');

        await previewAs('ios', IOS_REPORT);
        expect(save().disabled).toBe(false);
        editRepo('rsterenchak/Other');
        expect(panel().hidden).toBe(true);
        expect(save().disabled).toBe(true);
        await startPreview();
        expect(bodies('preflight').pop().target_repo).toBe('rsterenchak/Other');
    });

    it('restores plain Save when the stored shape is picked again', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', IOS_REPORT);
        pick('repo-only');
        expect(panel().hidden).toBe(true);
        expect(previewBtn().hidden).toBe(true);
        expect(save().disabled).toBe(false);
        expect(save().textContent).toBe('Save');
    });

    it('ignores a report for a shape that is no longer selected', async () => {
        await openEdit('Anchor_Habits');
        pick('ios');
        await startPreview();
        pick('maui');
        expect(removeChannel).toHaveBeenCalledWith(returnedChannel);
        await emitReport(IOS_REPORT);
        expect(panel().hidden).toBe(true);
        expect(save().disabled).toBe(true);
        expect(previewBtn().disabled).toBe(false);
    });

    it('names a repo it cannot check instead of dispatching', async () => {
        await openEdit('Anchor_Habits');
        editRepo('nonsense');
        pick('ios');
        await startPreview();
        expect($('injectTargetRepoInputError').textContent).toBe('Use the format owner/repository');
        expect(bodies('preflight')).toEqual([]);
    });

    it('shows why a preview could not start, and Retry dispatches a new one', async () => {
        await openEdit('Anchor_Habits');
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false, status: 500, text: () => Promise.resolve('boom'),
        }));
        pick('ios');
        await startPreview();
        const retry = panel().querySelector('.injectOnboardVerdictRetry');
        expect(retry).toBeTruthy();
        expect(panel().querySelector('.injectOnboardVerdictRepo').textContent).not.toBe('');
        expect(save().disabled).toBe(true);
        expect(removeChannel).toHaveBeenCalledWith(returnedChannel);

        retry.click();
        await flush();
        expect(bodies('preflight').length).toBe(2);
        await emitReport(IOS_REPORT);
        expect(save().textContent).toBe('Change shape');
    });

    it('keeps Save disabled on output that is not a report', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', { error: 'no such repo' });
        expect(panel().textContent).toContain('readable report');
        expect(save().disabled).toBe(true);
    });

    it('gives up after the wait, and Retry re-reads that run instead of starting another', async () => {
        await openEdit('Anchor_Habits');
        pick('ios');
        vi.useFakeTimers();
        previewBtn().click();
        await vi.advanceTimersByTimeAsync(44000);
        expect(panel().hidden).toBe(true);
        await vi.advanceTimersByTimeAsync(2000);
        expect(panel().textContent).toContain('Check didn’t report back');
        expect(save().disabled).toBe(true);

        const again = () => panel().querySelector('.injectOnboardVerdictRetry').click();
        again();
        await vi.advanceTimersByTimeAsync(0);
        expect(panel().textContent).toContain('Check didn’t report back');
        runOutput = { status: 'done', stdout: JSON.stringify(IOS_REPORT) };
        again();
        await vi.advanceTimersByTimeAsync(0);
        expect(listed('edited')).toEqual(EDITED);
        expect(save().textContent).toBe('Change shape');
        expect(bodies('preflight').length).toBe(1);
    });

    it('picks up a report the socket missed when the tab comes back', async () => {
        await openEdit('Anchor_Habits');
        pick('ios');
        await startPreview();
        runOutput = { status: 'done', stdout: JSON.stringify(IOS_REPORT) };
        document.dispatchEvent(new Event('visibilitychange'));
        await flush();
        expect(save().textContent).toBe('Change shape');
    });

    it('drops the channel, timer and listener when closed mid-preview, each way out', async () => {
        const waysOut = [
            () => $('injectTargetSubClose').click(),
            () => $('injectTargetSubCancel').click(),
            () => $('injectTargetSubBackdrop').click(),
            () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
        ];
        const added = vi.spyOn(document, 'addEventListener');
        const removed = vi.spyOn(document, 'removeEventListener');
        const cleared = vi.spyOn(globalThis, 'clearTimeout');
        const timed = vi.spyOn(globalThis, 'setTimeout');
        for (const leave of waysOut) {
            document.body.innerHTML = '';
            await openEdit('Anchor_Habits');
            pick('ios');
            added.mockClear();
            timed.mockClear();
            await startPreview();
            const listener = added.mock.calls.find((c) => c[0] === 'visibilitychange')[1];
            const giveUp = timed.mock.calls.findIndex((c) => c[1] === 45000);
            expect(giveUp).toBeGreaterThan(-1);
            removeChannel.mockClear();
            leave();
            expect($('injectTargetSubModal')).toBeNull();
            expect(removeChannel).toHaveBeenCalledTimes(1);
            expect(removed).toHaveBeenCalledWith('visibilitychange', listener);
            expect(cleared).toHaveBeenCalledWith(timed.mock.results[giveUp].value);
        }
        [added, removed, cleared, timed].forEach((spy) => spy.mockRestore());
    });
});

describe('edit dialog — saving a new shape', () => {
    it('sends the shape, repaints the row, says what to do next, and starts no run', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', IOS_REPORT);
        save().click();
        await flush(10);
        expect(updates).toEqual([{
            id: 't1',
            row: {
                nickname: 'Anchor_Habits', repo: 'rsterenchak/Anchor_Habits',
                file_path: 'TODO.md', shape: 'ios',
            },
        }]);
        expect($('injectTargetSubModal')).toBeNull();
        expect(document.querySelector('[data-target-id="t1"] .injectTargetDetail').textContent)
            .toBe('rsterenchak/Anchor_Habits · TODO.md · ios');
        expect(document.body.textContent)
            .toContain('Shape changed to ios. Run Check to see what a refresh would do.');
        expect(bodies('onboard')).toEqual([]);
        expect(bodies('preflight').length).toBe(1);
    });

    it('shows "Shape not saved" for an error, no returned row, or a row with another shape', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', IOS_REPORT);
        const refusals = [
            () => { updateError = { code: '42501', message: 'permission denied' }; },
            () => { updateError = null; readBack = []; },
            () => { readBack = [{ id: 't1', shape: 'repo-only' }]; },
        ];
        for (const refuse of refusals) {
            refuse();
            save().click();
            await flush(10);
            expect($('injectTargetSubModal')).toBeTruthy();
            expect($('injectTargetShapeError').textContent).toBe('Shape not saved');
            expect($('injectTargetNicknameInputError').textContent).toBe('');
            // The preview still holds, so the save can be tried again.
            expect(save().disabled).toBe(false);
        }
        expect(document.body.textContent).not.toContain('Shape changed to');
        expect(updates.length).toBe(3);
    });

    it('also names the taken nickname when that is what refused the save', async () => {
        await openEdit('Anchor_Habits');
        await previewAs('ios', IOS_REPORT);
        updateError = { code: '23505', message: 'duplicate key value violates unique constraint' };
        save().click();
        await flush(10);
        expect($('injectTargetShapeError').textContent).toBe('Shape not saved');
        expect($('injectTargetNicknameInputError').textContent).toContain('already exists');
    });
});

describe('shape edit — style.css', () => {
    it('wraps the row detail so a phone never cuts the shape off', () => {
        const rule = css.match(/\.injectTargetDetail\s*\{[^}]*\}/)[0];
        expect(rule).not.toMatch(/nowrap|ellipsis/);
        expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
    });

    it('scrolls a long preview inside the dialog and guards the hidden pieces', () => {
        expect(css).toMatch(/#injectTargetSubBody\s*\{[^}]*overflow-y:\s*auto/);
        expect(css).toMatch(/\.injectShapePanel\[hidden\][^{]*\{\s*display:\s*none\s*!important/);
        expect(css).toMatch(/\.injectShapePreviewBtn\[hidden\][^{]*\{\s*display:\s*none\s*!important/);
        expect(css).toMatch(/\.injectShapePaths--edited\s*\{[^}]*color:\s*#ffbd5e/);
        // The select keeps the 16px iOS auto-zoom guard.
        expect(css).toMatch(/\.injectOnboardShapeSelect\s*\{[^}]*font-size:\s*16px/);
    });
});
