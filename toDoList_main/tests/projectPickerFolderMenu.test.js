import { vi, beforeEach, afterEach } from 'vitest';

// Behavioral tests for the folder section of the desktop project dropdown's
// row context menu (projectPicker.js). listLogic is mocked with a tiny
// in-memory folder model; prefs.js is real so collapse state round-trips
// through localStorage. main.js's two document-level dropdown dismissers
// (outside click, Escape) are mirrored here so "the dropdown stays open" is
// exercised against the same listeners the app installs.

const state = vi.hoisted(() => ({
    projects: [],
    folders: {},
}));

vi.mock('../src/listLogic.js', () => {
    function pack() {
        // Keep each folder contiguous, ordered by first member (mirrors listLogic).
        const out = [];
        const seen = {};
        state.projects.forEach((name) => {
            const f = state.folders[name];
            if (!f) { out.push(name); return; }
            if (seen[f]) return;
            seen[f] = true;
            state.projects.forEach((n) => { if (state.folders[n] === f) out.push(n); });
        });
        state.projects = out;
    }
    return {
        listLogic: {
            listProjectsArray: () => state.projects.slice(),
            getProjectFolder: (name) => state.folders[name] || null,
            getProjectIncompleteCount: () => 0,
            getProjectTargetId: () => null,
            getProjectHideDates: () => false,
            editProject: vi.fn(),
            setProjectFolder: vi.fn((name, folder) => {
                const v = typeof folder === 'string' ? folder.trim().slice(0, 40) : '';
                if (v) state.folders[name] = v; else delete state.folders[name];
                pack();
            }),
            listFolders: () => {
                const list = [];
                const by = {};
                state.projects.forEach((n) => {
                    const f = state.folders[n];
                    if (!f) return;
                    if (!by[f]) { by[f] = { name: f, projects: [] }; list.push(by[f]); }
                    by[f].projects.push(n);
                });
                return list;
            },
        },
    };
});

vi.mock('../src/inject.js', () => ({
    isInjectConfigured: () => false,
    findTargetById: () => null,
    fetchActiveRuns: vi.fn(() => Promise.resolve({ ok: true, active: false })),
}));

vi.mock('../src/projectRow.js', () => ({
    syncProjectRowInjectBolt: () => {},
    deleteProjectFlow: () => {},
    toggleProjectDates: () => {},
}));

vi.mock('../src/projectMenu.js', () => ({
    buildDatesToggleRow: () => {
        const el = document.createElement('div');
        el.className = 'projContextMenuItem projContextDatesItem';
        return el;
    },
}));

import { createProjectPicker } from '../src/projectPicker.js';
import { listLogic } from '../src/listLogic.js';
import { getCollapsedFolders, setFolderCollapsed } from '../src/prefs.js';

let picker;
let dropdown;
let docClick;
let docEscape;

function mount() {
    dropdown = document.createElement('div');
    dropdown.id = 'projectPickerDropdown';
    document.body.appendChild(dropdown);
    const mobileProjName = document.createElement('span');
    mobileProjName.textContent = 'Solo';
    const mobileProjHeader = document.createElement('div');
    document.body.appendChild(mobileProjHeader);
    picker = createProjectPicker({
        projectPickerDropdown: dropdown,
        mobileProjName,
        mobileProjHeader,
        mobileProjChevron: document.createElement('span'),
        sideMain: document.createElement('div'),
        navigateToProjectByIndex: vi.fn(),
        updateFooterCounts: vi.fn(),
        applyProjectInitial: vi.fn(),
        onCreateProjectNamed: vi.fn(),
    });
    // Mirror main.js's dropdown dismissers.
    docClick = function(e) {
        if (!picker.isOpen()) return;
        if (dropdown.contains(e.target)) return;
        if (mobileProjHeader.contains(e.target)) return;
        picker.close();
    };
    docEscape = function(e) {
        if (e.key !== 'Escape') return;
        if (!picker.isOpen()) return;
        e.preventDefault();
        e.stopPropagation();
        if (picker.cancelInlineCreate()) return;
        picker.close();
    };
    document.addEventListener('click', docClick);
    document.addEventListener('keydown', docEscape, true);
    picker.open();
}

function rowFor(name) {
    return Array.prototype.find.call(
        dropdown.querySelectorAll('.projectPickerRow'),
        (el) => el.dataset.project === name
    );
}

function openMenuFor(name) {
    const row = rowFor(name);
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    return document.getElementById('projRowContextMenu');
}

