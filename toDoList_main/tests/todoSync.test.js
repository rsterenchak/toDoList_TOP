// The pure half of .github/scripts/todo-sync.cjs — the script claude-todo-sync.yml
// runs to give a TODO.md entry committed from outside the PWA its todo row. The
// network/git half stays behind a `require.main === module` guard, so importing
// the module here is side-effect-free.
import sync from '../../.github/scripts/todo-sync.cjs';

const { titleOf, parseEntries, addedEntries, parseTrailers, pickProject, buildTodoRow } = sync;

const HEADER = '# TODO LIST';
const DONE = [
    '- [x] **[MEDIUM]** Keep focus mode review notices until dismissed — Completed: 2026-12-20',
    '  - Type: feature',
    '  - Description: Already shipped.',
    '  <!-- id: aaaaaaaa-0000-4000-8000-000000000001 -->',
].join('\n');
const OPEN = [
    '- [ ] **[HIGH]** Fix the drawer count',
    '  - Type: bug',
    '  - Description: The count is off by one.',
    '  - File: `toDoList_main/src/sidebarDrawer.js`',
    '  <!-- id: bbbbbbbb-0000-4000-8000-000000000002 -->',
].join('\n');
const NO_MARKER = [
    '- [ ] **[LOW]** A hand-written entry with no marker',
    '  - Type: feature',
].join('\n');

function file() {
    return Array.prototype.slice.call(arguments).join('\n\n') + '\n';
}

describe('todo-sync entry parsing', () => {
    test('titleOf strips the checkbox and the priority tag', () => {
        expect(titleOf(OPEN)).toBe('Fix the drawer count');
        expect(titleOf('- [ ] Plain headline')).toBe('Plain headline');
        expect(titleOf('')).toBe('Untitled entry');
        expect(titleOf(DONE)).toBe('Keep focus mode review notices until dismissed');
    });

    test('parseEntries returns only top-level entries that carry a marker', () => {
        const entries = parseEntries(file(HEADER, DONE, OPEN, NO_MARKER));
        expect(entries.map((e) => e.id)).toEqual([
            'aaaaaaaa-0000-4000-8000-000000000001',
            'bbbbbbbb-0000-4000-8000-000000000002',
        ]);
        expect(entries[0].checked).toBe(true);
        expect(entries[1].checked).toBe(false);
        // The block is the entry as it sits in the file, marker and all — it
        // becomes the todo's description.
        expect(entries[1].block).toBe(OPEN);
    });
});

describe('todo-sync addedEntries', () => {
    test('an appended unchecked entry is the only one reported', () => {
        const added = addedEntries(file(HEADER, DONE), file(HEADER, DONE, OPEN));
        expect(added).toHaveLength(1);
        expect(added[0].id).toBe('bbbbbbbb-0000-4000-8000-000000000002');
        expect(added[0].title).toBe('Fix the drawer count');
    });

    test('an entry that was already in the file is not new, even when edited', () => {
        const edited = OPEN.replace('off by one', 'off by two');
        expect(addedEntries(file(HEADER, OPEN), file(HEADER, edited))).toEqual([]);
    });

    test('a checked entry is never reported, even when new to the file', () => {
        expect(addedEntries(file(HEADER), file(HEADER, DONE))).toEqual([]);
    });

    test('the routine checking an entry off adds nothing', () => {
        const shipped = OPEN.replace('- [ ]', '- [x]');
        expect(addedEntries(file(HEADER, OPEN), file(HEADER, shipped))).toEqual([]);
    });

    test('a file that did not exist before reports every unchecked entry', () => {
        expect(addedEntries('', file(HEADER, DONE, OPEN)).map((e) => e.id))
            .toEqual(['bbbbbbbb-0000-4000-8000-000000000002']);
    });
});

describe('todo-sync trailers', () => {
    test('only a Todo-Sync: create trailer opts a push in', () => {
        expect(parseTrailers(['chore(todo): inject "x"']).sync).toBe(false);
        expect(parseTrailers(['chore(todo): inject "x"\n\nTodo-Sync: create']).sync).toBe(true);
        expect(parseTrailers(['chore(todo): inject "x"\n\nTodo-Sync: skip']).sync).toBe(false);
        expect(parseTrailers(null).sync).toBe(false);
    });

    test('Todo-Project names the project and any pushed commit may carry the trailers', () => {
        const t = parseTrailers([
            'first commit',
            'chore(todo): inject "x"\n\nTodo-Sync: create\nTodo-Project: Task App ',
        ]);
        expect(t).toEqual({ sync: true, project: 'Task App' });
    });
});

describe('todo-sync project choice and row shape', () => {
    const projects = [
        { id: 'p1', name: 'Task App', position: 0 },
        { id: 'p2', name: 'Side list', position: 3 },
    ];

    test('with no name the first routed project wins', () => {
        expect(pickProject(projects, '').id).toBe('p1');
        expect(pickProject([], '')).toBe(null);
    });

    test('a named project must match, case-insensitively, or nothing is picked', () => {
        expect(pickProject(projects, 'side LIST').id).toBe('p2');
        expect(pickProject(projects, 'Missing')).toBe(null);
    });

    test('the row matches what the app writes for a fresh entry todo, but starts in progress', () => {
        const entry = parseEntries(file(HEADER, OPEN))[0];
        expect(buildTodoRow(entry, 'p1', 'fixed-id')).toEqual({
            id: 'fixed-id',
            project_id: 'p1',
            title: 'Fix the drawer count',
            description: OPEN,
            due_date: null,
            priority: '1',
            position: 0,
            completed: false,
            status: 'in_progress',
            recurrence: null,
            entry_id: 'bbbbbbbb-0000-4000-8000-000000000002',
        });
        // No id passed: a fresh uuid is minted.
        expect(buildTodoRow(entry, 'p1').id).toMatch(/^[0-9a-f-]{36}$/);
    });
});
