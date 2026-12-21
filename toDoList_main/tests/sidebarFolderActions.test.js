import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Folder actions in the sidebar drawer: the one-field naming dialog
// (showTextPromptModal), the project menu's FOLDER section
// (showProjectContextMenu + attachProjectContextMenu), and the folder header's
// ⋯ / long-press menu with Rename and Delete (showFolderContextMenu +
// sidebarFolders.js). listLogic and prefs.js are real, so folder membership
// and the todoapp_collapsedFolders collapse state round-trip for real.

import { listLogic } from '../src/listLogic.js';
import { showTextPromptModal } from '../src/modals.js';
import {
    showProjectContextMenu,
    showFolderContextMenu,
    hideProjectContextMenu,
} from '../src/projectMenu.js';
import { attachProjectContextMenu } from '../src/projectRow.js';
import { syncSidebarFolders } from '../src/sidebarFolders.js';
import { getCollapsedFolders, setFolderCollapsed, COLLAPSED_FOLDERS_KEY } from '../src/prefs.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
async function flush(n = 4) { for (let i = 0; i < n; i++) await tick(); }

const PROJECTS = ['Alpha', 'Beta', 'Gamma'];

let sideMa;

function makeRow(name) {
    const row = document.createElement('div');
    row.id = 'projChild';
    row.setAttribute('draggable', 'true');
    const input = document.createElement('input');
    input.id = 'projInput';
    input.value = name;
    row.appendChild(input);
    attachProjectContextMenu(row, input);
    return row;
}

function rowOf(name) {
    return Array.from(sideMa.querySelectorAll('[id="projChild"]'))
        .find((r) => r.querySelector('[id="projInput"]').value === name);
}

function headerOf(folder) {
    return Array.from(sideMa.querySelectorAll('.sidebarFolderHeader'))
        .find((h) => h.dataset.folder === folder);
}

// Drawer children as "[F:name]" for headers and project names for rows.
function layout() {
    return Array.from(sideMa.children).map((el) => {
        if (el.classList.contains('sidebarFolderHeader')) return '[F:' + el.dataset.folder + ']';
        return el.querySelector('[id="projInput"]').value;
    });
}

function menuItems() {
    const menu = document.getElementById('projContextMenu');
    return menu ? Array.from(menu.querySelectorAll('.projContextMenuItem')) : [];
}

function itemByText(text) {
    return menuItems().find((el) => el.textContent.replace('✓', '').trim() === text);
}

function rightClick(el) {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
}

function promptInput() { return document.querySelector('#textPromptModal .textPromptInput'); }
function promptConfirm() { return document.querySelector('#textPromptModal .textPromptConfirm'); }

function typeAndConfirm(text) {
    promptInput().value = text;
    promptConfirm().click();
}

beforeEach(() => {
    localStorage.removeItem(COLLAPSED_FOLDERS_KEY);
    listLogic.listProjectsArray().slice().forEach((n) => listLogic.removeProject(n));
    PROJECTS.forEach((n) => listLogic.addProject(n));
    sideMa = document.createElement('div');
    sideMa.id = 'sideMa';
    PROJECTS.forEach((n) => sideMa.appendChild(makeRow(n)));
    document.body.appendChild(sideMa);
});

afterEach(() => {
    hideProjectContextMenu();
    document.body.innerHTML = '';
    PROJECTS.forEach((n) => listLogic.removeProject(n));
    localStorage.removeItem(COLLAPSED_FOLDERS_KEY);
    vi.useRealTimers();
});