function layout() {
    return Array.prototype.map.call(
        dropdown.querySelector('.projectPickerList').children,
        (el) => {
            if (el.classList.contains('projectPickerFolder')) return '[' + el.dataset.folder + ']';
            const name = el.querySelector('.projectPickerName').textContent;
            return el.classList.contains('projectPickerRow--inFolder') ? '>' + name : name;
        }
    );
}

function folderItems(menu) {
    return Array.prototype.slice.call(menu.querySelectorAll('.projContextFolderItem'));
}

function key(target, k) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
}

beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    listLogic.setProjectFolder.mockClear();
    state.projects = ['Solo', 'A1', 'B1', 'Tail'];
    state.folders = { A1: 'Alpha', B1: 'Beta' };
});

afterEach(() => {
    if (picker && picker.isOpen()) picker.close();
    document.removeEventListener('click', docClick);
    document.removeEventListener('keydown', docEscape, true);
});

describe('project row menu: folder section', () => {
    it('sits between Due dates and Delete, listing folders with a ✓ on the current one', () => {
        mount();
        const menu = openMenuFor('A1');
        const items = Array.prototype.map.call(menu.children, (el) => el.className);
        const datesIdx = items.findIndex((c) => c.includes('projContextDatesItem'));
        const labelIdx = items.findIndex((c) => c.includes('projContextMenuLabel'));
        const delIdx = items.findIndex((c) => c.includes('danger'));
        expect(datesIdx).toBeLessThan(labelIdx);
        expect(labelIdx).toBeLessThan(delIdx);
        expect(menu.querySelector('.projContextMenuLabel').textContent).toBe('FOLDER');

        const folders = folderItems(menu);
        expect(folders.map((el) => el.dataset.folder)).toEqual(['Alpha', 'Beta']);
        expect(folders[0].querySelector('.projContextFolderCheck').textContent).toBe('✓');
        expect(folders[0].getAttribute('aria-checked')).toBe('true');
        expect(folders[1].querySelector('.projContextFolderCheck')).toBeNull();
        expect(menu.querySelector('.projContextFolderNone').textContent).toBe('No folder');
        expect(menu.querySelector('.projContextFolderNew').textContent).toBe('New folder…');
    });

    it('omits "No folder" when the project is not in a folder', () => {
        mount();
        const menu = openMenuFor('Solo');
        expect(menu.querySelector('.projContextFolderNone')).toBeNull();
        expect(folderItems(menu).some((el) => el.querySelector('.projContextFolderCheck'))).toBe(false);
    });

    it('assigning a folder moves the row under that header and keeps the dropdown open', () => {
        mount();
        expect(layout()).toEqual(['Solo', '[Alpha]', '>A1', '[Beta]', '>B1', 'Tail']);
        const menu = openMenuFor('Tail');
        folderItems(menu).find((el) => el.dataset.folder === 'Alpha').click();
        expect(listLogic.setProjectFolder).toHaveBeenCalledWith('Tail', 'Alpha');
        expect(document.getElementById('projRowContextMenu')).toBeNull();
        expect(picker.isOpen()).toBe(true);
        expect(layout()).toEqual(['Solo', '[Alpha]', '>A1', '>Tail', '[Beta]', '>B1']);
    });

    it('choosing the current folder only closes the menu', () => {
        mount();
        const menu = openMenuFor('A1');
        folderItems(menu).find((el) => el.dataset.folder === 'Alpha').click();
        expect(listLogic.setProjectFolder).not.toHaveBeenCalled();
        expect(document.getElementById('projRowContextMenu')).toBeNull();
        expect(picker.isOpen()).toBe(true);
    });

    it('"No folder" clears the folder and keeps the dropdown open', () => {
        mount();
        const menu = openMenuFor('B1');
        menu.querySelector('.projContextFolderNone').click();
        expect(listLogic.setProjectFolder).toHaveBeenCalledWith('B1', null);
        expect(picker.isOpen()).toBe(true);
        expect(layout()).toEqual(['Solo', '[Alpha]', '>A1', 'B1', 'Tail']);
    });

    it('"New folder…" swaps to a focused input that commits on Enter and expands the folder', () => {
        setFolderCollapsed('Gamma', true);
        mount();
        const menu = openMenuFor('Solo');
        menu.querySelector('.projContextFolderNew').click();
        expect(picker.isOpen()).toBe(true);
        const input = menu.querySelector('input.projContextFolderInput');
        expect(input).not.toBeNull();
        expect(input.classList.contains('projectPickerRenameInput')).toBe(true);
        expect(input.maxLength).toBe(40);
        expect(input.placeholder).toBe('Folder name');
        expect(document.activeElement).toBe(input);
        expect(menu.querySelector('.projContextFolderNew')).toBeNull();

        // Blank Enter does nothing.
        input.value = '   ';
        key(input, 'Enter');
        expect(listLogic.setProjectFolder).not.toHaveBeenCalled();
        expect(document.getElementById('projRowContextMenu')).toBe(menu);

        input.value = 'Gamma';
        key(input, 'Enter');
        expect(listLogic.setProjectFolder).toHaveBeenCalledWith('Solo', 'Gamma');
        expect(getCollapsedFolders()).not.toContain('Gamma');
        expect(document.getElementById('projRowContextMenu')).toBeNull();
        expect(picker.isOpen()).toBe(true);
        expect(layout()).toEqual(['[Gamma]', '>Solo', '[Alpha]', '>A1', '[Beta]', '>B1', 'Tail']);
    });

    it('Escape in the new-folder input restores the item without closing the menu or dropdown', () => {
        mount();
        const menu = openMenuFor('Solo');
        menu.querySelector('.projContextFolderNew').click();
        const input = menu.querySelector('input.projContextFolderInput');
        input.value = 'Half';
        key(input, 'Escape');
        expect(document.getElementById('projRowContextMenu')).toBe(menu);
        expect(menu.querySelector('input.projContextFolderInput')).toBeNull();
        expect(menu.querySelector('.projContextFolderNew')).not.toBeNull();
        expect(listLogic.setProjectFolder).not.toHaveBeenCalled();
        expect(picker.isOpen()).toBe(true);

        // With the input gone, Escape closes the menu again as before.
        key(document.body, 'Escape');
        expect(document.getElementById('projRowContextMenu')).toBeNull();
    });

    it('clicking inside the new-folder input does not dismiss the menu or dropdown', () => {
        mount();
        const menu = openMenuFor('Solo');
        menu.querySelector('.projContextFolderNew').click();
        menu.querySelector('input.projContextFolderInput').click();
        expect(document.getElementById('projRowContextMenu')).toBe(menu);
        expect(picker.isOpen()).toBe(true);
    });

    it('a scroll fired by the new-folder input itself keeps the menu and focus', () => {
        mount();
        const menu = openMenuFor('Solo');
        menu.querySelector('.projContextFolderNew').click();
        const input = menu.querySelector('input.projContextFolderInput');
        input.value = 'A folder name long enough to scroll';
        input.dispatchEvent(new Event('scroll'));
        expect(document.getElementById('projRowContextMenu')).toBe(menu);
        expect(menu.querySelector('input.projContextFolderInput')).toBe(input);
        expect(document.activeElement).toBe(input);
    });

    it('a 40-character folder name commits on Enter', () => {
        mount();
        const menu = openMenuFor('Solo');
        menu.querySelector('.projContextFolderNew').click();
        const input = menu.querySelector('input.projContextFolderInput');
        const name = 'abcdefghij'.repeat(4);
        expect(name.length).toBe(40);
        input.value = name;
        input.dispatchEvent(new Event('scroll'));
        expect(document.getElementById('projRowContextMenu')).toBe(menu);
        expect(document.activeElement).toBe(input);
        key(input, 'Enter');
        expect(listLogic.setProjectFolder).toHaveBeenCalledWith('Solo', name);
        expect(document.getElementById('projRowContextMenu')).toBeNull();
        expect(picker.isOpen()).toBe(true);
    });

    it('scrolling the document still closes the menu', () => {
        mount();
        const menu = openMenuFor('Solo');
        expect(menu).not.toBeNull();
        document.dispatchEvent(new Event('scroll'));
        expect(document.getElementById('projRowContextMenu')).toBeNull();
    });

    it('drops collapsed entries for folders that no longer exist on rebuild', () => {
        setFolderCollapsed('Beta', true);
        setFolderCollapsed('Gone', true);
        mount();
        expect(getCollapsedFolders()).toEqual(['Beta']);
        // Beta is collapsed, so B1 has no row; empty it by reassigning from a
        // fresh open, then any rebuild forgets the stale entry.
        picker.close();
        delete state.folders.B1;
        picker.open();
        expect(getCollapsedFolders()).toEqual([]);
    });
});
