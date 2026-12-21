import { vi, beforeEach, afterEach } from 'vitest';

// Behavioral tests for the desktop project dropdown's folder tree
// (projectPicker.js). listLogic and the inject helpers are mocked so the
// factory can be instantiated in jsdom; prefs.js is real, so collapse state
// round-trips through localStorage under todoapp_collapsedFolders.

const state = vi.hoisted(() => ({
    projects: [],
    folders: {},
    counts: {},
    targets: {},
    activeRepos: new Set(),
}));

vi.mock('../src/listLogic.js', () => ({
    listLogic: {
        listProjectsArray: () => state.projects.slice(),
        getProjectFolder: (name) => state.folders[name] || null,
        getProjectIncompleteCount: (name) => state.counts[name] || 0,
        getProjectTargetId: (name) => (state.targets[name] ? 'id-' + name : null),
        getProjectHideDates: () => false,
        editProject: vi.fn(),
        reorderProject: vi.fn(),
    },
}));

vi.mock('../src/inject.js', () => ({
    isInjectConfigured: () => true,
    findTargetById: (id) => {
        const name = id.replace(/^id-/, '');
        const repo = state.targets[name];
        return repo ? { repo, file_path: 'TODO.md' } : null;
    },
    fetchActiveRuns: vi.fn(({ repo }) =>
        Promise.resolve({ ok: true, active: state.activeRepos.has(repo) })
    ),
}));

vi.mock('../src/projectRow.js', () => ({
    syncProjectRowInjectBolt: () => {},
    deleteProjectFlow: () => {},
    toggleProjectDates: () => {},
}));

vi.mock('../src/projectMenu.js', () => ({
    buildDatesToggleRow: () => document.createElement('div'),
}));

import { createProjectPicker } from '../src/projectPicker.js';
import { fetchActiveRuns } from '../src/inject.js';
import { getCollapsedFolders, setFolderCollapsed, COLLAPSED_FOLDERS_KEY } from '../src/prefs.js';

let deps;
let picker;

function mount(activeName = 'Solo') {
    const projectPickerDropdown = document.createElement('div');
    projectPickerDropdown.id = 'projectPickerDropdown';
    document.body.appendChild(projectPickerDropdown);
    const mobileProjName = document.createElement('span');
    mobileProjName.textContent = activeName;
    deps = {
        projectPickerDropdown,
        mobileProjName,
        mobileProjHeader: document.createElement('div'),
        mobileProjChevron: document.createElement('span'),
        sideMain: document.createElement('div'),
        navigateToProjectByIndex: vi.fn(),
        updateFooterCounts: vi.fn(),
        applyProjectInitial: vi.fn(),
        onCreateProjectNamed: vi.fn(),
    };
    picker = createProjectPicker(deps);
    picker.open();
    return projectPickerDropdown;
}

// The rendered list as compact tokens: "[Folder]" for a header, ">Name" for
// an in-folder row, "Name" for a top-level row.
function layout(dropdown) {
    return Array.prototype.map.call(
        dropdown.querySelector('.projectPickerList').children,
        (el) => {
            if (el.classList.contains('projectPickerFolder')) return '[' + el.dataset.folder + ']';
            const name = el.querySelector('.projectPickerName').textContent;
            return el.classList.contains('projectPickerRow--inFolder') ? '>' + name : name;
        }
    );
}

function header(dropdown, folder) {
    return Array.prototype.find.call(
        dropdown.querySelectorAll('.projectPickerFolder'),
        (el) => el.dataset.folder === folder
    );
}

async function flush() {
    for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    fetchActiveRuns.mockClear();
    state.projects = ['Solo', 'A1', 'A2', 'B1', 'B2', 'Tail'];
    state.folders = { A1: 'Alpha', A2: 'Alpha', B1: 'Beta', B2: 'Beta' };
    state.counts = { Solo: 1, A1: 2, A2: 3, B1: 4, B2: 0, Tail: 5 };
    state.targets = {};
    state.activeRepos = new Set();
});

