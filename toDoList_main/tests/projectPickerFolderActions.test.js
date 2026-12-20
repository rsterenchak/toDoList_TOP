import { vi, beforeEach, afterEach } from 'vitest';

// Behavioral tests for the folder-header ⋯ menu (Rename folder / Delete
// folder), its inline rename, and the project-row ⋯ button in the desktop
// project dropdown (projectPicker.js). listLogic is mocked with a tiny
// in-memory folder model; prefs.js is real so collapse state round-trips
// through localStorage. main.js's two document-level dropdown dismissers
// (outside click, Escape) are mirrored here.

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
            renameProjectFolder: vi.fn((oldName, newName) => {
                const v = typeof newName === 'string' ? newName.trim().slice(0, 40) : '';
                if (!v) return false;
                Object.keys(state.folders).forEach((n) => {
                    if (state.folders[n] === oldName) state.folders[n] = v;
                });
                pack();
                return true;
            }),
            clearProjectFolder: vi.fn((name) => {
                Object.keys(state.folders).forEach((n) => {
                    if (state.folders[n] === name) delete state.folders[n];
                });
                pack();
                return true;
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
let navigate;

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
        navigateToProjectByIndex: (navigate = vi.fn()),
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

function headerFor(folder) {
    return Array.prototype.find.call(
        dropdown.querySelectorAll('.projectPickerFolder'),
        (el) => el.dataset.folder === folder
    );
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

function key(target, k) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
}

function menu() {
    return document.getElementById('projRowContextMenu');
}

function openFolderMenu(folder) {
    headerFor(folder).querySelector('.projectPickerRowMore').click();
    return menu();
}

function startRename(folder) {
    openFolderMenu(folder).querySelector('.projFolderRenameItem').click();
    return headerFor(folder).querySelector('input.projectPickerFolderRenameInput');
}

beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    vi.clearAllMocks();
    state.projects = ['Solo', 'A1', 'A2', 'B1', 'Tail'];
    state.folders = { A1: 'Alpha', A2: 'Alpha', B1: 'Beta' };
});

afterEach(() => {
    if (picker && picker.isOpen()) picker.close();
    document.removeEventListener('click', docClick);
    document.removeEventListener('keydown', docEscape, true);
});

describe('folder header ⋯ menu', () => {
    it('renders an always-present ⋯ after the count, labelled "Folder actions"', () => {
        mount();
        const header = headerFor('Alpha');
        const more = header.querySelector('.projectPickerRowMore');
        expect(more).not.toBeNull();
        expect(more.tagName).toBe('BUTTON');
        expect(more.getAttribute('aria-label')).toBe('Folder actions');
        expect(header.lastElementChild).toBe(more);
        expect(more.previousElementSibling.classList.contains('projectPickerFolderCount')).toBe(true);
    });

    it('⋯ opens Rename / Delete without toggling collapse', () => {
        mount();
        const m = openFolderMenu('Alpha');
        expect(m).not.toBeNull();
        expect(Array.prototype.map.call(m.children, (el) => el.textContent))
            .toEqual(['Rename folder', 'Delete folder (keeps projects)']);
        expect(getCollapsedFolders()).not.toContain('Alpha');
        expect(headerFor('Alpha').getAttribute('aria-expanded')).toBe('true');
        expect(picker.isOpen()).toBe(true);
    });

    it('Enter on the ⋯ does not toggle collapse', () => {
        mount();
        key(headerFor('Alpha').querySelector('.projectPickerRowMore'), 'Enter');
        expect(getCollapsedFolders()).not.toContain('Alpha');
    });

    it('right-click on the header opens the folder menu at the pointer', () => {
        mount();
        headerFor('Beta').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }));
        const m = menu();
        expect(m.querySelector('.projFolderRenameItem')).not.toBeNull();
        expect(m.style.left).toBe('30px');
        expect(m.style.top).toBe('40px');
        expect(getCollapsedFolders()).not.toContain('Beta');
    });

    it('a ~500ms long-press on the header opens the folder menu', () => {
        vi.useFakeTimers();
        try {
            mount();
            const header = headerFor('Alpha');
            const touch = { clientX: 12, clientY: 14 };
            header.dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [touch] }));
            vi.advanceTimersByTime(499);
            expect(menu()).toBeNull();
            vi.advanceTimersByTime(2);
            expect(menu().querySelector('.projFolderDeleteItem')).not.toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('closes on Escape and on an outside click', () => {
        mount();
        openFolderMenu('Alpha');
        key(document, 'Escape');
        expect(menu()).toBeNull();
        openFolderMenu('Alpha');
        document.body.click();
        expect(menu()).toBeNull();
    });
});

