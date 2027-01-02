import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerInParts } from './answerInParts.js';
import { clearActiveRun } from '../src/runState.js';

// The Pipeline view as main.js wires it: the real shell, rows, filter and run
// deck. It covers what the dep-level pipelineView.test.js can't — that picking a
// project keeps the view and repaints it, that the three Ready counts agree, and
// that a tap on an entry's text opens the real deck on it while Run only counts down, and that a repo chip selects the
// project routed to it.

localStorage.setItem('todoapp_onboardingComplete', 'true');

// Every project row has its own #projInput. jsdom answers a scoped '#id' lookup
// with the document's first match, where a browser stays in scope, so send those
// through the attribute form.
const scopedQuery = Element.prototype.querySelector;
Element.prototype.querySelector = function(selector) {
    return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
};

let main;
let listLogic;
let inject;
const realInnerWidth = window.innerWidth;

const settle = () => new Promise((r) => setTimeout(r, 20));
const $ = (id) => document.getElementById(id);
const view = () => $('mainBar').getAttribute('data-view');
const titles = () => Array.from(document.querySelectorAll('#pipelineView .pipelineRowTitle'), (n) => n.textContent);
const counts = () => [
    $('pipelineReadyTitle').textContent.replace(/\D/g, ''),
    $('viewPillPipeline').querySelector('.viewTabCount').textContent,
    document.querySelector('.taskRunDeckBtn').textContent.replace(/\D/g, ''),
];

function injectEntry(project, title) {
    const item = listLogic.listItems(project).find((i) => i.tit === title);
    item.entryId = 'e-' + title;
    inject.markEntryPresentLocally('me/' + project, item.entryId);
}

function projectRow(name) {
    return Array.from(document.querySelectorAll('#projChild'))
        .find((r) => r.querySelector('#projInput').value === name);
}

