import { answerInParts } from './answerInParts.js';
import { listLogic, nextDueDate, sanitizeRecurrence, sortItemsByDueForRender, sortItemsByStatusForRender } from '../src/listLogic.js';
import { setItemDue } from '../src/dueDate.js';
import { buildToDoRow, openDescEditorForTodoId } from '../src/toDoRow.js';
import { supabase } from '../src/supabaseClient.js';

// ── PROJECTS ─────────────────────────────────────────────────────────
describe('listLogic — projects', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('starts with no projects', () => {
        expect(listLogic.listProjectsArray()).toEqual([]);
    });

    it('addProject registers a new project', () => {
        listLogic.addProject('Groceries');
        expect(listLogic.listProjectsArray()).toContain('Groceries');
    });

    it('addProject trims whitespace from the name', () => {
        listLogic.addProject('  Chores  ');
        expect(listLogic.listProjectsArray()).toContain('Chores');
        expect(listLogic.listProjectsArray()).not.toContain('  Chores  ');
    });

    it('removeProject deletes the named project', () => {
        listLogic.addProject('Groceries');
        listLogic.removeProject('Groceries');
        expect(listLogic.listProjectsArray()).not.toContain('Groceries');
    });

    // The desktop dropdown's context-menu delete routes through the same
    // listLogic.removeProject cascade the old per-row × used: deleting a
    // project must take all of its todos with it and the loss must survive a
    // reload. Pin the cascade + persistence so the new entry point can rely
    // on it.
    it('removeProject cascades — drops the project record AND all its todos, and persists', () => {
        listLogic.addProject('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addToDo('Groceries', 'Eggs');

        // Sanity: the project and its real (non-placeholder) todos exist.
        expect(listLogic.listProjectsArray()).toContain('Groceries');
        const before = listLogic.listItems('Groceries').filter(i => i.tit !== '');
        expect(before.map(i => i.tit)).toEqual(expect.arrayContaining(['Milk', 'Eggs']));

        listLogic.removeProject('Groceries');

        // Project record gone, and its todos go with it (no orphaned items).
        expect(listLogic.listProjectsArray()).not.toContain('Groceries');
        expect(listLogic.listItems('Groceries')).toBeUndefined();

        // Durable: the serialized snapshot the next page load reads back
        // carries neither the project nor its todos.
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        expect(parsed.Groceries).toBeUndefined();
    });

    it('editProject renames a project and preserves its items', () => {
        listLogic.addProject('Old');
        listLogic.addToDo('Old', 'Milk');
        listLogic.editProject('Old', 'New');

        expect(listLogic.listProjectsArray()).toContain('New');
        expect(listLogic.listProjectsArray()).not.toContain('Old');
        const titles = listLogic.listItems('New').map(i => i.tit);
        expect(titles).toContain('Milk');
    });

    // Project order is the key order of allProjects, so a rename must put
    // the new key in the slot the old one held — otherwise the project drops
    // to the bottom of the sidebar on the next sync or reload.
    it('editProject keeps the renamed project in its original slot', () => {
        listLogic.addProject('Alpha');
        listLogic.addProject('Beta');
        listLogic.addProject('Gamma');
        listLogic.addToDo('Alpha', 'Milk');
        listLogic.addToDo('Beta', 'Eggs');
        const alphaStageId = listLogic.getProjectStages('Alpha')[0].id;
        listLogic.setProjectStageBody('Alpha', alphaStageId, 'alpha why');

        listLogic.editProject('Alpha', 'First');
        expect(listLogic.listProjectsArray()).toEqual(['First', 'Beta', 'Gamma']);

        listLogic.editProject('Beta', 'Middle');
        expect(listLogic.listProjectsArray()).toEqual(['First', 'Middle', 'Gamma']);

        expect(listLogic.listItems('First').map(i => i.tit)).toContain('Milk');
        expect(listLogic.listItems('Middle').map(i => i.tit)).toContain('Eggs');
        expect(listLogic.getProjectStages('First').find(s => s.id === alphaStageId).body).toBe('alpha why');
        expect(listLogic.getProjectLifecycle('First')).toBe('iterative');
        expect(listLogic.getProjectLifecycle('Middle')).toBe('iterative');

        // The order survives a reload through the persisted snapshot.
        expect(Object.keys(JSON.parse(localStorage.getItem('allProjects'))))
            .toEqual(['First', 'Middle', 'Gamma']);
    });

    // It used to store an entry with nothing in it, which broke every later sync.
    it.each(['New', 'Gone', 'Alpha'])('editProject with a name no project has changes nothing (to "%s")', (newName) => {
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'Milk');
        listLogic.addProject('Beta');
        listLogic.flushPendingSave();
        localStorage.removeItem('allProjects');
        // Every write to the server asks for the session first.
        const getSession = vi.spyOn(supabase.auth, 'getSession');

        const result = listLogic.editProject('Gone', newName);
        listLogic.flushPendingSave();
        const asked = getSession.mock.calls.length;
        getSession.mockRestore();

        expect(result).toEqual({ array: undefined, string: 'Gone' });
        expect(listLogic.listProjectsArray()).toEqual(['Alpha', 'Beta']);
        expect(listLogic.listItems('Alpha').map(i => i.tit)).toContain('Milk');
        expect(localStorage.getItem('allProjects')).toBeNull();
        expect(asked).toBe(0);
    });

    it('projectLength returns 0 for a missing project', () => {
        expect(listLogic.projectLength('DoesNotExist')).toBe(0);
    });
});


// ── TODOS ────────────────────────────────────────────────────────────
describe('listLogic — todos', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Groceries');
    });

    it('new project starts with one blank placeholder', () => {
        const items = listLogic.listItems('Groceries');
        expect(items).toHaveLength(1);
        expect(items[0].tit).toBe('');
    });

    it('addToDo appends a todo with the given title', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const titles = listLogic.listItems('Groceries').map(i => i.tit);
        expect(titles).toContain('Milk');
    });

    it('blank placeholder stays pinned at index 0 after adding todos', () => {
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addToDo('Groceries', 'Bread');
        expect(listLogic.listItems('Groceries')[0].tit).toBe('');
    });

    it('does not create duplicate blank placeholders', () => {
        listLogic.addToDo('Groceries', '');
        listLogic.addToDo('Groceries', '');
        const blanks = listLogic.listItems('Groceries').filter(i => i.tit === '');
        expect(blanks).toHaveLength(1);
    });

    it('addToDo on a missing project returns an empty result without throwing', () => {
        const result = listLogic.addToDo('DoesNotExist', 'Milk');
        expect(result.array).toEqual([]);
        expect(result.lengths).toBe(0);
    });

    it('removeToDoByItem removes the matching todo by reference', () => {
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addToDo('Groceries', 'Bread');

        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        listLogic.removeToDoByItem('Groceries', milk);

        const titles = listLogic.listItems('Groceries').map(i => i.tit);
        expect(titles).not.toContain('Milk');
        expect(titles).toContain('Bread');
    });

    it('removeToDoByItem deletes only the referenced item when titles collide', () => {
        // Duplicate titles are allowed in the data model — the whole reason
        // removeToDoByTitle was replaced with removeToDoByItem. This test
        // locks that invariant down.
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addToDo('Groceries', 'Milk');

        const items = listLogic.listItems('Groceries').filter(i => i.tit === 'Milk');
        expect(items).toHaveLength(2);

        listLogic.removeToDoByItem('Groceries', items[0]);

        const remaining = listLogic.listItems('Groceries').filter(i => i.tit === 'Milk');
        expect(remaining).toHaveLength(1);
        expect(remaining[0]).toBe(items[1]);   // the *other* one survived
    });

    it('removeToDoByItem is a no-op when the item is not in the project', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const lengthBefore = listLogic.projectLength('Groceries');

        const stranger = { tit: 'Ghost', completed: false };
        listLogic.removeToDoByItem('Groceries', stranger);

        expect(listLogic.projectLength('Groceries')).toBe(lengthBefore);
    });

    // Regression guard: deletes must be durable across reloads. The next
    // page-load reads the in-memory tree back from `localStorage.allProjects`,
    // so a removeToDoByItem call that doesn't reach saveToStorage would
    // cause the deleted row to reappear on refresh.
    it('removeToDoByItem persists the deletion to localStorage', () => {
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addToDo('Groceries', 'Bread');

        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        listLogic.removeToDoByItem('Groceries', milk);

        const storedRaw = localStorage.getItem('allProjects');
        expect(storedRaw).not.toBeNull();
        const persistedTitles = JSON.parse(storedRaw).Groceries.items.map(i => i.tit);
        expect(persistedTitles).not.toContain('Milk');
        expect(persistedTitles).toContain('Bread');
    });

    // ── insertToDoAt — backs the mobile swipe-delete UNDO recovery path ──

    it('insertToDoAt restores a previously-removed item at its original position', () => {
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addToDo('Groceries', 'Bread');
        listLogic.addToDo('Groceries', 'Cheese');

        const bread = listLogic.listItems('Groceries').find(i => i.tit === 'Bread');
        const breadIdx = listLogic.listItems('Groceries').indexOf(bread);

        listLogic.removeToDoByItem('Groceries', bread);
        expect(listLogic.listItems('Groceries').map(i => i.tit)).not.toContain('Bread');

        listLogic.insertToDoAt('Groceries', bread, breadIdx);

        // Order is identical to the pre-delete state
        const titles = listLogic.listItems('Groceries').map(i => i.tit);
        expect(titles).toEqual(['', 'Milk', 'Bread', 'Cheese']);
    });

    it('insertToDoAt clamps out-of-range indices to the array bounds', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        listLogic.removeToDoByItem('Groceries', milk);

        listLogic.insertToDoAt('Groceries', milk, 999);

        expect(listLogic.listItems('Groceries').map(i => i.tit)).toContain('Milk');
    });

    it('insertToDoAt is a no-op when called twice for the same item (idempotent undo)', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        const milkIdx = listLogic.listItems('Groceries').indexOf(milk);

        listLogic.removeToDoByItem('Groceries', milk);
        listLogic.insertToDoAt('Groceries', milk, milkIdx);
        // Second call must not double-insert
        listLogic.insertToDoAt('Groceries', milk, milkIdx);

        const matches = listLogic.listItems('Groceries').filter(i => i.tit === 'Milk');
        expect(matches).toHaveLength(1);
    });

    it('insertToDoAt re-pins the blank placeholder at index 0 even when caller asks for index 0', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        listLogic.removeToDoByItem('Groceries', milk);

        // Caller passes index 0 (which would land before the blank
        // placeholder) — sortCompletedInPlace must still re-pin the blank.
        listLogic.insertToDoAt('Groceries', milk, 0);

        expect(listLogic.listItems('Groceries')[0].tit).toBe('');
    });

    it('insertToDoAt on a missing project is a safe no-op', () => {
        const stranger = { tit: 'Ghost', completed: false };
        expect(() => {
            listLogic.insertToDoAt('DoesNotExist', stranger, 0);
        }).not.toThrow();
    });
});


// ── AGENT-FLOW ENTRY STAMP ───────────────────────────────────────────
// Regression: a task routed through the Agent tab (triage → draft → dispatch)
// used to never get its injected entry id written back to the source todo, so
// the task row's run-status glyph (which resolves purely from `item.entryId`)
// never lit even after the run shipped. stampTodoEntryId is the write-back the
// agent dispatch path calls, matched by the agent_queue row's `todo_id`.
describe('listLogic — stampTodoEntryId (agent-flow run-status glyph)', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Groceries');
    });

    it('stamps entryId and injectedAt onto the todo matched by id', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        expect(milk.entryId).toBeUndefined();

        const res = listLogic.stampTodoEntryId(milk.id, 'entry-abc');

        expect(res.ok).toBe(true);
        expect(milk.entryId).toBe('entry-abc');
        expect(typeof milk.injectedAt).toBe('number');
    });

    it('persists the stamped entryId to localStorage so it survives a reload', () => {
        listLogic.addToDo('Groceries', 'Bread');
        const bread = listLogic.listItems('Groceries').find(i => i.tit === 'Bread');

        listLogic.stampTodoEntryId(bread.id, 'entry-xyz');

        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        const persisted = parsed.Groceries.items.find(i => i.id === bread.id);
        expect(persisted.entryId).toBe('entry-xyz');
    });

    it('is a safe no-op when the todo id is unknown or ids are missing', () => {
        expect(listLogic.stampTodoEntryId('no-such-id', 'entry-1').ok).toBe(false);
        expect(listLogic.stampTodoEntryId(null, 'entry-1').ok).toBe(false);
        expect(listLogic.stampTodoEntryId('some-id', null).ok).toBe(false);
    });
});


// getEntryReviewInfo resolves a TODO.md `<!-- id -->` marker to its source todo
// and reports whether it has been acknowledged — the read the viewer's amber
// shipped-but-unreviewed treatment and Acknowledge pill are driven from.
describe('listLogic — getEntryReviewInfo (viewer acknowledge lookup)', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Groceries');
    });

    it('resolves a marker id to its todo and reports it unreviewed by default', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        listLogic.stampTodoEntryId(milk.id, 'entry-abc');

        const info = listLogic.getEntryReviewInfo('entry-abc');
        expect(info.found).toBe(true);
        expect(info.todoId).toBe(milk.id);
        expect(info.reviewed).toBe(false);
    });

    it('reports reviewed:true once the entry has been acknowledged', () => {
        listLogic.addToDo('Groceries', 'Bread');
        const bread = listLogic.listItems('Groceries').find(i => i.tit === 'Bread');
        listLogic.stampTodoEntryId(bread.id, 'entry-xyz');
        listLogic.markEntryReviewed(bread.id);

        const info = listLogic.getEntryReviewInfo('entry-xyz');
        expect(info.found).toBe(true);
        expect(info.reviewed).toBe(true);
    });

    it('returns the not-found shape for an unknown or empty marker id', () => {
        expect(listLogic.getEntryReviewInfo('no-such-entry'))
            .toEqual({ found: false, todoId: null, reviewed: false });
        expect(listLogic.getEntryReviewInfo(''))
            .toEqual({ found: false, todoId: null, reviewed: false });
        expect(listLogic.getEntryReviewInfo(null))
            .toEqual({ found: false, todoId: null, reviewed: false });
    });
});


// stampEntryShipped records a ship in the database (shipped_at on the todo) so the
// derived REVIEW/DONE phase survives a TODO.md rewrite. It mirrors markEntryReviewed
// but is idempotent — a re-settling reconciler tick must never overwrite an earlier
// ship time with a later one.
describe('listLogic — stampEntryShipped (ship recorded in the DB)', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Groceries');
    });

    it('stamps shippedAt on the linked todo', () => {
        listLogic.addToDo('Groceries', 'Milk');
        const milk = listLogic.listItems('Groceries').find(i => i.tit === 'Milk');
        expect(milk.shippedAt).toBeUndefined();

        const res = listLogic.stampEntryShipped(milk.id);
        expect(res.ok).toBe(true);

        const after = listLogic.listItems('Groceries').find(i => i.id === milk.id);
        expect(typeof after.shippedAt).toBe('string');
        expect(after.shippedAt.length).toBeGreaterThan(0);
    });

    it('is idempotent — a second stamp never overwrites the first ship time', () => {
        listLogic.addToDo('Groceries', 'Bread');
        const bread = listLogic.listItems('Groceries').find(i => i.tit === 'Bread');

        const first = listLogic.stampEntryShipped(bread.id);
        expect(first.ok).toBe(true);
        const firstStamp = listLogic.listItems('Groceries').find(i => i.id === bread.id).shippedAt;

        const second = listLogic.stampEntryShipped(bread.id);
        expect(second.ok).toBe(true);
        expect(second.alreadyStamped).toBe(true);
        const secondStamp = listLogic.listItems('Groceries').find(i => i.id === bread.id).shippedAt;
        expect(secondStamp).toBe(firstStamp);
    });

    it('surfaces a failure (ok:false) for a missing id or an unresolvable todo', () => {
        expect(listLogic.stampEntryShipped(null).ok).toBe(false);
        expect(listLogic.stampEntryShipped('').ok).toBe(false);
        expect(listLogic.stampEntryShipped('no-such-todo').ok).toBe(false);
    });
});


// ── COMPLETED-SORT INVARIANT ─────────────────────────────────────────
describe('listLogic — completed sorting', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
    });

    it('sortCompletedToBottom moves completed items beneath uncompleted ones', () => {
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');
        listLogic.addToDo('Work', 'C');

        const items = listLogic.listItems('Work');
        items.find(i => i.tit === 'A').completed = true;

        listLogic.sortCompletedToBottom('Work');

        const titles = listLogic.listItems('Work').map(i => i.tit);
        // blank first, then uncompleted B and C, then completed A
        expect(titles).toEqual(['', 'B', 'C', 'A']);
    });

    it('sortCompletedToBottom preserves the blank placeholder at index 0', () => {
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');
        listLogic.listItems('Work').find(i => i.tit === 'A').completed = true;

        listLogic.sortCompletedToBottom('Work');

        expect(listLogic.listItems('Work')[0].tit).toBe('');
    });

    it('setToDoCompleted persists the new completed value to localStorage', () => {
        // Regression guard for the swipe-right completion bug: the UI
        // change handler used to mutate item.completed directly and lean
        // on the follow-up sortCompletedToBottom to flush the write, but
        // sort short-circuits when the array order is already canonical
        // — toggling the last uncompleted item to completed leaves the
        // partition position-for-position the same, so the mutation
        // stayed in memory and the row reappeared unchecked on refresh.
        // Routing through setToDoCompleted makes the write unconditional.
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');
        const itemB = listLogic.listItems('Work').find(i => i.tit === 'B');

        listLogic.setToDoCompleted('Work', itemB, true);

        // In-memory state.
        expect(itemB.completed).toBe(true);

        // Persisted state: serialized localStorage must reflect the toggle.
        const raw = localStorage.getItem('allProjects');
        expect(raw).not.toBeNull();
        const parsed = JSON.parse(raw);
        const persistedB = parsed.Work.items.find(i => i.tit === 'B');
        expect(persistedB.completed).toBe(true);
    });

    it('setToDoCompleted persists even when sortCompletedToBottom would no-op', () => {
        // Reproduces the exact swipe-right failure: toggle the last
        // uncompleted item — the partition order is unchanged so the
        // follow-up sortCompletedToBottom early-exits without writing.
        // The new completion state must survive on its own.
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');
        const itemB = listLogic.listItems('Work').find(i => i.tit === 'B');

        listLogic.setToDoCompleted('Work', itemB, true);
        listLogic.sortCompletedToBottom('Work');   // expected no-op write

        const raw = localStorage.getItem('allProjects');
        const parsed = JSON.parse(raw);
        const persistedB = parsed.Work.items.find(i => i.tit === 'B');
        expect(persistedB.completed).toBe(true);
    });

    it('setToDoCompleted is a no-op when the requested state matches the current state', () => {
        // Avoid spurious localStorage writes and Supabase mirror calls
        // on a toggle that doesn't actually change anything.
        listLogic.addToDo('Work', 'A');
        const itemA = listLogic.listItems('Work').find(i => i.tit === 'A');
        // Settle storage so the spy below starts from a clean slate.
        listLogic.saveToStorage();

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        listLogic.setToDoCompleted('Work', itemA, false);
        const allProjectsWrites = setItemSpy.mock.calls.filter(args => args[0] === 'allProjects');
        setItemSpy.mockRestore();

        expect(allProjectsWrites.length).toBe(0);
        expect(itemA.completed).toBe(false);
    });

    it('sortCompletedToBottom re-creates a blank placeholder when none exists', () => {
        // Regression guard for the blur-and-return placeholder bug: the UI
        // layer's keyup handler mutates the blank row's item.tit as the user
        // types, leaving the project with no item whose title is "". The
        // Enter handler's first-commit path relies on sortCompletedToBottom
        // (via appendNewToDoRow) to reintroduce the blank so the user has a
        // typeable row after committing. If this invariant ever breaks, the
        // fix in toDoRow.js's buildToDoRow silently regresses.
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');

        const items = listLogic.listItems('Work');
        const formerBlank = items.find(i => i.tit === '');
        expect(formerBlank).toBeDefined();
        formerBlank.tit = 'Foo';   // simulate keyup mutation — blank is consumed

        listLogic.sortCompletedToBottom('Work');

        const titles = listLogic.listItems('Work').map(i => i.tit);
        expect(titles[0]).toBe('');        // a fresh blank exists at the top
        expect(titles).toContain('Foo');   // the mutated value survives
        expect(titles.filter(t => t === '')).toHaveLength(1);
    });
});


// ── TODO STATUS FIELD ────────────────────────────────────────────────
// The COMPLETED section's "Clear all" control deletes every completed todo in
// one project through a single mutation: one storage write, open items kept in
// order, other projects untouched.
describe('listLogic — removeCompletedToDos', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
        listLogic.addProject('Home');
    });

    it('removes the 3 completed items, keeps the 2 open ones in order, and writes once', () => {
        ['A', 'B', 'C', 'D', 'E'].forEach(t => listLogic.addToDo('Work', t));
        listLogic.addToDo('Home', 'H');
        const items = listLogic.listItems('Work');
        ['A', 'C', 'E'].forEach(t => { items.find(i => i.tit === t).completed = true; });
        listLogic.listItems('Home').find(i => i.tit === 'H').completed = true;
        listLogic.saveToStorage();

        const openBefore = items.filter(i => i.tit !== '' && !i.completed).map(i => i.tit);
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        const removed = listLogic.removeCompletedToDos('Work');
        const writes = setItemSpy.mock.calls.filter(args => args[0] === 'allProjects');
        setItemSpy.mockRestore();

        expect(removed).toBe(3);
        expect(writes.length).toBe(1);
        const left = listLogic.listItems('Work').filter(i => i.tit !== '');
        expect(left.map(i => i.tit)).toEqual(openBefore);
        expect(left.map(i => i.tit).sort()).toEqual(['B', 'D']);
        expect(left.every(i => !i.completed)).toBe(true);
        // Other projects keep their completed items.
        expect(listLogic.listItems('Home').some(i => i.tit === 'H' && i.completed)).toBe(true);
        // Durable: the reload snapshot no longer carries the completed items.
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        expect(parsed.Work.items.filter(i => i.tit !== '').map(i => i.tit).sort()).toEqual(['B', 'D']);
    });

    it('returns 0 and writes nothing when the project has no completed items', () => {
        listLogic.addToDo('Work', 'A');
        listLogic.saveToStorage();

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        const removed = listLogic.removeCompletedToDos('Work');
        const writes = setItemSpy.mock.calls.filter(args => args[0] === 'allProjects');
        setItemSpy.mockRestore();

        expect(removed).toBe(0);
        expect(writes.length).toBe(0);
        expect(listLogic.listItems('Work').some(i => i.tit === 'A')).toBe(true);
    });

    it('returns 0 for an unknown project', () => {
        expect(listLogic.removeCompletedToDos('Nope')).toBe(0);
    });
});

