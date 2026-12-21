// Folder tree for the sidebar drawer (#sideMa): arranges the existing,
// already-wired #projChild rows into listLogic order and inserts a collapsible
// header before each folder's first member.
//
// The drawer's project rows are persistent elements carrying their own
// listeners (select, rename, drag, long-press), so this module never rebuilds
// them — it re-appends them in order and toggles classes. Headers are plain
// `.sidebarFolderHeader` elements (never `#projChild`), so every existing
// `querySelectorAll('#projChild')` keeps seeing project rows only. Collapse
// state is the same per-device list the desktop dropdown uses (prefs.js), so
// collapsing a folder on one surface shows it collapsed on the other.
// Each header carries a ⋯ button (and a ~500ms long-press) opening a Rename /
// Delete folder menu; folder names are typed into a small dialog.

import { listLogic } from './listLogic.js';
import { getCollapsedFolders, setFolderCollapsed } from './prefs.js';
import { showFolderContextMenu } from './projectMenu.js';
import { showTextPromptModal } from './modals.js';

const HEADER_CLASS = 'sidebarFolderHeader';
const IN_FOLDER_CLASS = 'projChild--inFolder';
const COLLAPSED_ROW_CLASS = 'projChild--folderCollapsed';

function sideMa() {
    return document.getElementById('sideMa');
}

// Attribute selector rather than '#projInput': every row's input shares the
// id, and some selector engines resolve '#id' document-wide before scoping.
function rowName(row) {
    const input = row.querySelector('[id="projInput"]');
    return input ? (input.value || '').trim() : '';
}

function projectRows(container) {
    return Array.prototype.slice.call(container.querySelectorAll('[id="projChild"]'));
}

// Total open todos across a folder's members — the "T" in "N · T".
function folderTotal(members) {
    return members.reduce(function(sum, name) {
        return sum + (listLogic.getProjectIncompleteCount(name) || 0);
    }, 0);
}

function buildHeader(folder, members, collapsed, holdsActive) {
    const header = document.createElement('div');
    header.className = HEADER_CLASS;
    if (collapsed) header.classList.add('collapsed');
    if (holdsActive) header.classList.add('active');
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    header.tabIndex = 0;
    header.dataset.folder = folder;
    header.dataset.members = JSON.stringify(members);

    const chevron = document.createElement('span');
    chevron.className = 'sidebarFolderChevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = collapsed ? '▸' : '▾';

    const label = document.createElement('span');
    label.className = 'sidebarFolderName';
    label.textContent = folder;

    // Rolled-up run spinner: lit by syncSidebarFolderSpinners only while the
    // folder is collapsed and a member row's own spinner is active.
    const spinner = document.createElement('span');
    spinner.className = 'sidebarFolderSpinner';
    spinner.setAttribute('aria-hidden', 'true');

    const count = document.createElement('span');
    count.className = 'sidebarFolderCount';
    count.textContent = members.length + ' · ' + folderTotal(members);

    // ⋯ opens the folder menu. Positioned over the header's right gutter so
    // the count stays aligned with the rows' badges; 44px touch target.
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'sidebarFolderMore';
    more.setAttribute('aria-label', 'Folder actions');
    more.setAttribute('aria-haspopup', 'menu');
    more.textContent = '⋯';

    header.appendChild(chevron);
    header.appendChild(label);
    header.appendChild(spinner);
    header.appendChild(count);
    header.appendChild(more);

    function openMenu(x, y) {
        showFolderContextMenu(x, y, function() {
            renameFolderFlow(folder, members);
        }, function() {
            deleteFolderFlow(folder);
        });
    }

    more.addEventListener('click', function(event) {
        event.preventDefault();
        event.stopPropagation();
        const rect = more.getBoundingClientRect();
        openMenu(rect.left, rect.bottom);
    });
    // Keep Enter/Space on the button from reaching the header's toggle; the
    // button's own click activation opens the menu.
    more.addEventListener('keydown', function(event) {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });

    // Touch long-press (~500ms) on the header opens the same menu; moving
    // more than 10px cancels it, and the tap that follows must not toggle.
    let lpTimer = null;
    let lpStartX = 0;
    let lpStartY = 0;
    let lpFired = false;
    function clearLongPress() {
        if (lpTimer) {
            clearTimeout(lpTimer);
            lpTimer = null;
        }
    }
    header.addEventListener('touchstart', function(event) {
        if (event.touches.length !== 1) return;
        if (event.target && event.target.closest && event.target.closest('.sidebarFolderMore')) return;
        const t = event.touches[0];
        lpStartX = t.clientX;
        lpStartY = t.clientY;
        lpFired = false;
        clearLongPress();
        lpTimer = setTimeout(function() {
            lpTimer = null;
            lpFired = true;
            openMenu(lpStartX, lpStartY);
        }, 500);
    }, { passive: true });
    header.addEventListener('touchmove', function(event) {
        if (!lpTimer) return;
        const t = event.touches[0];
        if (Math.abs(t.clientX - lpStartX) > 10 || Math.abs(t.clientY - lpStartY) > 10) clearLongPress();
    }, { passive: true });
    let suppressClickUntil = 0;
    header.addEventListener('touchend', function(event) {
        clearLongPress();
        if (lpFired) {
            // Suppress the tap that follows a long-press; the time guard
            // covers browsers that still synthesize the click.
            event.preventDefault();
            lpFired = false;
            suppressClickUntil = Date.now() + 400;
        }
    });
    header.addEventListener('touchcancel', clearLongPress);

    function toggle(event) {
        event.preventDefault();
        event.stopPropagation();
        // The click synthesized after a long-press opened the menu.
        if (Date.now() < suppressClickUntil) return;
        setFolderCollapsed(folder, !collapsed);
        syncSidebarFolders();
        if (folderToggleHook) folderToggleHook();
        const container = sideMa();
        if (!container) return;
        const next = Array.prototype.find.call(
            container.querySelectorAll('.' + HEADER_CLASS),
            function(el) { return el.dataset.folder === folder; }
        );
        if (next) next.focus();
    }
    header.addEventListener('click', toggle);
    header.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') toggle(e);
    });
    return header;
}

