import { vi } from 'vitest';
import { buildRunRow, getDisplayRunRecords, mountClaudeSheet, onRunsChange } from '../src/claudeSheet.js';
import { notifyQueueChange, setQueueRows } from '../src/agentQueueStore.js';
import { TODO_RUN_STATUS_EVENT } from '../src/inject.js';
import { createPipelineView } from '../src/pipelineView.js';
import { listLogic } from '../src/listLogic.js';

// claudeSheet → inject → supabaseClient, and agentQueueStore → supabaseClient.
// Stub the shared client so importing these modules never reaches the network;
// this mirrors the minimal surface the other claudeSheet tests rely on.
vi.mock('../src/supabaseClient.js', () => {
    function makeQuery() {
        const q = {
            select: function() { return q; },
            order: function() { return Promise.resolve({ data: [], error: null }); },
            insert: function() { return Promise.resolve({ data: null, error: null }); },
            update: function() { return q; },
            delete: function() { return q; },
            eq: function() { return Promise.resolve({ data: null, error: null }); },
        };
        return q;
    }
    return {
        supabase: {
            auth: {
                getSession: function() { return Promise.resolve({ data: { session: null }, error: null }); },
                onAuthStateChange: function() { return { data: { subscription: { unsubscribe: function() {} } } }; },
                signInWithOtp: function() { return Promise.resolve({ data: null, error: { message: 'x' } }); },
                signOut: function() { return Promise.resolve({ error: null }); },
            },
            from: function() { return makeQuery(); },
            channel: function() { return { on: function() { return this; }, subscribe: function() { return this; }, unsubscribe: function() { return this; } }; },
            removeChannel: function() {},
        },
    };
});

function draftFor(title) {
    return '- [ ] **[MEDIUM]** ' + title + '\n  - Type: feature\n  <!-- id: x -->';
}

function titles() {
    return Array.from(document.querySelectorAll('.claudeRunTitle')).map(function(el) { return el.textContent; });
}

function seedLocalRecords(records) {
    localStorage.setItem('todoapp_claudeRuns', JSON.stringify(records));
}

function at(iso) {
    return Date.parse(iso);
}

// The Runs tab used to pick between two orderings depending on which sources
// were loaded: a list with queue or shipped-spine records was sorted by dispatch
// time, but a LOCAL-ONLY list took an early return and rendered in whatever order
// `runRecords` happened to hold. Since those records are per-device localStorage,
// the split fell along dispatch origin — the device a run was started from could
// order its list differently from every other device viewing the same project.
// One sorted path now covers every combination.
describe('Runs tab — one ordering (newest-first) for every combination of sources', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        localStorage.clear();
        setQueueRows([], null);
    });

    afterEach(() => {
        localStorage.clear();
        setQueueRows([], null);
        mountClaudeSheet(document.createElement('div'));
    });

    it('orders a local-only list newest-first by dispatch time', () => {
        // Stored oldest-first: whatever order the records happen to sit in, the
        // rendered list is ordered by dispatchedAt descending.
        seedLocalRecords([
            { entryId: 'e-old', correlationId: 'c-old', title: 'Oldest run', status: 'SHIPPED', dispatchedAt: at('2026-08-01T09:00:00Z') },
            { entryId: 'e-mid', correlationId: 'c-mid', title: 'Middle run', status: 'FAILED', dispatchedAt: at('2026-08-01T10:00:00Z') },
            { entryId: 'e-new', correlationId: 'c-new', title: 'Newest run', status: 'SHIPPED', dispatchedAt: at('2026-08-01T11:00:00Z') },
        ]);
        mountClaudeSheet(document.body);

        expect(titles()).toEqual(['Newest run', 'Middle run', 'Oldest run']);
    });

    it('sorts a local-only list the same way it sorts a mixed list', () => {
        // Same three local records, now alongside a queue row — the ordering of
        // the local ones relative to each other must not change with the source mix.
        seedLocalRecords([
            { entryId: 'e-old', correlationId: 'c-old', title: 'Oldest run', status: 'SHIPPED', dispatchedAt: at('2026-08-01T09:00:00Z') },
            { entryId: 'e-mid', correlationId: 'c-mid', title: 'Middle run', status: 'FAILED', dispatchedAt: at('2026-08-01T10:00:00Z') },
            { entryId: 'e-new', correlationId: 'c-new', title: 'Newest run', status: 'SHIPPED', dispatchedAt: at('2026-08-01T11:00:00Z') },
        ]);
        setQueueRows([
            { id: 'r1', project_id: 1, state: 'shipped', entry_id: 'e-queue', correlation_id: 'c-q', draft: draftFor('Queue run'), created_at: '2026-08-01T10:30:00Z' },
        ], 'ProjA');
        mountClaudeSheet(document.body);

        expect(titles()).toEqual(['Newest run', 'Queue run', 'Middle run', 'Oldest run']);
    });

    it('keeps a record with no dispatchedAt at the end rather than throwing', () => {
        // Shipped-spine records are built from a different source and a todo with
        // no shipped_at yields no timestamp; a missing key must sort predictably.
        seedLocalRecords([
            { entryId: 'e-none', correlationId: 'c-none', title: 'Undated run', status: 'SHIPPED' },
            { entryId: 'e-new', correlationId: 'c-new', title: 'Newest run', status: 'SHIPPED', dispatchedAt: at('2026-08-01T11:00:00Z') },
        ]);
        mountClaudeSheet(document.body);

        expect(titles()).toEqual(['Newest run', 'Undated run']);
    });

    it('keeps the Clear-completed affordance beneath the last run row', () => {
        seedLocalRecords([
            { entryId: 'e-old', correlationId: 'c-old', title: 'Oldest run', status: 'SHIPPED', dispatchedAt: at('2026-08-01T09:00:00Z') },
            { entryId: 'e-new', correlationId: 'c-new', title: 'Newest run', status: 'SHIPPED', dispatchedAt: at('2026-08-01T11:00:00Z') },
        ]);
        mountClaudeSheet(document.body);

        const list = document.getElementById('claudeRunsList');
        const last = list.lastElementChild;
        expect(last.classList.contains('claudeRunsClearWrap')).toBe(true);
        expect(titles()).toEqual(['Newest run', 'Oldest run']);
    });
});