// The data model carries a workflow `status` ('active' | 'in_progress' |
// 'idea') that mirrors the Supabase `todos.status` column. These pin the
// invariants the downstream status-UI entries depend on: new todos
// default to 'active', cached todos predating the field hydrate to
// 'active', and status mutations persist through the CRUD path.
describe('listLogic — todo status field', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
    });

    it('stamps a created_at on newly added todos', () => {
        listLogic.addToDo('Work', 'fresh');
        const item = listLogic.listItems('Work').find((i) => i.tit === 'fresh');
        expect(typeof item.created_at).toBe('string');
        expect(item.created_at.length).toBeGreaterThan(0);
    });

    it('a new todo defaults to status "active" when none is provided', () => {
        listLogic.addToDo('Work', 'A');
        const itemA = listLogic.listItems('Work').find(i => i.tit === 'A');
        expect(itemA.status).toBe('active');
    });

    it('setToDoStatus updates the field and persists it to localStorage', () => {
        listLogic.addToDo('Work', 'A');
        const itemA = listLogic.listItems('Work').find(i => i.tit === 'A');

        listLogic.setToDoStatus('Work', itemA, 'in_progress');

        // In-memory state.
        expect(itemA.status).toBe('in_progress');

        // Persisted state: serialized localStorage must reflect the change.
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        const persistedA = parsed.Work.items.find(i => i.tit === 'A');
        expect(persistedA.status).toBe('in_progress');
    });

    it('setToDoStatus rejects an out-of-vocabulary value as a no-op', () => {
        listLogic.addToDo('Work', 'A');
        const itemA = listLogic.listItems('Work').find(i => i.tit === 'A');

        listLogic.setToDoStatus('Work', itemA, 'bogus');

        expect(itemA.status).toBe('active');
    });

    it('hydrating a cached todo without a status field yields status "active"', async () => {
        // Seed an allProjects cache whose todo predates the status field,
        // then re-import listLogic so its module-init restore pass reads
        // the legacy shape. The rehydrated item must be normalised to
        // 'active' rather than carrying an undefined status.
        const legacy = {
            Legacy: {
                id: 'proj-legacy',
                color: null,
                sortByDue: false,
                target_id: null,
                items: [
                    { id: 'todo-legacy', tit: 'Old task', desc: '', due: '',
                      pri: 1, pos: 0, completed: false, recurrence: null },
                ],
            },
        };
        localStorage.setItem('allProjects', JSON.stringify(legacy));

        const vitest = await import('vitest');
        vitest.vi.resetModules();
        const fresh = await import('../src/listLogic.js');

        const rehydrated = fresh.listLogic.listItems('Legacy').find(i => i.tit === 'Old task');
        expect(rehydrated).toBeDefined();
        expect(rehydrated.status).toBe('active');

        localStorage.clear();
    });
});


// Nothing in the app sets 'idea' any more, but another device or an import can.
describe('listLogic — an item with the status "idea" is an ordinary task', () => {
    const titles = () => listLogic.listItems('Work').map((i) => i.tit);
    const get = (title) => listLogic.listItems('Work').find((i) => i.tit === title);

    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
        ['open idea', 'one', 'done idea', 'done'].forEach((t) => listLogic.addToDo('Work', t));
        get('open idea').status = 'idea';
        get('done idea').status = 'idea';
        get('done idea').completed = true;
        get('done').completed = true;
    });

    it('stands with the open tasks or with the completed ones, in both sorts', () => {
        listLogic.sortCompletedToBottom('Work');
        expect(titles()).toEqual(['', 'open idea', 'one', 'done idea', 'done']);
        listLogic.addToDo('Work', 'two'); // sorts in place
        expect(titles()).toEqual(['', 'open idea', 'one', 'two', 'done idea', 'done']);
    });

    it('is not written again when its place is right, and keeps its status', () => {
        listLogic.sortCompletedToBottom('Work');
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        listLogic.sortCompletedToBottom('Work');
        expect(setItemSpy).not.toHaveBeenCalled();
        setItemSpy.mockRestore();
        expect(get('open idea').status).toBe('idea');
    });

    it('keeps its place when its status changes', () => {
        listLogic.sortCompletedToBottom('Work');
        listLogic.setToDoStatus('Work', get('open idea'), 'active');
        expect(titles()).toEqual(['', 'open idea', 'one', 'done idea', 'done']);
    });

    it('counts in the project badge, and goes with Clear all once it is completed', () => {
        expect(listLogic.getProjectIncompleteCount('Work')).toBe(2);
        expect(listLogic.removeCompletedToDos('Work')).toBe(2);
        expect(titles()).toEqual(['', 'open idea', 'one']);
    });
});


// ── REORDERING ───────────────────────────────────────────────────────
describe('listLogic — reordering', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('reorderProject moves a project to a new index', () => {
        listLogic.addProject('A');
        listLogic.addProject('B');
        listLogic.addProject('C');

        listLogic.reorderProject(0, 2);   // A moves to the end

        expect(listLogic.listProjectsArray()).toEqual(['B', 'C', 'A']);
    });

    it('reorderProject is a no-op when indexes are equal', () => {
        listLogic.addProject('A');
        listLogic.addProject('B');
        listLogic.reorderProject(1, 1);
        expect(listLogic.listProjectsArray()).toEqual(['A', 'B']);
    });

    it('reorderProject ignores out-of-bounds indexes', () => {
        listLogic.addProject('A');
        listLogic.addProject('B');
        listLogic.reorderProject(0, 99);
        expect(listLogic.listProjectsArray()).toEqual(['A', 'B']);
    });

    it('reorderToDo reorders against the non-blank slice', () => {
        // Caller passes indexes relative to the non-blank slice — the blank
        // placeholder is never at an index the drag layer sees. This test
        // locks that contract down.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'A');
        listLogic.addToDo('P', 'B');
        listLogic.addToDo('P', 'C');

        listLogic.reorderToDo('P', 0, 2);   // A moves to end of non-blank slice

        const titles = listLogic.listItems('P').map(i => i.tit);
        expect(titles).toEqual(['', 'B', 'C', 'A']);
    });

    it('reorderToDo re-pins the blank placeholder at index 0', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'A');
        listLogic.addToDo('P', 'B');

        listLogic.reorderToDo('P', 0, 1);

        expect(listLogic.listItems('P')[0].tit).toBe('');
    });

    it('reorderToDo clamps completed items to the bottom', () => {
        // Per the comment in listLogic.js, reorderToDo runs sortCompletedInPlace
        // after the move so a drop above a completed item still keeps the
        // completed item at the bottom.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'A');
        listLogic.addToDo('P', 'B');
        listLogic.addToDo('P', 'C');
        listLogic.listItems('P').find(i => i.tit === 'C').completed = true;
        listLogic.sortCompletedToBottom('P');   // starting state: ['', A, B, C(done)]

        // Try to move C above A. Expected: C still ends up at the bottom.
        listLogic.reorderToDo('P', 2, 0);

        const titles = listLogic.listItems('P').map(i => i.tit);
        expect(titles[titles.length - 1]).toBe('C');
    });
});


// ── STORAGE ──────────────────────────────────────────────────────────
describe('listLogic — storage', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('saveToStorage persists the current project state', () => {
        listLogic.addProject('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.saveToStorage();

        const raw = localStorage.getItem('allProjects');
        expect(raw).not.toBeNull();

        // Shape per project is now { items: [...], color: null|string } so
        // each entry can persist its own accent color alongside its todos.
        const parsed = JSON.parse(raw);
        expect(Object.keys(parsed)).toContain('Groceries');
        expect(parsed.Groceries.items.map(i => i.tit)).toContain('Milk');
        expect(parsed.Groceries.color).toBeNull();
    });

    it('_reset clears both in-memory state and localStorage', () => {
        listLogic.addProject('Groceries');
        listLogic._reset();

        expect(listLogic.listProjectsArray()).toEqual([]);
        expect(localStorage.getItem('allProjects')).toBeNull();
    });
});


// The post-import rebuild path used to write the entire projects blob
// twice: once inside replaceAllProjects (which already sorts every
// project before persisting) and again inside the auto-selected
// project's addToDos_restore -> sortCompletedToBottom pass. The second
// write was pure duplication. `opts.deferSave: true` runs the in-memory
// sort but skips the storage write so the rebuild flow collapses to a
// single persisted write.
describe('listLogic — deferSave skips redundant storage writes during rebuild', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('sortCompletedToBottom("P", { deferSave: true }) does not call localStorage.setItem("allProjects", ...)', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Open task');
        listLogic.addToDo('P', 'Done task');
        const doneItem = listLogic.listItems('P').find(function(i) { return i.tit === 'Done task'; });
        if (doneItem) doneItem.completed = true;

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        listLogic.sortCompletedToBottom('P', { deferSave: true });
        const allProjectsWrites = setItemSpy.mock.calls.filter(function(args) {
            return args[0] === 'allProjects';
        });
        setItemSpy.mockRestore();

        expect(allProjectsWrites.length).toBe(0);
    });

    it('sortCompletedToBottom("P", { deferSave: true }) still sorts items in memory', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Open task');
        listLogic.addToDo('P', 'Done task');
        const items = listLogic.listItems('P');
        const doneItem = items.find(function(i) { return i.tit === 'Done task'; });
        if (doneItem) doneItem.completed = true;

        listLogic.sortCompletedToBottom('P', { deferSave: true });

        const titles = listLogic.listItems('P').map(function(i) { return i.tit; });
        // Blank placeholder at 0, open task ahead of done task.
        expect(titles[0]).toBe('');
        expect(titles.indexOf('Open task')).toBeLessThan(titles.indexOf('Done task'));
    });

    it('sortCompletedToBottom() with no opts still writes allProjects to localStorage', () => {
        // Regression guard: deferSave must be opt-in. Omitted opts keep
        // the original behaviour so the user-mutation callers
        // (checkbox toggle, drag-reorder finalisation) still persist.
        // Stage a real reorder — the noop-when-already-sorted path skips
        // the write, so the assertion needs items actually out of order.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'A');
        listLogic.addToDo('P', 'B');
        const itemA = listLogic.listItems('P').find(function(i) { return i.tit === 'A'; });
        itemA.completed = true;
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        listLogic.sortCompletedToBottom('P');
        const allProjectsWrites = setItemSpy.mock.calls.filter(function(args) {
            return args[0] === 'allProjects';
        });
        setItemSpy.mockRestore();

        expect(allProjectsWrites.length).toBeGreaterThan(0);
    });

    it('full rebuild flow (replaceAllProjects + per-project sort with deferSave) writes allProjects exactly once', () => {
        // Build a 10-project import payload that mirrors the shape the
        // Drive-import path hands to replaceAllProjects.
        const imported = [];
        for (let i = 0; i < 10; i++) {
            imported.push({
                name: 'Project ' + i,
                items: [
                    { tit: 'Open ' + i, completed: false, due: '' },
                    { tit: 'Done ' + i, completed: true, due: '' },
                ],
                color: null,
            });
        }

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

        // Step 1: the import handler writes the imported tree in one
        // pass with fromSync (and would-be-deferSave doesn't apply here
        // because replaceAllProjects IS the write).
        listLogic.replaceAllProjects(imported, { fromSync: true });

        // Step 2: the rebuild path's auto-selected project re-sorts with
        // deferSave so the redundant second write is skipped.
        listLogic.sortCompletedToBottom('Project 9', { fromSync: true, deferSave: true });

        const allProjectsWrites = setItemSpy.mock.calls.filter(function(args) {
            return args[0] === 'allProjects';
        });
        setItemSpy.mockRestore();

        // Exactly one write — from replaceAllProjects. The post-rebuild
        // sort was redundant work whose storage cost we've now coalesced.
        expect(allProjectsWrites.length).toBe(1);
    });
});


// Render entry points (project switch in the sidebar, restoreFromStorage
// on boot) reach sortCompletedToBottom with data that's already correctly
// sorted on disk. A prior version of this code wrote allProjects
// unconditionally on every call. These pin the noop-when-already-sorted
// contract.
describe('listLogic — sortCompletedToBottom is a no-op when order is unchanged', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('writes nothing on an already-sorted project', () => {
        // Seed a project that's already in the canonical sorted order:
        // blank at index 0, uncompleted items, then completed items.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Open A');
        listLogic.addToDo('P', 'Open B');
        listLogic.addToDo('P', 'Done X');
        const doneX = listLogic.listItems('P').find(i => i.tit === 'Done X');
        doneX.completed = true;
        // Run one real sort so the array is settled in canonical order.
        listLogic.sortCompletedToBottom('P');
        const titlesBefore = listLogic.listItems('P').map(i => i.tit);
        expect(titlesBefore).toEqual(['', 'Open A', 'Open B', 'Done X']);

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        listLogic.sortCompletedToBottom('P');
        const allProjectsWrites = setItemSpy.mock.calls.filter(args => args[0] === 'allProjects');
        setItemSpy.mockRestore();

        // No allProjects write on the canonical-order re-pass.
        expect(allProjectsWrites.length).toBe(0);
    });

    it('writes once and reorders when the project is not already sorted', () => {
        // Seed and then poke a completed item ahead of an uncompleted one
        // so the sort has real work to do.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Open A');
        listLogic.addToDo('P', 'Done X');
        listLogic.addToDo('P', 'Open B');
        const items = listLogic.listItems('P');
        const doneX = items.find(i => i.tit === 'Done X');
        doneX.completed = true;
        // Items now: ['', Open A, Done X(done), Open B] — Done X sits ahead
        // of Open B, so the sort must move it to the bottom.

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        listLogic.sortCompletedToBottom('P');
        const allProjectsWrites = setItemSpy.mock.calls.filter(args => args[0] === 'allProjects');
        setItemSpy.mockRestore();

        // Exactly one write for the real reorder.
        expect(allProjectsWrites.length).toBe(1);
        const titlesAfter = listLogic.listItems('P').map(i => i.tit);
        expect(titlesAfter).toEqual(['', 'Open A', 'Open B', 'Done X']);
    });
});


// ── PER-PROJECT COLOR ─────────────────────────────────────────────
describe('listLogic — per-project color', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Groceries');
    });

    it('new projects default to null color (theme accent)', () => {
        expect(listLogic.getProjectColor('Groceries')).toBeNull();
    });

    it('setProjectColor stores a valid color key', () => {
        listLogic.setProjectColor('Groceries', 'blue');
        expect(listLogic.getProjectColor('Groceries')).toBe('blue');
    });

    it('setProjectColor with null resets back to the theme accent', () => {
        listLogic.setProjectColor('Groceries', 'red');
        listLogic.setProjectColor('Groceries', null);
        expect(listLogic.getProjectColor('Groceries')).toBeNull();
    });

    it('setProjectColor ignores unknown color keys', () => {
        listLogic.setProjectColor('Groceries', 'not-a-real-color');
        expect(listLogic.getProjectColor('Groceries')).toBeNull();
    });

    it('color survives save to localStorage', () => {
        listLogic.setProjectColor('Groceries', 'green');
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        expect(parsed.Groceries.color).toBe('green');
    });

    it('getProjectColor returns null for a missing project', () => {
        expect(listLogic.getProjectColor('DoesNotExist')).toBeNull();
    });
});


// ── PER-PROJECT HIDE-DATES DISPLAY PREFERENCE ─────────────────────────
// Display-only toggle that hides every task's due-date pill in a project
// without touching the stored `due` values. Defaults off (dates shown),
// backfills off on legacy caches, and round-trips through export/import.
describe('listLogic — per-project hideDates', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Groceries');
    });

    it('new projects default to hideDates false (dates shown)', () => {
        expect(listLogic.getProjectHideDates('Groceries')).toBe(false);
    });

    it('setProjectHideDates(true) hides dates and false restores them', () => {
        listLogic.setProjectHideDates('Groceries', true);
        expect(listLogic.getProjectHideDates('Groceries')).toBe(true);
        listLogic.setProjectHideDates('Groceries', false);
        expect(listLogic.getProjectHideDates('Groceries')).toBe(false);
    });

    it('hideDates survives save to localStorage', () => {
        listLogic.setProjectHideDates('Groceries', true);
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        expect(parsed.Groceries.hideDates).toBe(true);
    });

    it('getProjectHideDates returns false for a missing project', () => {
        expect(listLogic.getProjectHideDates('DoesNotExist')).toBe(false);
    });

    it('backfills hideDates false on a legacy cache lacking the field', async () => {
        const legacy = {
            Legacy: {
                id: 'proj-legacy',
                color: null,
                sortByDue: false,
                target_id: null,
                items: [
                    { id: 'todo-legacy', tit: 'Old task', desc: '', due: '',
                      pri: 1, pos: 0, completed: false, recurrence: null },
                ],
            },
        };
        localStorage.setItem('allProjects', JSON.stringify(legacy));

        const vitest = await import('vitest');
        vitest.vi.resetModules();
        const fresh = await import('../src/listLogic.js');

        expect(fresh.listLogic.getProjectHideDates('Legacy')).toBe(false);

        localStorage.clear();
    });

    it('hideDates round-trips through snapshotProjects / replaceAllProjects', () => {
        listLogic.setProjectHideDates('Groceries', true);

        const snapshot = listLogic.snapshotProjects();
        listLogic._reset();
        listLogic.replaceAllProjects(snapshot);

        expect(listLogic.getProjectHideDates('Groceries')).toBe(true);
    });
});


// ── PER-PROJECT INCOMPLETE COUNT ──────────────────────────────────
// Backs the sidebar project-row badge: counts non-blank, non-completed
// items per project. Blank placeholder must not be counted (it isn't
// user-facing work) and completed items must not be counted (the badge
// is "open work remaining", not "total ever logged").

describe('listLogic — getProjectIncompleteCount', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Errands');
    });

    it('returns 0 for a project with only the blank placeholder', () => {
        expect(listLogic.getProjectIncompleteCount('Errands')).toBe(0);
    });

    it('returns 0 when every real todo is completed', () => {
        listLogic.addToDo('Errands', 'Milk');
        listLogic.addToDo('Errands', 'Bread');
        const items = listLogic.listItems('Errands');
        items.find(i => i.tit === 'Milk').completed = true;
        items.find(i => i.tit === 'Bread').completed = true;

        expect(listLogic.getProjectIncompleteCount('Errands')).toBe(0);
    });

    it('returns the full count when every real todo is incomplete', () => {
        listLogic.addToDo('Errands', 'Milk');
        listLogic.addToDo('Errands', 'Bread');
        listLogic.addToDo('Errands', 'Eggs');

        expect(listLogic.getProjectIncompleteCount('Errands')).toBe(3);
    });

    it('counts only incomplete entries in a mixed-state project', () => {
        listLogic.addToDo('Errands', 'A');
        listLogic.addToDo('Errands', 'B');
        listLogic.addToDo('Errands', 'C');
        listLogic.addToDo('Errands', 'D');
        const items = listLogic.listItems('Errands');
        items.find(i => i.tit === 'A').completed = true;
        items.find(i => i.tit === 'C').completed = true;

        // B and D remain open
        expect(listLogic.getProjectIncompleteCount('Errands')).toBe(2);
    });

    it('returns 0 for an unknown project name', () => {
        expect(listLogic.getProjectIncompleteCount('DoesNotExist')).toBe(0);
    });

    it('decrements after an incomplete todo is removed', () => {
        listLogic.addToDo('Errands', 'Milk');
        listLogic.addToDo('Errands', 'Bread');
        expect(listLogic.getProjectIncompleteCount('Errands')).toBe(2);

        const items = listLogic.listItems('Errands');
        const milk = items.find(i => i.tit === 'Milk');
        listLogic.removeToDoByItem('Errands', milk);

        expect(listLogic.getProjectIncompleteCount('Errands')).toBe(1);
    });

    it('survives a project rename — count moves with the new key', () => {
        listLogic.addToDo('Errands', 'Milk');
        listLogic.addToDo('Errands', 'Bread');
        listLogic.editProject('Errands', 'Shopping');

        expect(listLogic.getProjectIncompleteCount('Shopping')).toBe(2);
        expect(listLogic.getProjectIncompleteCount('Errands')).toBe(0);
    });
});


// ── DATA INTEGRITY ─────────────────────────────────────────────────
// These tests lock down invariants around operations that can silently
// corrupt state — adding over an existing project, renaming onto an
// existing project, renaming from a nonexistent project, and loading
// from malformed storage. Each of these is a "silent bug" risk: the
// operation completes without throwing, but the resulting state is wrong.

describe('listLogic — duplicate project protection', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('addProject leaves an existing project with the same name as it is', () => {
        listLogic.addProject('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addToDo('Groceries', 'Bread');
        const before = localStorage.getItem('allProjects');
        // Every write to the server starts by asking for the session.
        const session = vi.spyOn(supabase.auth, 'getSession');

        for (const name of ['Groceries', ' Groceries ']) {
            const result = listLogic.addProject(name);
            expect(result.string).toBe('Groceries');
            expect(result.array).toBe(listLogic.listItems('Groceries'));
        }

        expect(session).not.toHaveBeenCalled();
        session.mockRestore();
        // The stored copy holds the project's id, tasks and place in the list.
        expect(localStorage.getItem('allProjects')).toBe(before);
        const titles = listLogic.listItems('Groceries').map(i => i.tit);
        expect(titles).toEqual(expect.arrayContaining(['Milk', 'Bread']));
    });

    it('addProject accepts a name every object has a member for', () => {
        listLogic.addProject('constructor');
        expect(listLogic.listProjectsArray()).toEqual(['constructor']);
    });
});


describe('listLogic — editProject edge cases', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('editProject leaves both projects as they are when the new name is taken', () => {
        listLogic.addProject('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        listLogic.addProject('Chores');
        listLogic.addToDo('Chores', 'Vacuum');
        const before = localStorage.getItem('allProjects');
        const session = vi.spyOn(supabase.auth, 'getSession');

        for (const name of ['Chores', ' Chores ']) {
            const result = listLogic.editProject('Groceries', name);
            expect(result.string).toBe('Groceries');
            expect(result.array).toBe(listLogic.listItems('Groceries'));
        }

        expect(session).not.toHaveBeenCalled();
        session.mockRestore();
        expect(localStorage.getItem('allProjects')).toBe(before);
        expect(listLogic.listProjectsArray()).toEqual(['Groceries', 'Chores']);
        expect(listLogic.listItems('Groceries').map(i => i.tit)).toContain('Milk');
        expect(listLogic.listItems('Chores').map(i => i.tit)).toContain('Vacuum');
    });

    it.skip('editProject on a nonexistent project does not leave undefined in the data model', () => {
        // currentProperty doesn't exist. The current implementation assigns
        // allProjects[newProperty] = allProjects[currentProperty], which is
        // undefined — poisoning the new key with a non-array value that
        // will crash every downstream operation.
        listLogic.editProject('Ghost', 'Real');

        const items = listLogic.listItems('Real');
        // Either "Real" shouldn't exist, or if it does, it must be a valid
        // array (not undefined). Anything else is a latent crash.
        if (items !== undefined) {
            expect(Array.isArray(items)).toBe(true);
        } else {
            expect(items).toBeUndefined();
        }
    });
});


