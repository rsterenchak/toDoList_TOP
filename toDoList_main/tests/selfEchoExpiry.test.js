// The realtime copy of a write made here is ignored by id, once, and only for
// 30 seconds. While live updates were down that copy never came, so the id
// stayed and swallowed the next change another device made, and the next edit
// here wrote the old values back over it.

import { vi } from 'vitest';

const h = vi.hoisted(() => ({ handlers: {}, from: vi.fn() }));

vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        auth: {
            getSession: () => Promise.resolve({ data: { session: { user: { id: 'user-1' } } } }),
        },
        from: h.from,
        removeChannel: () => {},
        channel: (name) => {
            const chan = {
                on: (_evt, _filter, cb) => { h.handlers[name] = cb; return chan; },
                subscribe: () => chan,
            };
            return chan;
        },
    },
}));

const { listLogic } = await import('../src/listLogic.js');

const pushTodo = (title, extra) => h.handlers['public:todos']({
    eventType: 'UPDATE',
    new: Object.assign({
        id: 'todo-1', project_id: 'proj-1', title, description: '', due_date: null,
        priority: 1, position: 1, completed: false, status: 'active', recurrence: null,
    }, extra),
    old: { id: 'todo-1' },
});
const pushProject = (color, extra) => h.handlers['public:projects']({
    eventType: 'UPDATE',
    new: Object.assign({ id: 'proj-1', name: 'Work', color, target_id: null }, extra),
    old: { id: 'proj-1' },
});

const task = () => listLogic.listItems('Work').find((i) => i.id === 'todo-1');
const stored = () => JSON.parse(localStorage.getItem('allProjects')).Work;
const storedTask = () => stored().items.find((i) => i.id === 'todo-1');
const colorHeld = () => listLogic.getProjectColor('Work');

// Lets every fire-and-forget persistMutation reach the server.
const settle = () => vi.advanceTimersByTimeAsync(0);

// The rows sent as updates, oldest first, as { table, row }.
let sent;

async function editTask(fields) {
    const item = task();
    Object.assign(item, fields);
    listLogic.editToDoItem('Work', item);
    await settle();
}

async function editColor(color) {
    listLogic.setProjectColor('Work', color);
    await settle();
}

beforeEach(async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sent = [];
    const ok = Promise.resolve({ error: null });
    h.from.mockImplementation((table) => ({
        insert: () => ok,
        update: (row) => { sent.push({ table, row }); return { eq: () => ok }; },
        delete: () => ({ eq: () => ok, in: () => ok }),
    }));
    listLogic._reset();
    listLogic.handleSignOut();
    listLogic.subscribeToRealtime();
    h.handlers['public:projects']({
        eventType: 'INSERT', new: { id: 'proj-1', name: 'Work', color: null, target_id: null }, old: {},
    });
    pushTodo('Start');
});

afterEach(() => {
    listLogic.handleSignOut();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('a write whose realtime answer never comes', () => {
    it('a task change from elsewhere after 30 seconds is taken in, and the next edit sends it', async () => {
        await editTask({ tit: 'Edited here' });
        await vi.advanceTimersByTimeAsync(30000);

        pushTodo('Edited elsewhere', { description: 'From the desktop' });
        expect(task().tit).toBe('Edited elsewhere');
        expect(storedTask().tit).toBe('Edited elsewhere');
        expect(storedTask().desc).toBe('From the desktop');

        sent = [];
        await editTask({ pri: 3 });
        expect(sent).toHaveLength(1);
        expect(sent[0].table).toBe('todos');
        expect(sent[0].row).toMatchObject({
            title: 'Edited elsewhere', description: 'From the desktop', priority: '3',
        });
    });

    it('a project change from elsewhere after 30 seconds is taken in, and the next edit sends it', async () => {
        await editColor('red');
        await vi.advanceTimersByTimeAsync(30000);

        pushProject('blue', { folder: 'Home' });
        expect(colorHeld()).toBe('blue');
        expect(stored().color).toBe('blue');
        expect(stored().folder).toBe('Home');

        sent = [];
        listLogic.setProjectHideDates('Work', true);
        await settle();
        expect(sent).toHaveLength(1);
        expect(sent[0].table).toBe('projects');
        expect(sent[0].row).toMatchObject({ color: 'blue', folder: 'Home', hide_dates: true });
    });

    it('a delete made elsewhere after 30 seconds removes the task and the project', async () => {
        await editTask({ tit: 'Edited here' });
        await editColor('red');
        await vi.advanceTimersByTimeAsync(30000);

        h.handlers['public:todos']({ eventType: 'DELETE', new: {}, old: { id: 'todo-1' } });
        expect(task()).toBeUndefined();
        h.handlers['public:projects']({ eventType: 'DELETE', new: {}, old: { id: 'proj-1' } });
        expect(listLogic.listProjectsArray()).toEqual([]);
    });
});

describe('an answer within the 30 seconds', () => {
    it('is ignored once for a task', async () => {
        await editTask({ tit: 'Edited here' });
        await vi.advanceTimersByTimeAsync(29999);

        pushTodo('Echo');
        expect(task().tit).toBe('Edited here');
        pushTodo('Edited elsewhere');
        expect(task().tit).toBe('Edited elsewhere');
    });

    it('is ignored once for a project', async () => {
        await editColor('red');
        await vi.advanceTimersByTimeAsync(29999);

        pushProject('green');
        expect(colorHeld()).toBe('red');
        pushProject('blue');
        expect(colorHeld()).toBe('blue');
    });
});

it('a new write to the same row starts its 30 seconds again', async () => {
    await editTask({ tit: 'First edit' });
    await editColor('red');
    await vi.advanceTimersByTimeAsync(20000);
    await editTask({ tit: 'Second edit' });
    await editColor('green');
    await vi.advanceTimersByTimeAsync(20000);

    pushTodo('Echo');
    pushProject('blue');
    expect(task().tit).toBe('Second edit');
    expect(colorHeld()).toBe('green');

    await editTask({ tit: 'Third edit' });
    await editColor('red');
    await vi.advanceTimersByTimeAsync(30000);
    pushTodo('Edited elsewhere');
    pushProject('blue');
    expect(task().tit).toBe('Edited elsewhere');
    expect(colorHeld()).toBe('blue');
});