// A retry patches the task's old queue row, which keeps its created_at, so the row
// alone would file a change that shipped today under the day it was first started.
describe('where a shipped queue run sits in the list', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        localStorage.clear();
        listLogic._reset();
        listLogic.addProject('ProjA');
    });

    afterEach(() => {
        localStorage.clear();
        listLogic._reset();
        setQueueRows([], null);
        mountClaudeSheet(document.createElement('div'));
    });

    // One task and its queue row. `shippedAt` is the task's, null when it has none.
    function row(title, state, createdAt, shippedAt, over) {
        listLogic.addToDo('ProjA', title);
        const item = listLogic.listItems('ProjA').find((it) => it.tit === title);
        item.entryId = 'e-' + title;
        if (shippedAt) item.shippedAt = shippedAt;
        return Object.assign({
            id: 'r-' + title, project_id: 1, todo_id: item.id, state: state, entry_id: item.entryId,
            correlation_id: 'c-' + title, draft: draftFor(title), created_at: createdAt,
        }, over);
    }

    function listed(rows) {
        setQueueRows(rows, 'ProjA');
        mountClaudeSheet(document.body);
        expect(titles()).toEqual(getDisplayRunRecords().map((rec) => rec.title));
        return titles();
    }

    it('puts a row made days ago first when its task shipped today', () => {
        const rows = [1, 2, 3, 4, 5].map((hour) => row(
            'Newer ' + hour, 'shipped', '2026-08-04T0' + hour + ':00:00Z', '2026-08-04T0' + hour + ':20:00Z'
        ));
        rows.push(row('Retried', 'shipped', '2026-08-01T09:00:00Z', '2026-08-04T12:00:00Z'));

        expect(listed(rows)).toEqual(['Retried', 'Newer 5', 'Newer 4', 'Newer 3', 'Newer 2', 'Newer 1']);
        // The time on the record is the one it was placed by.
        expect(getDisplayRunRecords()[0].dispatchedAt).toBe(at('2026-08-04T12:00:00Z'));
    });

    it('places a shipped run by its row when that is the later of the two', () => {
        expect(listed([
            row('Middle', 'shipped', '2026-08-02T09:00:00Z', null),
            row('Row is later', 'shipped', '2026-08-03T09:00:00Z', '2026-08-01T09:00:00Z'),
        ])).toEqual(['Row is later', 'Middle']);
    });

    it('keeps the place of a shipped run whose task has no ship time, or is gone', () => {
        expect(listed([
            row('Oldest', 'shipped', '2026-08-01T09:00:00Z', null),
            row('Newest', 'shipped', '2026-08-04T09:00:00Z', null),
            row('Task gone', 'shipped', '2026-08-03T09:00:00Z', null, { todo_id: 'deleted' }),
            row('No task', 'shipped', '2026-08-02T09:00:00Z', null, { todo_id: null }),
        ])).toEqual(['Newest', 'Task gone', 'No task', 'Oldest']);
    });

    it.each([
        ['dispatched', {}],
        ['running', {}],
        ['failed', {}],
        ['no_change', {}],
        ['no_change', { pr_url: 'https://github.com/o/r/pull/1' }],
    ])('leaves a %s run with %j where its row puts it, though its task shipped before', (state, over) => {
        expect(listed([
            row('Not shipped', state, '2026-08-01T09:00:00Z', '2026-08-04T12:00:00Z', over),
            row('Shipped', 'shipped', '2026-08-02T09:00:00Z', '2026-08-02T09:20:00Z'),
        ])).toEqual(['Shipped', 'Not shipped']);
    });
});