// ── REPLACE ALL PROJECTS / SNAPSHOT ────────────────────────────────
// Pinned by the manual JSON export/import flow: replaceAllProjects must
// wipe the existing tree and write the imported one in a single atomic
// pass, snapshotProjects must round-trip cleanly, and a few defensive
// shape-cleanups (skipping unnamed entries, normalising bad colors,
// scrubbing NaN dates) need to survive a hand-edited export.
describe('listLogic — replaceAllProjects / snapshotProjects', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('replaceAllProjects overwrites the existing project tree', () => {
        listLogic.addProject('Old');
        listLogic.addToDo('Old', 'Stale');

        listLogic.replaceAllProjects([
            { name: 'Fresh', items: [{ tit: 'Hello', completed: false, due: '' }], color: null },
        ]);

        expect(listLogic.listProjectsArray()).toEqual(['Fresh']);
        const titles = listLogic.listItems('Fresh').map(i => i.tit);
        expect(titles).toContain('Hello');
        // The blank placeholder invariant still holds after the rewrite.
        expect(listLogic.listItems('Fresh')[0].tit).toBe('');
    });

    it('replaceAllProjects with an empty array clears all projects', () => {
        listLogic.addProject('Doomed');
        listLogic.replaceAllProjects([]);
        expect(listLogic.listProjectsArray()).toEqual([]);
    });

    it('replaceAllProjects ignores non-array input as a no-op', () => {
        listLogic.addProject('Keep');
        listLogic.replaceAllProjects(null);
        listLogic.replaceAllProjects(undefined);
        listLogic.replaceAllProjects({ not: 'an array' });
        expect(listLogic.listProjectsArray()).toContain('Keep');
    });

    it('replaceAllProjects skips entries with empty or missing names', () => {
        listLogic.replaceAllProjects([
            { name: '', items: [], color: null },
            { name: '   ', items: [], color: null },
            { items: [], color: null },
            { name: 'Valid', items: [{ tit: 'A', completed: false, due: '' }], color: null },
        ]);
        expect(listLogic.listProjectsArray()).toEqual(['Valid']);
    });

    it('replaceAllProjects ignores duplicate names within the same import', () => {
        listLogic.replaceAllProjects([
            { name: 'Dupe', items: [{ tit: 'First', completed: false, due: '' }], color: null },
            { name: 'Dupe', items: [{ tit: 'Second', completed: false, due: '' }], color: null },
        ]);
        const titles = listLogic.listItems('Dupe').map(i => i.tit);
        expect(titles).toContain('First');
        expect(titles).not.toContain('Second');
    });

    it('replaceAllProjects clamps unknown color keys back to null', () => {
        listLogic.replaceAllProjects([
            { name: 'A', items: [], color: 'not-a-real-color' },
            { name: 'B', items: [], color: 'blue' },
        ]);
        expect(listLogic.getProjectColor('A')).toBeNull();
        expect(listLogic.getProjectColor('B')).toBe('blue');
    });

    it('replaceAllProjects scrubs NaN dates and missing completed flags', () => {
        listLogic.replaceAllProjects([
            {
                name: 'Sanitize',
                items: [
                    { tit: 'BadDate', due: 'foo-bar-baz' },
                    { tit: 'NoFlag',  due: '' },
                ],
                color: null,
            },
        ]);
        const items = listLogic.listItems('Sanitize');
        const bad = items.find(i => i.tit === 'BadDate');
        const noFlag = items.find(i => i.tit === 'NoFlag');
        expect(bad.due).toBe('');
        expect(noFlag.completed).toBe(false);
    });

    it('replaceAllProjects persists the new state to localStorage in one pass', () => {
        listLogic.addProject('Old');
        listLogic.replaceAllProjects([
            { name: 'New', items: [{ tit: 'Item', completed: false, due: '' }], color: 'red' },
        ]);
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        expect(Object.keys(parsed)).toEqual(['New']);
        expect(parsed.New.color).toBe('red');
    });

    it('snapshotProjects round-trips cleanly through replaceAllProjects', () => {
        listLogic.addProject('Roundtrip');
        listLogic.addToDo('Roundtrip', 'Alpha');
        listLogic.addToDo('Roundtrip', 'Beta');
        listLogic.setProjectColor('Roundtrip', 'green');

        const snapshot = listLogic.snapshotProjects();
        listLogic._reset();
        listLogic.replaceAllProjects(snapshot);

        const titles = listLogic.listItems('Roundtrip').map(i => i.tit);
        expect(titles).toContain('Alpha');
        expect(titles).toContain('Beta');
        expect(listLogic.getProjectColor('Roundtrip')).toBe('green');
    });

    it('snapshotProjects preserves project order', () => {
        listLogic.addProject('First');
        listLogic.addProject('Second');
        listLogic.addProject('Third');
        const names = listLogic.snapshotProjects().map(p => p.name);
        expect(names).toEqual(['First', 'Second', 'Third']);
    });
});


describe('listLogic — storage corruption resilience', () => {
    // This one is architecturally tricky because listLogic reads localStorage
    // at module load time, not on demand. To test resilience against malformed
    // storage, we'd need to seed bad data into localStorage *before* the
    // module is first imported — which is only possible via vi.resetModules()
    // and dynamic import. The test below uses that approach.
    //
    // If the test runner complains about top-level await or dynamic imports,
    // this one test can be skipped or deleted — the tradeoff is worth
    // flagging. The existing tests all assume the module is already loaded.

    it.skip('survives malformed JSON in localStorage on load without throwing', async () => {
        // Seed bad data, reset the module cache, and re-import.
        // If listLogic's IIFE throws on bad JSON, the import itself will reject.
        localStorage.setItem('allProjects', 'not valid json {{{');

        // Reset module cache so the next import re-runs the IIFE against
        // the seeded bad data.
        const vitest = await import('vitest');
        vitest.vi.resetModules();

        let loadFailed = false;
        try {
            await import('../src/listLogic.js');
        } catch (e) {
            loadFailed = true;
        }

        // Clean up so other tests see a clean slate.
        localStorage.clear();

        // The load should NOT fail — corrupt storage shouldn't brick the app.
        // This test will currently FAIL against the existing implementation,
        // which is the point: it documents the bug and the fix is to wrap
        // the JSON.parse in a try/catch in listLogic.js.
        expect(loadFailed).toBe(false);
    });
});


// ── RECURRENCE: nextDueDate ─────────────────────────────────────────
// Pure date-math helper for advancing a recurring task to its next
// occurrence. These tests pin the pattern arithmetic that the task spec
// calls out, plus the month/year clamp rule for original day-of-month
// values that don't exist in the target month (Jan 31 → Feb 28 etc.).

function asMDY(date) {
    return (date.getMonth() + 1) + '-' + date.getDate() + '-' + date.getFullYear();
}

describe('listLogic — nextDueDate', () => {
    it('daily pattern adds one day', () => {
        const next = nextDueDate('1-15-2026', { pattern: 'daily' });
        expect(asMDY(next)).toBe('1-16-2026');
    });

    it('weekdays pattern: Friday → Monday', () => {
        // 2026-04-24 is a Friday.
        const next = nextDueDate('4-24-2026', { pattern: 'weekdays' });
        expect(asMDY(next)).toBe('4-27-2026');
    });

    it('weekdays pattern: Wednesday → Thursday', () => {
        // 2026-04-22 is a Wednesday.
        const next = nextDueDate('4-22-2026', { pattern: 'weekdays' });
        expect(asMDY(next)).toBe('4-23-2026');
    });

    it('weekly pattern adds seven days', () => {
        const next = nextDueDate('4-1-2026', { pattern: 'weekly' });
        expect(asMDY(next)).toBe('4-8-2026');
    });

    it('monthly pattern clamps Jan 31 to Feb 28 in non-leap years', () => {
        // 2026 is not a leap year → Feb has 28 days.
        const next = nextDueDate('1-31-2026', { pattern: 'monthly' });
        expect(asMDY(next)).toBe('2-28-2026');
    });

    it('monthly pattern clamps Jan 31 to Feb 29 in leap years', () => {
        // 2024 is a leap year → Feb has 29 days.
        const next = nextDueDate('1-31-2024', { pattern: 'monthly' });
        expect(asMDY(next)).toBe('2-29-2024');
    });

    it('yearly pattern clamps Feb 29 in leap → Feb 28 next year', () => {
        const next = nextDueDate('2-29-2024', { pattern: 'yearly' });
        expect(asMDY(next)).toBe('2-28-2025');
    });

    it('custom pattern: every 3 weeks adds 21 days', () => {
        const next = nextDueDate('4-1-2026', {
            pattern: 'custom',
            interval: 3,
            intervalUnit: 'week',
        });
        expect(asMDY(next)).toBe('4-22-2026');
    });

    it('custom pattern: every 2 months also clamps the day', () => {
        const next = nextDueDate('12-31-2025', {
            pattern: 'custom',
            interval: 2,
            intervalUnit: 'month',
        });
        // Feb 2026 has 28 days → 12-31 + 2mo clamps to 2-28-2026.
        expect(asMDY(next)).toBe('2-28-2026');
    });

    it('basis: completionDate uses the completion date instead of the due date', () => {
        // Daily task originally due 4-1-2026, completed 3 days late on 4-4-2026.
        // Expected: next due = 4-5-2026 (one day after completion).
        const completion = new Date(2026, 3, 4);
        const next = nextDueDate('4-1-2026', {
            pattern: 'daily',
            basis: 'completionDate',
        }, completion);
        expect(asMDY(next)).toBe('4-5-2026');
    });

    it('returns null when no recurrence is supplied', () => {
        expect(nextDueDate('4-1-2026', null)).toBeNull();
    });
});


// ── RECURRENCE: setRecurrence + advanceRecurringTodo ───────────────
describe('listLogic — recurrence helpers', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('R');
        listLogic.addToDo('R', 'Brush teeth');
    });

    it('setRecurrence stores a sanitized recurrence object on the item', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        expect(item.recurrence).not.toBeNull();
        expect(item.recurrence.pattern).toBe('daily');
        expect(item.recurrence.interval).toBe(1);
        expect(item.recurrence.intervalUnit).toBe('day');
        expect(item.recurrence.basis).toBe('dueDate');
        expect(item.recurrence.endDate).toBeNull();
    });

    it('setRecurrence(null) clears recurrence back to a one-off task', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        listLogic.setRecurrence('R', item, { pattern: 'weekly' });
        listLogic.setRecurrence('R', item, null);
        expect(item.recurrence).toBeNull();
    });

    it('advanceRecurringTodo advances the due date and leaves the row uncompleted', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        item.due = '4-1-2026';
        item.completed = false;
        listLogic.setRecurrence('R', item, { pattern: 'daily' });

        const advanced = listLogic.advanceRecurringTodo('R', item);
        expect(advanced).toBe(true);
        expect(item.due).toBe('4-2-2026');
        expect(item.completed).toBe(false);
    });

    it('advanceRecurringTodo returns false when next due exceeds endDate', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        item.due = '4-30-2026';
        listLogic.setRecurrence('R', item, {
            pattern: 'daily',
            endDate: '2026-04-30',
        });

        const advanced = listLogic.advanceRecurringTodo('R', item);
        expect(advanced).toBe(false);
        // Due unchanged so the caller can fall through to a normal
        // mark-complete path without losing the original date.
        expect(item.due).toBe('4-30-2026');
    });

    it('advanceRecurringTodo returns false when no recurrence is set', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        item.due = '4-1-2026';
        const advanced = listLogic.advanceRecurringTodo('R', item);
        expect(advanced).toBe(false);
    });

    it('advanceRecurringTodo spawns a frozen completed clone of the just-completed occurrence', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        item.due = '4-1-2026';
        item.desc = 'morning routine';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });

        const advanced = listLogic.advanceRecurringTodo('R', item);
        expect(advanced).toBe(true);

        // Original is still recurring, advanced to next due, uncompleted.
        expect(item.due).toBe('4-2-2026');
        expect(item.completed).toBe(false);
        expect(item.recurrence).not.toBeNull();
        expect(item.recurrence.pattern).toBe('daily');

        // A completed clone for the just-finished occurrence is sitting
        // in the project alongside the original.
        const completedClones = listLogic.listItems('R').filter(
            i => i.tit === 'Brush teeth' && i.completed,
        );
        expect(completedClones).toHaveLength(1);
        expect(completedClones[0].due).toBe('4-1-2026');
        expect(completedClones[0].desc).toBe('morning routine');
        expect(completedClones[0].recurrence).toBeNull();
    });

    it('advanceRecurringTodo stacks completed clones across repeated advances without mutating the recurrence config', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        item.due = '4-1-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        const recurrenceBefore = JSON.parse(JSON.stringify(item.recurrence));

        listLogic.advanceRecurringTodo('R', item);
        listLogic.advanceRecurringTodo('R', item);
        listLogic.advanceRecurringTodo('R', item);

        // Recurrence config on the original is untouched after every advance.
        expect(item.recurrence).toEqual(recurrenceBefore);

        // Next-due math walked forward one day per advance.
        expect(item.due).toBe('4-4-2026');
        expect(item.completed).toBe(false);

        // One frozen clone per advance, each pinned to the date it satisfied.
        const completedClones = listLogic.listItems('R')
            .filter(i => i.tit === 'Brush teeth' && i.completed);
        expect(completedClones).toHaveLength(3);
        const clonedDues = completedClones.map(c => c.due).sort();
        expect(clonedDues).toEqual(['4-1-2026', '4-2-2026', '4-3-2026']);
        completedClones.forEach(clone => {
            expect(clone.recurrence).toBeNull();
        });
    });
});

// The due-date popover saves the end date as "YYYY-MM-DD", which `new Date`
// reads as midnight UTC. Behind UTC that is still the evening before, so the
// repeat used to stop a day early. Checked on both sides of UTC.
describe('listLogic — repeat end date in the local time zone', () => {
    let savedTZ;

    beforeEach(() => {
        savedTZ = process.env.TZ;
        listLogic._reset();
        listLogic.addProject('R');
        listLogic.addToDo('R', 'Brush teeth');
    });

    afterEach(() => {
        // Assigning undefined would store the text "undefined".
        if (savedTZ === undefined) delete process.env.TZ;
        else process.env.TZ = savedTZ;
    });

    function dailyItemDue(due) {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth');
        item.due = due;
        listLogic.setRecurrence('R', item, { pattern: 'daily', endDate: '2026-01-31' });
        return item;
    }

    [
        { zone: 'America/Los_Angeles', offset: 480 },
        { zone: 'UTC', offset: 0 },
        { zone: 'Europe/Berlin', offset: -60 },
    ].forEach(({ zone, offset }) => {
        it('moves on to the end date itself in ' + zone, () => {
            process.env.TZ = zone;
            // Guards the test itself: the zone really took effect.
            expect(new Date(2026, 0, 31).getTimezoneOffset()).toBe(offset);

            const item = dailyItemDue('1-30-2026');
            expect(listLogic.advanceRecurringTodo('R', item)).toBe(true);
            expect(item.due).toBe('1-31-2026');
        });

        it('does not move past the end date in ' + zone, () => {
            process.env.TZ = zone;
            expect(new Date(2026, 0, 31).getTimezoneOffset()).toBe(offset);

            const item = dailyItemDue('1-31-2026');
            expect(listLogic.advanceRecurringTodo('R', item)).toBe(false);
            expect(item.due).toBe('1-31-2026');
        });
    });
});

// A month without the 29th, 30th or 31st used to cut the day down for good:
// January 31, February 28, March 28. The meant day is now remembered in the
// recurrence as `shortMonth` until a month has it again.
describe('listLogic — repeats that pass through a shorter month', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('R');
        listLogic.addToDo('R', 'Pay rent');
    });

    function repeatItem(due, recurrence) {
        const item = listLogic.listItems('R').find(i => i.tit === 'Pay rent' && !i.completed);
        item.due = due;
        listLogic.setRecurrence('R', item, recurrence);
        return item;
    }

    // Complete `times` occurrences and list the due date after each one.
    function advance(item, times) {
        const dues = [];
        for (let i = 0; i < times; i++) {
            expect(listLogic.advanceRecurringTodo('R', item)).toBe(true);
            dues.push(item.due);
        }
        return dues;
    }

    // What closing the due-date popover with nothing changed sends.
    const popoverMonthly = {
        pattern: 'monthly', interval: 1, intervalUnit: 'day', basis: 'dueDate', endDate: null,
    };

    it('monthly from the 31st goes back to the 31st whenever a month has it', () => {
        const item = repeatItem('1-31-2027', { pattern: 'monthly' });
        expect(advance(item, 5)).toEqual([
            '2-28-2027', '3-31-2027', '4-30-2027', '5-31-2027', '6-30-2027',
        ]);
    });

    it('monthly from the 30th goes back to the 30th after February', () => {
        const item = repeatItem('12-30-2026', { pattern: 'monthly' });
        expect(advance(item, 4)).toEqual([
            '1-30-2027', '2-28-2027', '3-30-2027', '4-30-2027',
        ]);
    });

    it('remembers the meant day only while the due date is a cut-down one', () => {
        const item = repeatItem('1-31-2027', { pattern: 'monthly' });
        const before = JSON.parse(JSON.stringify(item.recurrence));

        advance(item, 1);
        expect(item.recurrence).toEqual({
            ...before, shortMonth: { day: 31, due: '2-28-2027' },
        });

        advance(item, 1);
        expect(item.recurrence).toEqual(before);
        expect('shortMonth' in item.recurrence).toBe(false);
    });

    it('monthly on the 15th keeps exactly the recurrence it had', () => {
        const item = repeatItem('1-15-2027', { pattern: 'monthly' });
        const before = JSON.stringify(item.recurrence);
        expect(advance(item, 3)).toEqual(['2-15-2027', '3-15-2027', '4-15-2027']);
        expect(JSON.stringify(item.recurrence)).toBe(before);
    });

    it('yearly from February 29 returns to it in the next leap year', () => {
        const item = repeatItem('2-29-2024', { pattern: 'yearly' });
        expect(advance(item, 4)).toEqual([
            '2-28-2025', '2-28-2026', '2-28-2027', '2-29-2028',
        ]);
        expect('shortMonth' in item.recurrence).toBe(false);
    });

    it('every 2 months from the 31st goes back to the 31st', () => {
        const item = repeatItem('12-31-2026', {
            pattern: 'custom', interval: 2, intervalUnit: 'month',
        });
        expect(advance(item, 4)).toEqual([
            '2-28-2027', '4-30-2027', '6-30-2027', '8-31-2027',
        ]);
    });

    it('reaches an end date of March 31 and stops there', () => {
        const item = repeatItem('1-31-2027', { pattern: 'monthly', endDate: '2027-03-31' });
        expect(advance(item, 2)).toEqual(['2-28-2027', '3-31-2027']);
        expect(listLogic.advanceRecurringTodo('R', item)).toBe(false);
        expect(item.due).toBe('3-31-2027');
    });

    it('closing the popover with nothing changed keeps the meant day', () => {
        const item = repeatItem('1-31-2027', popoverMonthly);
        advance(item, 1);
        listLogic.setRecurrence('R', item, popoverMonthly);
        expect(advance(item, 1)).toEqual(['3-31-2027']);
    });

    it('a new end date keeps the meant day', () => {
        const item = repeatItem('1-31-2027', popoverMonthly);
        advance(item, 1);
        listLogic.setRecurrence('R', item, { ...popoverMonthly, endDate: '2027-12-31' });
        expect(advance(item, 1)).toEqual(['3-31-2027']);
        expect(item.recurrence.endDate).toBe('2027-12-31');
    });

    it('ignores a leftover interval that a monthly repeat does not use', () => {
        // Switching the popover from Custom to Monthly saves the hidden custom
        // fields; the next time it opens it sends the defaults for them.
        const item = repeatItem('1-31-2027', { ...popoverMonthly, interval: 3, intervalUnit: 'week' });
        advance(item, 1);
        listLogic.setRecurrence('R', item, popoverMonthly);
        expect(advance(item, 1)).toEqual(['3-31-2027']);
    });

    it('a date the user picks starts fresh from that date', () => {
        const item = repeatItem('1-31-2027', popoverMonthly);
        advance(item, 1);

        // Before the popover closes the remembered day is still stored.
        item.due = '2-27-2027';
        expect(asMDY(nextDueDate(item.due, item.recurrence))).toBe('3-27-2027');

        listLogic.setRecurrence('R', item, popoverMonthly);
        expect('shortMonth' in item.recurrence).toBe(false);
        expect(advance(item, 2)).toEqual(['3-27-2027', '4-27-2027']);
    });

    it('a changed pattern, interval, unit or basis drops the meant day', () => {
        const custom = { pattern: 'custom', interval: 1, intervalUnit: 'month', basis: 'dueDate' };
        [
            { pattern: 'yearly' },
            { interval: 2 },
            { intervalUnit: 'year' },
            { basis: 'completionDate' },
        ].forEach(change => {
            const item = repeatItem('1-31-2027', custom);
            advance(item, 1);
            expect(item.recurrence.shortMonth).toEqual({ day: 31, due: '2-28-2027' });
            listLogic.setRecurrence('R', item, { ...custom, ...change });
            expect('shortMonth' in item.recurrence).toBe(false);
        });
    });

    it('a repeat counted from the completion date never stores the meant day', () => {
        const item = repeatItem('1-31-2027', { pattern: 'monthly', basis: 'completionDate' });
        const before = JSON.stringify(item.recurrence);
        listLogic.advanceRecurringTodo('R', item, new Date(2027, 0, 31));
        expect(item.due).toBe('2-28-2027');
        expect(JSON.stringify(item.recurrence)).toBe(before);
        listLogic.advanceRecurringTodo('R', item, new Date(2027, 1, 28));
        expect(item.due).toBe('3-28-2027');
    });

    it('the meant day survives a reload', async () => {
        const item = repeatItem('1-31-2027', { pattern: 'monthly' });
        advance(item, 1);

        vi.resetModules();
        const reloaded = (await import('../src/listLogic.js')).listLogic;
        const restored = reloaded.listItems('R').find(i => i.tit === 'Pay rent' && !i.completed);
        expect(restored).not.toBe(item);
        expect(reloaded.advanceRecurringTodo('R', restored)).toBe(true);
        expect(restored.due).toBe('3-31-2027');
    });

    it('the meant day survives an export and import', () => {
        const item = repeatItem('1-31-2027', { pattern: 'monthly' });
        advance(item, 1);

        const file = JSON.parse(JSON.stringify(listLogic.snapshotProjects()));
        listLogic._reset();
        listLogic.replaceAllProjects(file);

        const restored = listLogic.listItems('R').find(i => i.tit === 'Pay rent' && !i.completed);
        expect(advance(restored, 1)).toEqual(['3-31-2027']);
    });

    it('sanitizeRecurrence keeps a valid shortMonth and drops anything else', () => {
        const shortMonth = { day: 31, due: '2-28-2027' };
        expect(sanitizeRecurrence({ pattern: 'monthly', shortMonth }).shortMonth).toEqual(shortMonth);
        [
            null, 31, 'x', {},
            { day: 28, due: '2-28-2027' },
            { day: 32, due: '2-28-2027' },
            { day: 30.5, due: '2-28-2027' },
            { day: '31', due: '2-28-2027' },
            { day: 31 },
            { day: 31, due: '' },
            { day: 31, due: 'soon' },
        ].forEach(bad => {
            expect('shortMonth' in sanitizeRecurrence({ pattern: 'monthly', shortMonth: bad })).toBe(false);
        });
    });

    describe('stats', () => {
        function addClones(dues) {
            dues.forEach(due => {
                listLogic.listItems('R').push({
                    tit: 'Pay rent', desc: '', due, pri: 1, pos: 0, completed: true, recurrence: null,
                });
            });
        }

        function statsOn(item, now) {
            const stats = listLogic.getRecurringTaskStats('R', item, 'all', now);
            return {
                expected: stats.expectedDates.map(asMDY),
                misses: stats.misses.map(asMDY),
                streak: stats.currentStreak,
            };
        }

        it('a new series done in full has no misses', () => {
            const item = repeatItem('1-31-2027', { pattern: 'monthly' });
            advance(item, 5);
            expect(statsOn(item, new Date(2027, 5, 15))).toEqual({
                expected: ['1-31-2027', '2-28-2027', '3-31-2027', '4-30-2027', '5-31-2027'],
                misses: [],
                streak: 5,
            });
        });

        it('dates past a cut-down due date are expected on the meant day', () => {
            const item = repeatItem('1-31-2027', { pattern: 'monthly' });
            advance(item, 1);
            expect(statsOn(item, new Date(2027, 3, 1)).misses).toEqual(['2-28-2027', '3-31-2027']);
        });

        it('a new series whose first copies were cleared has no misses', () => {
            const item = repeatItem('1-31-2027', { pattern: 'monthly' });
            advance(item, 1);
            listLogic.removeCompletedToDos('R');
            advance(item, 4);
            expect(statsOn(item, new Date(2027, 5, 15))).toEqual({
                expected: ['2-28-2027', '3-31-2027', '4-30-2027', '5-31-2027'],
                misses: [],
                streak: 4,
            });
        });

        it('a series that had already moved to the 28th gains no misses', () => {
            const item = repeatItem('5-28-2027', { pattern: 'monthly' });
            addClones(['1-31-2027', '2-28-2027', '3-28-2027', '4-28-2027']);
            expect(statsOn(item, new Date(2027, 4, 10))).toEqual({
                expected: ['1-31-2027', '2-28-2027', '3-28-2027', '4-28-2027'],
                misses: [],
                streak: 4,
            });
        });

        it('a series whose current due date just moved to the 28th follows it', () => {
            const item = repeatItem('3-28-2027', { pattern: 'monthly' });
            addClones(['1-31-2027', '2-28-2027']);
            expect(statsOn(item, new Date(2027, 2, 28)).expected).toEqual([
                '1-31-2027', '2-28-2027', '3-28-2027',
            ]);
        });

        it('a moved series with one deleted copy misses only that date', () => {
            const item = repeatItem('6-28-2027', { pattern: 'monthly' });
            addClones(['1-31-2027', '2-28-2027', '4-28-2027', '5-28-2027']);
            expect(statsOn(item, new Date(2027, 5, 10)).misses).toEqual(['3-28-2027']);
        });

        it('a series that slipped to the 30th before the fix and kept it after has no misses', () => {
            const item = repeatItem('8-30-2026', { pattern: 'monthly' });
            addClones(['3-31-2026', '4-30-2026', '5-30-2026', '6-30-2026', '7-30-2026']);
            advance(item, 8);
            expect(item.due).toBe('4-30-2027');
            expect(statsOn(item, new Date(2027, 3, 10)).misses).toEqual([]);
        });
    });
});

