import { vi, beforeEach, afterEach } from 'vitest';

// Behavioral tests for the sidebar drawer's folder tree (sidebarFolders.js).
// listLogic is mocked so folder membership and order are plain state; prefs.js
// is real, so collapse state round-trips through localStorage under the same
// todoapp_collapsedFolders key the desktop dropdown uses.

const state = vi.hoisted(() => ({
    projects: [],
    folders: {},
    counts: {},
}));

vi.mock('../src/listLogic.js', () => ({
    listLogic: {
        listProjectsArray: () => state.projects.slice(),
        getProjectIncompleteCount: (name) => state.counts[name] || 0,
        listFolders: () => {
            const out = [];
            const byName = {};
            state.projects.forEach((p) => {
                const f = state.folders[p];
                if (!f) return;
                if (!byName[f]) { byName[f] = { name: f, projects: [] }; out.push(byName[f]); }
                byName[f].projects.push(p);
            });
            return out;
        },
    },
}));

import {
    syncSidebarFolders,
    syncSidebarFolderSpinners,
    isRowFolderCollapsed,
    toFullReorderIndices,
    setFolderToggleHook,
} from '../src/sidebarFolders.js';
import { getCollapsedFolders, setFolderCollapsed, COLLAPSED_FOLDERS_KEY } from '../src/prefs.js';

let sideMa;

function makeRow(name) {
    const row = document.createElement('div');
    row.id = 'projChild';
    row.classList.add('unselectedProject');
    row.setAttribute('draggable', name ? 'true' : 'false');
    const input = document.createElement('input');
    input.id = 'projInput';
    input.value = name;
    row.appendChild(input);
    return row;
}

// Mount rows in the given DOM order (which may differ from state.projects).
function mount(domOrder) {
    sideMa = document.createElement('div');
    sideMa.id = 'sideMa';
    domOrder.forEach((n) => sideMa.appendChild(makeRow(n)));
    document.body.appendChild(sideMa);
}

function rowOf(name) {
    return Array.from(sideMa.querySelectorAll('[id="projChild"]'))
        .find((r) => r.querySelector('[id="projInput"]').value === name);
}

// Sequence of the drawer's children: "[F:name]" for headers, names for rows.
function layout() {
    return Array.from(sideMa.children).map((el) => {
        if (el.classList.contains('sidebarFolderHeader')) return '[F:' + el.dataset.folder + ']';
        return el.querySelector('[id="projInput"]').value || '(blank)';
    });
}

function headers() {
    return Array.from(sideMa.querySelectorAll('.sidebarFolderHeader'));
}

beforeEach(() => {
    localStorage.removeItem(COLLAPSED_FOLDERS_KEY);
    state.projects = [];
    state.folders = {};
    state.counts = {};
});

afterEach(() => {
    document.body.innerHTML = '';
});

describe('syncSidebarFolders — no folders', () => {
    it('leaves the drawer DOM unchanged when rows already match the order', () => {
        state.projects = ['A', 'B', 'C'];
        mount(['A', 'B', 'C']);
        const before = sideMa.innerHTML;
        syncSidebarFolders();
        expect(sideMa.innerHTML).toBe(before);
        expect(headers()).toHaveLength(0);
    });

    it('reorders existing rows to the listLogic order without rebuilding them', () => {
        state.projects = ['A', 'B', 'C'];
        mount(['C', 'A', 'B']);
        const rowA = rowOf('A');
        syncSidebarFolders();
        expect(layout()).toEqual(['A', 'B', 'C']);
        expect(rowOf('A')).toBe(rowA);
    });

    it('keeps a row whose name is not a project yet last', () => {
        state.projects = ['A', 'B'];
        mount(['', 'B', 'A']);
        syncSidebarFolders();
        expect(layout()).toEqual(['A', 'B', '(blank)']);
    });
});

