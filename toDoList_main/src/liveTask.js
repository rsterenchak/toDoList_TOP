// Finds a task as it is now, for a menu or a row that was drawn earlier. A sync
// replaces every task object and another device can rename or change projects, so
// anything that stays open looks its task up here before it writes.

import { listLogic } from './listLogic.js';


function isSameTask(a, b) {
    return a === b || (!!a && !!b && !!b.id && a.id === b.id);
}

// Where a drawn row's task is now, as `{ item, project }`. A sync replaces the
// item objects and another device can rename the project, both while the row is
// still on screen. `project` is '' for a task that is gone.
export function findLiveTask(item, projectName) {
    const names = [projectName].concat(listLogic.listProjectsArray());
    for (let i = 0; i < names.length; i++) {
        const live = (listLogic.listItems(names[i]) || []).find(function(it) {
            return isSameTask(it, item);
        });
        if (live) return { item: live, project: names[i] };
    }
    return { item: item, project: '' };
}

// The row on screen that shows this task, or null when its project is not open.
export function findDrawnRow(item) {
    return Array.from(document.querySelectorAll('#mainList #toDoChild')).find(function(row) {
        return isSameTask(row.__item, item);
    }) || null;
}