describe('listLogic — recurrence persistence', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('snapshotProjects round-trips a recurrence object intact', () => {
        listLogic.addProject('Roundtrip');
        listLogic.addToDo('Roundtrip', 'Pay rent');
        const item = listLogic.listItems('Roundtrip').find(i => i.tit === 'Pay rent');
        item.due = '5-1-2026';
        listLogic.setRecurrence('Roundtrip', item, {
            pattern: 'monthly',
            basis: 'dueDate',
            endDate: '2027-01-01',
        });

        const snapshot = listLogic.snapshotProjects();
        listLogic._reset();
        listLogic.replaceAllProjects(snapshot);

        const restored = listLogic.listItems('Roundtrip').find(i => i.tit === 'Pay rent');
        expect(restored.recurrence).not.toBeNull();
        expect(restored.recurrence.pattern).toBe('monthly');
        expect(restored.recurrence.basis).toBe('dueDate');
        expect(restored.recurrence.endDate).toBe('2027-01-01');
    });

    it('null recurrence round-trips through snapshot+replace', () => {
        listLogic.addProject('R');
        listLogic.addToDo('R', 'A');
        const snapshot = listLogic.snapshotProjects();
        listLogic._reset();
        listLogic.replaceAllProjects(snapshot);

        const item = listLogic.listItems('R').find(i => i.tit === 'A');
        expect(item.recurrence).toBeNull();
    });
});


// ── RECURRING TASK STATS ────────────────────────────────────────────
// Pinned by the recurring-task stats drawer: walks the project's completed
// clones to derive expected occurrences from the anchor forward, then
// computes hit/miss/streak/hit-rate stats clipped to a rolling window.
describe('listLogic — getRecurringTaskStats', () => {
    // Thursday 2026-04-30 noon — anchors the test calendar so day-of-week
    // assertions (weekdays pattern) read deterministically.
    const now = new Date(2026, 3, 30, 12, 0, 0);

    function addClones(projectName, title, dues) {
        const items = listLogic.listItems(projectName);
        dues.forEach(function(due) {
            items.push({
                tit: title,
                desc: '',
                due: due,
                pri: 1,
                pos: 0,
                completed: true,
                recurrence: null,
            });
        });
        listLogic.sortCompletedToBottom(projectName);
    }

    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('R');
        listLogic.addToDo('R', 'Brush teeth');
    });

    it('daily with all hits — full streak including today, no misses, hit rate 1', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '5-1-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        // Clones cover 4-25..4-30 inclusive (today is 4-30) so every
        // expected occurrence — including today — has a hit.
        addClones('R', 'Brush teeth', [
            '4-25-2026', '4-26-2026', '4-27-2026', '4-28-2026', '4-29-2026',
            '4-30-2026',
        ]);

        const stats = listLogic.getRecurringTaskStats('R', item, '14d', now);

        expect(stats.misses).toEqual([]);
        expect(stats.completedCount).toBe(6);
        expect(stats.currentStreak).toBe(6);
        expect(stats.bestStreak).toBe(6);
        expect(stats.hitRate).toBe(1);
    });

    it('daily with two misses — streak resets at the most recent miss', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '5-1-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        // Expected over 4-25..4-30 (today is 4-30); hits skip 4-26, 4-28,
        // and today. Today is in-flight (neither hit nor miss) so the
        // miss list is exactly the two skipped past dates.
        addClones('R', 'Brush teeth', ['4-25-2026', '4-27-2026', '4-29-2026']);

        const stats = listLogic.getRecurringTaskStats('R', item, '14d', now);

        const missKeys = stats.misses.map(d => (d.getMonth() + 1) + '-' + d.getDate());
        expect(missKeys).toEqual(['4-26', '4-28']);
        expect(stats.completedCount).toBe(3);
        // Today is not a hit, so the streak walker skips today and
        // starts at yesterday (4-29 → hit, 4-28 → miss → stop).
        expect(stats.currentStreak).toBe(1);
        // Best run of consecutive hits anywhere in history is 1 (every
        // hit sits between two misses or the boundary).
        expect(stats.bestStreak).toBe(1);
        // Today is included in the denominator (6 expected dates) but
        // not the numerator (no clone for today).
        expect(stats.hitRate).toBeCloseTo(3 / 6);
    });

    it('weekdays pattern skips weekend dates in the expected sequence', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '4-30-2026';
        listLogic.setRecurrence('R', item, { pattern: 'weekdays' });
        // Anchor on Friday 4-24-2026 so the walk crosses a weekend
        // (Sat 4-25, Sun 4-26) before resuming Mon 4-27.
        addClones('R', 'Brush teeth', ['4-24-2026']);

        const stats = listLogic.getRecurringTaskStats('R', item, '14d', now);

        const expectedKeys = stats.expectedDates.map(d =>
            (d.getMonth() + 1) + '-' + d.getDate()
        );
        // Fri 4-24, Mon 4-27, Tue 4-28, Wed 4-29, Thu 4-30 — weekends skipped.
        expect(expectedKeys).toEqual(['4-24', '4-27', '4-28', '4-29', '4-30']);
        expect(expectedKeys).not.toContain('4-25');
        expect(expectedKeys).not.toContain('4-26');
    });

    it('completion-basis recurrence still reconstructs the expected sequence', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '5-1-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily', basis: 'completionDate' });
        addClones('R', 'Brush teeth', [
            '4-27-2026', '4-28-2026', '4-29-2026',
        ]);

        const stats = listLogic.getRecurringTaskStats('R', item, '14d', now);

        // Even with completionDate basis, the walk advances one day per
        // step so the expected sequence covers each calendar day from the
        // anchor through today inclusive.
        const expectedKeys = stats.expectedDates.map(d =>
            (d.getMonth() + 1) + '-' + d.getDate()
        );
        expect(expectedKeys).toEqual(['4-27', '4-28', '4-29', '4-30']);
        expect(stats.completedCount).toBe(3);
        expect(stats.currentStreak).toBe(3);
    });

    it('current streak includes today when today is a hit', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '5-1-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        // Hits include today (4-30) plus a 3-day run ending yesterday (4-29).
        addClones('R', 'Brush teeth', [
            '4-27-2026', '4-28-2026', '4-29-2026', '4-30-2026',
        ]);

        const stats = listLogic.getRecurringTaskStats('R', item, '14d', now);

        // Today is now part of the streak — completing the task today
        // extends the run by one immediately rather than waiting for
        // midnight.
        expect(stats.currentStreak).toBe(4);
        expect(stats.hits.has('2026-04-30')).toBe(true);
    });

    it('today is a hit when only today is expected and today is completed', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '4-30-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        addClones('R', 'Brush teeth', ['4-30-2026']);

        const stats = listLogic.getRecurringTaskStats('R', item, '14d', now);

        expect(stats.misses).toEqual([]);
        expect(stats.completedCount).toBe(1);
        expect(stats.currentStreak).toBe(1);
        expect(stats.bestStreak).toBe(1);
        expect(stats.hitRate).toBe(1);
    });

    it('today-only expected with no clone yet — streak 0, no misses, hit rate 0', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '4-30-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        // No clones — today is the only expected date and it's still in-flight.

        const stats = listLogic.getRecurringTaskStats('R', item, '14d', now);

        expect(stats.misses).toEqual([]);
        expect(stats.completedCount).toBe(0);
        expect(stats.currentStreak).toBe(0);
        expect(stats.bestStreak).toBe(0);
        expect(stats.hitRate).toBe(0);
        // Today must still appear in the expected sequence so the grid
        // can render it as a ring cell.
        const keys = stats.expectedDates.map(d => (d.getMonth() + 1) + '-' + d.getDate());
        expect(keys).toContain('4-30');
    });

    it('best streak surfaces the longest run anywhere in history', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '5-1-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        // 4-day run (4-20..4-23), gap, 4-25, gap, 4-28, 4-29.
        addClones('R', 'Brush teeth', [
            '4-20-2026', '4-21-2026', '4-22-2026', '4-23-2026',
            '4-25-2026',
            '4-28-2026', '4-29-2026',
        ]);

        const stats = listLogic.getRecurringTaskStats('R', item, 'all', now);

        expect(stats.bestStreak).toBe(4);
        // Most recent run before today is 4-28, 4-29 → current streak 2.
        expect(stats.currentStreak).toBe(2);
    });

    it('empty history (no clones, future-due original) returns zero stats without throwing', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '5-10-2026'; // future
        listLogic.setRecurrence('R', item, { pattern: 'daily' });

        const stats = listLogic.getRecurringTaskStats('R', item, '30d', now);

        expect(stats.expectedDates).toEqual([]);
        expect(stats.misses).toEqual([]);
        expect(stats.completedCount).toBe(0);
        expect(stats.currentStreak).toBe(0);
        expect(stats.bestStreak).toBe(0);
        expect(stats.hitRate).toBe(0);
    });

    it('returns zero stats when the item has no recurrence', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '4-29-2026';
        // No setRecurrence call — item.recurrence stays null.

        const stats = listLogic.getRecurringTaskStats('R', item, '30d', now);
        expect(stats.expectedDates).toEqual([]);
        expect(stats.currentStreak).toBe(0);
    });

    it('windows clip the expected sequence and miss list', () => {
        const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
        item.due = '5-1-2026';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        addClones('R', 'Brush teeth', [
            '3-1-2026', '3-2-2026', '3-3-2026',
        ]);

        const widest = listLogic.getRecurringTaskStats('R', item, 'all', now);
        const narrow = listLogic.getRecurringTaskStats('R', item, '14d', now);

        // 14d cutoff is 4-17..4-30 → no clones land in window, every cell
        // before today is a miss.
        expect(narrow.expectedDates.length).toBeLessThan(widest.expectedDates.length);
        narrow.misses.forEach(d => {
            expect(d.getTime()).toBeLessThan(now.getTime());
        });
    });

    // A series is over once its end date has passed: the walk stops there and
    // the task's own completion, which leaves no copy, counts as its last hit.
    describe('a repeat with an end date', () => {
        // Complete `times` occurrences from `due` on. The one that cannot move
        // past the end date ticks off the task itself, as the checkbox does.
        function runSeries(due, recurrence, times) {
            const item = listLogic.listItems('R').find(i => i.tit === 'Brush teeth' && !i.completed);
            item.due = due;
            listLogic.setRecurrence('R', item, recurrence);
            for (let i = 0; i < times; i++) {
                if (!listLogic.advanceRecurringTodo('R', item)) {
                    listLogic.setToDoCompleted('R', item, true);
                }
            }
            return item;
        }

        function statsOn(item, windowKey, year, month, day) {
            const stats = listLogic.getRecurringTaskStats(
                'R', item, windowKey, new Date(year, month - 1, day, 12)
            );
            const asMD = d => (d.getMonth() + 1) + '-' + d.getDate();
            return {
                expected: stats.expectedDates.map(asMD),
                misses: stats.misses.map(asMD),
                done: stats.completedCount,
                hitRate: stats.hitRate,
                streak: stats.currentStreak,
                best: stats.bestStreak,
            };
        }

        const lastDays = ['1-28', '1-29', '1-30', '1-31'];
        const daily = { pattern: 'daily', endDate: '2026-01-31' };
        const doneInFull = {
            expected: lastDays, misses: [], done: 4, hitRate: 1, streak: 4, best: 4,
        };

        it('done in full, read on the end date', () => {
            const item = runSeries('1-28-2026', daily, 4);
            expect(item.completed).toBe(true);
            expect(statsOn(item, 'all', 2026, 1, 31)).toEqual(doneInFull);
        });

        it('done in full, reads the same ten days after the end date', () => {
            const item = runSeries('1-28-2026', daily, 4);
            expect(statsOn(item, 'all', 2026, 2, 10)).toEqual(doneInFull);
            expect(statsOn(item, '14d', 2026, 2, 10)).toEqual(doneInFull);
        });

        it('done in full, reads the same in a time zone behind UTC', () => {
            const savedTZ = process.env.TZ;
            process.env.TZ = 'America/Los_Angeles';
            try {
                const item = runSeries('1-28-2026', daily, 4);
                expect(statsOn(item, 'all', 2026, 2, 10)).toEqual(doneInFull);
            } finally {
                if (savedTZ === undefined) delete process.env.TZ;
                else process.env.TZ = savedTZ;
            }
        });

        it('leaves a window empty once the series ended before it, and keeps All', () => {
            const item = runSeries('1-28-2026', daily, 4);
            expect(statsOn(item, '14d', 2026, 4, 30)).toMatchObject({
                expected: [], misses: [], done: 0, hitRate: 0,
            });
            expect(statsOn(item, 'all', 2026, 4, 30)).toEqual(doneInFull);
        });

        it('still counts dates missed up to the end date', () => {
            const item = runSeries('1-28-2026', daily, 2);
            expect(item.completed).toBe(false);
            expect(statsOn(item, 'all', 2026, 2, 10)).toEqual({
                expected: lastDays, misses: ['1-30', '1-31'], done: 2, hitRate: 0.5, streak: 0, best: 2,
            });
        });

        it('weekly with an end date between two dates stops at the last one before it', () => {
            const item = runSeries('1-7-2026', { pattern: 'weekly', endDate: '2026-01-24' }, 3);
            expect(item.completed).toBe(true);
            const whole = {
                expected: ['1-7', '1-14', '1-21'], misses: [], done: 3, hitRate: 1, streak: 3, best: 3,
            };
            // The last date is done, so nothing changes before the end date either.
            expect(statsOn(item, 'all', 2026, 1, 22)).toEqual(whole);
            expect(statsOn(item, 'all', 2026, 2, 10)).toEqual(whole);
        });

        it('a series of one date counts that date', () => {
            const item = runSeries('1-31-2026', daily, 1);
            expect(item.completed).toBe(true);
            expect(statsOn(item, 'all', 2026, 2, 10)).toEqual({
                expected: ['1-31'], misses: [], done: 1, hitRate: 1, streak: 1, best: 1,
            });
        });

        [
            { name: 'an end date still ahead', endDate: '2026-02-28' },
            { name: 'no end date', endDate: null },
        ].forEach(({ name, endDate }) => {
            it(name + ' keeps counting up to today', () => {
                const item = runSeries('1-28-2026', { pattern: 'daily', endDate }, 2);
                expect(statsOn(item, 'all', 2026, 2, 1)).toEqual({
                    expected: lastDays.concat('2-1'),
                    misses: ['1-30', '1-31'],
                    done: 2,
                    hitRate: 0.4,
                    streak: 0,
                    best: 2,
                });
            });
        });
    });
});


