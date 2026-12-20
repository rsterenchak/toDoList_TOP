// Behavioural coverage for the optional per-project `folder` label in the
// data layer: defaults, set/clear with trimming and the length cap, the
// contiguity invariant (a folder's members sit together in the flat project
// order after assignment and after a reorder), the Supabase update payload,
// and the JSON export/import round-trip.

import { vi } from 'vitest';

import { listLogic } from '../src/listLogic.js';
import { supabase } from '../src/supabaseClient.js';

// Signed-in session plus a from() builder that captures every write.
function mockBackend() {
    const writes = { insert: [], update: [] };
    vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
        data: { session: { user: { id: 'user-1' } } },
        error: null,
    });
    vi.spyOn(supabase, 'from').mockImplementation(function(table) {
        const builder = {
            select: function() { return builder; },
            eq: function() { return builder; },
            order: function() { return Promise.resolve({ data: [], error: null }); },
            insert: function(row) {
                writes.insert.push({ table: table, row: row });
                return Promise.resolve({ data: [row], error: null });
            },
            update: function(row) {
                return {
                    eq: function() {
                        writes.update.push({ table: table, row: row });
                        return Promise.resolve({ data: [row], error: null });
                    },
                };
            },
            delete: function() {
                return { eq: function() { return Promise.resolve({ data: [], error: null }); } };
            },
        };
        return builder;
    });
    return writes;
}

function flush() {
    return new Promise(function(resolve) { setTimeout(resolve, 0); });
}

