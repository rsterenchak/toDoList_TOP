// Tests for the pure pieces of exportImport.js — payload shape and the
// validator. UI paths (file picker, confirm modal, stale hint) are
// exercised manually; the test suite focuses on the data surface that
// a malformed import file would otherwise leak into the app. The drag-
// and-drop overlay structure is locked in below so the boot-time wiring
// keeps the redesigned full-window perimeter rather than silently
// regressing to a centered card or a no-op listener install.

import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';
import { listLogic, projectFromRow, todoFromRow } from '../src/listLogic.js';
import { supabase } from '../src/supabaseClient.js';
import {
    buildExportPayload,
    importTodosFromString,
    parseAndValidateExport,
    attachDragDropImport,
} from '../src/exportImport.js';


describe('exportImport — payload shape', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('buildExportPayload includes version, exportedAt, and projects', () => {
        listLogic.addProject('Demo');
        listLogic.addToDo('Demo', 'Hello');

        const payload = buildExportPayload(new Date('2026-04-28T10:00:00Z'));

        expect(payload.version).toBe(1);
        expect(payload.exportedAt).toBe('2026-04-28T10:00:00.000Z');
        expect(Array.isArray(payload.projects)).toBe(true);
        expect(payload.projects[0].name).toBe('Demo');
        const titles = payload.projects[0].items.map(i => i.tit);
        expect(titles).toContain('Hello');
    });
});


describe('exportImport — parseAndValidateExport', () => {

    it('rejects malformed JSON', () => {
        const result = parseAndValidateExport('not valid json {{{');
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/expected a todos export/i);
    });

    it('rejects payloads with the wrong top-level shape', () => {
        expect(parseAndValidateExport('null').ok).toBe(false);
        expect(parseAndValidateExport('"a string"').ok).toBe(false);
        expect(parseAndValidateExport('[1,2,3]').ok).toBe(false);
    });

    it('rejects payloads missing a numeric version field', () => {
        const r1 = parseAndValidateExport(JSON.stringify({ projects: [] }));
        expect(r1.ok).toBe(false);

        const r2 = parseAndValidateExport(JSON.stringify({ version: 'one', projects: [] }));
        expect(r2.ok).toBe(false);
    });

    it('rejects unsupported version numbers with a clear message', () => {
        const result = parseAndValidateExport(JSON.stringify({ version: 99, projects: [] }));
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/version/i);
    });

    it('accepts a well-formed v1 export with the array-shape projects field', () => {
        const result = parseAndValidateExport(JSON.stringify({
            version: 1,
            exportedAt: '2026-04-28T10:00:00.000Z',
            projects: [
                { name: 'Demo', items: [{ tit: 'Hello', completed: false, due: '' }], color: null },
            ],
        }));
        expect(result.ok).toBe(true);
        expect(result.projects).toHaveLength(1);
        expect(result.projects[0].name).toBe('Demo');
    });

    it('forgives the legacy object-shape projects field', () => {
        // Older exports (or hand-edited files mirroring the raw localStorage
        // shape) come through as `{ name: { items, color } }`. The validator
        // normalises this to the array shape before returning.
        const result = parseAndValidateExport(JSON.stringify({
            version: 1,
            projects: { Demo: { items: [{ tit: 'Hello' }], color: null } },
        }));
        expect(result.ok).toBe(true);
        expect(result.projects).toHaveLength(1);
        expect(result.projects[0].name).toBe('Demo');
    });

    it('rejects payloads where projects is missing', () => {
        const result = parseAndValidateExport(JSON.stringify({ version: 1 }));
        expect(result.ok).toBe(false);
    });
});