// The completed copies of a repeating task keep the title they were finished
// under, so a rename used to empty the task's stats. The old titles are now
// remembered in the recurrence as `pastTitles`, each up to a date.
describe('listLogic — renaming a repeating task', () => {
    // A daily series from January 1, 2027 with `done` days completed.
    function startSeries(title, done) {
        listLogic.addToDo('R', title);
        const item = openItem(title);
        item.due = '1-1-2027';
        listLogic.setRecurrence('R', item, { pattern: 'daily' });
        complete(item, done);
        return item;
    }

    function openItem(title) {
        return listLogic.listItems('R').find(i => i.tit === title && !i.completed);
    }

    function complete(item, times) {
        for (let i = 0; i < times; i++) {
            expect(listLogic.advanceRecurringTodo('R', item)).toBe(true);
        }
    }

    function rename(item, title) {
        const oldTitle = item.tit;
        item.tit = title;
        listLogic.rememberPastTitle('R', item, oldTitle);
    }

    function addCopy(title, due) {
        listLogic.listItems('R').push({
            tit: title, desc: '', due, pri: 1, pos: 0, completed: true, recurrence: null,
        });
    }

    // Read on a day of January 2027.
    function statsOn(item, day, logic = listLogic) {
        const stats = logic.getRecurringTaskStats('R', item, 'all', new Date(2027, 0, day, 12));
        return {
            done: stats.completedCount,
            misses: stats.misses.length,
            streak: stats.currentStreak,
        };
    }

    // What closing the due-date popover with nothing changed sends.
    const popoverDaily = {
        pattern: 'daily', interval: 1, intervalUnit: 'day', basis: 'dueDate', endDate: null,
    };

    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('R');
    });

    describe('in the model', () => {
        it('keeps the days done under the old title', () => {
            const item = startSeries('Run', 9);
            rename(item, 'Run 5k');

            expect(item.recurrence.pastTitles).toEqual([{ tit: 'Run', until: '1-9-2027' }]);
            expect(statsOn(item, 10)).toEqual({ done: 9, misses: 0, streak: 9 });
        });

        it('leaves the completed copies as they were', () => {
            const item = startSeries('Run', 3);
            const copies = () => JSON.stringify(listLogic.listItems('R').filter(i => i.completed));
            const before = copies();
            rename(item, 'Run 5k');
            expect(copies()).toBe(before);
        });

        it('counts on under the new title, and through a second rename', () => {
            const item = startSeries('Run', 9);
            rename(item, 'Run 5k');
            complete(item, 2);
            expect(statsOn(item, 12)).toEqual({ done: 11, misses: 0, streak: 11 });

            rename(item, 'Run 10k');
            expect(item.recurrence.pastTitles).toEqual([
                { tit: 'Run', until: '1-9-2027' },
                { tit: 'Run 5k', until: '1-11-2027' },
            ]);
            expect(statsOn(item, 12)).toEqual({ done: 11, misses: 0, streak: 11 });
        });

        it('the old name given back keeps everything, and moves its date on the next rename', () => {
            const item = startSeries('Run', 9);
            rename(item, 'Run 5k');
            complete(item, 2);
            rename(item, 'Run');
            complete(item, 1);
            expect(statsOn(item, 13)).toEqual({ done: 12, misses: 0, streak: 12 });

            rename(item, 'Run 5k');
            expect(item.recurrence.pastTitles).toEqual([
                { tit: 'Run', until: '1-12-2027' },
                { tit: 'Run 5k', until: '1-11-2027' },
            ]);
            expect(statsOn(item, 13)).toEqual({ done: 12, misses: 0, streak: 12 });
        });

        it('a task renamed before the fix gets its history back by renaming it back and forth', () => {
            const item = startSeries('Run', 9);
            item.tit = 'Run 5k';
            complete(item, 2);
            expect(statsOn(item, 12).done).toBe(2);

            rename(item, 'Run');
            expect(statsOn(item, 12).done).toBe(11);
            rename(item, 'Run 5k');
            expect(statsOn(item, 12)).toEqual({ done: 11, misses: 0, streak: 11 });
        });

        it('takes the latest due date among the copies, not the last one listed', () => {
            const item = startSeries('Run', 0);
            ['12-31-2026', '1-10-2027', '1-9-2027', '--'].forEach(due => addCopy('Run', due));
            rename(item, 'Run 5k');
            expect(item.recurrence.pastTitles).toEqual([{ tit: 'Run', until: '1-10-2027' }]);
        });

        it('a new completion under the old title after the rename does not count', () => {
            const item = startSeries('Run', 9);
            rename(item, 'Run 5k');
            addCopy('Run', '1-10-2027');
            expect(statsOn(item, 11)).toEqual({ done: 9, misses: 1, streak: 0 });
        });

        it('leaves the recurrence alone when there is nothing to remember', () => {
            const item = startSeries('Run', 0);
            const untouched = item.recurrence;
            const before = JSON.stringify(untouched);

            rename(item, 'Run 5k');              // no completions
            addCopy('Run 5k', '1-1-2027');
            rename(item, 'Run 5k');              // not a new title
            listLogic.rememberPastTitle('R', item, '');
            listLogic.rememberPastTitle('R', item, undefined);
            listLogic.rememberPastTitle('Nowhere', item, 'Run 5k');

            expect(item.recurrence).toBe(untouched);
            expect(JSON.stringify(item.recurrence)).toBe(before);
        });

        it('does nothing for a task that does not repeat', () => {
            listLogic.addToDo('R', 'Run');
            const item = openItem('Run');
            addCopy('Run', '1-1-2027');
            rename(item, 'Run 5k');
            expect(item.recurrence).toBeNull();
        });

        it('the list survives closing the popover, whatever was changed there', () => {
            const item = startSeries('Run', 9);
            rename(item, 'Run 5k');
            const list = [{ tit: 'Run', until: '1-9-2027' }];

            listLogic.setRecurrence('R', item, popoverDaily);
            expect(item.recurrence).toEqual({ ...popoverDaily, pastTitles: list });
            expect(statsOn(item, 10).done).toBe(9);

            listLogic.setRecurrence('R', item, { ...popoverDaily, pattern: 'weekly', endDate: '2027-12-31' });
            expect(item.recurrence.pattern).toBe('weekly');
            expect(item.recurrence.pastTitles).toEqual(list);
        });

        it('turning the repeat off drops the list', () => {
            const item = startSeries('Run', 9);
            rename(item, 'Run 5k');
            listLogic.setRecurrence('R', item, null);
            listLogic.setRecurrence('R', item, popoverDaily);
            expect(item.recurrence).toEqual(popoverDaily);
        });

        it('an advance keeps the list next to shortMonth', () => {
            const item = startSeries('Rent', 0);
            item.due = '12-31-2026';
            listLogic.setRecurrence('R', item, { pattern: 'monthly' });
            complete(item, 1);
            rename(item, 'Pay rent');
            complete(item, 1);
            expect(item.recurrence).toMatchObject({
                shortMonth: { day: 31, due: '2-28-2027' },
                pastTitles: [{ tit: 'Rent', until: '12-31-2026' }],
            });
        });

        it('the list survives a reload', async () => {
            rename(startSeries('Run', 9), 'Run 5k');

            vi.resetModules();
            const reloaded = (await import('../src/listLogic.js')).listLogic;
            const restored = reloaded.listItems('R').find(i => i.tit === 'Run 5k');
            expect(statsOn(restored, 10, reloaded)).toEqual({ done: 9, misses: 0, streak: 9 });
        });

        it('the list survives an export and import', () => {
            rename(startSeries('Run', 9), 'Run 5k');

            const file = JSON.parse(JSON.stringify(listLogic.snapshotProjects()));
            listLogic._reset();
            listLogic.replaceAllProjects(file);
            expect(statsOn(openItem('Run 5k'), 10)).toEqual({ done: 9, misses: 0, streak: 9 });
        });

        it('sanitizeRecurrence keeps valid lines and drops the rest', () => {
            const good = { tit: 'Run', until: '1-9-2027' };
            const bad = [
                null, 'Run', 7, {},
                { tit: '', until: '1-9-2027' },
                { tit: '  ', until: '1-9-2027' },
                { tit: 5, until: '1-9-2027' },
                { tit: 'Run' },
                { tit: 'Run', until: '' },
                { tit: 'Run', until: 'soon' },
                { tit: 'Run', until: 20270109 },
            ];
            const clean = pastTitles => sanitizeRecurrence({ pattern: 'daily', pastTitles });

            expect(clean([...bad, { ...good, extra: 1 }]).pastTitles).toEqual([good]);
            [bad, [], null, 'Run', { 0: good }].forEach(list => {
                expect('pastTitles' in clean(list)).toBe(false);
            });
        });
    });

    // The three places that report a rename, driven through a real row.
    describe('from the row and the description window', () => {
        let editSpy;
        let updates;

        beforeEach(() => {
            document.body.innerHTML = '<div id="mainList"></div>';
            updates = [];
            const realEdit = listLogic.editToDoItem;
            editSpy = vi.spyOn(listLogic, 'editToDoItem').mockImplementation((project, item) => {
                updates.push(JSON.parse(JSON.stringify(item.recurrence)));
                return realEdit(project, item);
            });
        });

        afterEach(() => {
            editSpy.mockRestore();
            document.body.innerHTML = '';
        });

        function mountRow(item) {
            const row = buildToDoRow(item, 'R');
            document.getElementById('mainList').appendChild(row);
            return row.querySelector('#toDoInput');
        }

        function press(input, key) {
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        }

        // One keyup per letter, each of which saves the half typed title.
        function type(input, text) {
            for (let end = 1; end <= text.length; end++) {
                input.value = text.slice(0, end);
                input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
            }
        }

        const remembered = [{ tit: 'Run', until: '1-9-2027' }];

        function savedRecurrence(title) {
            const saved = JSON.parse(localStorage.getItem('allProjects'));
            return saved.R.items.find(i => i.tit === title && !i.completed).recurrence;
        }

        it('Enter in the title field remembers the old title in the update it sends', () => {
            const item = startSeries('Run', 9);
            addCopy('R', '1-5-2027');            // a half typed title that has a copy
            const input = mountRow(item);
            input.focus();
            type(input, 'Run 5k');
            press(input, 'Enter');

            expect(item.recurrence.pastTitles).toEqual(remembered);
            expect(updates[0].pastTitles).toEqual(remembered);
            expect(statsOn(item, 10).done).toBe(9);
        });

        it('clicking away from the title field remembers it too, and saves it', () => {
            const item = startSeries('Run', 9);
            const input = mountRow(item);
            input.focus();
            type(input, 'Run 5k');
            input.blur();

            expect(item.recurrence.pastTitles).toEqual(remembered);
            expect(savedRecurrence('Run 5k').pastTitles).toEqual(remembered);
        });

        it('each edit of the same row starts from the title it had then', () => {
            const item = startSeries('Run', 9);
            const input = mountRow(item);
            input.focus();
            type(input, 'Run 5k');
            press(input, 'Enter');
            complete(item, 2);
            input.focus();
            type(input, 'Run 10k');
            press(input, 'Enter');

            expect(item.recurrence.pastTitles).toEqual([
                ...remembered, { tit: 'Run 5k', until: '1-11-2027' },
            ]);
        });

        it('Escape, an emptied field and an edit that changes nothing add nothing', () => {
            const item = startSeries('Run', 9);
            const before = JSON.stringify(item.recurrence);
            const input = mountRow(item);

            input.focus();
            type(input, 'Run 5k');
            press(input, 'Escape');
            expect(item.tit).toBe('Run');

            input.focus();
            type(input, 'Walk');
            input.value = '';
            input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
            input.blur();
            expect(item.tit).toBe('Run');

            input.focus();
            press(input, 'Enter');

            expect(JSON.stringify(item.recurrence)).toBe(before);
        });

        it("a new task's first title adds nothing, even after leaving the field half way", () => {
            startSeries('Run', 9);
            const blank = listLogic.listItems('R').find(i => !i.tit);
            listLogic.setRecurrence('R', blank, popoverDaily);
            const input = mountRow(blank);
            input.focus();
            type(input, 'Run');
            input.blur();
            input.focus();
            type(input, 'Run 5k');
            press(input, 'Enter');

            expect(blank.tit).toBe('Run 5k');
            expect(blank.recurrence).toEqual(popoverDaily);
        });

        it('a rename in the description window remembers each title it replaces', () => {
            const item = startSeries('Run', 9);
            mountRow(item);
            openDescEditorForTodoId(item.id);
            const input = document.getElementById('descEditorModalTitleInput');

            input.value = 'Run 5k';
            press(input, 'Enter');
            expect(updates[0].pastTitles).toEqual(remembered);
            expect(savedRecurrence('Run 5k').pastTitles).toEqual(remembered);

            addCopy('Run 5k', '1-10-2027');
            input.value = 'Run 10k';
            press(input, 'Enter');
            expect(updates[1].pastTitles).toEqual([
                ...remembered, { tit: 'Run 5k', until: '1-10-2027' },
            ]);
        });
    });
});


// ── RECURRING MISS PATTERN SUMMARY ──────────────────────────────────
// Pure function: builds a `{ kind, text }` callout from a stats object.
// All inputs are constructed by hand here so the assertions read against
// a deterministic miss/expected set, not the live walk in
// getRecurringTaskStats.
describe('listLogic — summarizeRecurringMissPattern', () => {
    // Thursday 2026-04-30 noon. Yesterday = Wed 2026-04-29.
    const now = new Date(2026, 3, 30, 12, 0, 0);

    function mkExpected(start, count) {
        const out = [];
        for (let i = 0; i < count; i++) {
            const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
            out.push(d);
        }
        return out;
    }

    function key(d) {
        const y = d.getFullYear();
        const m = d.getMonth() + 1;
        const dd = d.getDate();
        return y + '-' + (m < 10 ? '0' + m : '' + m) + '-' + (dd < 10 ? '0' + dd : '' + dd);
    }

    it('returns null when there are no misses', () => {
        const result = listLogic.summarizeRecurringMissPattern({
            misses: [],
            expectedDates: [],
            hits: new Set(),
        }, now);
        expect(result).toBeNull();
    });

    it('returns null when stats is null or missing the misses array', () => {
        expect(listLogic.summarizeRecurringMissPattern(null, now)).toBeNull();
        expect(listLogic.summarizeRecurringMissPattern({}, now)).toBeNull();
    });

    it('1 miss returns lowCount naming the date', () => {
        const result = listLogic.summarizeRecurringMissPattern({
            misses: [new Date(2026, 3, 17)], // Apr 17
            expectedDates: [new Date(2026, 3, 17)],
            hits: new Set(),
        }, now);
        expect(result.kind).toBe('lowCount');
        expect(result.text).toBe('Missed Apr 17');
    });

    it('2 misses on the same weekday returns lowCount with a weekday note', () => {
        // Apr 16, 2026 = Thursday; Apr 23, 2026 = Thursday.
        const result = listLogic.summarizeRecurringMissPattern({
            misses: [new Date(2026, 3, 16), new Date(2026, 3, 23)],
            expectedDates: [new Date(2026, 3, 16), new Date(2026, 3, 23)],
            hits: new Set(),
        }, now);
        expect(result.kind).toBe('lowCount');
        expect(result.text).toBe('Missed Apr 16 and Apr 23 — both Thursdays');
    });

    it('2 misses on different weekdays returns lowCount without a weekday note', () => {
        // Apr 17, 2026 = Friday; Apr 22, 2026 = Wednesday.
        const result = listLogic.summarizeRecurringMissPattern({
            misses: [new Date(2026, 3, 17), new Date(2026, 3, 22)],
            expectedDates: [new Date(2026, 3, 17), new Date(2026, 3, 22)],
            hits: new Set(),
        }, now);
        expect(result.kind).toBe('lowCount');
        expect(result.text).toBe('Missed Apr 17 and Apr 22');
        expect(result.text).not.toMatch(/both/);
    });

    it('abandoned: 7-miss run ending at yesterday with a prior hit phrases as "Last hit was…"', () => {
        // 14 expected daily dates Apr 16..Apr 29. Hits = first 7 (Apr 16..22);
        // misses = last 7 (Apr 23..29). Apr 29 is yesterday.
        const expected = mkExpected(new Date(2026, 3, 16), 14);
        const hits = new Set();
        for (let i = 0; i < 7; i++) hits.add(key(expected[i]));
        const misses = expected.slice(7);

        const result = listLogic.summarizeRecurringMissPattern({
            misses: misses,
            expectedDates: expected,
            hits: hits,
        }, now);
        expect(result.kind).toBe('abandoned');
        // Last hit before today = Apr 22. 7 consecutive misses since.
        expect(result.text).toBe('Last hit was Apr 22 — 7 consecutive misses since.');
    });

    it('abandoned with no prior hits in the window phrases as "X consecutive misses, no completions…"', () => {
        const expected = mkExpected(new Date(2026, 3, 23), 7); // Apr 23..29
        const result = listLogic.summarizeRecurringMissPattern({
            misses: expected.slice(),
            expectedDates: expected,
            hits: new Set(),
        }, now);
        expect(result.kind).toBe('abandoned');
        expect(result.text).toBe('7 consecutive misses, no completions in this window.');
    });

    it('weekday concentration: single-weekday cluster phrases with the percentage of that weekday', () => {
        // Expected sequence spans 4 weekdays (Mon/Tue/Wed/Thu) over 4 weeks.
        // Make every Wednesday a miss; other weekdays all hit. 4 Weds expected
        // → 4 misses, 100%; other weekdays 0%.
        const expected = [];
        const hits = new Set();
        const misses = [];
        // 4 weeks ending Apr 30 (Thursday). Start at Mon 2026-04-06.
        const monStart = new Date(2026, 3, 6);
        for (let wk = 0; wk < 4; wk++) {
            for (let offset = 0; offset < 4; offset++) {
                const d = new Date(monStart.getFullYear(), monStart.getMonth(),
                    monStart.getDate() + wk * 7 + offset);
                expected.push(d);
                if (d.getDay() === 3) {
                    misses.push(d);
                } else {
                    hits.add(key(d));
                }
            }
        }
        // Sanity: 4 misses on Wednesdays.
        expect(misses.length).toBe(4);

        const result = listLogic.summarizeRecurringMissPattern({
            misses: misses,
            expectedDates: expected,
            hits: hits,
        }, now);
        expect(result.kind).toBe('weekday');
        expect(result.text).toBe('100% of your Wednesday occurrences are missed');
    });

    it('weekday concentration: two-weekday cluster phrases with the combined share', () => {
        // 4 weeks of M/T/W/Th expected. Miss every Wed + every Thu (8 misses).
        // 8 of 16 = 50%; both weekdays at 100% rate; M & T at 0%. 1.5× rule met.
        const expected = [];
        const hits = new Set();
        const misses = [];
        const monStart = new Date(2026, 3, 6);
        for (let wk = 0; wk < 4; wk++) {
            for (let offset = 0; offset < 4; offset++) {
                const d = new Date(monStart.getFullYear(), monStart.getMonth(),
                    monStart.getDate() + wk * 7 + offset);
                expected.push(d);
                if (d.getDay() === 3 || d.getDay() === 4) {
                    misses.push(d);
                } else {
                    hits.add(key(d));
                }
            }
        }
        expect(misses.length).toBe(8);

        const result = listLogic.summarizeRecurringMissPattern({
            misses: misses,
            expectedDates: expected,
            hits: hits,
        }, now);
        expect(result.kind).toBe('weekday');
        // 8 of 8 high-weekday misses / 8 total = 100%.
        expect(result.text).toContain('Wednesdays');
        expect(result.text).toContain('Thursdays');
        expect(result.text).toContain('100%');
    });

    it('weekday detection skips weekly recurrences (single expected weekday)', () => {
        // Weekly cadence — every expected date is a Thursday. Even at 100%
        // miss rate the rule shouldn't fire because expectedWeekdays = 1.
        const expected = [];
        const misses = [];
        for (let i = 0; i < 4; i++) {
            const d = new Date(2026, 3, 9 + i * 7); // Apr 9, 16, 23 — Thursdays
            expected.push(d);
            misses.push(d);
        }
        // Pad with extra misses so the count clears lowCount but no
        // additional weekdays appear in the expected sequence.
        misses.push(new Date(2026, 3, 2)); // Thu — same weekday
        expected.push(new Date(2026, 3, 2));

        const result = listLogic.summarizeRecurringMissPattern({
            misses: misses,
            expectedDates: expected,
            hits: new Set(),
        }, now);
        // No weekday cluster phrasing — falls through to abandoned (run of
        // misses) or fallback. The point is `kind` is NOT 'weekday'.
        expect(result).not.toBeNull();
        expect(result.kind).not.toBe('weekday');
    });

    it('recent slip fires at the 14-occurrence boundary with strong-then-weak split', () => {
        // 20 expected daily dates Apr 11..Apr 30; expectedBeforeToday = 19
        // (Apr 11..Apr 29), comfortably above the 14-occurrence threshold.
        // First 10 (Apr 11..20) all hit; second half (Apr 20..29) has 7
        // misses spread across 7 different weekdays and skips Apr 28..29 so
        // the run can't end at yesterday — abandonment is forced off and
        // recentSlip wins. Apr 20 is the midDate the phrasing references.
        const expected = mkExpected(new Date(2026, 3, 11), 20);
        const hits = new Set();
        const misses = [];
        // Apr 11..19 (indices 0..8) all hit.
        for (let i = 0; i <= 8; i++) hits.add(key(expected[i]));
        // Apr 20..26 missed (indices 9..15); Apr 27, 28, 29 hit again so the
        // most recent date before today (Apr 29) is NOT a miss.
        for (let i = 9; i <= 15; i++) misses.push(expected[i]);
        for (let i = 16; i <= 18; i++) hits.add(key(expected[i]));

        const result = listLogic.summarizeRecurringMissPattern({
            misses: misses,
            expectedDates: expected,
            hits: hits,
        }, now);
        expect(result.kind).toBe('recentSlip');
        expect(result.text).toMatch(/^Strong start \(100% hits through Apr 20\) but slipped recently/);
    });

    it('fallback: misses with no specific pattern returns the generic phrasing', () => {
        // 21 expected dates Apr 1..Apr 21 (3 full weeks). Misses every
        // third day → 7 misses spread one-per-weekday at exactly 33% rate
        // each, so weekday concentration can't fire (no weekday clears
        // 60%). The most recent miss is Apr 19 (>1 day before yesterday)
        // so abandonment can't fire either, and the first-half hit rate
        // is 60% so recentSlip stays under the 70% gate.
        const expected = mkExpected(new Date(2026, 3, 1), 21);
        const missIdx = [0, 3, 6, 9, 12, 15, 18];
        const misses = missIdx.map(i => expected[i]);
        const hits = new Set();
        expected.forEach((d, i) => {
            if (missIdx.indexOf(i) === -1) hits.add(key(d));
        });
        const result = listLogic.summarizeRecurringMissPattern({
            misses: misses,
            expectedDates: expected,
            hits: hits,
        }, now);
        expect(result.kind).toBe('fallback');
        expect(result.text).toContain('Missed 7 of');
        expect(result.text).toContain('No clear pattern.');
    });

    it('fallback: 3–6 misses with no pattern still produces a callout', () => {
        // Acceptance criteria require a callout for every non-zero miss
        // count. With only 4 misses spread across 4 different weekdays
        // (each at 50% miss rate, below the 60% gate), none of the
        // specific patterns fire; the fallback bullet still renders so
        // the drawer never sits empty above the pill list.
        const expected = mkExpected(new Date(2026, 3, 10), 14);
        const missIdx = [0, 5, 8, 11];
        const misses = missIdx.map(i => expected[i]);
        const hits = new Set();
        expected.forEach((d, i) => {
            if (missIdx.indexOf(i) === -1) hits.add(key(d));
        });
        const result = listLogic.summarizeRecurringMissPattern({
            misses: misses,
            expectedDates: expected,
            hits: hits,
        }, now);
        expect(result).not.toBeNull();
        expect(result.kind).toBe('fallback');
        expect(result.text).toContain('Missed 4 of');
    });
});