// The Pipeline view's Finished section draws the same records with the same
// builder, on the same signal, so the two lists can't drift.
describe('the runs listed outside the sheet', () => {
    const ROWS = [
        { id: 'r1', project_id: 1, state: 'shipped', entry_id: 'e1', correlation_id: 'c1', draft: draftFor('Shipped run'), created_at: '2026-08-01T12:00:00Z', verify: { ok: true, shots: [{ url: 'https://x.test/a.png' }] } },
        { id: 'r2', project_id: 1, state: 'running', entry_id: 'e2', correlation_id: 'c2', draft: draftFor('Running run'), created_at: '2026-08-01T11:00:00Z' },
        { id: 'r3', project_id: 1, state: 'no_change', entry_id: 'e3', correlation_id: 'c3', draft: draftFor('No change run'), created_at: '2026-08-01T10:00:00Z', failure_reason: 'Nothing to do.' },
        { id: 'r4', project_id: 1, state: 'failed', entry_id: 'e4', correlation_id: 'c4', draft: draftFor('Failed run'), created_at: '2026-08-01T09:00:00Z' },
    ];
    const listed = () => Array.from(document.querySelectorAll('#claudeRunsList .claudeRunRow'), (r) => r.outerHTML);
    const finishedView = () => createPipelineView({
        getReadyItems: () => [], getStuckItems: () => [], getHeldItems: () => [], onReadyCount() {}, openRunDeck() {}, isRunLocked: () => false, isRunGoing: () => false, hasLinkedRepo: () => true,
        openInjectSettings() {}, getInFlightRuns: () => [], onQueueChange() {}, resolveRunTitle: () => '',
        readActiveRun: () => null, getSelectedProjectName: () => 'ProjA', switchProject() {}, isActive: () => true, onRunningChange() {},
        getRunRecords: getDisplayRunRecords, buildFinishedRow: buildRunRow, onRunsChange, refreshShippedMarkers() {},
        getTargets: () => [],
    }).el;

    beforeEach(() => {
        document.body.innerHTML = '';
        localStorage.clear();
        setQueueRows(ROWS, 'ProjA');
        mountClaudeSheet(document.body);
    });

    afterEach(() => {
        localStorage.clear();
        document.body.className = '';
        setQueueRows([], null);
        mountClaudeSheet(document.createElement('div'));
    });

    it('come from the builder that draws the Runs tab', () => {
        expect(listed()).toHaveLength(4);
        expect(getDisplayRunRecords().map((rec) => buildRunRow(rec).outerHTML)).toEqual(listed());
    });

    it('are told of every repaint, even with the Runs tab hidden', () => {
        const heard = vi.fn();
        onRunsChange(heard);
        notifyQueueChange();
        expect(heard).toHaveBeenCalledTimes(1);
        document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));
        expect(heard).toHaveBeenCalledTimes(2);
        document.getElementById('claudeTabChat').click();
        notifyQueueChange();
        expect(heard).toHaveBeenCalledTimes(3);
    });

    it('match the tab minus the runs in flight, and keep an open panel through a repaint', () => {
        const el = finishedView();
        const rows = () => Array.from(el.querySelectorAll('.claudeRunRow'));
        expect(rows().map((r) => r.outerHTML)).toEqual(listed().filter((html) => !html.includes('Running run')));

        const noChange = rows()[1];
        noChange.click();
        setQueueRows(ROWS.map((r) => (r.id === 'r2' ? Object.assign({}, r, { state: 'shipped' }) : Object.assign({}, r))), 'ProjA');
        notifyQueueChange();
        expect(rows().map((r) => r.querySelector('.claudeRunTitle').textContent))
            .toEqual(['Shipped run', 'Running run', 'No change run', 'Failed run']);
        expect(rows()[2]).toBe(noChange);
        expect(noChange.querySelector('.claudeRunResultText').textContent).toBe('Nothing to do.');
        expect(noChange.querySelector('.claudeRunResultPanel').hidden).toBe(false);
    });

    it('open the assistant on Chat from a shipped row, though its pane was closed', () => {
        const row = finishedView().querySelector('.claudeRunRow--iterable');
        const width = window.innerWidth;
        window.innerWidth = 1300;
        document.body.classList.add('chatPaneCollapsed');
        const sheet = document.getElementById('claudeSheet');

        row.querySelector('.claudeRunVerifyChip').click();
        row.querySelector('.claudeRunVerifyPanel').click();
        row.querySelector('.claudeRunRevertBtn').click();
        expect(sheet.getAttribute('data-tab')).toBe('runs');
        expect(document.body.classList.contains('chatPaneCollapsed')).toBe(true);

        row.click();
        expect(sheet.getAttribute('data-tab')).toBe('chat');
        expect(document.body.classList.contains('chatPaneCollapsed')).toBe(false);
        expect(document.getElementById('claudeChatSurface').textContent).toContain('Iterating on “Shipped run”');
        window.innerWidth = width;
    });
});