function press(key) {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

beforeAll(async () => {
    window.innerWidth = 1300;
    ({ listLogic } = await import('../src/listLogic.js'));
    inject = await import('../src/inject.js');
    main = await import('../src/main.js');
    document.body.appendChild(main.component());
});

afterAll(() => {
    window.innerWidth = realInnerWidth;
    Element.prototype.querySelector = scopedQuery;
});

beforeEach(async () => {
    listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
    listLogic.addProject('Alpha');
    listLogic.addToDo('Alpha', 'a1');
    listLogic.addToDo('Alpha', 'a2');
    listLogic.addProject('Beta');
    listLogic.addToDo('Beta', 'b1');
    injectEntry('Alpha', 'a1');
    injectEntry('Alpha', 'a2');
    injectEntry('Beta', 'b1');
    $('sideMa').replaceChildren();
    $('mainList').replaceChildren();
    $('drawerStreamBtn').click();
    main.restoreFromStorage();
    projectRow('Alpha').click();
    $('viewPillPipeline').click();
    await settle();
});

afterEach(() => {
    if (document.getElementById('runDeckBackdrop')) press('Escape');
});

describe('the Pipeline view in the app', () => {
    it('shows as its own view, and a re-restore comes back to it', async () => {
        expect(view()).toBe('pipeline');
        expect(document.body.getAttribute('data-view')).toBe('pipeline');
        expect(localStorage.getItem('todoapp_active_view')).toBe('pipeline');
        expect($('viewPillPipeline').classList.contains('active')).toBe(true);
        expect($('mobileTabPipeline').classList.contains('active')).toBe(true);
        expect($('descDetailPane').hidden).toBe(true);

        $('sideMa').replaceChildren();
        $('mainList').replaceChildren();
        main.restoreFromStorage();
        await settle();
        expect(view()).toBe('pipeline');
        expect(counts()).toEqual(['2', '2', '2']);
    });

    describe('the view a restore lands on, with Structure stored', () => {
        function restore(opts) {
            $('drawerStructureBtn').click();
            expect(localStorage.getItem('todoapp_active_view')).toBe('structure');
            $('sideMa').replaceChildren();
            $('mainList').replaceChildren();
            main.restoreFromStorage(opts);
        }

        const realGetEntries = performance.getEntriesByType;
        const navigatedBy = (entries) => { performance.getEntriesByType = entries; };

        afterEach(() => navigatedBy(realGetEntries));

        it.each([
            ['no navigation entry', () => []],
            ['a throwing Performance API', () => { throw new Error('unsupported'); }],
            ['a plain navigation', () => [{ type: 'navigate' }]],
        ])('a launch goes to Pipeline (%s)', async (_, entries) => {
            navigatedBy(entries);
            restore({ launch: true });
            await settle();
            expect(view()).toBe('pipeline');
            expect(document.body.getAttribute('data-view')).toBe('pipeline');
            expect(localStorage.getItem('todoapp_active_view')).toBe('pipeline');
            expect($('viewPillPipeline').classList.contains('active')).toBe(true);
            expect($('mobileTabPipeline').classList.contains('active')).toBe(true);
            expect(titles()).toHaveLength(2);
        });

        it('a reload stays on Structure', () => {
            navigatedBy(() => [{ type: 'reload' }]);
            restore({ launch: true });
            expect(view()).toBe('structure');
        });

        it.each(['results', 'understanding'])('a reload stays on %s too, which has no pill either', (stored) => {
            localStorage.setItem('todoapp_active_view', stored);
            navigatedBy(() => [{ type: 'reload' }]);
            $('sideMa').replaceChildren();
            $('mainList').replaceChildren();
            main.restoreFromStorage({ launch: true });
            expect(view()).toBe(stored);
            expect(document.querySelectorAll('.viewPill.active, .mobileTab.active')).toHaveLength(0);
        });

        it('a restore that is not the launch stays on Structure', () => {
            restore({ fromSync: true });
            expect(view()).toBe('structure');
            restore();
            expect(view()).toBe('structure');
        });
    });

    it('stays on Pipeline and lists the picked project', async () => {
        projectRow('Beta').click();
        await settle();
        expect(view()).toBe('pipeline');
        expect(titles()).toEqual(['b1']);
        expect(counts()).toEqual(['1', '1', '1']);
    });

    it('follows an entry injected and one that is no longer waiting', () => {
        const before = titles();
        listLogic.listItems('Alpha').find((i) => i.tit === 'a2').entryId = '';
        document.dispatchEvent(new CustomEvent(inject.TODO_RUN_STATUS_EVENT));
        expect(titles()).toEqual(['a1']);
        injectEntry('Alpha', 'a2');
        document.dispatchEvent(new CustomEvent(inject.TODO_RUN_STATUS_EVENT));
        expect(titles()).toEqual(before);
        expect(counts()).toEqual(['2', '2', '2']);
    });

    it('opens the deck with the second row on top and the first behind it', () => {
        const [first, second] = titles();
        const text = document.querySelectorAll('#pipelineView .pipelineRowText')[1];
        text.focus();
        text.click();
        expect(document.querySelector('.runDeckCard--top .runDeckCardTitle').textContent).toBe(second);
        expect(document.querySelector('.runDeckCard--behind1 .runDeckCardTitle').textContent).toBe(first);
        press('Escape');
        expect(document.getElementById('runDeckBackdrop')).toBeNull();
        expect(document.activeElement).toBe(text);
    });

    it('Run counts down in a toast with no deck, and UNDO hands the button back', () => {
        const run = document.querySelectorAll('#pipelineView .pipelineBtn--run')[1];
        run.click();
        expect(document.getElementById('runDeckBackdrop')).toBeNull();
        expect(document.querySelector('#undoToast .undoToastLabel').textContent).toBe('Run starts in 5s: ' + titles()[1]);
        expect(run.textContent).toBe('Starting…');
        document.querySelector('.undoToastButton').click();
        expect($('undoToast')).toBeNull();
        expect(run.textContent).toBe('Run');
        expect(document.activeElement).toBe(run);
    });

    describe('an entry whose run merged nothing', () => {
        let store;
        const row = (state, over) => Object.assign({
            id: 'q1', todo_id: listLogic.listItems('Alpha').find((i) => i.tit === 'a1').id, state,
            entry_id: 'e-a1', created_at: '2026-12-24T12:00:00Z',
        }, over);

        function push(queueRow) {
            store.setQueueRows([queueRow], 'Alpha');
            store.notifyQueueChange();
        }

        function setWorker(url, secret) {
            localStorage.setItem('todoapp_injectWorkerUrl', url);
            localStorage.setItem('todoapp_injectSharedSecret', secret);
            inject.initInjectConfig();
        }

        beforeEach(async () => { store = await import('../src/agentQueueStore.js'); });

        afterEach(() => {
            store.setQueueRows([]);
            store.notifyQueueChange();
            clearActiveRun('Alpha');
            setWorker('', '');
            vi.useRealTimers();
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
        });

        it('moves to the top of Ready with its reason, and its retry takes it out', async () => {
            const { supabase } = await import('../src/supabaseClient.js');
            vi.spyOn(supabase, 'from').mockReturnValue({
                select: () => ({ order: async () => ({ data: [{ id: 't1', repo: 'me/Alpha', file_path: 'TODO.md' }], error: null }) }),
            });
            await inject.loadInjectTargets();
            listLogic.setProjectTargetId('Alpha', 't1');

            push(row('dispatched'));
            expect(titles()).toEqual(['a2']);
            push(row('no_change', { failure_reason: 'It was already done.' }));
            expect(titles()).toEqual(['a1', 'a2']);
            expect($('pipelineReadyTitle').textContent).toBe('Ready 1 · 1 stuck');
            expect(counts().slice(1)).toEqual(['1', '1']);
            expect(document.querySelector('#pipelineView .pipelineRowReason').textContent).toBe('It was already done.');

            // The Worker accepts the run, and the patched row comes back over realtime.
            setWorker('https://worker.example.com', 'secret');
            const sent = [];
            vi.stubGlobal('fetch', vi.fn(async (url, init) => {
                sent.push(JSON.parse(init.body));
                return { ok: true, status: 200, json: async () => ({ ok: true, active: 0 }), text: async () => '' };
            }));
            const patched = vi.spyOn(listLogic, 'setAgentRunState').mockImplementation(async (id, patch) => {
                push(row(patch.state, patch));
                return { ok: true };
            });
            vi.useFakeTimers();
            document.querySelector('#pipelineView .pipelineBtn--retry').click();
            expect(document.querySelector('#undoToast .undoToastLabel').textContent).toBe('Run starts in 5s: a1');
            await vi.advanceTimersByTimeAsync(5100);

            expect(sent.filter((p) => p.dispatch).map((p) => [p.mode, p.entry_id])).toEqual([['entry', 'e-a1']]);
            expect(patched.mock.calls[0]).toEqual(['q1', expect.objectContaining({ state: 'dispatched', entry_id: 'e-a1' })]);
            expect(titles()).toEqual(['a2']);
            expect($('pipelineReadyTitle').textContent).toBe('Ready 1');
        });
    });

    describe('entries that wait in other repos', () => {
        let store;
        let supabase;
        let from;
        let data;
        const waitingRows = () => Array.from(document.querySelectorAll('.pipelineWaiting .pipelineRow'), (r) => [
            r.querySelector('.pipelineProjectChip').textContent,
            r.querySelector('.pipelineRowTitle').textContent,
            r.querySelector('.pipelineRowReason').textContent,
        ]);
        const readyTitles = () => Array.from(
            document.querySelectorAll('.pipelineColumns .pipelineRowTitle'), (n) => n.textContent);
        const itemOf = (project, title) => listLogic.listItems(project).find((i) => i.tit === title);

        async function load(rows) {
            from.mockReturnValue({ select: () => answerInParts(Promise.resolve({ data: rows, error: null })) });
            await store.loadAllQueueRows();
            store.setQueueRows(rows, 'Alpha'); // the selected project's own cache
            from.mockReturnValue({ select: () => ({ order: async () => ({ data, error: null }) }) });
            store.notifyQueueChange();
        }

        beforeEach(async () => {
            store = await import('../src/agentQueueStore.js');
            ({ supabase } = await import('../src/supabaseClient.js'));
            data = [
                { id: 't1', repo: 'me/Alpha', file_path: 'TODO.md' },
                { id: 't2', repo: 'me/Beta', file_path: 'TODO.md' },
                { id: 't3', repo: 'me/Off', file_path: 'TODO.md', enabled: false },
            ];
            from = vi.spyOn(supabase, 'from').mockReturnValue({ select: () => ({ order: async () => ({ data, error: null }) }) });
            await inject.loadInjectTargets();
            listLogic.addToDo('Beta', 'b2');
            injectEntry('Beta', 'b2');
            listLogic.addToDo('Beta', 'b3');
            injectEntry('Beta', 'b3');
            itemOf('Beta', 'b3').completed = true;
            [['Off', 'o1'], ['Loose', 'l1']].forEach(([project, title]) => {
                listLogic.addProject(project);
                listLogic.addToDo(project, title);
                injectEntry(project, title);
            });
            listLogic.setProjectTargetId('Alpha', 't1');
            listLogic.setProjectTargetId('Beta', 't2');
            listLogic.setProjectTargetId('Off', 't3');
            const failed = (project, title) => ({
                id: 'q-' + title, todo_id: itemOf(project, title).id, entry_id: 'e-' + title,
                state: 'failed', failure_reason: title + ' broke.', created_at: '2026-12-24T12:00:00Z',
            });
            await load([
                failed('Alpha', 'a1'), failed('Beta', 'b1'), failed('Beta', 'b3'), failed('Off', 'o1'), failed('Loose', 'l1'),
                Object.assign(failed('Beta', 'b2'), {
                    state: 'no_change', pr_url: 'https://github.com/me/Beta/pull/9', pr_number: 9,
                }),
            ]);
        });

        afterEach(async () => {
            if ($('undoToast')) document.querySelector('.undoToastButton').click();
            await load([]);
            from.mockRestore();
        });

        it('are listed for enabled, routed projects, and move to Ready with their project', async () => {
            expect(waitingRows()).toEqual([
                ['Beta', 'b2', 'Pull request 9 is open. It ships when you merge it.'],
                ['Beta', 'b1', 'b1 broke.'],
            ]);
            expect(document.querySelector('.pipelineWaiting a').getAttribute('href')).toBe('https://github.com/me/Beta/pull/9');
            expect(readyTitles()).toContain('a1');
            expect($('pipelineReadyTitle').textContent).toBe('Ready 1 · 1 stuck');

            document.querySelector('.pipelineWaiting .pipelineRowText').click();
            await settle();
            expect(view()).toBe('pipeline');
            expect(waitingRows()).toEqual([['Alpha', 'a1', 'a1 broke.']]);
            expect(readyTitles()).toEqual(['b1', 'b2']);
        });

        it('retry behind the countdown while the other project stays selected', () => {
            const retry = document.querySelector('.pipelineWaiting .pipelineBtn--retry');
            retry.click();
            expect(document.querySelector('#undoToast .undoToastLabel').textContent).toBe('Run starts in 5s: b1');
            expect(retry.textContent).toBe('Starting…');
            expect(document.querySelector('.selectedProject #projInput').value).toBe('Alpha');
            document.querySelector('.undoToastButton').click();
            expect(retry.textContent).toBe('Retry');
            expect(document.activeElement).toBe(retry);
        });
    });

    describe('merged work in any repo', () => {
        let store;
        let from;
        const line = () => document.querySelector('.pipelineReviewLine');
        const rows = () => Array.from(document.querySelectorAll('.pipelineReview .pipelineRow'), (r) => [
            r.querySelector('.pipelineProjectChip').textContent,
            r.querySelector('.pipelineRowTitle').textContent,
            r.querySelector('a') && r.querySelector('a').textContent,
        ]);
        const itemOf = (project, title) => listLogic.listItems(project).find((i) => i.tit === title);

        // The app settles a run and stamps its todo, one at a time.
        function ship(project, title, minute) {
            itemOf(project, title).shippedAt = '2026-12-27T10:0' + minute + ':00Z';
        }

        beforeEach(async () => {
            store = await import('../src/agentQueueStore.js');
            const { supabase } = await import('../src/supabaseClient.js');
            const targets = [
                { id: 't1', repo: 'me/Alpha', file_path: 'TODO.md' },
                { id: 't2', repo: 'me/Beta', file_path: 'TODO.md' },
                { id: 't3', repo: 'me/Gamma', file_path: 'TODO.md' },
                { id: 't4', repo: 'me/Off', file_path: 'TODO.md', enabled: false },
            ];
            from = vi.spyOn(supabase, 'from').mockReturnValue({ select: () => ({ order: async () => ({ data: targets, error: null }) }) });
            await inject.loadInjectTargets();
            [['Gamma', 'g1', 't3'], ['Off', 'o1', 't4'], ['Loose', 'l1', '']].forEach(([project, title, target]) => {
                listLogic.addProject(project);
                listLogic.addToDo(project, title);
                injectEntry(project, title);
                if (target) listLogic.setProjectTargetId(project, target);
            });
            listLogic.setProjectTargetId('Alpha', 't1');
            listLogic.setProjectTargetId('Beta', 't2');
            ship('Alpha', 'a1', 1);
            ship('Beta', 'b1', 3);
            ship('Gamma', 'g1', 2);
            ship('Off', 'o1', 4);
            ship('Loose', 'l1', 5);
            from.mockReturnValue({ select: () => answerInParts(Promise.resolve({ error: null, data: [{
                id: 'q-b1', todo_id: itemOf('Beta', 'b1').id, entry_id: 'e-b1', state: 'shipped',
                pr_url: 'https://github.com/me/Beta/pull/9', pr_number: 9, created_at: '2026-12-27T10:00:00Z',
            }] })) });
            await store.loadAllQueueRows();
            store.notifyQueueChange();
        });

        afterEach(async () => {
            if ($('undoToast')) document.querySelector('.undoToastButton').click();
            from.mockReturnValue({ select: () => answerInParts(Promise.resolve({ data: [], error: null })) });
            await store.loadAllQueueRows();
            from.mockRestore();
        });

        it('is counted over every enabled, routed project, and the same whichever is selected', async () => {
            expect(line().textContent).toBe('3 merged, not reviewed');
            line().click();
            const all = [['Beta', 'b1', 'PR 9 ↗'], ['Gamma', 'g1', null], ['Alpha', 'a1', null]];
            expect(rows()).toEqual(all);
            document.querySelector('.pipelineReview .pipelineRowText').click();
            await settle();
            expect(view()).toBe('pipeline');
            expect(document.querySelector('.selectedProject #projInput').value).toBe('Beta');
            expect(rows()).toEqual(all);
            expect(document.querySelector('.taskAcceptAllCount').textContent).toBe('1');
            expect(['Alpha', 'Beta', 'Gamma'].some((p) => listLogic.listItems(p).some((i) => i.entryReviewedAt))).toBe(false);
        });

        it('leaves what has checks to try by hand to Testing, with what that replaces, and Accept all as well', () => {
            itemOf('Beta', 'b1').desc = '- [x] b1\n  - Try by hand:\n    - Tap it\n  - Replaces checks of: b0';
            listLogic.addToDo('Beta', 'b0');
            injectEntry('Beta', 'b0');
            ship('Beta', 'b0', 0);
            itemOf('Beta', 'b0').desc = '- [x] b0\n  - Try by hand:\n    - Tap it once';
            store.notifyQueueChange();
            expect(line().textContent).toBe('2 merged, not reviewed');
            expect(document.querySelector('.pipelineTestingLine').textContent).toBe('1 more in Testing');
            line().click();
            expect(rows().map((r) => r[1])).toEqual(['g1', 'a1']);
            document.querySelector('.pipelineReviewActions > :last-child').click();
            expect(['b0', 'b1'].map((t) => !!itemOf('Beta', t).entryReviewedAt)).toEqual([false, false]);
            expect(document.querySelector('.pipelineReview').hidden).toBe(true);
            document.querySelector('.pipelineTestingLine').click();
            expect(view()).toBe('testing');
        });

        it('keeps a change whose checks were replaced by one without any', () => {
            itemOf('Beta', 'b1').desc = '- [x] b1\n  - Try by hand:\n    - Tap it';
            listLogic.addToDo('Beta', 'b9');
            injectEntry('Beta', 'b9');
            ship('Beta', 'b9', 9);
            itemOf('Beta', 'b9').desc = '- [x] b9\n  - Replaces checks of: b1';
            store.notifyQueueChange();
            expect(line().textContent).toBe('4 merged, not reviewed');
            expect(document.querySelector('.pipelineTestingLine')).toBe(null);
        });

        it('accepts one in its own project and then the rest, and UNDO brings back exactly those', () => {
            const reviewed = () => [['Alpha', 'a1'], ['Beta', 'b1'], ['Gamma', 'g1'], ['Off', 'o1']]
                .map(([project, title]) => !!itemOf(project, title).entryReviewedAt);
            line().click();
            document.querySelector('.pipelineReview .pipelineBtn').click();
            expect(reviewed()).toEqual([false, true, false, false]);
            expect(document.querySelector('#undoToast .undoToastLabel').textContent).toBe('Accepted 1 task');
            expect(line().textContent).toBe('2 merged, not reviewed');

            document.querySelector('.pipelineReviewActions > :last-child').click();
            expect(reviewed()).toEqual([true, true, true, false]);
            expect(document.querySelector('#undoToast .undoToastLabel').textContent).toBe('Accepted 2 tasks');
            expect(document.querySelector('.pipelineReview').hidden).toBe(true);
            expect(document.activeElement).toBe($('pipelineReadyTitle'));

            document.querySelector('.undoToastButton').click();
            expect(reviewed()).toEqual([false, true, false, false]);
            expect(rows().map((r) => r[1])).toEqual(['g1', 'a1']);
        });
    });

    // Ahead of the test below, whose requests are never answered, and with a repo of its own,
    // since runHistory.js keeps the answer for the rest of this file.
    it('matches a held row to its run by the pull request number', async () => {
        const store = await import('../src/agentQueueStore.js');
        const { supabase } = await import('../src/supabaseClient.js');
        const from = vi.spyOn(supabase, 'from').mockReturnValue({
            select: () => ({ order: async () => ({ data: [{ id: 't8', repo: 'me/held', file_path: 'TODO.md' }], error: null }) }),
        });
        const setWorker = (url, secret) => {
            localStorage.setItem('todoapp_injectWorkerUrl', url);
            localStorage.setItem('todoapp_injectSharedSecret', secret);
            inject.initInjectConfig();
        };
        const loadRows = async (rows) => {
            from.mockReturnValue({ select: () => answerInParts(Promise.resolve({ data: rows, error: null })) });
            await store.loadAllQueueRows();
        };
        const hoursAgo = (n) => new Date(Date.now() - n * 60 * 60 * 1000).toISOString();
        const pastRun = (number, endedAt) => ({
            status: 'completed', conclusion: 'success', ended_at: endedAt, pulls: [{ number, state: 'open', merged_at: null }],
        });
        vi.stubGlobal('fetch', vi.fn(async (url, init) => {
            const answer = JSON.parse(init.body).run_history
                ? { runs: [pastRun(3, hoursAgo(20)), pastRun(4, hoursAgo(9))] }
                : { content: '- [ ] h1\n  <!-- id: e-h1 -->' };
            return { ok: true, status: 200, json: async () => answer, text: async () => '' };
        }));
        try {
            await inject.loadInjectTargets();
            listLogic.addProject('Held');
            listLogic.addToDo('Held', 'h1');
            const item = listLogic.listItems('Held').find((i) => i.tit === 'h1');
            item.entryId = 'e-h1';
            listLogic.setProjectTargetId('Held', 't8');
            await loadRows([{
                id: 'q-h1', todo_id: item.id, entry_id: 'e-h1', state: 'no_change', created_at: hoursAgo(10), updated_at: hoursAgo(1),
                pr_url: 'https://github.com/me/held/pull/4', pr_number: 4,
            }]);
            setWorker('https://worker.example.com', 'secret');
            $('sideMa').replaceChildren();
            $('mainList').replaceChildren();
            main.restoreFromStorage({ selectProject: 'Held' });
            await settle();
            expect(document.querySelectorAll('.pipelineFactMain')[1].textContent).toContain('Held 1 held · oldest 9 h');
        } finally {
            setWorker('', '');
            await loadRows([]);
            vi.unstubAllGlobals();
            from.mockRestore();
        }
    });

    it('says it is checking until TODO.md is read, and reads again by itself after a failure', async () => {
        const { supabase } = await import('../src/supabaseClient.js');
        const from = vi.spyOn(supabase, 'from').mockReturnValue({
            select: () => ({ order: async () => ({ data: [{ id: 't9', repo: 'me/unread', file_path: 'TODO.md' }], error: null }) }),
        });
        const setWorker = (url, secret) => {
            localStorage.setItem('todoapp_injectWorkerUrl', url);
            localStorage.setItem('todoapp_injectSharedSecret', secret);
            inject.initInjectConfig();
        };
        const answers = [];
        vi.stubGlobal('fetch', vi.fn((url, init) => new Promise((resolve) => {
            // Only the marker read has a time limit. The TODO.md viewer reads the same file.
            if (JSON.parse(init.body).read && init.signal) answers.push(resolve);
        })));
        const lines = () => document.querySelector('#pipelineView .pipelineSectionBody').textContent;
        try {
            await inject.loadInjectTargets();
            listLogic.addProject('Unread');
            listLogic.addToDo('Unread', 'u1');
            listLogic.listItems('Unread').find((i) => i.tit === 'u1').entryId = 'e-unread';
            listLogic.setProjectTargetId('Unread', 't9');
            setWorker('https://worker.example.com', 'secret');
            $('sideMa').replaceChildren();
            $('mainList').replaceChildren();
            main.restoreFromStorage({ selectProject: 'Unread' });
            await settle();
            expect(lines()).toBe('Checking TODO.md…');
            expect($('pipelineReadyTitle').textContent).toBe('Ready');
            expect(answers).toHaveLength(1);

            vi.useFakeTimers();
            answers[0]({ ok: false, status: 502, json: async () => ({}), text: async () => '' });
            await vi.advanceTimersByTimeAsync(1900);
            expect(lines()).toBe('Checking TODO.md…');
            expect(answers).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(200);
            expect(answers).toHaveLength(2);
            answers[1]({ ok: true, status: 200, json: async () => ({ content: '- [ ] u1\n  <!-- id: e-unread -->' }) });
            await vi.advanceTimersByTimeAsync(0);
            expect(titles()).toEqual(['u1']);
            expect($('pipelineReadyTitle').textContent).toBe('Ready 1');
        } finally {
            vi.useRealTimers();
            vi.unstubAllGlobals();
            from.mockRestore();
            setWorker('', '');
        }
    });

    it('marks what the timer starts by itself, in TODO.md order over every project of the repo', async () => {
        const store = await import('../src/agentQueueStore.js');
        const { supabase } = await import('../src/supabaseClient.js');
        const from = vi.spyOn(supabase, 'from').mockReturnValue({
            select: () => ({ order: async () => ({ data: [{ id: 't8', repo: 'me/auto', file_path: 'TODO.md' }], error: null }) }),
        });
        const setWorker = (url, secret) => {
            localStorage.setItem('todoapp_injectWorkerUrl', url);
            localStorage.setItem('todoapp_injectSharedSecret', secret);
            inject.initInjectConfig();
        };
        const asked = [];
        vi.stubGlobal('fetch', vi.fn(async (url, init) => {
            const body = JSON.parse(init.body);
            if (body.unattended_get) asked.push([body.repo, body.filePath]);
            const answer = body.read
                ? { content: ['b1', 'a2', 'a1'].map((t) => '- [ ] ' + t + '\n  <!-- id: auto-' + t + ' -->').join('\n\n') }
                : { ok: true, state: body.unattended_get ? 'off' : '' };
            return { ok: true, status: 200, json: async () => answer, text: async () => '' };
        }));
        const autoRows = () => Array.from(document.querySelectorAll('.pipelineAutoChip'), (chip) =>
            chip.closest('.pipelineRow').querySelector('.pipelineRowTitle').textContent);
        const lineRow = () => $('pipelineAutoLine')
            && $('pipelineAutoLine').closest('.pipelineRow').querySelector('.pipelineRowTitle').textContent;
        const push = (rows) => {
            store.setQueueRows(rows, 'Alpha');
            store.notifyQueueChange();
        };
        try {
            await inject.loadInjectTargets();
            [['Alpha', 'a1'], ['Alpha', 'a2'], ['Beta', 'b1']].forEach(([project, title]) => {
                const item = listLogic.listItems(project).find((i) => i.tit === title);
                item.entryId = 'auto-' + title;
                item.desc = '- [ ] ' + title + '\n  - Type: bug\n  - Unattended: yes';
                listLogic.setProjectTargetId(project, 't8');
            });
            setWorker('https://worker.example.com', 'secret');
            await inject.refreshShippedMarkers(inject.findTargetById('t8'), true);
            await settle();
            expect(autoRows().sort()).toEqual(['a1', 'a2']);
            // Beta's entry comes first in the file, so none of Alpha's is next.
            expect(lineRow()).toBeNull();
            expect(asked).toEqual([['me/auto', 'TODO.md']]);

            // A run recorded for it, so the timer passes over it.
            push([{ id: 'q-b1', todo_id: 'other-device', entry_id: 'auto-b1', state: 'failed', created_at: '2026-12-24T12:00:00Z' }]);
            expect(lineRow()).toBe('a2');
            expect($('pipelineAutoLine').textContent).toBe('Auto runs are off for this repo.');
            expect(asked).toHaveLength(1);
        } finally {
            push([]);
            vi.unstubAllGlobals();
            from.mockRestore();
            setWorker('', '');
        }
    });

    it('a repo chip selects its project, in sidebar order, and stays on Pipeline', async () => {
        const { supabase } = await import('../src/supabaseClient.js');
        const data = [{ id: 't1', repo: 'me/one' }, { id: 't2', repo: 'me/two' }];
        const from = vi.spyOn(supabase, 'from').mockReturnValue({
            select: () => ({ order: async () => ({ data, error: null }) }),
        });
        listLogic.setProjectTargetId('Alpha', 't1');
        listLogic.setProjectTargetId('Beta', 't2');
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        await settle();
        from.mockRestore();

        const chips = () => Array.from(document.querySelectorAll('.pipelineRepoChip'));
        const current = () => chips().map((c) => c.getAttribute('aria-current'));
        expect($('pipelineReposTitle').textContent).toBe('Repos 2');
        expect(current()).toEqual(['true', null]);
        chips()[1].click();
        await settle();
        expect(view()).toBe('pipeline');
        expect(titles()).toEqual(['b1']);
        expect(current()).toEqual([null, 'true']);

        // Both projects on one repo: the one higher in the sidebar is picked.
        listLogic.setProjectTargetId('Beta', 't1');
        listLogic.addProject('Gamma');
        listLogic.setProjectTargetId('Gamma', 't2');
        listLogic.reorderProject(listLogic.listProjectsArray().indexOf('Beta'), 0);
        $('sideMa').replaceChildren();
        $('mainList').replaceChildren();
        main.restoreFromStorage({ selectProject: 'Gamma' });
        await settle();
        chips()[0].click();
        await settle();
        expect(titles()).toEqual(['b1']);
    });

    it('keeps the repo chips when a read of them fails, says so, and forgets it on the next good one', async () => {
        const { supabase } = await import('../src/supabaseClient.js');
        let answer = { data: [{ id: 't1', repo: 'me/one' }, { id: 't2', repo: 'me/two' }], error: null };
        const from = vi.spyOn(supabase, 'from').mockReturnValue({
            select: () => ({ order: async () => answer }),
        });
        const good = answer;
        const line = () => document.querySelector('.pipelineRepos .targetsReadLine').textContent;
        const chips = () => document.querySelectorAll('.pipelineRepoChip');
        await inject.loadInjectTargets();
        await settle();
        expect(chips()).toHaveLength(2);
        expect(line()).toBe('');

        answer = { data: null, error: { code: 'PGRST003' } };
        await inject.loadInjectTargets();
        expect(chips()).toHaveLength(2);
        expect(line()).toContain('These are the last repos saved on this device.');

        answer = good;
        document.querySelector('.pipelineRepos .targetsReadNote button').click();
        await settle();
        from.mockRestore();
        expect(line()).toBe('');
        expect(document.querySelector('.pipelineRepos .targetsReadNote button')).toBeNull();
        expect($('pipelineReposTitle').textContent).toBe('Repos 2');
    });

    describe('where the picked repo stands', () => {
        let store;
        let from;
        let checks;
        const facts = () => Array.from(document.querySelectorAll('.pipelineFactMain'), (n) => n.textContent);
        const itemOf = (project, title) => listLogic.listItems(project).find((i) => i.tit === title);
        const ago = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

        beforeEach(async () => {
            store = await import('../src/agentQueueStore.js');
            checks = await import('../src/testChecks.js');
            const { supabase } = await import('../src/supabaseClient.js');
            const targets = [{ id: 't1', repo: 'me/Alpha' }, { id: 't2', repo: 'me/Beta', shape: 'served-from-source' }];
            from = vi.spyOn(supabase, 'from').mockReturnValue({ select: () => ({ order: async () => ({ data: targets, error: null }) }) });
            await inject.loadInjectTargets();
            listLogic.setProjectTargetId('Alpha', 't1');
            listLogic.setProjectTargetId('Beta', 't2');
            listLogic.addToDo('Alpha', 'a3');
            injectEntry('Alpha', 'a3');
            Object.assign(itemOf('Alpha', 'a1'), { shippedAt: ago(3), desc: '- [x] a1\n  - Try by hand:\n    - Tap it\n    - Turn it' });
            const row = (title, over) => Object.assign({
                id: 'q-' + title, todo_id: itemOf('Alpha', title).id, entry_id: 'e-' + title, state: 'no_change', created_at: ago(300), updated_at: ago(190),
            }, over);
            const rows = [row('a2', { pr_url: 'https://github.com/me/Alpha/pull/4', pr_number: 4 }), row('a3', { state: 'failed' })];
            from.mockReturnValue({ select: () => answerInParts(Promise.resolve({ data: rows, error: null })) });
            await store.loadAllQueueRows();
            store.setQueueRows(rows, 'Alpha');
            store.notifyQueueChange();
        });

        afterEach(async () => {
            localStorage.removeItem('todoapp_testChecks');
            store.setQueueRows([], 'Alpha');
            from.mockReturnValue({ select: () => answerInParts(Promise.resolve({ data: [], error: null })) });
            await store.loadAllQueueRows();
            from.mockRestore();
        });

        it('reads the repo\'s own entries, merges and checks, and another repo\'s once that is picked', async () => {
            expect($('pipelineStandingTitle').textContent).toBe('Alpha where it stands');
            expect(facts()[1]).toBe('Held 1 held · oldest 3 h · 1 stuck');
            expect(facts()[2]).toMatch(/^Merged 1 in 24 h · last /);
            expect(facts().slice(3)).toEqual(['Build No build recorded', 'Tested 0 phone · 0 simulator · 2 not tried']);
            document.querySelectorAll('.pipelineRepoChip')[1].click();
            await settle();
            expect($('pipelineStandingTitle').textContent).toBe('Beta where it stands');
            expect(facts().slice(1)).toEqual(['Held 0 held', 'Merged None yet', 'Live Live after each merge', 'Tested Nothing to test']);
        });

        it('counts a check marked Works under the phone at once, and opens Testing', () => {
            const change = checks.listChanges([{ item: itemOf('Alpha', 'a1'), project: 'Alpha', repo: 'me/Alpha' }])[0];
            checks.saveMark(change, change.checks[0], { result: 'works' });
            expect(facts()[4]).toBe('Tested 1 phone · 0 simulator · 1 not tried');
            document.querySelectorAll('.pipelineStanding button')[1].click();
            expect(view()).toBe('testing');
        });

        it.each(['viewPillPipeline', 'mobileTabPipeline'])('opens Results from the Held fact, and Results goes back (%s)', (id) => {
            document.querySelector('.pipelineStanding button').click();
            expect(view()).toBe('results');
            expect($(id).classList.contains('active')).toBe(false);
            document.querySelector('.resultsHead button').click();
            expect(view()).toBe('pipeline');
            expect($(id).classList.contains('active')).toBe(true);
        });
    });

    it('ArrowUp on the pill lands on the first button of the view', () => {
        $('viewPillPipeline').focus();
        press('ArrowUp');
        expect(document.activeElement).toBe(document.querySelector('.pipelineRunDeckBtn'));
    });

    it('ArrowUp never aims at the Assistant button, which desktop hides', () => {
        document.querySelectorAll('#pipelineView button').forEach((b) => {
            b.disabled = b.id !== 'pipelineAssistantBtn';
        });
        expect(main.firstFocusableInActiveMainView()).toBeNull();
    });
});

describe('phone rules', () => {
    const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');

    it('keeps the project header showing and clears the tab bar and running banner', () => {
        expect(css).not.toMatch(/\[data-view="pipeline"\][^{,]*#mobileProjHeader/);
        expect(css).toMatch(/#pipelineView\s*\{\s*grid-row: 2 \/ -1;\s*padding: 16px 16px calc\(96px \+ var\(--run-banner-h, 0px\)\);/);
        expect(css).toMatch(/\.pipelineBtn\s*\{\s*min-height: 44px;/);
    });

    it('stacks Ready and Finished, and sets them side by side from 1024px', () => {
        expect(css).toMatch(/\n\.pipelineColumns\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
        const from = css.slice(css.lastIndexOf('@media', css.indexOf('  .pipelineColumns {')));
        const wide = from.slice(0, from.indexOf('\n}'));
        expect(wide).toMatch(/^@media \(min-width: 1024px\) \{/);
        expect(wide).toMatch(/\.pipelineColumns \{[^}]*grid-template-columns: minmax\(0, 3fr\) minmax\(0, 2fr\);/);

        // Both fill the window, and each scrolls inside.
        expect(wide).toMatch(/#pipelineView \{ padding: 24px; \}/);
        expect(wide).toMatch(/#mainBar\[data-view="pipeline"\]\S* #pipelineView \{\s*display: flex;\s*flex-direction: column;/);
        expect(wide).toMatch(/\.pipelineViewColumn \{[^}]*flex: 1 0 auto;[^}]*max-width: 1440px;/);
        expect(wide).toMatch(/\.pipelineColumns \{\s*flex: 1 0 auto;[^}]*grid-template-rows: minmax\(0, 1fr\);\s*align-items: stretch;/);
        expect(wide).toMatch(/\.pipelineSection \{[^}]*contain: size;\s*min-height: 320px;[^}]*border: 1px solid var\(--border-mid\);/);
        expect(wide).toMatch(/\.pipelineSectionBody,\s*\.pipelineFinishedList \{\s*flex: 1 1 auto;\s*min-height: 0;\s*overflow-y: auto;/);
        expect(wide).toMatch(/\.pipelineSectionBody:has\(> \.pipelineEmpty\) \{[^}]*align-items: center;\s*justify-content: center;/);
    });

    it('makes Repos a third panel of rows from 1280px', () => {
        const third = css.indexOf('grid-template-columns: minmax(0, 5fr) minmax(0, 4fr) minmax(0, 3fr);');
        const from = css.slice(css.lastIndexOf('@media', third));
        const wide = from.slice(0, from.indexOf('\n}'));
        expect(wide).toMatch(/^@media \(min-width: 1280px\) \{/);
        // It has to come after the 1024px rules it overrides.
        expect(third).toBeGreaterThan(css.indexOf('grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);'));
        expect(wide).toMatch(/\.pipelineRepos \{\s*contain: size;[^}]*margin-bottom: 0;\s*padding: 16px;[^}]*border: 1px solid var\(--border-mid\);/);
        expect(wide).toMatch(/\.pipelineRepoRow \{[^}]*min-height: 0;\s*flex-direction: column;\s*flex-wrap: nowrap;[^}]*padding-bottom: 64px;\s*overflow-y: auto;/);
        expect(wide).toMatch(/\.pipelineRepoChip \{ flex: 0 0 auto; \}/);
        // The dot goes back behind the name there, and only shows while something runs.
        expect(wide).toMatch(/\.pipelineRepoChip \.agentWorkingMarker \{\s*order: 0;/);
        expect(wide).toMatch(/\.pipelineRepoChip:not\(\.pipelineRepoChip--running\) \.agentWorkingMarker \{ display: none; \}/);
    });

    it('shows a repo\'s ready count at every width, as a solid amber badge above zero', () => {
        expect(css).toMatch(/\n\.pipelineRepoCount \{ display: none; \}/);
        const badge = rule('.pipelineRepoCount--ready:not([hidden])');
        expect(badge).toMatch(/display: block;\s*flex: 0 0 auto;[^}]*margin-left: auto;[^}]*font-weight: 700;/);
        expect(badge).toMatch(/color: var\(--run-amber-ink\);\s*background: var\(--run-amber\);\s*border: 0\.5px solid var\(--run-amber\);\s*border-radius: 4px;/);
        // A zero has no rule of its own, so it stays hidden.
        expect(css.match(/\.pipelineRepoCount(?!--ready)[^{]*\{/g)).toHaveLength(1);
    });

    it('gives each repo a full-width row with a dot ahead of its name, and never scrolls them sideways', () => {
        expect(rule('.pipelineRepoRow')).toMatch(/display: flex;\s*flex-wrap: wrap;/);
        expect(rule('.pipelineRepoChip')).toMatch(/flex: 1 0 100%;\s*max-width: 100%;\s*min-height: 44px;\s*padding: 0 12px;/);
        expect(rule('.pipelineRepoChip .agentWorkingMarker')).toMatch(/order: -1;/);
        expect(rule('.pipelineRepoChip:not(.pipelineRepoChip--running) .agentWorkingMarker')).toMatch(/background: var\(--text-muted\);/);
        expect(css).not.toMatch(/\.pipelineRepoRow[^{]*\{[^}]*overflow-x/);
        // On the phone the heading is for screen readers, and the line beside it is seen.
        expect(rule('  .pipelineRepos .pipelineSectionTitle')).toMatch(/position: absolute;[^}]*clip-path: inset\(50%\);/);
    });

    it('sets the standing as one-line rows, and as five tiles from 1024px', () => {
        const words = rule('.pipelineFactWords');
        expect(words).toMatch(/display: flex;[^}]*min-width: 0;\s*white-space: nowrap;/);
        // The detail is cut, and never the count of what is wrong after it.
        expect(css).toMatch(/\n\.pipelineFactDetail,\n\.pipelineFactTail \{[^}]*text-overflow: ellipsis;/);
        expect(rule('.pipelineFactDetail')).toMatch(/flex: 0 1 auto;/);
        expect(css).toMatch(/\n\.pipelineFactDot,\n\.pipelineFactTail \{ flex: 0 0 auto; \}/);

        const at = css.indexOf('grid-template-columns: repeat(5, minmax(0, 1fr));');
        expect(css.slice(css.lastIndexOf('\n@media', at))).toMatch(/^\n@media \(min-width: 1024px\) \{/);
        expect(css).toMatch(/\n {2}\.pipelineFactMain,\n {2}button\.pipelineFactMain \{[^}]*background: var\(--bg-row\);/);
        expect(rule('  .pipelineFactFigure--number')).toMatch(/font-family: 'SpaceMono',[^}]*font-size: 26px;/);
    });

    it('colours the standing through the themes\' own variables, with darker amber words in Light', () => {
        expect(rule('.pipelineStanding [data-tone="amber"]')).toMatch(/--fact-tone: var\(--run-amber\);/);
        expect(rule(':root[data-theme="light"] .pipelineStanding [data-tone="amber"]')).toMatch(/color-mix\(in srgb, var\(--run-amber\) 45%, var\(--text-primary\)\);/);
        expect(rule('.pipelineFactMeter--phone')).toMatch(/background: var\(--type-feature\);/);
        expect(rule('.pipelineFactMeter--simulator')).toMatch(/background: var\(--accent\);/);
        expect(rule('.pipelineFactMeter--untried')).toMatch(/background: var\(--text-muted\);/);
        expect(rule('.pipelineFactMeter--fails')).toMatch(/background: var\(--text-danger\);/);
    });

    it('draws the week in green under amber, and cuts it on a line to the share and the days', () => {
        expect(rule('.pipelineWeek--merged')).toMatch(/background: var\(--type-feature\);/);
        expect(rule('.pipelineWeek--held')).toMatch(/background: var\(--run-amber\);/);
        expect(rule('.pipelineWeekDay:empty')).toMatch(/border-bottom: 1px solid/);
        expect(css).toMatch(/\n\.pipelineWeekRuns,\n\.pipelineWeekWaits \{ display: none; \}/);
        expect(css).toMatch(/\n {2}\.pipelineWeekRuns,\n {2}\.pipelineWeekWaits \{ display: block; \}/);
        expect(rule('.pipelineRepoWeekBar')).toMatch(/width: 64px;/);
    });

    it('puts the line about the repos in the dashed box, right under the last chip, and gives it no room while empty', () => {
        expect(rule('.targetsReadLine')).toMatch(/^\s*margin: 0;\s*$/);
        expect(css).toMatch(/\n\.targetsReadLine:not\(:empty\),\n\.pipelineEmpty \{/);
        // The list of repos fills the third panel only while there is no line.
        expect(rule('  .pipelineRepoRow:has(+ .targetsReadNote > .targetsReadLine:not(:empty))')).toMatch(/flex: 0 1 auto;/);
        expect(css).not.toMatch(/\.targetsReadNote \{/);
    });

    it('marks the selected repo with an accent stripe and tint', () => {
        const selected = rule('.pipelineRepoChip[aria-current="true"]');
        expect(selected).toMatch(/color: var\(--text-primary\);\s*background: color-mix\(in srgb, var\(--accent\) 14%, transparent\);/);
        expect(selected).toMatch(/border-color: transparent;\s*box-shadow: inset 3px 0 0 var\(--accent\);/);
    });

    it('gives the other repos a plain row', () => {
        expect(rule('.pipelineRepoChip')).toMatch(/background: var\(--bg-row\);\s*border-color: transparent;/);
    });

    // Body of the first rule with exactly this selector.
    function rule(selector) {
        const at = css.indexOf('\n' + selector + ' {');
        expect(at, selector).toBeGreaterThan(-1);
        return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
    }

    it('names the run amber once, for every theme', () => {
        expect(css.match(/--run-amber:\s*#ffbd5e;/g)).toHaveLength(1);
        expect(css.match(/--run-amber-ink:\s*#1d1408;/g)).toHaveLength(1);
        expect(rule(':root')).toMatch(/--run-amber:[^;]*;\s*--run-amber-ink:/);
    });

    it('names the run green once, for every theme', () => {
        expect(css.match(/--run-green:\s*#2ea043;/g)).toHaveLength(1);
        expect(css.match(/--run-green-ink:\s*#04140a;/g)).toHaveLength(1);
        expect(rule(':root')).toMatch(/--run-green:[^;]*;\s*--run-green-ink:/);
    });

    it('puts a large count first in each heading, and wraps what does not fit', () => {
        expect(rule('.pipelineSectionTitle')).toMatch(/display: flex;\s*flex-wrap: wrap;\s*align-items: baseline;/);
        const count = rule('.pipelineTitleCount');
        expect(count).toMatch(/order: -1;\s*font-family: 'SpaceMono',/);
        expect(count).toMatch(/font-size: 26px;\s*font-weight: 700;\s*line-height: 1;\s*color: var\(--text-primary\);/);
    });

    it('draws the bar under Ready in the colours of the three states', () => {
        // The heading's second row, across its title and button.
        expect(rule('.pipelineSectionHead')).toMatch(/display: grid;\s*grid-template-columns: minmax\(0, 1fr\) auto;/);
        expect(rule('.pipelineReadyMeter')).toMatch(/grid-column: 1 \/ -1;\s*display: flex;\s*gap: 3px;\s*height: 4px;/);
        expect(rule('.pipelineReadyMeter[hidden]')).toMatch(/display: none;/);
        expect(rule('.pipelineReadyMeter > span')).toMatch(/flex-basis: 0;[^}]*border-radius: 2px;/);
        expect(rule('.pipelineMeter--stuck')).toMatch(/background: var\(--text-danger\);/);
        expect(rule('.pipelineMeter--held')).toMatch(/background: var\(--text-warning\);/);
        expect(rule('.pipelineMeter--ready')).toMatch(/background: var\(--run-amber\);/);
    });

    it('makes a running row green with a solid label, and a queued label amber', () => {
        const row = rule('.pipelineRun--running');
        expect(row).toMatch(/background: color-mix\(in srgb, var\(--run-green\) 12%, var\(--bg-base\)\);/);
        expect(row).toMatch(/border-color: color-mix\(in srgb, var\(--run-green\) 55%, transparent\);/);
        expect(rule('.pipelineRun--running .pipelineRunState')).toMatch(/color: var\(--run-green-ink\);\s*background: var\(--run-green\);/);
        expect(rule('.pipelineRunState')).toMatch(/color: var\(--text-primary\);\s*background: color-mix\(in srgb, var\(--run-amber\) 16%, transparent\);/);
        expect(rule('.pipelineRun .runBannerDot')).toMatch(/display: none;/);
        expect(rule('.pipelineRun .runBannerTime')).toMatch(/color: var\(--text-primary\);/);
        // The phone's banner keeps its dot and its grey time.
        expect(rule('.runBannerTime')).toMatch(/color: var\(--text-secondary\);/);
    });

    it('sets each empty line in a dashed box', () => {
        const box = rule('.pipelineEmpty');
        expect(box).toMatch(/padding: 14px;/);
        expect(box).toMatch(/border: 1px dashed var\(--border-bright\);\s*border-radius: var\(--radius-md\);/);
    });

    it('marks a Ready row with a stripe and tint in the colour of its state', () => {
        const row = rule('.pipelineRow');
        expect(row).toMatch(/--row-signal: var\(--run-amber\);/);
        expect(row).toMatch(/background: color-mix\(in srgb, var\(--row-signal\) 8%, var\(--bg-row\)\);/);
        expect(row).toMatch(/border: 1px solid transparent;/);
        expect(row).toMatch(/box-shadow: inset 3px 0 0 var\(--row-signal\);/);
        expect(rule('.pipelineRow--stuck')).toMatch(/--row-signal: var\(--text-danger\);/);
        expect(rule('.pipelineRow--held')).toMatch(/--row-signal: var\(--text-warning\);/);
    });

    it('gives the Auto chip the accent, and lets the line under a title wrap', () => {
        expect(rule('.pipelineRow .pipelineAutoChip')).toMatch(/color: color-mix\(in srgb, var\(--accent-text\) 60%, var\(--text-primary\)\);/);
        expect(rule('.pipelineRowReason')).toMatch(/overflow-wrap: anywhere;/);
        expect(rule('.pipelineRowReason')).not.toMatch(/white-space|line-clamp/);
    });

    it('keeps Needs you above the panels, with its reasons and project names cut short', () => {
        expect(rule('.pipelineWaiting')).toMatch(/margin-bottom: 24px;/);
        expect(css).toMatch(/\n  \.pipelineRunning,\n  \.pipelineWaiting \{ flex: 0 0 auto; \}/);
        expect(css).toMatch(/\n\.pipelineWaiting \.pipelineRowReason,\n[^{]*\{[^}]*-webkit-line-clamp: 2;\s*overflow: hidden;/);
        expect(rule('.pipelineWaiting .runDeckChips')).toMatch(/max-width: 100%;/);
        expect(rule('.pipelineProjectChip')).toMatch(/max-width: 100%;[^}]*text-overflow: ellipsis;\s*white-space: nowrap;/);
        // No display of its own, which would beat the hidden attribute.
        expect(rule('.pipelineWaiting')).not.toMatch(/display/);
    });

    it('keeps the merged line above the panels, full width, tall enough to tap and with an arrow', () => {
        // No display of its own, which would beat the hidden attribute.
        expect(rule('.pipelineReview')).toMatch(/^\s*margin-bottom: 24px;\s*$/);
        expect(css).toMatch(/\n  \.pipelineReview,\n  \.pipelineRunning,\n/);
        expect(rule('.pipelineReviewLine')).toMatch(/width: 100%;\s*min-height: 46px;/);
        expect(rule('.pipelineReviewLine::after')).toMatch(/transform: rotate\(-45deg\);/);
        expect(rule('.pipelineReviewLine[aria-expanded="true"]::after')).toMatch(/transform: rotate\(45deg\);/);
        expect(rule('#pipelineReviewBody')).not.toMatch(/display/);
        expect(rule('.pipelineRow--merged')).toMatch(/--row-signal: var\(--type-feature\);/);
        expect(rule('.pipelineRunLink')).toMatch(/min-height: 44px;/);
    });

    it('marks a finished row the same way, in the Pipeline view only', () => {
        // :where() adds no weight, so the row's own hover and focus border still wins.
        const row = rule(':where(#pipelineView) .claudeRunRow');
        expect(row).toMatch(/--row-signal: var\(--text-muted\);/);
        expect(row).toMatch(/border-color: transparent;/);
        expect(row).toMatch(/box-shadow: inset 3px 0 0 var\(--row-signal\);/);
        const signal = (match) => rule('#pipelineView .claudeRunRow' + match);
        expect(signal('[data-status="shipped"]')).toMatch(/--row-signal: var\(--type-feature\);/);
        expect(signal('[data-status="awaiting"]')).toMatch(/--row-signal: var\(--accent\);/);
        expect(signal('[data-status="failed"]')).toMatch(/--row-signal: var\(--text-danger\);/);
        expect(signal(':is([data-status="held"], [data-status="unconfirmed"])')).toMatch(/--row-signal: var\(--text-warning\);/);
        expect(signal(':is([data-status="failed"], [data-status="held"], [data-status="unconfirmed"])'))
            .toMatch(/background-color: color-mix\(in srgb, var\(--row-signal\) 8%, var\(--bg-row\)\);/);
        expect(css).not.toMatch(/\n\.claudeRunRow\[data-status/);
    });

    it('fills the chips and badges there, and leaves the run deck and the Runs tab outlined', () => {
        const chip = rule('#pipelineView .runDeckChip');
        expect(chip).toMatch(/background: color-mix\(in srgb, currentColor 16%, transparent\);/);
        expect(chip).toMatch(/border-color: transparent;\s*border-radius: 4px;/);
        const badge = rule('#pipelineView .claudeRunBadge');
        expect(badge).toMatch(/color: var\(--c\);\s*background: color-mix\(in srgb, var\(--c\) 20%, transparent\);\s*border-radius: 4px;/);
        expect(rule('#pipelineView .claudeRunBadge:not(.claudeRunBadge--unconfirmed)')).toMatch(/border-color: transparent;/);
        expect(rule('.runDeckChip')).toMatch(/border: 0\.5px solid currentColor;/);
        expect(rule('.claudeRunBadge')).toMatch(/border-radius: 999px;[^}]*border: 0\.5px solid/);
    });

    it('makes Run and Retry solid', () => {
        expect(rule('.pipelineBtn--run')).toMatch(/color: var\(--run-amber-ink\);\s*background: var\(--run-amber\);\s*border-color: var\(--run-amber\);/);
        expect(rule('.pipelineBtn--retry')).toMatch(/color: var\(--bg-base\);\s*background: var\(--text-danger\);\s*border-color: var\(--text-danger\);/);
        expect(rule('.pipelineBtn:disabled')).toMatch(/opacity: 0\.45;/);
    });

    it('cuts a tab label that does not fit instead of wrapping it', () => {
        expect(css).toMatch(/\.mobileTabLabel\s*\{\s*max-width: 100%;\s*overflow: hidden;\s*text-overflow: ellipsis;\s*white-space: nowrap;/);
    });
});