describe('exportImport — attachDragDropImport overlay', () => {
    // The boot-time call from main.js was missing for a while, so dropping
    // a .json file silently did nothing. These tests pin both halves of
    // the contract: (1) on coarse-pointer touch devices the listeners are
    // never installed (no overlay, no dropEffect), and (2) on mouse
    // devices, dragging a file in renders the redesigned full-window
    // perimeter — inset dashed border + icon + label + subline — rather
    // than the previous small centered card.

    function installMatchMedia(coarse) {
        window.matchMedia = function(query) {
            const matches = query.indexOf('coarse') !== -1 ? !!coarse : !coarse;
            return {
                matches: matches,
                media: query,
                onchange: null,
                addListener: function() {},
                removeListener: function() {},
                addEventListener: function() {},
                removeEventListener: function() {},
                dispatchEvent: function() { return false; },
            };
        };
    }

    function fireDragEnterWithFile() {
        const event = new Event('dragenter', { bubbles: true, cancelable: true });
        event.dataTransfer = { types: ['Files'] };
        window.dispatchEvent(event);
    }

    afterEach(() => {
        const overlay = document.getElementById('importDropOverlay');
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    });

    it('skips listener install on pointer-coarse (touch) devices', () => {
        installMatchMedia(true);
        attachDragDropImport(function() {});

        fireDragEnterWithFile();
        expect(document.getElementById('importDropOverlay')).toBeNull();
    });

    it('renders the full-window dashed perimeter with icon, label, and subline on drag', () => {
        installMatchMedia(false);
        attachDragDropImport(function() {});

        fireDragEnterWithFile();

        const overlay = document.getElementById('importDropOverlay');
        expect(overlay).not.toBeNull();

        const inner = document.getElementById('importDropOverlayInner');
        expect(inner).not.toBeNull();
        expect(inner.parentNode).toBe(overlay);

        // Icon: inline SVG so no icon-font dependency, sized 44px.
        const icon = document.getElementById('importDropOverlayIcon');
        expect(icon).not.toBeNull();
        expect(icon.tagName.toLowerCase()).toBe('svg');
        expect(icon.getAttribute('width')).toBe('44');

        // Label: exact wording the redesign brief calls for.
        const label = document.getElementById('importDropOverlayLabel');
        expect(label).not.toBeNull();
        expect(label.textContent).toBe('DROP JSON TO IMPORT');

        // Subline: states the destructive overwrite before the modal opens.
        const subline = document.getElementById('importDropOverlaySubline');
        expect(subline).not.toBeNull();
        expect(subline.textContent).toMatch(/replaces all/i);
    });
});


describe('exportImport — round-trip via replaceAllProjects', () => {
    // End-to-end-ish guarantee: export from project A, wipe storage, import
    // the file → identical state restored. Pin the acceptance criterion in
    // TODO.md so a future refactor that changes the snapshot shape catches.
    beforeEach(() => {
        listLogic._reset();
    });

    it('export → wipe → import restores the same project + todo state', () => {
        listLogic.addProject('Source');
        listLogic.addToDo('Source', 'One');
        listLogic.addToDo('Source', 'Two');
        listLogic.setProjectColor('Source', 'red');

        const text = JSON.stringify(buildExportPayload(new Date()));

        listLogic._reset();
        const result = parseAndValidateExport(text);
        expect(result.ok).toBe(true);
        listLogic.replaceAllProjects(result.projects);

        expect(listLogic.listProjectsArray()).toEqual(['Source']);
        const titles = listLogic.listItems('Source').map(i => i.tit);
        expect(titles).toContain('One');
        expect(titles).toContain('Two');
        expect(listLogic.getProjectColor('Source')).toBe('red');
    });
});