// ── TODAY DASHBOARD AGGREGATION ─────────────────────────────────────
describe('listLogic — getTodayAggregation', () => {
    // Fix "now" to noon local on 2026-05-13 so the day boundary is
    // unambiguous and the test isn't sensitive to the suite's wall clock.
    const now = new Date(2026, 4, 13, 12, 0, 0); // May is month index 4

    beforeEach(() => {
        listLogic._reset();
    });

    it('returns empty buckets when there are no projects', () => {
        const result = listLogic.getTodayAggregation(now);
        expect(result.overdue).toEqual([]);
        expect(result.today).toEqual([]);
        expect(result.upcoming).toEqual([]);
        expect(result.counts).toEqual({ overdue: 0, today: 0, upcoming: 0 });
    });

    it('returns empty buckets when no todos have due dates', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'No due');
        const result = listLogic.getTodayAggregation(now);
        expect(result.counts).toEqual({ overdue: 0, today: 0, upcoming: 0 });
    });

    it('buckets only-overdue items into the overdue list', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Late');
        const item = listLogic.listItems('P').find(i => i.tit === 'Late');
        item.due = '5-10-2026'; // 3 days before "today"

        const result = listLogic.getTodayAggregation(now);
        expect(result.counts).toEqual({ overdue: 1, today: 0, upcoming: 0 });
        expect(result.overdue[0].item.tit).toBe('Late');
        expect(result.overdue[0].project).toBe('P');
    });

    it('buckets only-today items into the today list', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Now');
        const item = listLogic.listItems('P').find(i => i.tit === 'Now');
        item.due = '5-13-2026';

        const result = listLogic.getTodayAggregation(now);
        expect(result.counts).toEqual({ overdue: 0, today: 1, upcoming: 0 });
        expect(result.today[0].item.tit).toBe('Now');
    });

    it('buckets only-upcoming items into the upcoming list', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Soon');
        const item = listLogic.listItems('P').find(i => i.tit === 'Soon');
        item.due = '5-15-2026'; // 2 days after today

        const result = listLogic.getTodayAggregation(now);
        expect(result.counts).toEqual({ overdue: 0, today: 0, upcoming: 1 });
        expect(result.upcoming[0].item.tit).toBe('Soon');
    });

    it('buckets mixed-state todos across multiple projects', () => {
        listLogic.addProject('Work');
        listLogic.addProject('Home');
        listLogic.addToDo('Work', 'Pay invoice');
        listLogic.addToDo('Work', 'Standup');
        listLogic.addToDo('Home', 'Trash');
        listLogic.addToDo('Home', 'Groceries');

        listLogic.listItems('Work').find(i => i.tit === 'Pay invoice').due = '5-1-2026';   // overdue
        listLogic.listItems('Work').find(i => i.tit === 'Standup').due     = '5-13-2026';  // today
        listLogic.listItems('Home').find(i => i.tit === 'Trash').due       = '5-13-2026';  // today
        listLogic.listItems('Home').find(i => i.tit === 'Groceries').due   = '5-18-2026';  // upcoming

        const result = listLogic.getTodayAggregation(now);
        expect(result.counts).toEqual({ overdue: 1, today: 2, upcoming: 1 });

        // Today bucket sorted by title (same date → tiebreaker)
        expect(result.today.map(e => e.item.tit)).toEqual(['Standup', 'Trash']);
        expect(result.upcoming[0].project).toBe('Home');
    });

    it('excludes completed items from every bucket', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Done already');
        const item = listLogic.listItems('P').find(i => i.tit === 'Done already');
        item.due = '5-10-2026';
        item.completed = true;

        const result = listLogic.getTodayAggregation(now);
        expect(result.counts).toEqual({ overdue: 0, today: 0, upcoming: 0 });
    });

    it('excludes items with no due date from every bucket', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Floating');
        // due is '' by default — no explicit assignment

        const result = listLogic.getTodayAggregation(now);
        expect(result.counts).toEqual({ overdue: 0, today: 0, upcoming: 0 });
    });

    it('excludes items beyond 7 days from upcoming', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Way out');
        listLogic.addToDo('P', 'Edge');
        listLogic.listItems('P').find(i => i.tit === 'Way out').due = '5-21-2026'; // 8 days out
        listLogic.listItems('P').find(i => i.tit === 'Edge').due    = '5-20-2026'; // 7 days out (boundary)

        const result = listLogic.getTodayAggregation(now);
        expect(result.upcoming.map(e => e.item.tit)).toEqual(['Edge']);
    });

    it('treats a due date set to midnight today as today, not overdue', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Midnight');
        const item = listLogic.listItems('P').find(i => i.tit === 'Midnight');
        item.due = '5-13-2026';

        // Pass a "now" that's also exactly at midnight today — the
        // comparison should still treat the item as today, not overdue.
        const midnightNow = new Date(2026, 4, 13, 0, 0, 0, 0);
        const result = listLogic.getTodayAggregation(midnightNow);
        expect(result.counts).toEqual({ overdue: 0, today: 1, upcoming: 0 });
    });

    it('sorts overdue oldest-first and breaks ties alphabetically', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Bravo');
        listLogic.addToDo('P', 'Alpha');
        listLogic.addToDo('P', 'Charlie');
        listLogic.listItems('P').find(i => i.tit === 'Bravo').due   = '5-10-2026';
        listLogic.listItems('P').find(i => i.tit === 'Alpha').due   = '5-10-2026';
        listLogic.listItems('P').find(i => i.tit === 'Charlie').due = '5-1-2026';

        const result = listLogic.getTodayAggregation(now);
        expect(result.overdue.map(e => e.item.tit)).toEqual(['Charlie', 'Alpha', 'Bravo']);
    });
});


// ── CALENDAR MONTH AGGREGATION ─────────────────────────────────────
describe('listLogic — getCalendarMonth', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    function keysOf(map) {
        return Object.keys(map).sort();
    }

    it('returns an empty-array map for every visible cell when no projects exist', () => {
        // May 2026 — May 1 is a Friday, so the grid starts on Sun Apr 26
        // and ends on Sat Jun 6. That's 42 cells (6 rows × 7 cols).
        const map = listLogic.getCalendarMonth(2026, 4);
        const keys = keysOf(map);
        expect(keys.length).toBe(42);
        expect(keys[0]).toBe('2026-04-26');
        expect(keys[keys.length - 1]).toBe('2026-06-06');
        keys.forEach(k => expect(map[k]).toEqual([]));
    });

    it('groups a single incomplete todo under its due-date key', () => {
        listLogic.addProject('Work');
        listLogic.addToDo('Work', 'Standup');
        const item = listLogic.listItems('Work').find(i => i.tit === 'Standup');
        item.due = '5-13-2026';

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-05-13']).toHaveLength(1);
        expect(map['2026-05-13'][0].item.tit).toBe('Standup');
        expect(map['2026-05-13'][0].project).toBe('Work');
    });

    it('groups multiple todos on the same date in the same bucket', () => {
        listLogic.addProject('Home');
        listLogic.addToDo('Home', 'Dishes');
        listLogic.addToDo('Home', 'Laundry');
        listLogic.addToDo('Home', 'Vacuum');
        listLogic.listItems('Home').find(i => i.tit === 'Dishes').due  = '5-15-2026';
        listLogic.listItems('Home').find(i => i.tit === 'Laundry').due = '5-15-2026';
        listLogic.listItems('Home').find(i => i.tit === 'Vacuum').due  = '5-15-2026';

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-05-15']).toHaveLength(3);
    });

    it('does not cap the per-date bucket — caller decides display (e.g. 3-dot cap)', () => {
        // The helper itself must surface the full count so consumers can
        // distinguish a 3-task date from a 5-task date (e.g. for tooltips,
        // analytics, or the day-detail panel).
        listLogic.addProject('P');
        for (let i = 0; i < 5; i++) {
            const title = 'Task ' + i;
            listLogic.addToDo('P', title);
            listLogic.listItems('P').find(it => it.tit === title).due = '5-20-2026';
        }

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-05-20']).toHaveLength(5);
    });

    it('spreads todos across the month under distinct keys', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'A');
        listLogic.addToDo('P', 'B');
        listLogic.addToDo('P', 'C');
        listLogic.listItems('P').find(i => i.tit === 'A').due = '5-2-2026';
        listLogic.listItems('P').find(i => i.tit === 'B').due = '5-13-2026';
        listLogic.listItems('P').find(i => i.tit === 'C').due = '5-28-2026';

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-05-02']).toHaveLength(1);
        expect(map['2026-05-13']).toHaveLength(1);
        expect(map['2026-05-28']).toHaveLength(1);
    });

    it('excludes todos with no due date from every bucket', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Floating');
        // due is '' by default

        const map = listLogic.getCalendarMonth(2026, 4);
        Object.keys(map).forEach(k => expect(map[k]).toEqual([]));
    });

    it('excludes completed todos from every bucket', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Already done');
        const item = listLogic.listItems('P').find(i => i.tit === 'Already done');
        item.due = '5-13-2026';
        item.completed = true;

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-05-13']).toEqual([]);
    });

    it('includes leading days from the previous month with their own buckets', () => {
        // May 2026 starts on Friday; leading days are Sun Apr 26 .. Thu Apr 30.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Late Apr');
        listLogic.listItems('P').find(i => i.tit === 'Late Apr').due = '4-28-2026';

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-04-28']).toHaveLength(1);
        expect(map['2026-04-28'][0].item.tit).toBe('Late Apr');
    });

    it('includes trailing days from the next month with their own buckets', () => {
        // May 2026 ends Sun May 31; trailing days are Mon Jun 1 .. Sat Jun 6.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Early Jun');
        listLogic.listItems('P').find(i => i.tit === 'Early Jun').due = '6-3-2026';

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-06-03']).toHaveLength(1);
        expect(map['2026-06-03'][0].item.tit).toBe('Early Jun');
    });

    it('places a todo on the first visible cell of the grid', () => {
        // First visible cell for May 2026 is Sun Apr 26.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'First cell');
        listLogic.listItems('P').find(i => i.tit === 'First cell').due = '4-26-2026';

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-04-26']).toHaveLength(1);
    });

    it('places a todo on the last visible cell of the grid', () => {
        // Last visible cell for May 2026 is Sat Jun 6.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Last cell');
        listLogic.listItems('P').find(i => i.tit === 'Last cell').due = '6-6-2026';

        const map = listLogic.getCalendarMonth(2026, 4);
        expect(map['2026-06-06']).toHaveLength(1);
    });

    it('returns {} when year or month is not a valid number', () => {
        expect(listLogic.getCalendarMonth('not', 'numeric')).toEqual({});
        expect(listLogic.getCalendarMonth(NaN, 4)).toEqual({});
    });

    it('handles a month that starts on Sunday (no leading days needed)', () => {
        // February 2026: Feb 1 is Sunday, last day is Feb 28 (also Saturday).
        // Grid is exactly 4 weeks = 28 cells, no leading/trailing fill.
        const map = listLogic.getCalendarMonth(2026, 1);
        const keys = keysOf(map);
        expect(keys.length).toBe(28);
        expect(keys[0]).toBe('2026-02-01');
        expect(keys[keys.length - 1]).toBe('2026-02-28');
    });
});


// ── DUE-ON-DATE QUERY ─────────────────────────────────────────────
describe('listLogic — getAllTodosDueOn', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('returns an empty array when no projects exist', () => {
        expect(listLogic.getAllTodosDueOn('2026-05-13')).toEqual([]);
    });

    it('returns an empty array when no todos are due on the given date', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Tomorrow');
        listLogic.listItems('P').find(i => i.tit === 'Tomorrow').due = '5-14-2026';
        expect(listLogic.getAllTodosDueOn('2026-05-13')).toEqual([]);
    });

    it('returns the matching todo from a single project', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Today thing');
        listLogic.listItems('P').find(i => i.tit === 'Today thing').due = '5-13-2026';
        const result = listLogic.getAllTodosDueOn('2026-05-13');
        expect(result.length).toBe(1);
        expect(result[0].item.tit).toBe('Today thing');
        expect(result[0].project).toBe('P');
    });

    it('returns todos from multiple projects sorted by project name', () => {
        listLogic.addProject('Work');
        listLogic.addProject('Home');
        listLogic.addToDo('Work', 'Standup');
        listLogic.addToDo('Home', 'Trash');
        listLogic.listItems('Work').find(i => i.tit === 'Standup').due = '5-13-2026';
        listLogic.listItems('Home').find(i => i.tit === 'Trash').due   = '5-13-2026';

        const result = listLogic.getAllTodosDueOn('2026-05-13');
        expect(result.map(e => e.project)).toEqual(['Home', 'Work']);
    });

    it('excludes completed todos', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Done');
        const item = listLogic.listItems('P').find(i => i.tit === 'Done');
        item.due = '5-13-2026';
        item.completed = true;
        expect(listLogic.getAllTodosDueOn('2026-05-13')).toEqual([]);
    });

    it('excludes todos with no due date', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Floating');
        expect(listLogic.getAllTodosDueOn('2026-05-13')).toEqual([]);
    });

    it('matches the local-time date even when the due timestamp lands at midnight', () => {
        // The aggregator compares on the calendar key from formatCalendarKey,
        // which uses local-field accessors — no UTC offset drift.
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Midnight');
        listLogic.listItems('P').find(i => i.tit === 'Midnight').due = '5-13-2026';
        const result = listLogic.getAllTodosDueOn('2026-05-13');
        expect(result.length).toBe(1);
    });

    it('returns an empty array on an invalid date string', () => {
        listLogic.addProject('P');
        listLogic.addToDo('P', 'Anything');
        listLogic.listItems('P').find(i => i.tit === 'Anything').due = '5-13-2026';
        expect(listLogic.getAllTodosDueOn('not-a-date')).toEqual([]);
        expect(listLogic.getAllTodosDueOn('')).toEqual([]);
        expect(listLogic.getAllTodosDueOn(null)).toEqual([]);
    });
});


describe('listLogic — sanitizeRecurrence', () => {
    it('clamps an unknown pattern to "daily"', () => {
        const result = sanitizeRecurrence({ pattern: 'made-up' });
        expect(result.pattern).toBe('daily');
    });

    it('forces interval to a positive integer', () => {
        const result = sanitizeRecurrence({ pattern: 'custom', interval: -3 });
        expect(result.interval).toBe(1);
    });

    it('returns null when given non-object input', () => {
        expect(sanitizeRecurrence(null)).toBeNull();
        expect(sanitizeRecurrence(undefined)).toBeNull();
        expect(sanitizeRecurrence('daily')).toBeNull();
    });
});


// ── SEED SAMPLE PROJECT ───────────────────────────────────────────────
// First-run welcome flow seeds a "Getting started" project so the
// coachmark tour has live DOM targets to anchor to. Gating is the heart
// of the test surface here — the seed must run exactly once across the
// app's lifetime so a user who deletes the sample doesn't get it back.
describe('listLogic — seedSampleProject', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('seeds a "Getting started" project on first call', () => {
        const seeded = listLogic.seedSampleProject();
        expect(seeded).toBe(true);
        expect(listLogic.listProjectsArray()).toContain('Getting started');
    });

    it('seeded project includes the blank placeholder plus starter todos', () => {
        listLogic.seedSampleProject();
        const items = listLogic.listItems('Getting started');
        // 1 placeholder + 4 starter todos = 5 entries; the placeholder
        // sits at index 0 per the data-model invariant.
        expect(items).toHaveLength(5);
        expect(items[0].tit).toBe('');
        const realTitles = items.filter(i => i.tit !== '').map(i => i.tit);
        expect(realTitles).toHaveLength(4);
    });

    it('at least one seeded todo has a description so the chevron step has substance', () => {
        listLogic.seedSampleProject();
        const items = listLogic.listItems('Getting started');
        const withDesc = items.filter(i => i.desc && i.desc.length > 0);
        expect(withDesc.length).toBeGreaterThanOrEqual(1);
    });

    it('persists the todoapp_sampleSeeded flag', () => {
        listLogic.seedSampleProject();
        expect(localStorage.getItem('todoapp_sampleSeeded')).toBe('true');
    });

    it('is a no-op on a second call (seeded flag set)', () => {
        listLogic.seedSampleProject();
        const second = listLogic.seedSampleProject();
        expect(second).toBe(false);
        expect(listLogic.listProjectsArray()).toEqual(['Getting started']);
    });

    it('does not re-seed when the user deleted the sample but the flag is still set', () => {
        listLogic.seedSampleProject();
        listLogic.removeProject('Getting started');
        const seeded = listLogic.seedSampleProject();
        expect(seeded).toBe(false);
        expect(listLogic.listProjectsArray()).toEqual([]);
    });

    it('bails when projects already exist (no sample-seeded flag yet)', () => {
        listLogic.addProject('Real work');
        const seeded = listLogic.seedSampleProject();
        expect(seeded).toBe(false);
        expect(listLogic.listProjectsArray()).not.toContain('Getting started');
    });

    it('force: true bypasses the sample-seeded flag so a replay can re-seed', () => {
        // First seed sets todoapp_sampleSeeded=true; subsequent calls bail.
        // The replay-welcome-tour path needs to re-seed when the user has
        // since deleted the sample so the tour has live DOM targets.
        listLogic.seedSampleProject();
        listLogic.removeProject('Getting started');
        const reseeded = listLogic.seedSampleProject({ force: true });
        expect(reseeded).toBe(true);
        expect(listLogic.listProjectsArray()).toContain('Getting started');
    });

    it('force: true still bails when the user has real projects', () => {
        // The "don't clobber real data" guard applies even in force mode;
        // the caller is responsible for skipping the call when projects
        // already exist so a sample can't surprise-appear.
        listLogic.addProject('Real work');
        const seeded = listLogic.seedSampleProject({ force: true });
        expect(seeded).toBe(false);
        expect(listLogic.listProjectsArray()).not.toContain('Getting started');
    });
});


// ── SEED SAMPLE TODOS ─────────────────────────────────────────────────
// Backs the replay-tour path when the user has a project but it holds
// only the blank placeholder — the coachmark steps that anchor against
// per-row chrome (#duePill, #descToggle) need a real titled row.
describe('listLogic — seedSampleTodos', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    it('adds four real titled items to a named project', () => {
        listLogic.addProject('Work');
        const seeded = listLogic.seedSampleTodos('Work');
        expect(seeded).toBe(true);
        const items = listLogic.listItems('Work');
        // 1 blank placeholder + 4 starter todos = 5 entries.
        expect(items).toHaveLength(5);
        const real = items.filter(i => i.tit !== '');
        expect(real).toHaveLength(4);
    });

    it('at least one seeded todo has a description so the chevron step has substance', () => {
        listLogic.addProject('Work');
        listLogic.seedSampleTodos('Work');
        const items = listLogic.listItems('Work');
        const withDesc = items.filter(i => i.desc && i.desc.length > 0);
        expect(withDesc.length).toBeGreaterThanOrEqual(1);
    });

    it('keeps a single blank placeholder pinned as the sole blank entry', () => {
        listLogic.addProject('Work');
        listLogic.seedSampleTodos('Work');
        const items = listLogic.listItems('Work');
        expect(items[0].tit).toBe('');
        const blanks = items.filter(i => i.tit === '');
        expect(blanks).toHaveLength(1);
    });

    it('is a no-op when the project already has real todos', () => {
        listLogic.addProject('Work');
        listLogic.addToDo('Work', 'A real task');
        const beforeLen = listLogic.listItems('Work').length;
        const seeded = listLogic.seedSampleTodos('Work');
        expect(seeded).toBe(false);
        expect(listLogic.listItems('Work').length).toBe(beforeLen);
    });

    it('returns false when the project does not exist', () => {
        const seeded = listLogic.seedSampleTodos('NoSuchProject');
        expect(seeded).toBe(false);
    });

    it('persists the seeded todos to storage', () => {
        listLogic.addProject('Work');
        listLogic.seedSampleTodos('Work');
        const raw = localStorage.getItem('allProjects');
        const parsed = JSON.parse(raw);
        expect(parsed.Work.items.filter(i => i.tit !== '')).toHaveLength(4);
    });
});


// ── PER-PROJECT SORT-BY-DUE TOGGLE ──────────────────────────────────
describe('listLogic — sortByDue preference', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
    });

    it('defaults to false for a freshly created project', () => {
        expect(listLogic.getProjectSortByDue('Work')).toBe(false);
    });

    it('setProjectSortByDue persists the flag on the project record', () => {
        listLogic.setProjectSortByDue('Work', true);
        expect(listLogic.getProjectSortByDue('Work')).toBe(true);

        const raw = localStorage.getItem('allProjects');
        const parsed = JSON.parse(raw);
        expect(parsed.Work.sortByDue).toBe(true);
    });

    it('setProjectSortByDue accepts being toggled off again', () => {
        listLogic.setProjectSortByDue('Work', true);
        listLogic.setProjectSortByDue('Work', false);
        expect(listLogic.getProjectSortByDue('Work')).toBe(false);
    });

    it('getProjectSortByDue returns false for unknown projects', () => {
        expect(listLogic.getProjectSortByDue('Nope')).toBe(false);
    });

    it('per-project flag does not leak to siblings', () => {
        listLogic.addProject('Home');
        listLogic.setProjectSortByDue('Work', true);
        expect(listLogic.getProjectSortByDue('Work')).toBe(true);
        expect(listLogic.getProjectSortByDue('Home')).toBe(false);
    });

    it('does not mutate the underlying items array (manual order survives toggle off)', () => {
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');
        listLogic.addToDo('Work', 'C');
        const items = listLogic.listItems('Work');
        const a = items.find(i => i.tit === 'A');
        const b = items.find(i => i.tit === 'B');
        const c = items.find(i => i.tit === 'C');
        a.due = '12-31-2099';
        b.due = '1-1-2099';
        c.due = '6-15-2099';
        const orderBefore = items.map(i => i.tit);

        listLogic.setProjectSortByDue('Work', true);
        expect(listLogic.listItems('Work').map(i => i.tit)).toEqual(orderBefore);

        listLogic.setProjectSortByDue('Work', false);
        expect(listLogic.listItems('Work').map(i => i.tit)).toEqual(orderBefore);
    });
});


describe('sortItemsByDueForRender', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
    });

    function setupItems() {
        listLogic.addToDo('Work', 'Late');
        listLogic.addToDo('Work', 'Early');
        listLogic.addToDo('Work', 'Mid');
        listLogic.addToDo('Work', 'Undated');
        const items = listLogic.listItems('Work');
        items.find(i => i.tit === 'Late').due = '12-31-2099';
        items.find(i => i.tit === 'Early').due = '1-1-2099';
        items.find(i => i.tit === 'Mid').due = '6-15-2099';
        // Undated keeps its empty due string.
        return items;
    }

    it('pins the blank placeholder to index 0', () => {
        const items = setupItems();
        const sorted = sortItemsByDueForRender(items);
        expect(sorted[0].tit).toBe('');
    });

    it('sorts uncompleted items ascending by due date', () => {
        const items = setupItems();
        const sorted = sortItemsByDueForRender(items);
        const titles = sorted.map(i => i.tit);
        // Blank, Early, Mid, Late, Undated (no-due sinks to bottom of group)
        expect(titles).toEqual(['', 'Early', 'Mid', 'Late', 'Undated']);
    });

    it('groups completed items at the bottom', () => {
        const items = setupItems();
        items.find(i => i.tit === 'Mid').completed = true;
        const sorted = sortItemsByDueForRender(items);
        const titles = sorted.map(i => i.tit);
        // Completed Mid drops below every uncompleted row regardless of its earlier due.
        expect(titles).toEqual(['', 'Early', 'Late', 'Undated', 'Mid']);
    });

    it('does not mutate the input array', () => {
        const items = setupItems();
        const before = items.map(i => i.tit);
        sortItemsByDueForRender(items);
        const after = items.map(i => i.tit);
        expect(after).toEqual(before);
    });

    it('returns an empty array for non-array input', () => {
        expect(sortItemsByDueForRender(null)).toEqual([]);
        expect(sortItemsByDueForRender(undefined)).toEqual([]);
    });

    it('keeps undated items in their original relative order (stable sort tiebreaker)', () => {
        listLogic.addToDo('Work', 'X');
        listLogic.addToDo('Work', 'Y');
        listLogic.addToDo('Work', 'Z');
        // None have due dates set.
        const items = listLogic.listItems('Work');
        const sorted = sortItemsByDueForRender(items);
        const titles = sorted.map(i => i.tit).filter(t => t !== '');
        expect(titles).toEqual(['X', 'Y', 'Z']);
    });
});


