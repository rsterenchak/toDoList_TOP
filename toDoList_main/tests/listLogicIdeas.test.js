// Ideas in the data model: adding one, moving it to another project, and reading
// Claude's answer (`idea_stage`, `idea_note`) without ever writing it back.
//
// A stand-in server holds the rows and applies each request the way Supabase
// does, so what a second sync brings back is what the first writes really left.

import { vi } from 'vitest';
import { listLogic } from '../src/listLogic.js';
import { supabase } from '../src/supabaseClient.js';

let server;
let handlers;

function project(id, name, position) {
    return { id, name, color: null, target_id: null, position, updated_at: '2026-12-01T00:00:00Z' };
}

function row(id, title, extra) {
    return Object.assign({
        id, project_id: 'proj-1', title, description: null, due_date: null,
        priority: '1', position: 1, completed: false, status: 'idea',
        recurrence: null, created_at: '2026-12-01T00:00:00Z',
    }, extra);
}

async function answer(req) {
    server.requests.push(req);
    if (req.table === 'projects' && server.holdProjects) await server.holdProjects;
    if (!server.online) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
    const rows = server[req.table];
    if (req.op === 'insert') {
        if (rows.some((r) => r.id === req.row.id)) return { data: null, error: { code: '23505' } };
        rows.push(Object.assign({}, req.row));
    } else {
        rows.forEach((r) => { if (r.id === req.id) Object.assign(r, req.row); });
    }
    server.applied.push(req.op + ' ' + req.table);
    return { data: null, error: null };
}

function from(table) {
    let updateRow = null;
    const builder = {
        select: () => builder,
        order: async () => (server.online
            ? { data: JSON.parse(JSON.stringify(server[table])), error: null }
            : { data: null, error: { message: 'TypeError: Failed to fetch' } }),
        insert: (r) => answer({ table, op: 'insert', row: r }),
        update: (r) => { updateRow = r; return builder; },
        eq: (_col, id) => (updateRow ? answer({ table, op: 'update', row: updateRow, id }) : builder),
    };
    return builder;
}

const settle = () => new Promise((r) => setTimeout(r, 0));
async function sync() {
    await listLogic.hydrateFromSupabase();
    await settle();
}
const find = (id) => server.todos.find((t) => t.id === id);
const item = (id) => listLogic.listIdeas().map((i) => i.item).find((i) => i.id === id);
const projectsHolding = (id) => listLogic.listProjectsArray()
    .filter((name) => listLogic.listItems(name).some((i) => i.id === id));
const todoRequests = () => server.requests.filter((r) => r.table === 'todos');