describe('syncSidebarFolders — headers', () => {
    beforeEach(() => {
        state.projects = ['Loose', 'W1', 'W2', 'H1'];
        state.folders = { W1: 'Work', W2: 'Work', H1: 'Home' };
        state.counts = { W1: 2, W2: 3, H1: 1 };
    });

    it('inserts one header before each folder\'s first member', () => {
        mount(['H1', 'W2', 'Loose', 'W1']);
        syncSidebarFolders();
        expect(layout()).toEqual(['Loose', '[F:Work]', 'W1', 'W2', '[F:Home]', 'H1']);
    });

    it('shows chevron, name and "N · T" with button semantics', () => {
        mount(['Loose', 'W1', 'W2', 'H1']);
        syncSidebarFolders();
        const work = headers()[0];
        expect(work.getAttribute('role')).toBe('button');
        expect(work.getAttribute('aria-expanded')).toBe('true');
        expect(work.tabIndex).toBe(0);
        expect(work.querySelector('.sidebarFolderChevron').textContent).toBe('▾');
        expect(work.querySelector('.sidebarFolderName').textContent).toBe('Work');
        expect(work.querySelector('.sidebarFolderCount').textContent).toBe('2 · 5');
    });

    it('marks members in-folder and leaves loose projects alone', () => {
        mount(['Loose', 'W1', 'W2', 'H1']);
        syncSidebarFolders();
        expect(rowOf('W1').classList.contains('projChild--inFolder')).toBe(true);
        expect(rowOf('H1').classList.contains('projChild--inFolder')).toBe(true);
        expect(rowOf('Loose').classList.contains('projChild--inFolder')).toBe(false);
    });

    it('a repeated sync leaves exactly one header per folder', () => {
        mount(['Loose', 'W1', 'W2', 'H1']);
        syncSidebarFolders();
        syncSidebarFolders();
        syncSidebarFolders();
        expect(headers().map((h) => h.dataset.folder)).toEqual(['Work', 'Home']);
    });

    it('removes a header once its folder is gone', () => {
        mount(['Loose', 'W1', 'W2', 'H1']);
        syncSidebarFolders();
        state.folders = { W1: 'Work', W2: 'Work' };
        syncSidebarFolders();
        expect(layout()).toEqual(['Loose', '[F:Work]', 'W1', 'W2', 'H1']);
        expect(rowOf('H1').classList.contains('projChild--inFolder')).toBe(false);
    });

    it('header queries never match #projChild', () => {
        mount(['Loose', 'W1', 'W2', 'H1']);
        syncSidebarFolders();
        expect(sideMa.querySelectorAll('[id="projChild"]')).toHaveLength(4);
    });
});