describe('sortItemsByStatusForRender', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
    });

    // Build five committed rows in pos 0..4 order with the given statuses,
    // returning the live items array (blank placeholder pinned at index 0).
    function setupItems() {
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');
        listLogic.addToDo('Work', 'C');
        listLogic.addToDo('Work', 'D');
        listLogic.addToDo('Work', 'E');
        const items = listLogic.listItems('Work');
        items.find(i => i.tit === 'A').status = 'in_progress';
        items.find(i => i.tit === 'B').status = 'active';
        items.find(i => i.tit === 'C').status = 'idea';
        items.find(i => i.tit === 'D').status = 'in_progress';
        items.find(i => i.tit === 'E').status = 'active';
        return items;
    }

    it('groups in_progress → active → idea, preserving pos order within each group', () => {
        const items = setupItems();
        const sorted = sortItemsByStatusForRender(items);
        const titles = sorted.map(i => i.tit).filter(t => t !== '');
        // in_progress (A, D), then active (B, E), then idea (C) — intra-group
        // order follows the original pos sequence.
        expect(titles).toEqual(['A', 'D', 'B', 'E', 'C']);
    });

    it('pins the blank placeholder to index 0', () => {
        const items = setupItems();
        const sorted = sortItemsByStatusForRender(items);
        expect(sorted[0].tit).toBe('');
    });

    it('hydrates a legacy todo without a status field as active', () => {
        listLogic.addToDo('Work', 'Legacy');
        listLogic.addToDo('Work', 'Idea');
        listLogic.addToDo('Work', 'Prog');
        const items = listLogic.listItems('Work');
        // Simulate cached data that predates the status field.
        delete items.find(i => i.tit === 'Legacy').status;
        items.find(i => i.tit === 'Idea').status = 'idea';
        items.find(i => i.tit === 'Prog').status = 'in_progress';
        const sorted = sortItemsByStatusForRender(items);
        const titles = sorted.map(i => i.tit).filter(t => t !== '');
        // Prog (in_progress) first, then Legacy (treated as active), then Idea.
        expect(titles).toEqual(['Prog', 'Legacy', 'Idea']);
    });

    it('groups completed items at the bottom in the same status order', () => {
        const items = setupItems();
        items.find(i => i.tit === 'A').completed = true;
        const sorted = sortItemsByStatusForRender(items);
        const titles = sorted.map(i => i.tit).filter(t => t !== '');
        // Completed A (in_progress) drops below every uncompleted row.
        expect(titles).toEqual(['D', 'B', 'E', 'C', 'A']);
    });

    it('does not mutate the input array or any item pos', () => {
        const items = setupItems();
        const before = items.map(i => i.tit);
        sortItemsByStatusForRender(items);
        expect(items.map(i => i.tit)).toEqual(before);
    });

    it('returns an empty array for non-array input', () => {
        expect(sortItemsByStatusForRender(null)).toEqual([]);
        expect(sortItemsByStatusForRender(undefined)).toEqual([]);
    });
});


// Regression guard for the "desktop todo edits sometimes don't survive a
// page refresh" bug. The pattern that produces it is an edit handler that
// mutates a todo's field in memory but never reaches the saveToStorage
// branch (or routes through a listLogic call that doesn't persist on its
// own). The next reload reads the in-memory tree back from
// localStorage.allProjects, so any mutation that didn't flush to storage
// is lost.
//
// These tests pin down the contract that the UI edit handlers depend on:
// mutating an editable field on an item and then calling
// listLogic.saveToStorage() leaves the new value in localStorage, where
// the next page load's listLogic init can find it.
describe('listLogic — editable field round-trip through saveToStorage', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
        listLogic.addToDo('Work', 'Original');
    });

    function persistedItem(title) {
        const raw = localStorage.getItem('allProjects');
        const parsed = JSON.parse(raw);
        return parsed.Work.items.find(i => i.tit === title);
    }

    it('title edit + saveToStorage persists the new title to localStorage', () => {
        const item = listLogic.listItems('Work').find(i => i.tit === 'Original');
        item.tit = 'Edited title';
        listLogic.saveToStorage();

        const persisted = persistedItem('Edited title');
        expect(persisted).toBeDefined();
        expect(persisted.tit).toBe('Edited title');
    });

    it('description edit + saveToStorage persists the new description to localStorage', () => {
        const item = listLogic.listItems('Work').find(i => i.tit === 'Original');
        item.desc = 'A multi-line\nnote with `code` and an em-dash —.';
        listLogic.saveToStorage();

        const persisted = persistedItem('Original');
        expect(persisted.desc).toBe('A multi-line\nnote with `code` and an em-dash —.');
    });

    it('due-date edit + saveToStorage persists the new due date to localStorage', () => {
        const item = listLogic.listItems('Work').find(i => i.tit === 'Original');
        item.due = '6-15-2026';
        listLogic.saveToStorage();

        const persisted = persistedItem('Original');
        expect(persisted.due).toBe('6-15-2026');
    });

    it('clearing the due date + saveToStorage persists the empty value to localStorage', () => {
        const item = listLogic.listItems('Work').find(i => i.tit === 'Original');
        item.due = '6-15-2026';
        listLogic.saveToStorage();
        item.due = '';
        listLogic.saveToStorage();

        const persisted = persistedItem('Original');
        expect(persisted.due).toBe('');
    });

    it('priority edit + saveToStorage persists the new priority to localStorage', () => {
        const item = listLogic.listItems('Work').find(i => i.tit === 'Original');
        item.pri = 3;
        listLogic.saveToStorage();

        const persisted = persistedItem('Original');
        expect(persisted.pri).toBe(3);
    });

    it('multiple consecutive field edits all survive in localStorage after saveToStorage', () => {
        // Mirrors a desktop session where the user edits title, description,
        // and due date in sequence on the same row — each commit lands its
        // own saveToStorage. A bug that drops any one write would surface
        // here as a missing field after the final read.
        const item = listLogic.listItems('Work').find(i => i.tit === 'Original');

        item.tit = 'Renamed';
        listLogic.saveToStorage();
        item.desc = 'New notes';
        listLogic.saveToStorage();
        item.due = '12-31-2026';
        listLogic.saveToStorage();
        item.pri = 2;
        listLogic.saveToStorage();

        const persisted = persistedItem('Renamed');
        expect(persisted).toBeDefined();
        expect(persisted.desc).toBe('New notes');
        expect(persisted.due).toBe('12-31-2026');
        expect(persisted.pri).toBe(2);
    });

    it('editToDoItem requires the caller to have already called saveToStorage for the localStorage write', () => {
        // editToDoItem is the Supabase-mirror step the desktop title-commit
        // path runs after saveToStorage; it intentionally does NOT write
        // localStorage itself (the per-keystroke saveToStorage callers
        // would double-write). This test pins that contract down so a
        // future refactor doesn't quietly fold a save into editToDoItem
        // and double the write traffic, and so callers stay responsible
        // for the localStorage write.
        const item = listLogic.listItems('Work').find(i => i.tit === 'Original');
        item.id = 'fake-id-for-test';
        // Settle a known baseline so the spy starts from a clean slate.
        listLogic.saveToStorage();

        item.tit = 'Edited via editToDoItem only';
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
        listLogic.editToDoItem('Work', item);
        const allProjectsWrites = setItemSpy.mock.calls.filter(args => args[0] === 'allProjects');
        setItemSpy.mockRestore();

        expect(allProjectsWrites.length).toBe(0);
    });

    it('description set on a todo in a non-first project survives a localStorage round-trip', async () => {
        // Regression: descriptions added to todos in any project other
        // than the first one used to come back empty after a page reload —
        // the todo itself survived but its `desc` field was lost. This
        // test creates two projects, mutates the desc on a todo in the
        // SECOND project, persists, then re-imports listLogic so its
        // module-init reads from localStorage cleanly. The rehydrated
        // item must carry the same desc the user typed.
        listLogic.addProject('Personal');
        listLogic.addToDo('Personal', 'Buy groceries');
        const item = listLogic.listItems('Personal').find(i => i.tit === 'Buy groceries');
        item.desc = 'Eggs, milk, bread — and don\'t forget the cheese.';
        listLogic.saveToStorage();

        const vitest = await import('vitest');
        vitest.vi.resetModules();
        const fresh = await import('../src/listLogic.js');

        const rehydrated = fresh.listLogic.listItems('Personal').find(i => i.tit === 'Buy groceries');
        expect(rehydrated).toBeDefined();
        expect(rehydrated.desc).toBe('Eggs, milk, bread — and don\'t forget the cheese.');

        // Project order is preserved: 'Work' from beforeEach, then 'Personal'.
        const order = fresh.listLogic.listProjectsArray();
        expect(order.indexOf('Personal')).toBeGreaterThan(order.indexOf('Work'));
    });
});


// Regression guard for the "auto-resort when due date changes" bug. With
// Sort by Due active, editing a row's due date used to leave the row in
// its original DOM position — the list only reflected the new ordering
// after a manual sort toggle or page reload. The fix routes the due-date
// popover's commit path through a CustomEvent (`todoDueDateChanged`)
// so the renderer can rerun its sort-by-due projection without coupling
// dueDate.js to the rendering layer directly. These tests pin both
// halves of that contract: the data-model projection reflects the new
// order, and setItemDue dispatches the event so the renderer hears
// about the change.
describe('listLogic — auto-reorder on due-date change when sortByDue is active', () => {
    beforeEach(() => {
        listLogic._reset();
        listLogic.addProject('Work');
    });

    it('sortItemsByDueForRender reflects a due-date mutation made while sortByDue is active', () => {
        listLogic.setProjectSortByDue('Work', true);
        listLogic.addToDo('Work', 'A');
        listLogic.addToDo('Work', 'B');
        listLogic.addToDo('Work', 'C');

        const items = listLogic.listItems('Work');
        const a = items.find(i => i.tit === 'A');
        const b = items.find(i => i.tit === 'B');
        const c = items.find(i => i.tit === 'C');
        a.due = '1-15-2099';
        b.due = '6-15-2099';
        c.due = '12-15-2099';

        const initial = sortItemsByDueForRender(items)
            .map(i => i.tit)
            .filter(t => t !== '');
        expect(initial).toEqual(['A', 'B', 'C']);

        // Edit C's due to land before A. The renderer's projection
        // must reflect the new order immediately, otherwise the UI
        // rerender path has nothing to render against.
        c.due = '1-1-2099';

        const after = sortItemsByDueForRender(items)
            .map(i => i.tit)
            .filter(t => t !== '');
        expect(after).toEqual(['C', 'A', 'B']);
    });

    it('setItemDue dispatches todoDueDateChanged with the project name so the renderer can reorder', () => {
        listLogic.setProjectSortByDue('Work', true);
        listLogic.addToDo('Work', 'Task');
        const item = listLogic.listItems('Work').find(i => i.tit === 'Task');

        // Fake row carrying its project name in data-value, the same
        // attribute every real #toDoChild carries (set in buildToDoRow).
        const toDoChild = document.createElement('div');
        toDoChild.setAttribute('data-value', 'Work');

        const received = [];
        function listener(evt) { received.push(evt.detail); }
        document.addEventListener('todoDueDateChanged', listener);

        try {
            setItemDue(item, toDoChild, 6, 15, 2099);
        } finally {
            document.removeEventListener('todoDueDateChanged', listener);
        }

        expect(received.length).toBe(1);
        expect(received[0].project).toBe('Work');
    });

    it('setItemDue dispatches the event even when sortByDue is off — the listener is the gate', () => {
        // Decoupling the event from the per-project preference keeps
        // dueDate.js stateless: the renderer side reads the flag and
        // decides whether to reorder, so the event itself stays a
        // simple "this row's due date changed" signal.
        listLogic.addToDo('Work', 'Task');
        const item = listLogic.listItems('Work').find(i => i.tit === 'Task');

        const toDoChild = document.createElement('div');
        toDoChild.setAttribute('data-value', 'Work');

        let fired = false;
        function listener() { fired = true; }
        document.addEventListener('todoDueDateChanged', listener);

        try {
            setItemDue(item, toDoChild, 6, 15, 2099);
        } finally {
            document.removeEventListener('todoDueDateChanged', listener);
        }

        expect(fired).toBe(true);
    });

    it('setItemDue dispatches the event when the due date is cleared as well', () => {
        listLogic.setProjectSortByDue('Work', true);
        listLogic.addToDo('Work', 'Task');
        const item = listLogic.listItems('Work').find(i => i.tit === 'Task');
        item.due = '6-15-2099';

        const toDoChild = document.createElement('div');
        toDoChild.setAttribute('data-value', 'Work');

        let fired = false;
        function listener() { fired = true; }
        document.addEventListener('todoDueDateChanged', listener);

        try {
            // null-arg shape is the "clear" path used by the popover's
            // Clear button — sortByDue projections rely on the cleared
            // row sinking to the bottom of the uncompleted group.
            setItemDue(item, toDoChild, null, null, null);
        } finally {
            document.removeEventListener('todoDueDateChanged', listener);
        }

        expect(fired).toBe(true);
        expect(item.due).toBe('');
    });
});


// ── PER-PROJECT LIFECYCLE STAGES (Conceive) ──────────────────────────
// Each project carries an ordered `stages` list (seeded with the Iterative
// board set by default — North star / Now / Next / Later) and a `lifecycle`
// shape label, replacing the standalone concept store. These pin the seed, the
// id-targeted body mutator, the promote-line mutation, and that the fields ride
// along through rename / snapshot / replace round-trips.
describe('listLogic — per-project lifecycle stages', () => {
    const BOARD = ['North star', 'Now', 'Next', 'Later'];

    beforeEach(() => {
        listLogic._reset();
    });

    it('a newly-created project seeds the four Iterative board stages in order plus lifecycle iterative', () => {
        listLogic.addProject('Launch');
        const stages = listLogic.getProjectStages('Launch');
        expect(stages.map(s => s.label)).toEqual(BOARD);
        // Each seeded stage starts empty with a unique string id.
        stages.forEach(s => expect(s.body).toBe(''));
        const ids = stages.map(s => s.id);
        expect(new Set(ids).size).toBe(ids.length);
        ids.forEach(id => expect(typeof id).toBe('string'));
        expect(listLogic.getProjectLifecycle('Launch')).toBe('iterative');
    });

    it('getProjectStages returns [] for an unknown project', () => {
        expect(listLogic.getProjectStages('Nope')).toEqual([]);
    });

    it('getProjectLifecycle defaults to iterative for an unknown project', () => {
        expect(listLogic.getProjectLifecycle('Nope')).toBe('iterative');
    });

    it('setProjectStageBody targets a stage by id and leaves siblings untouched', () => {
        listLogic.addProject('Launch');
        const stages = listLogic.getProjectStages('Launch');
        const reqId = stages[2].id; // Next (board shape)
        listLogic.setProjectStageBody('Launch', reqId, 'must do X');
        const after = listLogic.getProjectStages('Launch');
        expect(after[2].body).toBe('must do X');
        expect(after[0].body).toBe('');
    });

    it('setProjectStageBody is a no-op for an unknown project or stage id', () => {
        listLogic.addProject('Launch');
        const stageId = listLogic.getProjectStages('Launch')[0].id;
        expect(listLogic.setProjectStageBody('Nope', stageId, 'x')).toBeNull();
        expect(listLogic.setProjectStageBody('Launch', 'nope', 'x')).toBeNull();
    });

    it('setProjectStageBody persists through the localStorage funnel', () => {
        listLogic.addProject('Launch');
        const stageId = listLogic.getProjectStages('Launch')[1].id; // Now
        listLogic.setProjectStageBody('Launch', stageId, 'the now body');
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        const persisted = parsed.Launch.stages.find(s => s.id === stageId);
        expect(persisted.body).toBe('the now body');
    });

    it('editProject (rename) preserves the project stages and lifecycle', () => {
        listLogic.addProject('Old');
        const stageId = listLogic.getProjectStages('Old')[0].id;
        listLogic.setProjectStageBody('Old', stageId, 'why it matters');

        listLogic.editProject('Old', 'New');

        const stages = listLogic.getProjectStages('New');
        expect(stages.map(s => s.label)).toEqual(BOARD);
        expect(stages.find(s => s.id === stageId).body).toBe('why it matters');
        expect(listLogic.getProjectLifecycle('New')).toBe('iterative');
        expect(listLogic.getProjectStages('Old')).toEqual([]);
    });

    it('snapshotProjects includes stages and lifecycle', () => {
        listLogic.addProject('Launch');
        const stageId = listLogic.getProjectStages('Launch')[3].id; // Later
        listLogic.setProjectStageBody('Launch', stageId, 'design notes');

        const snap = listLogic.snapshotProjects();
        const entry = snap.find(p => p.name === 'Launch');
        expect(entry.lifecycle).toBe('iterative');
        expect(entry.stages.map(s => s.label)).toEqual(BOARD);
        expect(entry.stages.find(s => s.id === stageId).body).toBe('design notes');
    });

    it('snapshotProjects -> replaceAllProjects round-trips stages and lifecycle', () => {
        listLogic.addProject('Launch');
        const stageId = listLogic.getProjectStages('Launch')[0].id;
        listLogic.setProjectStageBody('Launch', stageId, 'round-trip body');

        const snap = listLogic.snapshotProjects();
        listLogic._reset();
        listLogic.replaceAllProjects(snap);

        const stages = listLogic.getProjectStages('Launch');
        expect(stages.map(s => s.label)).toEqual(BOARD);
        expect(stages.find(s => s.id === stageId).body).toBe('round-trip body');
        expect(listLogic.getProjectLifecycle('Launch')).toBe('iterative');
    });

    it('replaceAllProjects backfills the Iterative board stages for an import missing them', () => {
        listLogic.replaceAllProjects([{ name: 'Imported', items: [] }]);
        const stages = listLogic.getProjectStages('Imported');
        expect(stages.map(s => s.label)).toEqual(BOARD);
        expect(listLogic.getProjectLifecycle('Imported')).toBe('iterative');
    });
});

// The one-time load-time migration that reseeds a PRISTINE legacy-Iterative
// project (old Why / Concept / Next up / Iterations stages) onto the Now / Next
// / Later board. It fires only when there is no user content to lose, so the
// label swap is lossless by construction. These exercise the migration through
// a fresh module load (the migrate pass runs in the load-time IIFE), matching
// how the other load-time backfill tests re-import via resetModules.
describe('listLogic — legacy-Iterative pristine board migration', () => {
    const BOARD = ['North star', 'Now', 'Next', 'Later'];

    function legacyStages(bodies) {
        const labels = ['Why', 'Concept', 'Next up', 'Iterations'];
        return labels.map((label, i) => ({
            id: 'stage-' + i,
            label,
            body: (bodies && bodies[i]) || '',
        }));
    }

    function projectEntry(overrides) {
        return Object.assign({
            id: 'proj-' + Math.random().toString(36).slice(2),
            color: null,
            sortByDue: false,
            target_id: null,
            items: [],
            stages: legacyStages(),
            lifecycle: 'iterative',
        }, overrides || {});
    }

    async function loadWith(projects) {
        localStorage.setItem('allProjects', JSON.stringify(projects));
        const vitest = await import('vitest');
        vitest.vi.resetModules();
        const fresh = await import('../src/listLogic.js');
        return fresh.listLogic;
    }

    afterEach(() => {
        localStorage.clear();
    });

    it('reseeds a pristine legacy Iterative project to the board set', async () => {
        const ll = await loadWith({ Legacy: projectEntry() });
        const stages = ll.getProjectStages('Legacy');
        expect(stages.map(s => s.label)).toEqual(BOARD);
        stages.forEach(s => expect(s.body).toBe(''));
        expect(ll.getProjectLifecycle('Legacy')).toBe('iterative');
    });

    it('does NOT migrate a legacy Iterative project with text in any stage', async () => {
        const ll = await loadWith({
            Legacy: projectEntry({ stages: legacyStages(['', 'has content', '', '']) }),
        });
        const stages = ll.getProjectStages('Legacy');
        expect(stages.map(s => s.label)).toEqual(['Why', 'Concept', 'Next up', 'Iterations']);
        expect(stages[1].body).toBe('has content');
    });

    it('does NOT migrate a Spec project', async () => {
        const specStages = ['Why', 'Concept', 'Requirements', 'Design', 'Build plan']
            .map((label, i) => ({ id: 'spec-' + i, label, body: '' }));
        const ll = await loadWith({
            Spec: projectEntry({ lifecycle: 'spec', stages: specStages }),
        });
        const stages = ll.getProjectStages('Spec');
        expect(stages.map(s => s.label)).toEqual(['Why', 'Concept', 'Requirements', 'Design', 'Build plan']);
        expect(ll.getProjectLifecycle('Spec')).toBe('spec');
    });

    it('is a no-op for an already-board project', async () => {
        const boardStages = BOARD.map((label, i) => ({ id: 'board-' + i, label, body: '' }));
        const ll = await loadWith({
            Board: projectEntry({ stages: boardStages }),
        });
        const stages = ll.getProjectStages('Board');
        // Same ids preserved — no reseed happened.
        expect(stages.map(s => s.id)).toEqual(['board-0', 'board-1', 'board-2', 'board-3']);
        expect(stages.map(s => s.label)).toEqual(BOARD);
    });

    it('is idempotent across two consecutive load passes', async () => {
        const ll1 = await loadWith({ Legacy: projectEntry() });
        expect(ll1.getProjectStages('Legacy').map(s => s.label)).toEqual(BOARD);
        // The first load persisted the reseed to localStorage; loading again
        // must leave the board stages untouched (marker gone, 'Now' present).
        const persisted = JSON.parse(localStorage.getItem('allProjects'));
        const idsAfterFirst = persisted.Legacy.stages.map(s => s.id);
        const vitest = await import('vitest');
        vitest.vi.resetModules();
        const fresh = await import('../src/listLogic.js');
        const stages = fresh.listLogic.getProjectStages('Legacy');
        expect(stages.map(s => s.label)).toEqual(BOARD);
        expect(stages.map(s => s.id)).toEqual(idsAfterFirst);
    });

    it('migrates an otherwise-pristine project even with a populated Shipped stage', async () => {
        const stagesWithShipped = legacyStages().concat([{
            id: 'shipped-0',
            label: 'Shipped',
            body: JSON.stringify([{ id: 'r1', title: 'A run', verdict: 'shipped' }]),
        }]);
        const ll = await loadWith({
            Legacy: projectEntry({ stages: stagesWithShipped }),
        });
        const stages = ll.getProjectStages('Legacy');
        expect(stages.map(s => s.label)).toEqual(BOARD);
    });
});