describe('showTextPromptModal', () => {
    it('opens with the value focused and selected, 16px-safe input, and resolves the trimmed text on confirm', async () => {
        const p = showTextPromptModal({ title: 'Rename folder', label: 'Folder name', value: 'Work', maxLength: 40, confirmLabel: 'Rename' });
        const input = promptInput();
        expect(input).not.toBeNull();
        expect(document.activeElement).toBe(input);
        expect(input.value).toBe('Work');
        expect(input.maxLength).toBe(40);
        expect(promptConfirm().textContent).toBe('Rename');
        expect(document.querySelector('#textPromptModal .textPromptTitle').textContent).toBe('Rename folder');
        typeAndConfirm('  Home  ');
        await expect(p).resolves.toBe('Home');
        expect(document.getElementById('textPromptModalBackdrop')).toBeNull();
    });

    it('confirms on Enter', async () => {
        const p = showTextPromptModal({ title: 'New folder' });
        promptInput().value = 'Errands';
        promptInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await expect(p).resolves.toBe('Errands');
    });

    it('keeps the dialog open on a blank value', async () => {
        let settled = false;
        showTextPromptModal({ title: 'New folder' }).then(() => { settled = true; });
        typeAndConfirm('   ');
        promptInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await flush();
        expect(settled).toBe(false);
        expect(document.getElementById('textPromptModalBackdrop')).not.toBeNull();
    });

    it('resolves null on Cancel, the close button, the backdrop and Escape', async () => {
        let p = showTextPromptModal({ title: 'x' });
        document.querySelector('#textPromptModal .textPromptCancel').click();
        await expect(p).resolves.toBeNull();

        p = showTextPromptModal({ title: 'x' });
        document.querySelector('#textPromptModal .textPromptClose').click();
        await expect(p).resolves.toBeNull();

        p = showTextPromptModal({ title: 'x' });
        const backdrop = document.getElementById('textPromptModalBackdrop');
        backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await expect(p).resolves.toBeNull();

        p = showTextPromptModal({ title: 'x', value: 'typed' });
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await expect(p).resolves.toBeNull();
        expect(document.getElementById('textPromptModalBackdrop')).toBeNull();
    });
});