// Called after a header's collapse toggle so main.js can refresh the mobile
// project header (its stepping order skips collapsed folders). Registered
// through a setter, as setOnboardCreatedHook does, so this module never
// imports main.js.
let folderToggleHook = null;
export function setFolderToggleHook(fn) {
    folderToggleHook = typeof fn === 'function' ? fn : null;
}

// Rename a folder from its header menu: prefill the dialog, rename every
// member through listLogic, and carry the collapsed state to the new name
// (a name matching another folder merges into it, so read the result back).
export function renameFolderFlow(folder, members) {
    return showTextPromptModal({
        title: 'Rename folder',
        label: 'Folder name',
        value: folder,
        placeholder: 'Folder name',
        maxLength: 40,
        confirmLabel: 'Rename',
    }).then(function(next) {
        if (!next || next === folder) return;
        const wasCollapsed = getCollapsedFolders().indexOf(folder) !== -1;
        if (!listLogic.renameProjectFolder(folder, next)) return;
        const first = members && members[0];
        const renamed = (first && listLogic.getProjectFolder(first)) || next;
        setFolderCollapsed(folder, false);
        if (wasCollapsed) setFolderCollapsed(renamed, true);
        syncSidebarFolders();
    });
}

// Dissolve a folder from its header menu: members return to the top level.
// No project or task is removed, so there is no confirmation.
export function deleteFolderFlow(folder) {
    listLogic.clearProjectFolder(folder);
    setFolderCollapsed(folder, false);
    syncSidebarFolders();
}