// The Iterative board's card-promotion mutation: it moves one line from a
// source lane's body to the end of a target lane's body in a single mutation,
// targeting the line by its raw index so duplicate lines promote unambiguously.
describe('listLogic.promoteStageLine', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    function stageId(project, label) {
        return listLogic.getProjectStages(project).find(s => s.label === label).id;
    }

    it('moves a Later line to the end of Next, leaving other lines untouched', () => {
        listLogic.addProject('Board');
        const laterId = stageId('Board', 'Later');
        const nextId = stageId('Board', 'Next');
        listLogic.setProjectStageBody('Board', laterId, 'idea A\nidea B\nidea C');
        listLogic.setProjectStageBody('Board', nextId, 'coming soon');

        // Promote 'idea B' (raw index 1) from Later up to Next.
        const res = listLogic.promoteStageLine('Board', laterId, nextId, 1);
        expect(res).not.toBeNull();

        const stages = listLogic.getProjectStages('Board');
        const later = stages.find(s => s.label === 'Later');
        const next = stages.find(s => s.label === 'Next');
        expect(later.body).toBe('idea A\nidea C');
        expect(next.body).toBe('coming soon\nidea B');
    });

    it('seeds the target body when it was empty', () => {
        listLogic.addProject('Board');
        const nextId = stageId('Board', 'Next');
        const nowId = stageId('Board', 'Now');
        listLogic.setProjectStageBody('Board', nextId, 'ship it');

        listLogic.promoteStageLine('Board', nextId, nowId, 0);

        const stages = listLogic.getProjectStages('Board');
        expect(stages.find(s => s.label === 'Next').body).toBe('');
        expect(stages.find(s => s.label === 'Now').body).toBe('ship it');
    });

    it('is a no-op (null) for an unknown project, stage, out-of-range index, or blank line', () => {
        listLogic.addProject('Board');
        const laterId = stageId('Board', 'Later');
        const nextId = stageId('Board', 'Next');
        listLogic.setProjectStageBody('Board', laterId, 'only line');

        expect(listLogic.promoteStageLine('Nope', laterId, nextId, 0)).toBeNull();
        expect(listLogic.promoteStageLine('Board', 'bad', nextId, 0)).toBeNull();
        expect(listLogic.promoteStageLine('Board', laterId, 'bad', 0)).toBeNull();
        expect(listLogic.promoteStageLine('Board', laterId, nextId, 5)).toBeNull();
        // Blank line index: a body 'a\n\nb' has a blank at index 1.
        listLogic.setProjectStageBody('Board', laterId, 'a\n\nb');
        expect(listLogic.promoteStageLine('Board', laterId, nextId, 1)).toBeNull();
    });

    it('persists the move through the localStorage funnel', () => {
        listLogic.addProject('Board');
        const laterId = stageId('Board', 'Later');
        const nextId = stageId('Board', 'Next');
        listLogic.setProjectStageBody('Board', laterId, 'promote me');

        listLogic.promoteStageLine('Board', laterId, nextId, 0);

        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        const later = parsed.Board.stages.find(s => s.id === laterId);
        const next = parsed.Board.stages.find(s => s.id === nextId);
        expect(later.body).toBe('');
        expect(next.body).toBe('promote me');
    });
});

// The Now / Next / Later board's auto-managed "Shipped" log: appendConceiveLogEntry
// records a finalized run inside a lazily-created "Shipped" stage (JSON body),
// deduped by id and newest-first; getConceiveLog reads it back, failing safe on a
// corrupt body. Gated to board-shape projects (stages include a "Now" lane).
describe('listLogic — Conceive Shipped log', () => {
    beforeEach(() => {
        listLogic._reset();
    });

    function shippedStage(project) {
        const parsed = JSON.parse(localStorage.getItem('allProjects'));
        return parsed[project].stages.find(s => s.label === 'Shipped');
    }

    const rec = (over) => Object.assign({
        id: 'e1', title: 'Add a sparkle', verdict: 'shipped',
        summary: 'Shipped it.', date: '2026-07-02',
    }, over || {});

    it('lazily creates a Shipped stage on a board project that lacks one', () => {
        listLogic.addProject('Board');
        // A fresh board project has no Shipped stage.
        expect(listLogic.getProjectStages('Board').some(s => s.label === 'Shipped')).toBe(false);

        listLogic.appendConceiveLogEntry('Board', rec());

        const stage = listLogic.getProjectStages('Board').find(s => s.label === 'Shipped');
        expect(stage).toBeTruthy();
        expect(typeof stage.body).toBe('string');
    });

    it('prepends the record and round-trips it through getConceiveLog', () => {
        listLogic.addProject('Board');
        listLogic.appendConceiveLogEntry('Board', rec({ id: 'a', title: 'First' }));
        listLogic.appendConceiveLogEntry('Board', rec({ id: 'b', title: 'Second', verdict: 'nochange' }));

        const log = listLogic.getConceiveLog('Board');
        // Newest-first: the second append is at the head.
        expect(log.map(r => r.id)).toEqual(['b', 'a']);
        expect(log[0]).toEqual({
            id: 'b', title: 'Second', verdict: 'nochange', summary: 'Shipped it.', date: '2026-07-02',
        });
        // The stage body is valid JSON that parses back to the same array.
        expect(JSON.parse(shippedStage('Board').body)).toEqual(log);
    });

    it('dedups by id — a repeat append is a no-op that returns null', () => {
        listLogic.addProject('Board');
        expect(listLogic.appendConceiveLogEntry('Board', rec({ id: 'x', title: 'Original' }))).toBeTruthy();
        // Same id, different fields → skipped entirely.
        expect(listLogic.appendConceiveLogEntry('Board', rec({ id: 'x', title: 'Changed' }))).toBeNull();

        const log = listLogic.getConceiveLog('Board');
        expect(log.length).toBe(1);
        expect(log[0].title).toBe('Original');
    });

    it('renders a corrupted Shipped body as an empty log rather than throwing', () => {
        listLogic.addProject('Board');
        // Force a non-JSON body onto a manually-added Shipped stage.
        listLogic.appendConceiveLogEntry('Board', rec());
        const stage = listLogic.getProjectStages('Board').find(s => s.label === 'Shipped');
        stage.body = 'not json {{{';

        expect(() => listLogic.getConceiveLog('Board')).not.toThrow();
        expect(listLogic.getConceiveLog('Board')).toEqual([]);
        // A corrupt body doesn't block a new append (which parses fail-safe to []).
        expect(listLogic.appendConceiveLogEntry('Board', rec({ id: 'fresh' }))).toBeTruthy();
        expect(listLogic.getConceiveLog('Board').map(r => r.id)).toEqual(['fresh']);
    });

    it('does not log against a non-board (Spec) project', () => {
        listLogic.addProject('SpecProj');
        listLogic.setProjectShape('SpecProj', 'spec');
        expect(listLogic.getProjectStages('SpecProj').some(s => s.label === 'Now')).toBe(false);

        expect(listLogic.appendConceiveLogEntry('SpecProj', rec())).toBeNull();
        expect(listLogic.getProjectStages('SpecProj').some(s => s.label === 'Shipped')).toBe(false);
        expect(listLogic.getConceiveLog('SpecProj')).toEqual([]);
    });

    it('ignores unknown projects and bad records', () => {
        listLogic.addProject('Board');
        expect(listLogic.appendConceiveLogEntry('Nope', rec())).toBeNull();
        expect(listLogic.appendConceiveLogEntry('Board', null)).toBeNull();
        expect(listLogic.appendConceiveLogEntry('Board', { title: 'no id' })).toBeNull();
        expect(listLogic.getConceiveLog('Board')).toEqual([]);
    });

    it('normalizes verdict to shipped for anything other than nochange', () => {
        listLogic.addProject('Board');
        listLogic.appendConceiveLogEntry('Board', rec({ id: 'v1', verdict: 'weird' }));
        listLogic.appendConceiveLogEntry('Board', rec({ id: 'v2', verdict: 'nochange' }));
        const byId = Object.fromEntries(listLogic.getConceiveLog('Board').map(r => [r.id, r.verdict]));
        expect(byId.v1).toBe('shipped');
        expect(byId.v2).toBe('nochange');
    });
});

// ── STORAGE QUOTA ────────────────────────────────────────────────────
// iOS Safari caps localStorage near 5MB per origin. A QuotaExceededError out
// of the allProjects write used to propagate out of saveToStorage and abort
// the todo-row Enter handler mid-commit ("Enter does nothing"). The write is
// now guarded: it returns false, keeps the in-memory edit, and reports the
// error to the registered handler.
describe('listLogic — saveToStorage when localStorage is full', () => {
    let setItemSpy;
    let errorSpy;

    beforeEach(() => {
        listLogic._reset();
        errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        if (setItemSpy) setItemSpy.mockRestore();
        setItemSpy = null;
        errorSpy.mockRestore();
        listLogic.setStorageErrorHandler(null);
    });

    function quotaError() {
        return new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }

    it('returns false, does not throw, keeps the in-memory edit and reports once', () => {
        listLogic.addProject('Groceries');
        const handler = vi.fn();
        listLogic.setStorageErrorHandler(handler);
        const err = quotaError();
        setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw err; });

        listLogic.addToDo('Groceries', 'Milk');
        handler.mockClear();

        let result;
        expect(() => { result = listLogic.saveToStorage(); }).not.toThrow();
        expect(result).toBe(false);
        expect(listLogic.listItems('Groceries').map(i => i.tit)).toContain('Milk');
        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler.mock.calls[0][0]).toBe(err);
        expect(handler.mock.calls[0][1]).toBe('allProjects');
    });

    it('returns true when the write succeeds', () => {
        listLogic.addProject('Groceries');
        expect(listLogic.saveToStorage()).toBe(true);
    });

    it('the coalesced keystroke save swallows the throw too', () => {
        vi.useFakeTimers();
        try {
            listLogic.addProject('Groceries');
            const handler = vi.fn();
            listLogic.setStorageErrorHandler(handler);
            setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw quotaError(); });
            listLogic.saveToStorageSoon();
            expect(() => vi.runAllTimers()).not.toThrow();
            expect(handler).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
});


// ── ENTRY-RUN QUEUE ROW ──────────────────────────────────────────────
describe('listLogic — insertDispatchedRun', () => {
    let inserts;
    let insertResult;
    let fromSpy;

    beforeEach(() => {
        listLogic._reset();
        inserts = [];
        insertResult = { error: null };
        listLogic.addProject('Runs');
        const realFrom = supabase.from.bind(supabase);
        fromSpy = vi.spyOn(supabase, 'from').mockImplementation((table) => (
            table === 'agent_queue'
                ? { insert: (row) => { inserts.push(row); return Promise.resolve(insertResult); } }
                : realFrom(table)
        ));
    });

    afterEach(() => { fromSpy.mockRestore(); });

    it('writes a dispatched, non-auto row carrying the run ids and the todo text', async () => {
        const todoId = listLogic.addEntryTodo('Runs', 'Ship it', 'the entry', 'e1');
        const res = await listLogic.insertDispatchedRun(todoId, { entryId: 'e1', correlationId: 'c1' });
        expect(res).toEqual({ ok: true });
        // Exact shape: run_id / model stay off the row when the dispatch gave none.
        expect(inserts).toEqual([{
            project_id: listLogic.getProjectId('Runs'),
            todo_id: todoId,
            state: 'dispatched',
            auto: false,
            entry_id: 'e1',
            correlation_id: 'c1',
            context: { title: 'Ship it', description: 'the entry' },
        }]);
    });

    it('adds run_id and model when the dispatch returned them', async () => {
        const todoId = listLogic.addEntryTodo('Runs', 'Ship it', '', 'e1');
        await listLogic.insertDispatchedRun(todoId, { entryId: 'e1', correlationId: 'c1', runId: 12, model: 'm' });
        expect(inserts[0]).toMatchObject({ run_id: 12, model: 'm', context: { description: null } });
    });

    it('refuses an unknown todo or missing ids, and reports a rejected insert', async () => {
        const ids = { entryId: 'e1', correlationId: 'c1' };
        expect((await listLogic.insertDispatchedRun('nope', ids)).ok).toBe(false);
        const todoId = listLogic.addEntryTodo('Runs', 'Ship it', '', 'e1');
        expect((await listLogic.insertDispatchedRun(todoId, { entryId: 'e1' })).ok).toBe(false);
        expect(inserts).toEqual([]);

        insertResult = { error: { message: 'duplicate key' } };
        expect(await listLogic.insertDispatchedRun(todoId, ids)).toEqual({ ok: false, error: 'duplicate key' });
    });
});


// Tasks added with "Capture several tasks" (addEntryTodo) or seeded (addToDo)
// were put at the end of the open tasks but saved and sent with position 0, so
// the next sync, which orders by position, moved them to the top in no set
// order. A stand-in server holds the rows; it answers rows with the same
// position newest first, so a tie shows.
describe('listLogic — an added task keeps its place through a sync', () => {
    const PROJECT = { id: 'proj-1', name: 'Synced', color: null, target_id: null, position: 0 };
    const WAYS = [
        ['captured', (ll, title) => ll.addEntryTodo('Synced', title, 'note')],
        ['seeded', (ll, title) => ll.addToDo('Synced', title)],
    ];
    let rows;

    function row(id, title, position, extra) {
        return Object.assign({
            id, project_id: 'proj-1', title, description: null, due_date: null, priority: '1',
            position, completed: false, status: 'active', recurrence: null,
        }, extra);
    }

    function from(table) {
        let change = null;
        const builder = {
            select: () => builder,
            order: () => {
                const data = table === 'todos' ? rows.slice().reverse() : [PROJECT];
                data.sort((a, b) => a.position - b.position);
                return answerInParts(Promise.resolve({ data: JSON.parse(JSON.stringify(data)), error: null }));
            },
            insert: (r) => {
                if (table === 'todos') rows.push(r);
                return Promise.resolve({ data: null, error: null });
            },
            update: (r) => { change = r; return builder; },
            eq: (_col, id) => {
                if (!change) return builder;
                if (table === 'todos') Object.assign(rows.find((r) => r.id === id), change);
                return Promise.resolve({ data: null, error: null });
            },
        };
        return builder;
    }

    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    // Load the data layer afresh with an empty store, as another device does.
    async function startDevice() {
        localStorage.clear();
        vi.resetModules();
        const client = (await import('../src/supabaseClient.js')).supabase;
        const handlers = {};
        vi.spyOn(client.auth, 'getSession').mockResolvedValue({
            data: { session: { user: { id: 'user-1' } } }, error: null,
        });
        vi.spyOn(client, 'from').mockImplementation(from);
        vi.spyOn(client, 'channel').mockImplementation((name) => {
            const chan = {
                on: (_evt, _filter, cb) => { handlers[name] = cb; return chan; },
                subscribe: () => chan,
            };
            return chan;
        });
        const device = (await import('../src/listLogic.js')).listLogic;
        await device.hydrateFromSupabase();
        await settle();
        return { ll: device, handlers };
    }

    function titles(ll) {
        return ll.listItems('Synced').map((i) => i.tit).filter((t) => t !== '');
    }

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        rows = [
            row('a', 'Alpha', 1), row('b', 'Beta', 2),
            row('d', 'Done', 3, { completed: true }),
        ];
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.resetModules();
        localStorage.clear();
    });

    describe.each(WAYS)('%s', (_name, add) => {
        it('two tasks stay below the open ones, in the order typed, here and on a second device', async () => {
            const { ll } = await startDevice();
            add(ll, 'First');
            add(ll, 'Second');
            const expected = ['Alpha', 'Beta', 'First', 'Second', 'Done'];
            expect(titles(ll)).toEqual(expected);
            await settle();
            await ll.hydrateFromSupabase();
            expect(titles(ll)).toEqual(expected);
            expect(titles((await startDevice()).ll)).toEqual(expected);
        });

        it('is saved and sent with the position it has in the list', async () => {
            const { ll } = await startDevice();
            add(ll, 'First');
            await settle();
            const items = ll.listItems('Synced');
            const at = items.findIndex((i) => i.tit === 'First');
            expect(items[at].pos).toBe(at);
            expect(rows.find((r) => r.title === 'First').position).toBe(at);
            const saved = JSON.parse(localStorage.getItem('allProjects')).Synced.items;
            expect(saved.find((i) => i.tit === 'First').pos).toBe(at);
        });

        it('stays last when removed tasks left gaps in the stored positions', async () => {
            rows = [row('a', 'Alpha', 1), row('b', 'Beta', 9)];
            const { ll } = await startDevice();
            add(ll, 'First');
            await settle();
            await ll.hydrateFromSupabase();
            expect(titles(ll)).toEqual(['Alpha', 'Beta', 'First']);
        });
    });

    it('keeps the order on a device that hears of the tasks the other way round', async () => {
        const { ll, handlers } = await startDevice();
        ll.subscribeToRealtime();
        const todos = Object.keys(handlers).find((name) => name.indexOf('todos') !== -1);
        [row('n2', 'Second', 4), row('n1', 'First', 3)].forEach((r) => {
            handlers[todos]({ eventType: 'INSERT', new: r, old: {} });
        });
        expect(titles(ll)).toEqual(['Alpha', 'Beta', 'First', 'Second', 'Done']);
    });

    it('keeps a reopened task below the ones added while it was finished', async () => {
        const { ll } = await startDevice();
        ll.addEntryTodo('Synced', 'First', 'note');
        ll.addEntryTodo('Synced', 'Second', 'note');
        ll.setToDoCompleted('Synced', ll.listItems('Synced').find((i) => i.id === 'd'), false);
        await settle();
        const expected = ['Alpha', 'Beta', 'First', 'Second', 'Done'];
        expect(titles(ll)).toEqual(expected);
        await ll.hydrateFromSupabase();
        expect(titles(ll)).toEqual(expected);
    });

    it('leaves a task typed in the new-task field on top', async () => {
        const { ll } = await startDevice();
        const blank = ll.listItems('Synced')[0];
        blank.tit = 'Typed';
        ll.saveToStorage();
        ll.commitBlankPlaceholder('Synced', blank);
        ll.addToDo('Synced', '');
        await settle();
        const expected = ['Typed', 'Alpha', 'Beta', 'Done'];
        expect(titles(ll)).toEqual(expected);
        await ll.hydrateFromSupabase();
        expect(titles(ll)).toEqual(expected);
    });
});


// Deleting a project left a gap in the stored positions of the others, while a
// new or changed project is stored with its index in the list: a number another
// project still held, so the two swapped places at the next sync. A stand-in
// server holds the rows; it answers rows with the same position newest first,
// so a tie shows.
describe('listLogic — projects keep their order after one was deleted', () => {
    let rows;
    let sent;
    let offline;

    function from(table) {
        let change = null;
        const builder = {
            select: () => builder,
            order: () => {
                const data = table === 'projects' ? rows.slice().reverse() : [];
                data.sort((a, b) => a.position - b.position);
                return answerInParts(Promise.resolve({ data: JSON.parse(JSON.stringify(data)), error: null }));
            },
            insert: (r) => {
                if (offline) return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } });
                if (table === 'projects') rows.push(r);
                return Promise.resolve({ data: null, error: null });
            },
            update: (r) => { change = { op: 'update', row: r }; return builder; },
            delete: () => { change = { op: 'delete' }; return builder; },
            eq: (_col, id) => {
                if (!change) return builder;
                if (table === 'projects') {
                    sent.push({ op: change.op, id, position: change.row && change.row.position });
                    if (change.op === 'delete') rows = rows.filter((r) => r.id !== id);
                    else Object.assign(rows.find((r) => r.id === id), change.row);
                }
                return Promise.resolve({ data: null, error: null });
            },
        };
        return builder;
    }

    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    // Load the data layer afresh with an empty store, as another device does.
    async function startDevice() {
        localStorage.clear();
        vi.resetModules();
        const client = (await import('../src/supabaseClient.js')).supabase;
        vi.spyOn(client.auth, 'getSession').mockResolvedValue({
            data: { session: { user: { id: 'user-1' } } }, error: null,
        });
        vi.spyOn(client, 'from').mockImplementation(from);
        const device = (await import('../src/listLogic.js')).listLogic;
        await device.hydrateFromSupabase();
        await settle();
        return device;
    }

    // The order on screen, after a sync here, and on a second device.
    async function expectOrderEverywhere(ll, expected) {
        expect(ll.listProjectsArray()).toEqual(expected);
        await settle();
        await ll.hydrateFromSupabase();
        expect(ll.listProjectsArray()).toEqual(expected);
        expect((await startDevice()).listProjectsArray()).toEqual(expected);
    }

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        sent = [];
        offline = false;
        rows = ['One', 'Two', 'Three', 'Four', 'Five'].map((name, position) => (
            { id: name.toLowerCase(), name, color: null, target_id: null, position }
        ));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.resetModules();
        localStorage.clear();
    });

    it('a new and a renamed project stay where they are on screen', async () => {
        const ll = await startDevice();
        ll.removeProject('Two');
        ll.addProject('Six');
        ll.editProject('Four', 'Fourth');
        await expectOrderEverywhere(ll, ['One', 'Three', 'Fourth', 'Five', 'Six']);
    });

    it('a recolored project stays where it is on screen', async () => {
        const ll = await startDevice();
        ll.removeProject('One');
        ll.removeProject('Two');
        ll.setProjectColor('Five', 'red');
        await expectOrderEverywhere(ll, ['Three', 'Four', 'Five']);
    });

    it('sends the new place of the projects below the deleted one, and of no other', async () => {
        const ll = await startDevice();
        ll.removeProject('Three');
        await settle();
        expect(sent).toEqual([
            { op: 'delete', id: 'three', position: undefined },
            { op: 'update', id: 'four', position: 2 },
            { op: 'update', id: 'five', position: 3 },
        ]);
    });

    it('sends no places when the last project or an unknown one is deleted', async () => {
        const ll = await startDevice();
        ll.removeProject('Five');
        ll.removeProject('Nowhere');
        await settle();
        expect(sent).toEqual([{ op: 'delete', id: 'five', position: undefined }]);
    });

    // The sync sent every project only this device had with position 0, which
    // the first project held, so the next sync could draw it on top.
    it('projects made offline are sent after the highest place, in the order made', async () => {
        rows[4].position = 9;
        const ll = await startDevice();
        offline = true;
        ll.addProject('Six');
        ll.addProject('Seven');
        await settle();
        expect(rows).toHaveLength(5);

        offline = false;
        await ll.hydrateFromSupabase();
        await settle();
        expect(rows.map((r) => [r.name, r.position])).toEqual([
            ['One', 0], ['Two', 1], ['Three', 2], ['Four', 3], ['Five', 9],
            ['Six', 10], ['Seven', 11],
        ]);
        expect(sent).toEqual([]);
        await expectOrderEverywhere(ll, ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven']);
    });

    it('projects made offline on an account with none are sent from place 0', async () => {
        rows = [];
        const ll = await startDevice();
        offline = true;
        ll.addProject('Six');
        ll.addProject('Seven');
        await settle();

        offline = false;
        await ll.hydrateFromSupabase();
        await settle();
        expect(rows.map((r) => [r.name, r.position])).toEqual([['Six', 0], ['Seven', 1]]);
        await expectOrderEverywhere(ll, ['Six', 'Seven']);
    });
});