describe('project menu FOLDER section', () => {
    it('with no folders shows the FOLDER label and only "New folder…", between the colour picker and Delete', () => {
        rightClick(rowOf('Alpha'));
        const menu = document.getElementById('projContextMenu');
        const label = menu.querySelector('.projContextMenuLabel');
        expect(label.textContent).toBe('FOLDER');
        expect(menu.querySelectorAll('.projContextFolderItem').length).toBe(0);
        expect(itemByText('No folder')).toBeUndefined();
        expect(itemByText('New folder…')).toBeDefined();
        const children = Array.from(menu.children);
        const picker = menu.querySelector('.projContextColorPicker');
        const del = menu.querySelector('.projContextMenuItem.danger');
        expect(children.indexOf(label)).toBeGreaterThan(children.indexOf(picker));
        expect(children.indexOf(label)).toBeLessThan(children.indexOf(del));
    });

    it('lists folders with a ✓ on the current one, "No folder" only when in one, and joins arrow-key nav', () => {
        listLogic.setProjectFolder('Alpha', 'Work');
        listLogic.setProjectFolder('Beta', 'Home');
        rightClick(rowOf('Alpha'));
        const folders = Array.from(document.querySelectorAll('#projContextMenu .projContextFolderItem'));
        expect(folders.map((f) => f.dataset.folder)).toEqual(['Work', 'Home']);
        expect(folders[0].querySelector('.projContextFolderCheck')).not.toBeNull();
        expect(folders[1].querySelector('.projContextFolderCheck')).toBeNull();
        expect(itemByText('No folder')).toBeDefined();

        // ArrowUp from the first item wraps to Delete; once more lands on "New folder…".
        const menu = document.getElementById('projContextMenu');
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        expect(document.activeElement.textContent).toBe('New folder…');
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        expect(document.activeElement.textContent).toBe('No folder');
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        expect(document.activeElement.dataset.folder).toBe('Home');

        hideProjectContextMenu();
        rightClick(rowOf('Gamma'));
        expect(itemByText('No folder')).toBeUndefined();
    });

    it('each item closes the menu, then calls back', () => {
        const onSelect = vi.fn();
        const onNew = vi.fn();
        const ctx = { current: 'Work', folders: [{ name: 'Work', projects: ['Alpha'] }], onSelect, onNew };
        const open = () => showProjectContextMenu(0, 0, () => {}, () => {}, null, null, ctx);

        open();
        onSelect.mockImplementation(() => expect(document.getElementById('projContextMenu')).toBeNull());
        itemByText('Work').click();
        expect(onSelect).toHaveBeenLastCalledWith('Work');

        open();
        itemByText('No folder').click();
        expect(onSelect).toHaveBeenLastCalledWith(null);

        open();
        onNew.mockImplementation(() => expect(document.getElementById('projContextMenu')).toBeNull());
        itemByText('New folder…').click();
        expect(onNew).toHaveBeenCalledTimes(1);
    });

    it('assigning and clearing a folder updates listLogic and the drawer tree', () => {
        listLogic.setProjectFolder('Gamma', 'Work');
        syncSidebarFolders();
        rightClick(rowOf('Alpha'));
        itemByText('Work').click();
        expect(listLogic.getProjectFolder('Alpha')).toBe('Work');
        expect(layout()).toEqual(['[F:Work]', 'Alpha', 'Gamma', 'Beta']);

        rightClick(rowOf('Alpha'));
        itemByText('No folder').click();
        expect(listLogic.getProjectFolder('Alpha')).toBeNull();
        expect(layout().filter((x) => x === 'Alpha').length).toBe(1);
        expect(headerOf('Work').nextElementSibling).toBe(rowOf('Gamma'));
    });

    it('choosing the current folder does nothing', () => {
        listLogic.setProjectFolder('Alpha', 'Work');
        const spy = vi.spyOn(listLogic, 'setProjectFolder');
        rightClick(rowOf('Alpha'));
        itemByText('Work').click();
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    it('"New folder…" opens the dialog and assigns the typed folder, expanded', async () => {
        setFolderCollapsed('Errands', true);
        rightClick(rowOf('Beta'));
        itemByText('New folder…').click();
        expect(document.querySelector('#textPromptModal .textPromptTitle').textContent).toBe('New folder');
        expect(promptInput().maxLength).toBe(40);
        typeAndConfirm('Errands');
        await flush();
        expect(listLogic.getProjectFolder('Beta')).toBe('Errands');
        expect(getCollapsedFolders()).not.toContain('Errands');
        expect(layout()).toEqual(['Alpha', '[F:Errands]', 'Beta', 'Gamma']);
    });

    it('cancelling "New folder…" changes nothing', async () => {
        rightClick(rowOf('Beta'));
        itemByText('New folder…').click();
        document.querySelector('#textPromptModal .textPromptCancel').click();
        await flush();
        expect(listLogic.getProjectFolder('Beta')).toBeNull();
        expect(sideMa.querySelector('.sidebarFolderHeader')).toBeNull();
    });
});

describe('folder header ⋯ menu', () => {
    beforeEach(() => {
        listLogic.setProjectFolder('Alpha', 'Work');
        listLogic.setProjectFolder('Beta', 'Work');
        syncSidebarFolders();
    });

    it('renders a ⋯ button after the count with a label', () => {
        const header = headerOf('Work');
        const more = header.querySelector('.sidebarFolderMore');
        expect(more.getAttribute('aria-label')).toBe('Folder actions');
        expect(more.previousElementSibling.className).toBe('sidebarFolderCount');
    });

    it('tapping ⋯ opens Rename / Delete without toggling collapse', () => {
        headerOf('Work').querySelector('.sidebarFolderMore').click();
        expect(getCollapsedFolders()).not.toContain('Work');
        expect(headerOf('Work').getAttribute('aria-expanded')).toBe('true');
        const menu = document.getElementById('projContextMenu');
        expect(menu.getAttribute('aria-label')).toBe('Folder actions');
        expect(menuItems().map((el) => el.textContent)).toEqual(['Rename folder', 'Delete folder (keeps projects)']);
    });

    it('Enter on ⋯ does not toggle the header', () => {
        const more = headerOf('Work').querySelector('.sidebarFolderMore');
        more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(getCollapsedFolders()).not.toContain('Work');
    });

    it('long-press on the header opens the menu, and the tap that follows does not toggle', () => {
        vi.useFakeTimers();
        const header = headerOf('Work');
        const touch = { clientX: 20, clientY: 20 };
        header.dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [touch] }));
        vi.advanceTimersByTime(520);
        expect(document.getElementById('projContextMenu')).not.toBeNull();
        header.dispatchEvent(Object.assign(new Event('touchend', { bubbles: true, cancelable: true }), { touches: [] }));
        header.click();
        expect(getCollapsedFolders()).not.toContain('Work');
    });

    it('a long-press that moves more than 10px is cancelled', () => {
        vi.useFakeTimers();
        const header = headerOf('Work');
        header.dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [{ clientX: 20, clientY: 20 }] }));
        header.dispatchEvent(Object.assign(new Event('touchmove', { bubbles: true }), { touches: [{ clientX: 20, clientY: 40 }] }));
        vi.advanceTimersByTime(600);
        expect(document.getElementById('projContextMenu')).toBeNull();
    });

    it('the menu callbacks close it first, then run', () => {
        const onRename = vi.fn(() => expect(document.getElementById('projContextMenu')).toBeNull());
        const onDelete = vi.fn(() => expect(document.getElementById('projContextMenu')).toBeNull());
        showFolderContextMenu(0, 0, onRename, onDelete);
        itemByText('Rename folder').click();
        expect(onRename).toHaveBeenCalledTimes(1);
        showFolderContextMenu(0, 0, onRename, onDelete);
        itemByText('Delete folder (keeps projects)').click();
        expect(onDelete).toHaveBeenCalledTimes(1);
    });

    it('closes on Escape and outside click', () => {
        showFolderContextMenu(0, 0, () => {}, () => {});
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.getElementById('projContextMenu')).toBeNull();
        showFolderContextMenu(0, 0, () => {}, () => {});
        document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(document.getElementById('projContextMenu')).toBeNull();
    });

    it('Rename prefills the name, renames every member and carries the collapsed state', async () => {
        setFolderCollapsed('Work', true);
        syncSidebarFolders();
        headerOf('Work').querySelector('.sidebarFolderMore').click();
        itemByText('Rename folder').click();
        expect(promptInput().value).toBe('Work');
        typeAndConfirm('Office');
        await flush();
        expect(listLogic.getProjectFolder('Alpha')).toBe('Office');
        expect(listLogic.getProjectFolder('Beta')).toBe('Office');
        expect(getCollapsedFolders()).toEqual(['Office']);
        expect(headerOf('Work')).toBeUndefined();
        expect(headerOf('Office').getAttribute('aria-expanded')).toBe('false');
    });

    it('cancelling Rename changes nothing', async () => {
        headerOf('Work').querySelector('.sidebarFolderMore').click();
        itemByText('Rename folder').click();
        document.querySelector('#textPromptModal .textPromptCancel').click();
        await flush();
        expect(listLogic.getProjectFolder('Alpha')).toBe('Work');
        expect(headerOf('Work')).toBeDefined();
    });

    it('Delete returns members to the top level with no confirmation and keeps every project', () => {
        headerOf('Work').querySelector('.sidebarFolderMore').click();
        itemByText('Delete folder (keeps projects)').click();
        expect(document.getElementById('confirmModalBackdrop')).toBeNull();
        expect(listLogic.getProjectFolder('Alpha')).toBeNull();
        expect(listLogic.getProjectFolder('Beta')).toBeNull();
        expect(listLogic.listProjectsArray()).toEqual(expect.arrayContaining(PROJECTS));
        expect(sideMa.querySelector('.sidebarFolderHeader')).toBeNull();
        expect(rowOf('Alpha').classList.contains('projChild--inFolder')).toBe(false);
        expect(layout()).toEqual(['Alpha', 'Beta', 'Gamma']);
    });
});