describe('syncSidebarFolders — collapse', () => {
    beforeEach(() => {
        state.projects = ['Loose', 'W1', 'W2'];
        state.folders = { W1: 'Work', W2: 'Work' };
    });

    it('hides a collapsed folder\'s members via the shared pref', () => {
        setFolderCollapsed('Work', true);
        mount(['Loose', 'W1', 'W2']);
        syncSidebarFolders();
        const h = headers()[0];
        expect(h.getAttribute('aria-expanded')).toBe('false');
        expect(h.querySelector('.sidebarFolderChevron').textContent).toBe('▸');
        expect(isRowFolderCollapsed(rowOf('W1'))).toBe(true);
        expect(isRowFolderCollapsed(rowOf('W2'))).toBe(true);
        expect(isRowFolderCollapsed(rowOf('Loose'))).toBe(false);
    });

    it('tapping the header toggles collapse and persists it', () => {
        mount(['Loose', 'W1', 'W2']);
        syncSidebarFolders();
        headers()[0].click();
        expect(getCollapsedFolders()).toEqual(['Work']);
        expect(isRowFolderCollapsed(rowOf('W1'))).toBe(true);
        expect(headers()).toHaveLength(1);
        expect(document.activeElement).toBe(headers()[0]);
        headers()[0].click();
        expect(getCollapsedFolders()).toEqual([]);
        expect(isRowFolderCollapsed(rowOf('W1'))).toBe(false);
    });

    it('a header toggle runs the registered refresh hook after the collapse is saved', () => {
        // main.js registers the mobile header refresh here so the chevrons,
        // swipe and "PROJECT n OF m" label pick up the new stepping order.
        mount(['Loose', 'W1', 'W2']);
        syncSidebarFolders();
        const seen = [];
        setFolderToggleHook(() => seen.push(getCollapsedFolders().slice()));
        try {
            headers()[0].click();
            headers()[0].click();
        } finally {
            setFolderToggleHook(null);
        }
        expect(seen).toEqual([['Work'], []]);
    });

    it('Enter and Space toggle the header', () => {
        mount(['Loose', 'W1', 'W2']);
        syncSidebarFolders();
        headers()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(getCollapsedFolders()).toEqual(['Work']);
        headers()[0].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        expect(getCollapsedFolders()).toEqual([]);
    });

    it('a collapsed folder holding the selected project carries the active stripe', () => {
        setFolderCollapsed('Work', true);
        mount(['Loose', 'W1', 'W2']);
        rowOf('W2').classList.replace('unselectedProject', 'selectedProject');
        syncSidebarFolders();
        expect(headers()[0].classList.contains('active')).toBe(true);
    });

    it('an expanded folder holding the selected project has no stripe', () => {
        mount(['Loose', 'W1', 'W2']);
        rowOf('W2').classList.replace('unselectedProject', 'selectedProject');
        syncSidebarFolders();
        expect(headers()[0].classList.contains('active')).toBe(false);
    });
});

describe('syncSidebarFolderSpinners', () => {
    beforeEach(() => {
        state.projects = ['W1', 'W2'];
        state.folders = { W1: 'Work', W2: 'Work' };
    });

    it('lights a collapsed header while any member row spins', () => {
        setFolderCollapsed('Work', true);
        mount(['W1', 'W2']);
        syncSidebarFolders();
        expect(headers()[0].classList.contains('sidebarFolderHeader--running')).toBe(false);
        rowOf('W2').classList.add('hasRunSpinner');
        syncSidebarFolderSpinners();
        expect(headers()[0].classList.contains('sidebarFolderHeader--running')).toBe(true);
        rowOf('W2').classList.remove('hasRunSpinner');
        syncSidebarFolderSpinners();
        expect(headers()[0].classList.contains('sidebarFolderHeader--running')).toBe(false);
    });

    it('never lights an expanded header', () => {
        mount(['W1', 'W2']);
        syncSidebarFolders();
        rowOf('W1').classList.add('hasRunSpinner');
        syncSidebarFolderSpinners();
        expect(headers()[0].classList.contains('sidebarFolderHeader--running')).toBe(false);
    });
});

describe('toFullReorderIndices', () => {
    it('is the identity when nothing is hidden', () => {
        state.projects = ['A', 'B', 'C', 'D'];
        mount(['A', 'B', 'C', 'D']);
        syncSidebarFolders();
        expect(toFullReorderIndices(0, 2)).toEqual([0, 2]);
        expect(toFullReorderIndices(3, 0)).toEqual([3, 0]);
        expect(toFullReorderIndices(1, 3)).toEqual([1, 3]);
    });

    it('maps visible indices past a collapsed folder onto the full order', () => {
        state.projects = ['A', 'W1', 'W2', 'B', 'C'];
        state.folders = { W1: 'Work', W2: 'Work' };
        setFolderCollapsed('Work', true);
        mount(['A', 'W1', 'W2', 'B', 'C']);
        syncSidebarFolders();
        // Visible: A, B, C. Drag C (visible 2) to the top (visible 0).
        expect(toFullReorderIndices(2, 0)).toEqual([4, 0]);
        // Drag A (visible 0) to the end (visible 2) → after C.
        expect(toFullReorderIndices(0, 2)).toEqual([0, 4]);
        // Drag C to just before B (visible 1) → full index of B.
        expect(toFullReorderIndices(2, 1)).toEqual([4, 3]);
    });
});