// Arrange the drawer: reorder rows to listLogic order (unknown rows — the
// blank row being typed — last), drop any previous headers, insert one header
// per folder before its first member, and mark members in-folder / collapsed.
// Idempotent; with no folders the rows are only reordered.
export function syncSidebarFolders() {
    const container = sideMa();
    if (!container) return;

    const rows = projectRows(container);
    const byName = {};
    rows.forEach(function(row) {
        const name = rowName(row);
        if (name && !byName[name]) byName[name] = row;
    });
    const ordered = listLogic.listProjectsArray()
        .map(function(name) { return byName[name]; })
        .filter(Boolean);
    // Rows whose name isn't (yet) a project keep their relative order, last.
    const unknown = rows.filter(function(row) { return ordered.indexOf(row) === -1; });

    Array.prototype.forEach.call(
        container.querySelectorAll('.' + HEADER_CLASS),
        function(h) { if (h.parentNode) h.parentNode.removeChild(h); }
    );

    ordered.concat(unknown).forEach(function(row) {
        row.classList.remove(IN_FOLDER_CLASS, COLLAPSED_ROW_CLASS);
        container.appendChild(row);
    });

    const folders = listLogic.listFolders();
    if (folders.length === 0) return;
    const collapsedList = getCollapsedFolders();
    const rowFor = {};
    ordered.forEach(function(row) { rowFor[rowName(row)] = row; });

    folders.forEach(function(folder) {
        const memberRows = folder.projects
            .map(function(name) { return rowFor[name]; })
            .filter(Boolean);
        if (memberRows.length === 0) return;
        const collapsed = collapsedList.indexOf(folder.name) !== -1;
        const holdsActive = collapsed && memberRows.some(function(row) {
            return row.classList.contains('selectedProject');
        });
        const header = buildHeader(folder.name, folder.projects, collapsed, holdsActive);
        container.insertBefore(header, memberRows[0]);
        memberRows.forEach(function(row) {
            row.classList.add(IN_FOLDER_CLASS);
            if (collapsed) row.classList.add(COLLAPSED_ROW_CLASS);
        });
    });

    syncSidebarFolderSpinners();
}

// Light a collapsed folder header's spinner while any member row's own run
// spinner is active (`.hasRunSpinner`, painted by the drawer's spinner poll —
// hidden rows are still painted). Expanded headers never spin: their member
// rows show their own spinners.
export function syncSidebarFolderSpinners() {
    const container = sideMa();
    if (!container) return;
    const headers = container.querySelectorAll('.' + HEADER_CLASS);
    if (headers.length === 0) return;
    const running = {};
    projectRows(container).forEach(function(row) {
        if (row.classList.contains('hasRunSpinner')) running[rowName(row)] = true;
    });
    Array.prototype.forEach.call(headers, function(header) {
        let members = [];
        try { members = JSON.parse(header.dataset.members || '[]'); } catch (e) { members = []; }
        const active = header.getAttribute('aria-expanded') === 'false' &&
            members.some(function(name) { return running[name]; });
        header.classList.toggle('sidebarFolderHeader--running', active);
    });
}

// Whether a drawer row is hidden inside a collapsed folder — the drawer's
// arrow-key navigation skips these.
export function isRowFolderCollapsed(row) {
    return !!(row && row.classList.contains(COLLAPSED_ROW_CLASS));
}

// The drag helper indexes into the VISIBLE draggable #projChild rows, while
// listLogic.reorderProject indexes into the full project order. Rows hidden
// in a collapsed folder make the two differ, so translate a visible
// (from, to) splice pair into full-order indices by project name. Returns
// the input unchanged when nothing can be resolved.
export function toFullReorderIndices(fromIdx, toIdx) {
    const container = sideMa();
    if (!container) return [fromIdx, toIdx];
    const visible = projectRows(container)
        .filter(function(row) {
            return row.getAttribute('draggable') === 'true' && !isRowFolderCollapsed(row);
        })
        .map(rowName);
    const keys = listLogic.listProjectsArray();
    const moved = visible[fromIdx];
    const fullFrom = keys.indexOf(moved);
    if (!moved || fullFrom === -1) return [fromIdx, toIdx];
    const remaining = visible.filter(function(n) { return n !== moved; });
    const keysWithout = keys.filter(function(n) { return n !== moved; });
    if (remaining.length === 0) return [fromIdx, toIdx];
    let fullTo;
    if (toIdx < remaining.length) {
        fullTo = keysWithout.indexOf(remaining[toIdx]);
    } else {
        const lastIdx = keysWithout.indexOf(remaining[remaining.length - 1]);
        fullTo = lastIdx === -1 ? -1 : lastIdx + 1;
    }
    if (fullTo === -1) return [fromIdx, toIdx];
    return [fullFrom, fullTo];
}