beforeEach(async () => {
    listLogic._reset();
    listLogic.handleSignOut();
    ['log', 'warn', 'error'].forEach((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    handlers = {};
    server = {
        online: true,
        holdProjects: null,
        projects: [project('proj-1', 'Work', 0), project('proj-2', 'Home', 1)],
        todos: [row('idea-1', 'An idea'), row('task-1', 'A task', { status: 'active' })],
        requests: [],
        applied: [],
    };
    vi.spyOn(supabase.auth, 'getSession')
        .mockResolvedValue({ data: { session: { user: { id: 'user-1' } } }, error: null });
    vi.spyOn(supabase, 'from').mockImplementation(from);
    vi.spyOn(supabase, 'channel').mockImplementation((name) => {
        const chan = {
            on: (_evt, _filter, cb) => { handlers[name] = cb; return chan; },
            subscribe: () => chan,
        };
        return chan;
    });
    await sync();
    server.requests.length = 0;
    server.applied.length = 0;
});

afterEach(() => {
    listLogic.handleSignOut();
    listLogic._reset();
    vi.restoreAllMocks();
});


describe('addIdea', () => {
    it('sends one insert that already has the idea status, and returns the live item', async () => {
        const added = listLogic.addIdea('Work', '  Dark icons  ');
        await settle();
        expect(added).toMatchObject({ tit: 'Dark icons', desc: '', due: '', status: 'idea' });
        expect(listLogic.listItems('Work')).toContain(added);
        expect(listLogic.isIdea(added)).toBe(true);
        expect(todoRequests()).toHaveLength(1);
        expect(todoRequests()[0].op).toBe('insert');
        expect(find(added.id)).toMatchObject({
            title: 'Dark icons', status: 'idea', project_id: 'proj-1', description: null, due_date: null,
        });
        expect(JSON.parse(localStorage.getItem('allProjects')).Work.items.map((i) => i.id)).toContain(added.id);
    });

    it('returns null and writes nothing for an unknown project or a blank title', async () => {
        expect(listLogic.addIdea('Nowhere', 'Idea')).toBeNull();
        expect(listLogic.addIdea('Work', '   ')).toBeNull();
        expect(listLogic.addIdea('Work')).toBeNull();
        await settle();
        expect(server.requests).toEqual([]);
    });

    it('arrives after the insert of a project that is still on its way', async () => {
        let release;
        server.holdProjects = new Promise((r) => { release = r; });
        listLogic.addProject('Fresh');
        const added = listLogic.addIdea('Fresh', 'First idea');
        await settle();
        expect(todoRequests()).toEqual([]);
        release();
        await settle();
        expect(server.applied).toEqual(['insert projects', 'insert todos']);
        expect(find(added.id).project_id).toBe(listLogic.getProjectId('Fresh'));
    });
});


describe('moveIdea', () => {
    it('moves the idea under the same id with one update', async () => {
        const idea = item('idea-1');
        listLogic.moveIdea('Work', idea, 'Home');
        await settle();
        expect(projectsHolding('idea-1')).toEqual(['Home']);
        expect(item('idea-1')).toBe(idea);
        expect(todoRequests()).toHaveLength(1);
        expect(todoRequests()[0]).toMatchObject({ op: 'update', id: 'idea-1', row: { project_id: 'proj-2' } });
        await sync();
        expect(projectsHolding('idea-1')).toEqual(['Home']);
    });

    it('moves the held item when the caller has one from before a sync', async () => {
        const old = item('idea-1');
        await sync();
        expect(item('idea-1')).not.toBe(old);
        listLogic.moveIdea('Work', old, 'Home');
        expect(projectsHolding('idea-1')).toEqual(['Home']);
    });

    it('does nothing for a task, an entry, or an unknown project', async () => {
        const task = listLogic.listItems('Work').find((i) => i.id === 'task-1');
        listLogic.moveIdea('Work', task, 'Home');
        listLogic.moveIdea('Work', item('idea-1'), 'Nowhere');
        listLogic.moveIdea('Nowhere', item('idea-1'), 'Home');
        listLogic.moveIdea('Home', item('idea-1'), 'Work');
        listLogic.moveIdea('Work', item('idea-1'), 'Work');
        const idea = item('idea-1');
        idea.entryId = 'entry-1';
        listLogic.moveIdea('Work', idea, 'Home');
        await settle();
        expect(projectsHolding('task-1')).toEqual(['Work']);
        expect(projectsHolding('idea-1')).toEqual(['Work']);
        expect(server.requests).toEqual([]);
    });

    it('made offline, survives the next sync and reaches the server', async () => {
        server.online = false;
        listLogic.moveIdea('Work', item('idea-1'), 'Home');
        await settle();
        server.online = true;
        await sync();
        expect(projectsHolding('idea-1')).toEqual(['Home']);
        expect(find('idea-1').project_id).toBe('proj-2');
    });

    it('into a project the server does not have yet, is in one place after the sync', async () => {
        server.online = false;
        listLogic.addProject('Fresh');
        listLogic.moveIdea('Work', item('idea-1'), 'Fresh');
        await settle();
        server.online = true;
        await sync();
        await settle();
        expect(projectsHolding('idea-1')).toEqual(['Fresh']);
        expect(find('idea-1').project_id).toBe(listLogic.getProjectId('Fresh'));
        await sync();
        expect(projectsHolding('idea-1')).toEqual(['Fresh']);
    });
});


describe('the columns Claude answers through', () => {
    const answered = { idea_stage: 'entry_ready', idea_note: 'Drafted, have a look.' };

    // Each way in: the row the server holds now, brought to this device.
    const ways = [
        ['a sync', () => sync()],
        ['a realtime push', async () => {
            listLogic.subscribeToRealtime();
            handlers['public:todos']({ eventType: 'UPDATE', new: Object.assign({}, find('idea-1')), old: { id: 'idea-1' } });
        }],
    ];

    it.each(ways)('%s reads them, and clears them when null or missing', async (_name, bring) => {
        Object.assign(find('idea-1'), answered);
        await bring();
        expect(item('idea-1')).toMatchObject({ ideaStage: 'entry_ready', ideaNote: 'Drafted, have a look.' });

        Object.assign(find('idea-1'), { idea_stage: null, idea_note: null });
        await bring();
        expect(item('idea-1').ideaStage).toBeFalsy();
        expect(item('idea-1').ideaNote).toBeFalsy();

        Object.assign(find('idea-1'), answered);
        await bring();
        delete find('idea-1').idea_stage;
        delete find('idea-1').idea_note;
        await bring();
        expect(item('idea-1').ideaStage).toBeFalsy();
        expect(item('idea-1').ideaNote).toBeFalsy();
    });

    it('no write contains them, so an edit from a device that is behind keeps the answer', async () => {
        Object.assign(find('idea-1'), { idea_stage: 'talking', idea_note: 'Which app?' });
        await sync();
        server.requests.length = 0;
        // Claude has answered again since.
        Object.assign(find('idea-1'), answered);

        const idea = item('idea-1');
        idea.tit = 'An idea, reworded';
        listLogic.editToDoItem('Work', idea);
        listLogic.moveIdea('Work', idea, 'Home');
        await settle();
        server.online = false;
        listLogic.setToDoCompleted('Home', idea, true);
        await settle();
        server.online = true;
        await sync();

        expect(todoRequests().length).toBeGreaterThanOrEqual(3);
        todoRequests().forEach((r) => {
            expect(r.row).not.toHaveProperty('idea_stage');
            expect(r.row).not.toHaveProperty('idea_note');
        });
        expect(find('idea-1')).toMatchObject(Object.assign({ title: 'An idea, reworded', completed: true }, answered));
        expect(item('idea-1')).toMatchObject({ ideaStage: 'entry_ready', ideaNote: 'Drafted, have a look.' });
    });
});


describe('ideas and the task list', () => {
    const titles = (name) => listLogic.listItems(name).map((i) => i.tit);
    const get = (title) => listLogic.listItems('Work').find((i) => i.tit === title);

    beforeEach(() => {
        ['one', 'two', 'done'].forEach((t) => listLogic.addToDo('Work', t));
        listLogic.setToDoCompleted('Work', get('done'), true);
        listLogic.setToDoCompleted('Work', listLogic.addIdea('Work', 'dropped'), true);
        listLogic.sortCompletedToBottom('Work');
    });

    it('stand last in the project, after completed tasks, in both sorts', () => {
        const order = ['', 'A task', 'one', 'two', 'done', 'An idea', 'dropped'];
        expect(titles('Work')).toEqual(order);

        const items = listLogic.listItems('Work');
        items.unshift(items.pop(), items.pop());
        listLogic.sortCompletedToBottom('Work');
        expect(titles('Work').slice().sort()).toEqual(order.slice().sort());
        expect(titles('Work').slice(0, 5)).toEqual(order.slice(0, 5));

        listLogic.addToDo('Work', 'three'); // sorts in place
        expect(titles('Work').slice(0, 6)).toEqual(['', 'A task', 'one', 'two', 'three', 'done']);
    });

    it('writes nothing when the order is right already', async () => {
        await settle();
        server.requests.length = 0;
        listLogic.sortCompletedToBottom('Work');
        await settle();
        expect(server.requests).toEqual([]);
    });

    it('a drag moves the row it was dropped on', () => {
        // The numbers count the drawn rows without the blank one.
        listLogic.reorderToDo('Work', 0, 2);
        expect(titles('Work')).toEqual(['', 'one', 'two', 'A task', 'done', 'An idea', 'dropped']);
        listLogic.reorderToDo('Work', 2, 1);
        expect(titles('Work')).toEqual(['', 'one', 'A task', 'two', 'done', 'An idea', 'dropped']);
    });

    it('are left out of the project badge', () => {
        expect(listLogic.getProjectIncompleteCount('Work')).toBe(3);
    });

    it('are left out of Clear all, dropped ones too', async () => {
        expect(listLogic.removeCompletedToDos('Work')).toBe(1);
        await settle();
        expect(titles('Work')).toEqual(['', 'A task', 'one', 'two', 'An idea', 'dropped']);
        expect(listLogic.removeCompletedToDos('Work')).toBe(0);
    });

    it('a status change across the line moves the item, sends its place and is announced', async () => {
        const heard = vi.fn();
        document.addEventListener('listLogicIdeasChange', heard);
        listLogic.setToDoStatus('Work', get('one'), 'in_progress');
        expect(heard).not.toHaveBeenCalled();
        await settle();
        server.requests.length = 0;

        listLogic.setToDoStatus('Work', get('one'), 'idea');
        expect(titles('Work')).toEqual(['', 'A task', 'two', 'done', 'one', 'An idea', 'dropped']);
        listLogic.setToDoStatus('Work', get('An idea'), 'active');
        expect(titles('Work')).toEqual(['', 'A task', 'two', 'An idea', 'done', 'one', 'dropped']);
        await settle();
        expect(heard).toHaveBeenCalledTimes(2);
        expect(todoRequests().map((r) => [r.op, r.row.status, r.row.position]))
            .toEqual([['update', 'idea', 4], ['update', 'active', 3]]);
        document.removeEventListener('listLogicIdeasChange', heard);
    });
});


describe('renameIdea', () => {
    it('keeps and sends the new words, and refuses blank or unchanged ones', async () => {
        listLogic.renameIdea('Work', item('idea-1'), '  Better words ');
        await settle();
        expect(find('idea-1').title).toBe('Better words');
        expect(JSON.parse(localStorage.getItem('allProjects')).Work.items.map((i) => i.tit)).toContain('Better words');
        server.requests.length = 0;
        listLogic.renameIdea('Work', item('idea-1'), '  ');
        listLogic.renameIdea('Work', item('idea-1'), 'Better words');
        listLogic.renameIdea('Nowhere', item('idea-1'), 'Other');
        await settle();
        expect(server.requests).toEqual([]);
    });
});
