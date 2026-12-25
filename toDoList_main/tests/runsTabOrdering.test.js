import { vi } from 'vitest';
import { buildRunRow, getDisplayRunRecords, mountClaudeSheet, onRunsChange } from '../src/claudeSheet.js';
import { notifyQueueChange, setQueueRows } from '../src/agentQueueStore.js';
import { TODO_RUN_STATUS_EVENT } from '../src/inject.js';
import { createPipelineView } from '../src/pipelineView.js';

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
        getReadyItems: () => [], onReadyCount() {}, openRunDeck() {}, hasLinkedRepo: () => true,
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