describe('folder rename', () => {
    it('swaps the name for a prefilled, selected input (maxlength 40)', () => {
        mount();
        const input = startRename('Alpha');
        expect(input).not.toBeNull();
        expect(input.value).toBe('Alpha');
        expect(input.maxLength).toBe(40);
        expect(document.activeElement).toBe(input);
        expect(input.selectionStart).toBe(0);
        expect(input.selectionEnd).toBe(5);
        expect(menu()).toBeNull();
        expect(headerFor('Alpha').querySelector('.projectPickerFolderName').style.display).toBe('none');
        expect(picker.isOpen()).toBe(true);
    });

    it('Enter commits through renameProjectFolder and rebuilds the list', () => {
        mount();
        const input = startRename('Alpha');
        input.value = 'Work';
        key(input, 'Enter');
        expect(listLogic.renameProjectFolder).toHaveBeenCalledWith('Alpha', 'Work');
        expect(picker.isOpen()).toBe(true);
        expect(layout()).toEqual(['Solo', '[Work]', '>A1', '>A2', '[Beta]', '>B1', 'Tail']);
    });

    it('blur commits', async () => {
        mount();
        const input = startRename('Beta');
        input.value = 'Gamma';
        input.blur();
        await new Promise((r) => setTimeout(r, 0));
        expect(listLogic.renameProjectFolder).toHaveBeenCalledWith('Beta', 'Gamma');
        expect(headerFor('Gamma')).toBeTruthy();
    });

    it('Escape cancels the rename and keeps the dropdown open', async () => {
        mount();
        const input = startRename('Alpha');
        input.value = 'Nope';
        key(input, 'Escape');
        await new Promise((r) => setTimeout(r, 0));
        expect(listLogic.renameProjectFolder).not.toHaveBeenCalled();
        expect(picker.isOpen()).toBe(true);
        const header = headerFor('Alpha');
        expect(header.querySelector('input')).toBeNull();
        expect(header.classList.contains('editing')).toBe(false);
        expect(header.querySelector('.projectPickerFolderName').style.display).toBe('');
    });

    it('typing Space or clicking in the input does not toggle collapse', () => {
        mount();
        const input = startRename('Alpha');
        key(input, ' ');
        input.click();
        expect(getCollapsedFolders()).not.toContain('Alpha');
        expect(headerFor('Alpha').querySelector('input')).toBe(input);
    });

    it('carries a collapsed state to the new name', () => {
        setFolderCollapsed('Alpha', true);
        mount();
        const input = startRename('Alpha');
        input.value = 'Work';
        key(input, 'Enter');
        const collapsed = getCollapsedFolders();
        expect(collapsed).toContain('Work');
        expect(collapsed).not.toContain('Alpha');
        expect(headerFor('Work').getAttribute('aria-expanded')).toBe('false');
        expect(layout()).toEqual(['Solo', '[Work]', '[Beta]', '>B1', 'Tail']);
    });

    it('an expanded folder stays expanded under its new name', () => {
        mount();
        const input = startRename('Alpha');
        input.value = 'Work';
        key(input, 'Enter');
        expect(getCollapsedFolders()).not.toContain('Work');
        expect(headerFor('Work').getAttribute('aria-expanded')).toBe('true');
    });
});

describe('folder delete', () => {
    it('returns members to the top level, no confirmation, dropdown stays open', () => {
        mount();
        openFolderMenu('Alpha').querySelector('.projFolderDeleteItem').click();
        expect(listLogic.clearProjectFolder).toHaveBeenCalledWith('Alpha');
        expect(menu()).toBeNull();
        expect(picker.isOpen()).toBe(true);
        expect(layout()).toEqual(['Solo', 'A1', 'A2', '[Beta]', '>B1', 'Tail']);
        expect(state.projects).toEqual(['Solo', 'A1', 'A2', 'B1', 'Tail']);
    });
});

describe('project row ⋯ button', () => {
    it('sits before the count with an aria-label', () => {
        mount();
        const row = rowFor('Tail');
        const more = row.querySelector('.projectPickerRowMore');
        expect(more).not.toBeNull();
        expect(more.tagName).toBe('BUTTON');
        expect(more.getAttribute('aria-label')).toBe('Project actions');
        expect(more.nextElementSibling.classList.contains('projectPickerCount')).toBe(true);
    });

    it('opens the project row menu without selecting the project', () => {
        mount();
        rowFor('Tail').querySelector('.projectPickerRowMore').click();
        const m = menu();
        expect(m).not.toBeNull();
        expect(m.classList.contains('projFolderContextMenu')).toBe(false);
        expect(m.querySelector('.projContextFolderNew')).not.toBeNull();
        expect(navigate).not.toHaveBeenCalled();
        expect(picker.isOpen()).toBe(true);
    });
});