describe('exportImport — a signed-in export dropped on the app', () => {
    const PROJECT = {
        id: 'p1', user_id: 'user-1', name: 'Demo', color: 'red', position: 0, target_id: 'target-1',
        stages: [{ id: 's1', label: 'Now', body: 'Ship it' }], lifecycle: 'iterative',
        hide_dates: true, folder: 'Work',
    };
    const TODO = {
        id: 't1', project_id: 'p1', title: 'Done work', description: 'Notes', due_date: '2026-12-31',
        priority: '2', position: 1, completed: false, status: 'in_progress',
        recurrence: { pattern: 'weekly', interval: 1, intervalUnit: 'week', basis: 'dueDate', endDate: null },
        entry_id: 'entry-1', entry_reviewed_at: '2026-12-03T00:00:00Z', draft_seen_at: '2026-12-01T00:00:00Z',
        shipped_at: '2026-12-02T00:00:00Z', created_at: '2026-11-30T00:00:00Z',
    };
    let tables;
    let writes;

    beforeEach(() => {
        listLogic._reset();
        localStorage.clear();
        tables = { projects: [], todos: [], inject_targets: [{ id: 'target-1', repo: 'me/app', enabled: true }] };
        writes = { projects: [], todos: [] };
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
            data: { session: { user: { id: 'user-1' } } }, error: null,
        });
        vi.spyOn(supabase, 'from').mockImplementation((table) => {
            const query = answerInParts(Promise.resolve({ data: tables[table] || [], error: null }));
            query.select = () => query;
            query.eq = () => query;
            query.delete = () => query;
            query.insert = (row) => {
                writes[table].push(row);
                return Promise.resolve({ data: null, error: null });
            };
            return query;
        });
    });

    afterEach(() => {
        document.body.innerHTML = '';
        vi.restoreAllMocks();
        listLogic._reset();
        localStorage.clear();
    });

    function drop(projects, todos) {
        return new Promise((resolve) => {
            importTodosFromString(JSON.stringify({ version: 1, projects, todos }), resolve, { silent: true });
        });
    }

    it('keeps every field of a project and a task that a sync reads', async () => {
        await drop([PROJECT], [TODO]);

        const project = listLogic.snapshotProjects()[0];
        const item = project.items.find((i) => i.tit);
        expect(item).toMatchObject({
            id: 't1', tit: 'Done work', desc: 'Notes', due: '12-31-2026', pri: '2', completed: false,
            status: 'in_progress', recurrence: TODO.recurrence, entryId: 'entry-1',
            entryReviewedAt: TODO.entry_reviewed_at, draftSeenAt: TODO.draft_seen_at,
            shippedAt: TODO.shipped_at, created_at: TODO.created_at,
        });
        const { id, items, ...fields } = projectFromRow(PROJECT);
        expect(project).toMatchObject({ name: 'Demo', ...fields });
        expect(project).toMatchObject({ folder: 'Work', hideDates: true, target_id: 'target-1' });
    });

    it('sends the account every column back', async () => {
        await drop([PROJECT], [TODO]);
        await vi.waitFor(() => expect(writes.todos).toHaveLength(1));

        const sent = writes.projects[0];
        expect(sent).toEqual({ ...PROJECT, id: sent.id });
        expect(writes.todos[0]).toEqual({ ...TODO, project_id: sent.id });
    });

    it('reads the same after the next sync', async () => {
        await drop([PROJECT], [TODO]);
        await vi.waitFor(() => expect(writes.todos).toHaveLength(1));
        tables.projects = writes.projects;
        tables.todos = writes.todos;
        await listLogic.hydrateFromSupabase();

        const project = listLogic.snapshotProjects()[0];
        expect(project.items.find((i) => i.tit)).toEqual(todoFromRow(TODO));
        expect(project).toMatchObject({ folder: 'Work', hideDates: true, target_id: 'target-1' });
    });

    it('leaves the repo link empty when the account has no such target', async () => {
        tables.inject_targets = [];
        await drop([PROJECT], [TODO]);
        await vi.waitFor(() => expect(writes.projects).toHaveLength(1));

        expect(listLogic.getProjectTargetId('Demo')).toBeNull();
        expect(writes.projects[0].target_id).toBeNull();
    });

    it('imports an older file without the newer fields, with the defaults', async () => {
        await drop([{ id: 'p1', name: 'Old' }], [{ id: 't1', project_id: 'p1', title: 'Plain' }]);

        const project = listLogic.snapshotProjects()[0];
        expect(project).toMatchObject({
            color: null, folder: null, hideDates: false, target_id: null, lifecycle: 'iterative',
        });
        expect(project.stages.map((s) => s.label)).toEqual(['North star', 'Now', 'Next', 'Later']);
        const item = project.items.find((i) => i.tit);
        expect(item).toMatchObject({ desc: '', due: '', pri: 1, completed: false, status: 'active', recurrence: null });
        expect(item.entryId).toBeUndefined();
        expect(item.shippedAt).toBeUndefined();
    });

    it('asks with the number on the device and the number in the file', () => {
        listLogic.addProject('Mine');
        listLogic.addToDo('Mine', 'One');
        listLogic.addToDo('Mine', 'Two');
        importTodosFromString(JSON.stringify({ version: 1, projects: [PROJECT], todos: [TODO] }));

        const text = document.getElementById('confirmModalBackdrop').textContent;
        expect(text).toContain('Your existing 2 todos across 1 project will be permanently overwritten.');
        expect(text).toContain('The file holds 1 todo across 1 project.');
    });
});