describe('the pull request link on a run row', () => {
    const PR_URL = 'https://github.com/o/r/pull/1274';
    const link = (row) => row.querySelector('.claudeRunPrLink');
    const record = (over) => Object.assign({
        entryId: 'e1', correlationId: 'c1', title: 'Some run', status: 'SHIPPED', pr_number: 1274, pr_url: PR_URL,
    }, over);

    beforeEach(() => {
        document.body.innerHTML = '';
        localStorage.clear();
        setQueueRows([], null);
    });

    afterEach(() => {
        localStorage.clear();
        setQueueRows([], null);
        mountClaudeSheet(document.createElement('div'));
    });

    it('names the number and opens the pull request in a new tab', () => {
        const a = link(buildRunRow(record()));
        expect(a.textContent).toBe('PR 1274');
        expect(a.getAttribute('href')).toBe(PR_URL);
        expect(a.target).toBe('_blank');
        expect(a.rel).toBe('noopener');
        expect(a.getAttribute('aria-label')).toBe('Open pull request 1274');
    });

    it('sits after the title and the model tag, before the screenshots chip', () => {
        const row = buildRunRow(record({ model: 'glm-5.2', verify: { ok: true, shots: [{ url: 'https://x.test/a.png' }] } }));
        expect(Array.from(row.children, (el) => el.classList[0])).toEqual([
            'claudeRunTitle', 'claudeRunModelTag', 'claudeRunPrLink', 'claudeRunVerifyChip',
            'claudeRunBadge', 'claudeRunRevertBtn', 'claudeRunVerifyPanel',
        ]);
    });

    it('reads "PR" without a number, and is absent without a url', () => {
        const a = link(buildRunRow(record({ pr_number: undefined })));
        expect(a.textContent).toBe('PR');
        expect(a.getAttribute('aria-label')).toBe('Open pull request');
        expect(link(buildRunRow(record({ pr_url: undefined })))).toBeNull();
    });

    it('shows on failed and no-change rows, but not on an awaiting one', () => {
        expect(link(buildRunRow(record({ status: 'FAILED' })))).not.toBeNull();
        expect(link(buildRunRow(record({ status: 'NOCHANGE' })))).not.toBeNull();
        const awaiting = buildRunRow(record({ status: 'AWAITING', awaitingPrUrl: PR_URL }));
        expect(Array.from(awaiting.querySelectorAll('a'), (a) => a.textContent)).toEqual(['Open PR ↗']);
    });

    it('never starts an iterate chat or toggles a no-change row', () => {
        setQueueRows([
            { id: 'r1', project_id: 1, state: 'shipped', entry_id: 'e1', correlation_id: 'c1', draft: draftFor('Shipped run'), created_at: '2026-08-01T12:00:00Z', pr_number: 1274, pr_url: PR_URL },
        ], 'ProjA');
        // A queue row with a link reads as held, so the no-change run is a local record.
        seedLocalRecords([record({ entryId: 'e2', correlationId: 'c2', title: 'No change run', status: 'NOCHANGE', pr_number: 1275, dispatchedAt: at('2026-08-01T10:00:00Z') })]);
        mountClaudeSheet(document.body);
        const sheet = document.getElementById('claudeSheet');
        document.getElementById('claudeTabRuns').click();
        const rows = document.querySelectorAll('#claudeRunsList .claudeRunRow');
        rows.forEach((row) => {
            const a = link(row);
            a.addEventListener('click', (event) => event.preventDefault()); // jsdom can't navigate
            a.click();
            ['Enter', ' '].forEach((key) => {
                const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
                a.dispatchEvent(press);
                expect(press.defaultPrevented).toBe(false);
            });
        });
        expect(sheet.getAttribute('data-tab')).toBe('runs');
        expect(rows[1].getAttribute('aria-expanded')).toBe('false');

        rows[0].click();
        expect(sheet.getAttribute('data-tab')).toBe('chat');
    });
});
