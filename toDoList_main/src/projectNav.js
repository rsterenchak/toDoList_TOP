// Project stepping order for the mobile title swipe, the prev/next chevrons
// and the "PROJECT n OF m" label: the flat project list minus projects whose
// folder is collapsed, so a collapsed folder hides its projects from stepping
// the same way it hides them from the drawer and dropdown. Pure helpers — the
// caller passes the project list, a folder lookup and the collapsed set.

// Projects in flat order without those in a collapsed folder. `activeName` is
// always kept at its flat position, so the current project is never missing
// from its own rotation and a step from inside a collapsed folder lands on the
// nearest visible neighbour in that direction.
export function visibleProjectNames(projects, getFolder, collapsedFolders, activeName) {
    const list = Array.isArray(projects) ? projects : [];
    const collapsed = Array.isArray(collapsedFolders) ? collapsedFolders : [];
    if (collapsed.length === 0 || typeof getFolder !== 'function') return list.slice();
    return list.filter(function(name) {
        if (activeName && name === activeName) return true;
        const folder = getFolder(name);
        return !folder || collapsed.indexOf(folder) === -1;
    });
}

// Label text and chevron boundaries for the active project within a visible
// list. No active project (or one not in the list) → empty label, both
// chevrons at their stop.
export function projectNavHeaderState(visible, activeName) {
    const list = Array.isArray(visible) ? visible : [];
    const total = list.length;
    const idx = activeName ? list.indexOf(activeName) : -1;
    return {
        idx: idx,
        total: total,
        label: (total > 0 && idx >= 0) ? 'PROJECT ' + (idx + 1) + ' OF ' + total : '',
        atStart: idx <= 0,
        atEnd: idx < 0 || idx >= total - 1,
    };
}

// The project name one step from the active one (dir -1 = previous, +1 =
// next), or null at either end or with no active project.
export function stepProjectName(visible, activeName, dir) {
    const list = Array.isArray(visible) ? visible : [];
    const idx = activeName ? list.indexOf(activeName) : -1;
    if (idx < 0) return null;
    const target = idx + (dir < 0 ? -1 : 1);
    if (target < 0 || target >= list.length) return null;
    return list[target];
}
