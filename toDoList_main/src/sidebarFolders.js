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

import { listLogic } from './listLogic.js';
import { getCollapsedFolders, setFolderCollapsed } from './prefs.js';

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

    header.appendChild(chevron);
    header.appendChild(label);
    header.appendChild(spinner);
    header.appendChild(count);

    function toggle(event) {
        event.preventDefault();
        event.stopPropagation();
        setFolderCollapsed(folder, !collapsed);
        syncSidebarFolders();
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