afterEach(() => {
    if (picker && picker.isOpen()) picker.close();
});

describe('prefs: collapsed folders', () => {
    it('defaults to nothing collapsed and round-trips through todoapp_collapsedFolders', () => {
        expect(getCollapsedFolders()).toEqual([]);
        setFolderCollapsed('Alpha', true);
        setFolderCollapsed('Beta', true);
        expect(JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS_KEY))).toEqual(['Alpha', 'Beta']);
        setFolderCollapsed('Alpha', false);
        expect(getCollapsedFolders()).toEqual(['Beta']);
        // Collapsing twice never duplicates.
        setFolderCollapsed('Beta', true);
        expect(getCollapsedFolders()).toEqual(['Beta']);
    });

    it('treats a corrupt or non-array value as nothing collapsed', () => {
        localStorage.setItem(COLLAPSED_FOLDERS_KEY, '{oops');
        expect(getCollapsedFolders()).toEqual([]);
        localStorage.setItem(COLLAPSED_FOLDERS_KEY, '{"a":1}');
        expect(getCollapsedFolders()).toEqual([]);
    });
});

describe('project dropdown folder tree', () => {
    it('groups projects under folder headers in flat order, members indented', () => {
        const dd = mount();
        expect(layout(dd)).toEqual(['Solo', '[Alpha]', '>A1', '>A2', '[Beta]', '>B1', '>B2', 'Tail']);
        const alpha = header(dd, 'Alpha');
        expect(alpha.getAttribute('aria-expanded')).toBe('true');
        expect(alpha.querySelector('.projectPickerFolderChevron').textContent).toBe('▾');
        expect(alpha.querySelector('.projectPickerFolderName').textContent).toBe('Alpha');
    });

    it('does not hoist routed projects — display order equals flat order', () => {
        state.targets = { Tail: 'o/tail' };
        const dd = mount();
        expect(layout(dd)[layout(dd).length - 1]).toBe('Tail');
    });

    it('row clicks resolve through the flat order even when a folder is collapsed', () => {
        setFolderCollapsed('Alpha', true);
        const dd = mount();
        expect(layout(dd)).toEqual(['Solo', '[Alpha]', '[Beta]', '>B1', '>B2', 'Tail']);
        const b1 = Array.prototype.find.call(
            dd.querySelectorAll('.projectPickerRow'),
            (r) => r.dataset.project === 'B1'
        );
        b1.click();
        expect(deps.navigateToProjectByIndex).toHaveBeenCalledWith(3);
    });

    it('header click toggles collapse, persists it, and keeps the dropdown open', () => {
        const dd = mount();
        const outside = vi.fn();
        document.addEventListener('click', outside);
        header(dd, 'Beta').click();
        document.removeEventListener('click', outside);
        // Propagation stopped so it is not read as an outside click.
        expect(outside).not.toHaveBeenCalled();
        expect(picker.isOpen()).toBe(true);
        expect(getCollapsedFolders()).toEqual(['Beta']);
        expect(layout(dd)).toEqual(['Solo', '[Alpha]', '>A1', '>A2', '[Beta]', 'Tail']);
        const beta = header(dd, 'Beta');
        expect(beta.getAttribute('aria-expanded')).toBe('false');
        expect(beta.querySelector('.projectPickerFolderChevron').textContent).toBe('▸');

        // Collapse state survives a close + reopen (fresh build from prefs).
        picker.close();
        picker.open();
        expect(layout(dd)).toEqual(['Solo', '[Alpha]', '>A1', '>A2', '[Beta]', 'Tail']);

        header(dd, 'Beta').click();
        expect(getCollapsedFolders()).toEqual([]);
        expect(layout(dd)).toEqual(['Solo', '[Alpha]', '>A1', '>A2', '[Beta]', '>B1', '>B2', 'Tail']);
    });

    it('header click refreshes the mobile project header after saving the collapse', () => {
        // updateFooterCounts is the #sideMa observer's writer; it rebuilds the
        // "PROJECT n OF m" label and chevrons, whose order skips collapsed folders.
        const dd = mount();
        deps.updateFooterCounts.mockClear();
        let seen = null;
        deps.updateFooterCounts.mockImplementation(() => { seen = getCollapsedFolders().slice(); });
        header(dd, 'Beta').click();
        expect(deps.updateFooterCounts).toHaveBeenCalledTimes(1);
        expect(seen).toEqual(['Beta']);
    });

    it('header shows member count and the rolled-up open-todo total', () => {
        const dd = mount();
        expect(header(dd, 'Alpha').querySelector('.projectPickerFolderCount').textContent).toBe('2 · 5');
        expect(header(dd, 'Beta').querySelector('.projectPickerFolderCount').textContent).toBe('2 · 4');
    });

    it('a collapsed folder holding the active project gets the active marker', () => {
        setFolderCollapsed('Alpha', true);
        const dd = mount('A2');
        const alpha = header(dd, 'Alpha');
        expect(alpha.classList.contains('active')).toBe(true);
        expect(alpha.querySelector('.projectPickerFolderCount').textContent).toBe('2 · ✓ 5');
        // Not on a folder that doesn't hold it.
        expect(header(dd, 'Beta').classList.contains('active')).toBe(false);
    });

    it('an expanded folder leaves the active marker on the member row', () => {
        const dd = mount('A2');
        const alpha = header(dd, 'Alpha');
        expect(alpha.classList.contains('active')).toBe(false);
        expect(alpha.querySelector('.projectPickerFolderCount').textContent).toBe('2 · 5');
        const a2 = dd.querySelector('.projectPickerRow.active');
        expect(a2.dataset.project).toBe('A2');
    });

    it('a collapsed folder header spins when any member repo has a run in flight', async () => {
        state.targets = { B1: 'o/b1', B2: 'o/b2' };
        state.activeRepos = new Set(['o/b2']);
        setFolderCollapsed('Beta', true);
        const dd = mount();
        await flush();
        // Members have no rows, yet their repos were probed.
        const probed = fetchActiveRuns.mock.calls.map((c) => c[0].repo).sort();
        expect(probed).toEqual(['o/b1', 'o/b2']);
        const spinner = header(dd, 'Beta').querySelector('.projectPickerRunSpinner');
        expect(spinner.classList.contains('projectPickerRunSpinner--active')).toBe(true);
    });

    it('a collapsed folder header stays still when no member repo is running', async () => {
        state.targets = { B1: 'o/b1' };
        setFolderCollapsed('Beta', true);
        const dd = mount();
        await flush();
        const spinner = header(dd, 'Beta').querySelector('.projectPickerRunSpinner');
        expect(spinner.classList.contains('projectPickerRunSpinner--active')).toBe(false);
    });

    it('an expanded folder header spinner stays off; the member row spins instead', async () => {
        state.targets = { B2: 'o/b2' };
        state.activeRepos = new Set(['o/b2']);
        const dd = mount();
        await flush();
        const headerSpinner = header(dd, 'Beta').querySelector('.projectPickerRunSpinner');
        expect(headerSpinner.classList.contains('projectPickerRunSpinner--active')).toBe(false);
        const rowSpinner = Array.prototype.find.call(
            dd.querySelectorAll('.projectPickerRow'),
            (r) => r.dataset.project === 'B2'
        ).querySelector('.projectPickerRunSpinner');
        expect(rowSpinner.classList.contains('projectPickerRunSpinner--active')).toBe(true);
    });

    it('collapsing a folder repaints the rolled-up spinner without reopening', async () => {
        state.targets = { A1: 'o/a1' };
        state.activeRepos = new Set(['o/a1']);
        const dd = mount();
        await flush();
        header(dd, 'Alpha').click();
        await flush();
        const spinner = header(dd, 'Alpha').querySelector('.projectPickerRunSpinner');
        expect(spinner.classList.contains('projectPickerRunSpinner--active')).toBe(true);
    });
});