describe('listLogic — project folders', () => {
    beforeEach(() => {
        listLogic._reset();
        vi.spyOn(console, 'warn').mockImplementation(function() {});
        vi.spyOn(console, 'log').mockImplementation(function() {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        listLogic._reset();
    });

    it('new projects default to no folder', () => {
        listLogic.addProject('Alpha');
        expect(listLogic.getProjectFolder('Alpha')).toBeNull();
        expect(listLogic.listFolders()).toEqual([]);
    });

    it('getProjectFolder returns null for a missing project', () => {
        expect(listLogic.getProjectFolder('Nope')).toBeNull();
    });

    it('sets and clears a folder', () => {
        listLogic.addProject('Alpha');
        listLogic.setProjectFolder('Alpha', 'Work');
        expect(listLogic.getProjectFolder('Alpha')).toBe('Work');
        expect(listLogic.listFolders()).toEqual([{ name: 'Work', projects: ['Alpha'] }]);

        listLogic.setProjectFolder('Alpha', '');
        expect(listLogic.getProjectFolder('Alpha')).toBeNull();
        listLogic.setProjectFolder('Alpha', 'Work');
        listLogic.setProjectFolder('Alpha', null);
        expect(listLogic.getProjectFolder('Alpha')).toBeNull();
        expect(listLogic.listFolders()).toEqual([]);
    });

    it('trims the label, treats blank as null and caps it at 40 characters', () => {
        listLogic.addProject('Alpha');
        listLogic.setProjectFolder('Alpha', '   Home  ');
        expect(listLogic.getProjectFolder('Alpha')).toBe('Home');

        listLogic.setProjectFolder('Alpha', '    ');
        expect(listLogic.getProjectFolder('Alpha')).toBeNull();

        listLogic.setProjectFolder('Alpha', 'x'.repeat(60));
        expect(listLogic.getProjectFolder('Alpha')).toBe('x'.repeat(40));
    });

    it('persists the folder to localStorage', () => {
        listLogic.addProject('Alpha');
        listLogic.setProjectFolder('Alpha', 'Work');
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        expect(parsed.Alpha.folder).toBe('Work');
    });

    it('makes folder members contiguous after assignment', () => {
        ['A', 'B', 'C', 'D', 'E'].forEach(function(n) { listLogic.addProject(n); });
        listLogic.setProjectFolder('B', 'Work');
        listLogic.setProjectFolder('E', 'Work');
        // E joins B's group at B's position; unfoldered projects keep their
        // relative order.
        expect(listLogic.listProjectsArray()).toEqual(['A', 'B', 'E', 'C', 'D']);
        listLogic.setProjectFolder('D', 'Home');
        listLogic.setProjectFolder('A', 'Home');
        // Home is ordered by its first member (A), members keep relative order.
        expect(listLogic.listProjectsArray()).toEqual(['A', 'D', 'B', 'E', 'C']);
        expect(listLogic.listFolders()).toEqual([
            { name: 'Home', projects: ['A', 'D'] },
            { name: 'Work', projects: ['B', 'E'] },
        ]);
    });

    it('re-packs a folder after a reorder that splits it', () => {
        ['A', 'B', 'C', 'D'].forEach(function(n) { listLogic.addProject(n); });
        listLogic.setProjectFolder('A', 'Work');
        listLogic.setProjectFolder('B', 'Work');
        expect(listLogic.listProjectsArray()).toEqual(['A', 'B', 'C', 'D']);

        // Drag B to the end, leaving C and D between the two Work members.
        listLogic.reorderProject(1, 3);
        expect(listLogic.listProjectsArray()).toEqual(['A', 'B', 'C', 'D']);

        // Drag A below C: [B, C, A, D] splits Work; A rejoins B, keeping the
        // post-drag relative order.
        listLogic.reorderProject(0, 2);
        expect(listLogic.listProjectsArray()).toEqual(['B', 'A', 'C', 'D']);
        expect(listLogic.listFolders()).toEqual([{ name: 'Work', projects: ['B', 'A'] }]);
    });

    it('leaves the order alone when there are no folders', () => {
        ['A', 'B', 'C'].forEach(function(n) { listLogic.addProject(n); });
        listLogic.reorderProject(0, 2);
        expect(listLogic.listProjectsArray()).toEqual(['B', 'C', 'A']);
    });

    it('carries the folder on the projects update payload', async () => {
        const writes = mockBackend();
        listLogic.addProject('Alpha');
        await flush();
        listLogic.setProjectFolder('Alpha', 'Work');
        await flush();
        const update = writes.update.find(function(w) {
            return w.table === 'projects' && w.row.name === 'Alpha';
        });
        expect(update, 'a projects UPDATE should be sent').toBeTruthy();
        expect(update.row.folder).toBe('Work');

        listLogic.setProjectFolder('Alpha', '');
        await flush();
        const last = writes.update.filter(function(w) { return w.table === 'projects'; }).pop();
        expect(last.row).toHaveProperty('folder', null);
    });

    it('pushes every position when assignment regroups the order', async () => {
        const writes = mockBackend();
        ['A', 'B', 'C'].forEach(function(n) { listLogic.addProject(n); });
        listLogic.setProjectFolder('A', 'Work');
        await flush();
        writes.update.length = 0;
        listLogic.setProjectFolder('C', 'Work');
        await flush();
        const positions = {};
        writes.update.forEach(function(w) { positions[w.row.name] = w.row.position; });
        expect(positions).toEqual({ A: 0, C: 1, B: 2 });
    });

    it('round-trips the folder through export and import', () => {
        listLogic.addProject('Alpha');
        listLogic.addProject('Beta');
        listLogic.setProjectFolder('Beta', 'Work');
        const snapshot = listLogic.snapshotProjects();
        expect(snapshot.find(function(p) { return p.name === 'Beta'; }).folder).toBe('Work');
        expect(snapshot.find(function(p) { return p.name === 'Alpha'; }).folder).toBeNull();

        const json = JSON.parse(JSON.stringify(snapshot));
        listLogic._reset();
        listLogic.replaceAllProjects(json);
        expect(listLogic.getProjectFolder('Beta')).toBe('Work');
        expect(listLogic.getProjectFolder('Alpha')).toBeNull();
    });

    it('normalises a malformed folder on import', () => {
        listLogic.replaceAllProjects([
            { name: 'A', items: [], folder: 42 },
            { name: 'B', items: [], folder: '  Home  ' },
        ]);
        expect(listLogic.getProjectFolder('A')).toBeNull();
        expect(listLogic.getProjectFolder('B')).toBe('Home');
    });

    it('renames a folder for every member in one pass', async () => {
        const writes = mockBackend();
        ['A', 'B', 'C', 'D'].forEach(function(n) { listLogic.addProject(n); });
        listLogic.setProjectFolder('A', 'Work');
        listLogic.setProjectFolder('C', 'Work');
        await flush();
        writes.update.length = 0;

        expect(listLogic.renameProjectFolder('Work', '  Job  ')).toBe(true);
        expect(listLogic.getProjectFolder('A')).toBe('Job');
        expect(listLogic.getProjectFolder('C')).toBe('Job');
        expect(listLogic.listFolders()).toEqual([{ name: 'Job', projects: ['A', 'C'] }]);
        expect(JSON.parse(localStorage.getItem('allProjects')).C.folder).toBe('Job');
        await flush();
        const renamed = writes.update.filter(function(w) { return w.table === 'projects'; });
        expect(renamed.map(function(w) { return w.row.name; }).sort()).toEqual(['A', 'C']);
        renamed.forEach(function(w) { expect(w.row.folder).toBe('Job'); });
    });

    it('ignores a blank new name and caps it at 40 characters', () => {
        listLogic.addProject('A');
        listLogic.setProjectFolder('A', 'Work');
        expect(listLogic.renameProjectFolder('Work', '   ')).toBe(false);
        expect(listLogic.getProjectFolder('A')).toBe('Work');
        listLogic.renameProjectFolder('Work', 'y'.repeat(55));
        expect(listLogic.getProjectFolder('A')).toBe('y'.repeat(40));
    });

    it('merges into an existing folder of the same name and regroups', () => {
        ['A', 'B', 'C', 'D'].forEach(function(n) { listLogic.addProject(n); });
        listLogic.setProjectFolder('A', 'Home');
        listLogic.setProjectFolder('C', 'Work');
        listLogic.setProjectFolder('D', 'Work');
        expect(listLogic.listProjectsArray()).toEqual(['A', 'B', 'C', 'D']);

        listLogic.renameProjectFolder('Work', 'Home');
        expect(listLogic.listProjectsArray()).toEqual(['A', 'C', 'D', 'B']);
        expect(listLogic.listFolders()).toEqual([{ name: 'Home', projects: ['A', 'C', 'D'] }]);
    });

    it('clearing a folder returns its members to the top level', async () => {
        const writes = mockBackend();
        ['A', 'B', 'C'].forEach(function(n) { listLogic.addProject(n); });
        listLogic.setProjectFolder('A', 'Work');
        listLogic.setProjectFolder('C', 'Work');
        listLogic.setProjectFolder('B', 'Home');
        await flush();
        writes.update.length = 0;

        expect(listLogic.clearProjectFolder('Work')).toBe(true);
        expect(listLogic.getProjectFolder('A')).toBeNull();
        expect(listLogic.getProjectFolder('C')).toBeNull();
        expect(listLogic.getProjectFolder('B')).toBe('Home');
        expect(listLogic.listProjectsArray()).toEqual(['A', 'C', 'B']);
        expect(listLogic.listFolders()).toEqual([{ name: 'Home', projects: ['B'] }]);
        await flush();
        const cleared = writes.update.filter(function(w) { return w.table === 'projects'; });
        expect(cleared.map(function(w) { return w.row.name; }).sort()).toEqual(['A', 'C']);
        cleared.forEach(function(w) { expect(w.row).toHaveProperty('folder', null); });

        expect(listLogic.clearProjectFolder('Nope')).toBe(false);
    });
});
