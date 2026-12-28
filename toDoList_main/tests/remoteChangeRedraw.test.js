// A todo row something other than this tab creates (the Todo sync workflow,
// another device) used to reach memory over realtime and stop there: nothing
// redrew, so it stayed off screen until a full reload.
//
// Two halves are pinned, because either alone is a silent no-op:
//   • listLogic's realtime handlers announce a row that appears or disappears
//     with `listLogicRemoteChange`, and stay quiet about everything else
//     (a change to an idea is announced apart, with `listLogicIdeasChange`);
//   • index.js hears it and redraws from memory once per burst, holding the
//     redraw back while something is being edited.
//
// index.js is the entry module, so its boot collaborators are mocked and it is
// imported once: its document listeners cannot be unregistered.

import { vi } from 'vitest';

const h = vi.hoisted(() => ({ handlers: {}, rebuild: vi.fn(), from: vi.fn() }));

vi.mock('../src/main.js', () => ({
    component: () => document.createElement('div'),
    restoreFromStorage: () => false,
    rebuildFromMemory: (...args) => h.rebuild(...args),
    notifyUpdateAvailable: () => {},
    ensureGhostForSession: () => {},
    releaseGhostForSignOut: () => {},
}));
vi.mock('../src/modals.js', () => ({ SW_UPDATE_INITIATOR_KEY: 'todoapp_swUpdateInitiator' }));
vi.mock('../src/welcomeCarousel.js', () => ({ maybeStartFirstRunCarousel: () => {} }));
vi.mock('../src/auth.js', () => ({ showAuthModal: () => {}, hideAuthModal: () => {} }));
vi.mock('../src/migration.js', () => ({
    maybeMigrateLocalToSupabase: () => Promise.resolve(),
    maybeSkipFirstRunForCloudUser: () => Promise.resolve(false),
}));
vi.mock('../src/viewportHeal.js', () => ({ initViewportHeal: () => {} }));
vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        auth: {
            getSession: () => Promise.resolve({ data: { session: null } }),
            onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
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
const { createPasteChipTrigger } = await import('../src/mobileTaskCreate.js');

let changes = 0;
document.addEventListener('listLogicRemoteChange', () => { changes++; });
let ideaChanges = 0;
document.addEventListener('listLogicIdeasChange', () => { ideaChanges++; });

function todoRow(id, extra) {
    return Object.assign({
        id, project_id: 'proj-1', title: 'Row ' + id, description: '', due_date: null,
        priority: 1, position: 1, completed: false, recurrence: null,
    }, extra);
}
// Realtime hands a DELETE over with an EMPTY `new` object, not a missing one
// (RealtimeChannel._getPayloadRecords), and an INSERT with an empty `old`.
const insertTodo = (id, extra) => h.handlers['public:todos']({ eventType: 'INSERT', new: todoRow(id, extra), old: {} });
const updateTodo = (id, extra) => h.handlers['public:todos']({ eventType: 'UPDATE', new: todoRow(id, extra), old: { id } });
const deleteTodo = (id) => h.handlers['public:todos']({ eventType: 'DELETE', new: {}, old: { id } });
const project = (eventType, id, name) => h.handlers['public:projects'](eventType === 'DELETE'
    ? { eventType, new: {}, old: { id } }
    : { eventType, new: { id, name, color: null, target_id: null }, old: {} });

const held = (id) => listLogic.listItems('Held').some((i) => i.id === id);

beforeEach(() => {
    listLogic._reset();
    listLogic.handleSignOut();
    listLogic.subscribeToRealtime();
    project('INSERT', 'proj-1', 'Held');
    insertTodo('todo-held');
    changes = 0;
});

afterEach(() => {
    listLogic.handleSignOut();
});

describe('listLogic — realtime handlers announce a row that appears or disappears', () => {
    it('an INSERT for a held project dispatches once and the item is held', () => {
        insertTodo('todo-new');
        expect(changes).toBe(1);
        expect(held('todo-new')).toBe(true);
    });

    it('an UPDATE that brings in a row this tab does not hold dispatches once', () => {
        updateTodo('todo-new');
        expect(changes).toBe(1);
        expect(held('todo-new')).toBe(true);
    });

    it('a DELETE of a held row removes it and dispatches once', () => {
        deleteTodo('todo-held');
        expect(changes).toBe(1);
        expect(held('todo-held')).toBe(false);
    });

    it('stays quiet for held rows, unknown projects and unknown ids', () => {
        insertTodo('todo-held');
        updateTodo('todo-held', { title: 'Retitled elsewhere' });
        insertTodo('todo-stray', { project_id: 'proj-unknown' });
        deleteTodo('todo-unknown');
        expect(changes).toBe(0);
        // The field edit still reaches memory for the next draw.
        expect(listLogic.listItems('Held').find((i) => i.id === 'todo-held').tit).toBe('Retitled elsewhere');
    });

    it('stays quiet for the echo of a delete made in this tab', async () => {
        const { supabase } = await import('../src/supabaseClient.js');
        const session = vi.spyOn(supabase.auth, 'getSession')
            .mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });
        const ok = Promise.resolve({ error: null });
        h.from.mockReturnValue({
            insert: () => ok,
            update: () => ({ eq: () => ok }),
            delete: () => ({ eq: () => ok, in: () => ok }),
        });
        try {
            const item = listLogic.listItems('Held').find((i) => i.id === 'todo-held');
            item.tit = 'Edited here';
            listLogic.editToDoItem('Held', item);
            for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
            updateTodo('todo-held', { title: 'Edited here' });

            listLogic.removeToDoById('todo-held');
            for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
            deleteTodo('todo-held');

            expect(h.from).toHaveBeenCalled();
            expect(changes).toBe(0);
        } finally {
            session.mockRestore();
            h.from.mockReset();
        }
    });

    it('a project added, renamed or removed dispatches; one changed in place does not', () => {
        project('INSERT', 'proj-2', 'Second');
        expect(changes).toBe(1);
        project('UPDATE', 'proj-2', 'Second');
        expect(changes).toBe(1);
        project('UPDATE', 'proj-1', 'Renamed');
        expect(changes).toBe(2);
        // The redraw shows the renamed project where it was, not at the bottom.
        expect(listLogic.listProjectsArray()).toEqual(['Renamed', 'Second']);
        project('DELETE', 'proj-2');
        expect(changes).toBe(3);
        expect(listLogic.listProjectsArray()).toEqual(['Renamed']);
        project('DELETE', 'proj-2');
        expect(changes).toBe(3);
    });
});

describe('listLogic — a pushed change moves a row between projects, or is about an idea', () => {
    const inSecond = () => listLogic.listItems('Second').filter((i) => i.id === 'todo-held');

    beforeEach(() => {
        project('INSERT', 'proj-2', 'Second');
        insertTodo('idea-held', { status: 'idea' });
        changes = 0;
        ideaChanges = 0;
    });

    it('a todo moved to another project leaves the old one and dispatches once', () => {
        const item = listLogic.listItems('Held').find((i) => i.id === 'todo-held');
        item.injectedAt = 123;
        updateTodo('todo-held', { project_id: 'proj-2', title: 'Moved' });
        expect(held('todo-held')).toBe(false);
        expect(inSecond()).toEqual([item]);
        expect(item.tit).toBe('Moved');
        // What only this device knows about the task moves along with it.
        expect(item.injectedAt).toBe(123);
        expect(changes).toBe(1);
        expect(ideaChanges).toBe(0);
    });

    it('a todo moved to a project this tab does not hold leaves the old one', () => {
        updateTodo('todo-held', { project_id: 'proj-unknown' });
        expect(held('todo-held')).toBe(false);
        expect(changes).toBe(1);
    });

    it('a row held in both projects is left only in the new one', () => {
        listLogic.listItems('Second').push(Object.assign({}, listLogic.listItems('Held').find((i) => i.id === 'todo-held')));
        updateTodo('todo-held', { project_id: 'proj-2' });
        expect(held('todo-held')).toBe(false);
        expect(inSecond()).toHaveLength(1);
        expect(changes).toBe(1);
    });

    it('a pushed answer to an idea dispatches listLogicIdeasChange once and nothing else', () => {
        updateTodo('idea-held', { status: 'idea', idea_stage: 'talking', idea_note: 'Which app?' });
        expect(ideaChanges).toBe(1);
        expect(changes).toBe(0);
        expect(listLogic.listIdeas()[0].stage).toBe('talking');
        expect(listLogic.listIdeas()[0].item.ideaNote).toBe('Which app?');
    });

    it('an idea turned into a task dispatches both, by status or by entry id', () => {
        updateTodo('idea-held', { status: 'active' });
        expect([changes, ideaChanges]).toEqual([1, 1]);
        updateTodo('idea-held', { status: 'idea' });
        expect([changes, ideaChanges]).toEqual([2, 2]);
        updateTodo('idea-held', { status: 'idea', entry_id: 'entry-1' });
        expect([changes, ideaChanges]).toEqual([3, 3]);
        // A task from here on: its edits are quiet again.
        updateTodo('idea-held', { status: 'idea', entry_id: 'entry-1', title: 'Retitled' });
        expect([changes, ideaChanges]).toEqual([3, 3]);
    });

    it('an idea added, moved or deleted elsewhere dispatches both, once each', () => {
        insertTodo('idea-new', { status: 'idea' });
        expect([changes, ideaChanges]).toEqual([1, 1]);
        updateTodo('idea-new', { status: 'idea', project_id: 'proj-2' });
        expect([changes, ideaChanges]).toEqual([2, 2]);
        expect(listLogic.listIdeas().find((i) => i.item.id === 'idea-new').project).toBe('Second');
        deleteTodo('idea-new');
        expect([changes, ideaChanges]).toEqual([3, 3]);
    });

    it('a pushed change to an ordinary task never dispatches listLogicIdeasChange', () => {
        insertTodo('todo-new');
        updateTodo('todo-new', { title: 'Retitled' });
        deleteTodo('todo-new');
        expect(ideaChanges).toBe(0);
    });
});

// _selfEchoIds holds one entry per id, so of several quick writes to one row only
// the first echo is dropped. A later one reaching the handler after the row was
// deleted here must not put it back.
describe('listLogic — a late echo never brings back a row deleted in this tab', () => {
    let session;

    beforeEach(async () => {
        vi.useFakeTimers();
        const { supabase } = await import('../src/supabaseClient.js');
        session = vi.spyOn(supabase.auth, 'getSession')
            .mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });
        const ok = Promise.resolve({ error: null });
        h.from.mockReturnValue({
            insert: () => ok,
            update: () => ({ eq: () => ok }),
            delete: () => ({ eq: () => ok, in: () => ok }),
        });
    });

    afterEach(() => {
        session.mockRestore();
        h.from.mockReset();
        vi.useRealTimers();
    });

    // Lets every fire-and-forget persistMutation reach the server.
    const settle = () => vi.advanceTimersByTimeAsync(0);
    const find = (id) => listLogic.listItems('Held').find((i) => i.id === id);

    async function editTwice(id) {
        for (const title of ['First edit', 'Second edit']) {
            const item = find(id);
            item.tit = title;
            listLogic.editToDoItem('Held', item);
            await settle();
        }
    }

    function expectGone(id) {
        expect(held(id)).toBe(false);
        expect(changes).toBe(0);
    }

    it('update, update, delete: none of the three echoes puts the task back', async () => {
        await editTwice('todo-held');
        listLogic.removeToDoById('todo-held');
        await settle();

        updateTodo('todo-held', { title: 'First edit' });
        expectGone('todo-held');
        updateTodo('todo-held', { title: 'Second edit' });
        expectGone('todo-held');
        deleteTodo('todo-held');
        expectGone('todo-held');
    });

    it('the task stays gone when the DELETE echo never arrives', async () => {
        await editTwice('todo-held');
        listLogic.removeToDoById('todo-held');
        await settle();

        updateTodo('todo-held', { title: 'First edit' });
        updateTodo('todo-held', { title: 'Second edit' });
        await vi.advanceTimersByTimeAsync(60000);
        expectGone('todo-held');
    });

    it('an echo landing before the delete has left this tab is ignored too', () => {
        listLogic.removeToDoById('todo-held');
        updateTodo('todo-held', { title: 'Late' });
        expectGone('todo-held');
    });

    it('a batched delete covers every row it names', async () => {
        insertTodo('todo-a', { completed: true, status: 'completed' });
        insertTodo('todo-b', { completed: true, status: 'completed' });
        changes = 0;
        expect(listLogic.removeCompletedToDos('Held')).toBe(2);
        await settle();

        ['todo-a', 'todo-b'].forEach((id) => {
            updateTodo(id, { completed: true });
            updateTodo(id, { completed: true });
            expectGone(id);
        });
    });

    it('an undone delete takes pushed changes again at once', async () => {
        const item = find('todo-held');
        listLogic.removeToDoById('todo-held');
        await settle();
        deleteTodo('todo-held');
        listLogic.insertToDoAt('Held', item, 0);
        await settle();
        insertTodo('todo-held');

        updateTodo('todo-held', { title: 'Retitled elsewhere' });
        expect(find('todo-held').tit).toBe('Retitled elsewhere');
    });

    it('an INSERT for the id is applied once 30 seconds have passed', async () => {
        listLogic.removeToDoById('todo-held');
        await settle();
        deleteTodo('todo-held');

        await vi.advanceTimersByTimeAsync(29999);
        insertTodo('todo-held');
        expectGone('todo-held');

        await vi.advanceTimersByTimeAsync(1);
        insertTodo('todo-held');
        expect(held('todo-held')).toBe(true);
        expect(changes).toBe(1);
    });

    it('a project renamed twice and then deleted is not recreated', async () => {
        project('INSERT', 'proj-2', 'Second');
        changes = 0;
        listLogic.editProject('Second', 'Once');
        await settle();
        listLogic.editProject('Once', 'Twice');
        await settle();
        listLogic.removeProject('Twice');
        await settle();

        project('UPDATE', 'proj-2', 'Once');
        project('UPDATE', 'proj-2', 'Twice');
        expect(listLogic.listProjectsArray()).toEqual(['Held']);
        project('DELETE', 'proj-2');
        expect(listLogic.listProjectsArray()).toEqual(['Held']);
        expect(changes).toBe(0);
    });

    it.each(['handleSignOut', '_reset'])('%s forgets the deletes', async (clear) => {
        listLogic.removeToDoById('todo-held');
        await settle();
        deleteTodo('todo-held');
        listLogic[clear]();
        listLogic.subscribeToRealtime();
        project('INSERT', 'proj-1', 'Held');
        insertTodo('todo-held');
        expect(held('todo-held')).toBe(true);
    });
});

describe('index.js — a remote change redraws from memory', () => {
    let hydrate;

    beforeAll(async () => {
        await import('../src/index.js');
        for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
    });

    beforeEach(() => {
        vi.useFakeTimers();
        document.dispatchEvent(new CustomEvent('listLogicHydrated'));
        h.rebuild.mockReset();
        hydrate = vi.spyOn(listLogic, 'hydrateFromSupabase').mockResolvedValue(undefined);
        document.body.innerHTML = '<div id="mainList"><input id="toDoInput"></div>'
            + '<textarea id="editing"></textarea><input id="other">';
    });

    afterEach(() => {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
        hydrate.mockRestore();
        document.body.innerHTML = '';
    });

    it('three pushed rows inside 250 ms redraw once, with no Supabase read', () => {
        insertTodo('a');
        vi.advanceTimersByTime(100);
        insertTodo('b');
        vi.advanceTimersByTime(100);
        insertTodo('c');
        expect(h.rebuild).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1000);
        expect(h.rebuild).toHaveBeenCalledTimes(1);
        expect(hydrate).not.toHaveBeenCalled();

        insertTodo('d');
        vi.advanceTimersByTime(250);
        expect(h.rebuild).toHaveBeenCalledTimes(2);
    });

    it('the caret resting in the empty new-task field does not hold the redraw back', () => {
        document.getElementById('toDoInput').focus();
        insertTodo('a');
        vi.advanceTimersByTime(250);
        expect(h.rebuild).toHaveBeenCalledTimes(1);
    });

    it('with a textarea focused the redraw waits until focus leaves every editor', () => {
        const editing = document.getElementById('editing');
        const other = document.getElementById('other');
        editing.focus();
        insertTodo('a');
        vi.advanceTimersByTime(5000);
        expect(h.rebuild).not.toHaveBeenCalled();

        // Straight into another field: still editing, still owed.
        other.focus();
        vi.advanceTimersByTime(50);
        expect(h.rebuild).not.toHaveBeenCalled();

        other.blur();
        expect(h.rebuild).not.toHaveBeenCalled();
        vi.advanceTimersByTime(0);
        expect(h.rebuild).toHaveBeenCalledTimes(1);

        // Paid once: later focus changes redraw nothing.
        other.focus();
        other.blur();
        vi.advanceTimersByTime(1000);
        expect(h.rebuild).toHaveBeenCalledTimes(1);
    });

    it('a click that ends the edit completes before the redraw replaces its target', () => {
        const editing = document.getElementById('editing');
        editing.focus();
        insertTodo('a');
        vi.advanceTimersByTime(250);

        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        editing.blur();
        vi.advanceTimersByTime(100);
        expect(h.rebuild).not.toHaveBeenCalled();

        document.body.dispatchEvent(new Event('pointerup', { bubbles: true }));
        expect(h.rebuild).not.toHaveBeenCalled();
        vi.advanceTimersByTime(0);
        expect(h.rebuild).toHaveBeenCalledTimes(1);
    });

    it('a full re-sync that redraws in the meantime settles the owed redraw', () => {
        const editing = document.getElementById('editing');
        editing.focus();
        insertTodo('a');
        vi.advanceTimersByTime(250);
        document.dispatchEvent(new CustomEvent('listLogicHydrated'));
        editing.blur();
        vi.advanceTimersByTime(1000);
        expect(h.rebuild).not.toHaveBeenCalled();
    });

    it('every catch-up trigger pulls with the caret in the empty new-task field, and none with text in it', () => {
        const field = document.getElementById('toDoInput');
        const triggers = [
            () => document.dispatchEvent(new Event('visibilitychange')),
            () => window.dispatchEvent(new Event('focus')),
            () => window.dispatchEvent(new Event('online')),
            () => document.dispatchEvent(new Event('appLockUnlocked')),
        ];
        field.focus();
        triggers.forEach((fire, i) => {
            fire();
            expect(hydrate).toHaveBeenCalledTimes(i + 1);
        });
        field.value = 'half-typed';
        triggers.forEach((fire) => fire());
        expect(hydrate).toHaveBeenCalledTimes(triggers.length);
    });

    // A panel lives inside #mainList, so a redraw removes it with whatever it
    // holds, and it is usually open with no text field focused.
    const triggers = [
        () => document.dispatchEvent(new Event('visibilitychange')),
        () => window.dispatchEvent(new Event('focus')),
        () => window.dispatchEvent(new Event('online')),
        () => document.dispatchEvent(new Event('appLockUnlocked')),
    ];
    function mountPanel(id) {
        const panel = document.createElement('div');
        panel.id = id;
        document.getElementById('mainList').appendChild(panel);
        return panel;
    }

    ['pasteEntryPanel', 'captureEntryPanel'].forEach((id) => {
        it('an open #' + id + ' holds back the redraw and every re-sync until it closes', () => {
            const resubscribe = vi.spyOn(listLogic, 'resubscribeToRealtime').mockImplementation(() => {});
            const panel = mountPanel(id);
            insertTodo('a');
            vi.advanceTimersByTime(5000);
            triggers.forEach((fire) => fire());
            // Neither a tap nor a focus change inside the panel pays it early.
            document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            document.body.dispatchEvent(new Event('pointerup', { bubbles: true }));
            document.dispatchEvent(new Event('focusout'));
            vi.advanceTimersByTime(1000);
            expect(h.rebuild).not.toHaveBeenCalled();
            expect(hydrate).not.toHaveBeenCalled();
            // Live push keeps reaching memory meanwhile.
            expect(resubscribe).toHaveBeenCalledTimes(triggers.length);
            expect(held('a')).toBe(true);
            resubscribe.mockRestore();

            panel.remove();
            document.dispatchEvent(new CustomEvent('createPanelClosed'));
            expect(h.rebuild).not.toHaveBeenCalled();
            vi.advanceTimersByTime(0);
            expect(h.rebuild).toHaveBeenCalledTimes(1);
            // The skipped re-sync waits for the next trigger rather than replaying.
            expect(hydrate).not.toHaveBeenCalled();
            triggers[0]();
            expect(hydrate).toHaveBeenCalledTimes(1);
        });
    });

    it('closing one panel while the other is still open keeps the redraw owed', () => {
        const paste = mountPanel('pasteEntryPanel');
        const capture = mountPanel('captureEntryPanel');
        insertTodo('a');
        vi.advanceTimersByTime(250);
        paste.remove();
        document.dispatchEvent(new CustomEvent('createPanelClosed'));
        vi.advanceTimersByTime(1000);
        expect(h.rebuild).not.toHaveBeenCalled();
        capture.remove();
        document.dispatchEvent(new CustomEvent('createPanelClosed'));
        vi.advanceTimersByTime(0);
        expect(h.rebuild).toHaveBeenCalledTimes(1);
    });

    it('a panel closing with nothing owed redraws nothing', () => {
        mountPanel('pasteEntryPanel').remove();
        document.dispatchEvent(new CustomEvent('createPanelClosed'));
        vi.advanceTimersByTime(1000);
        expect(h.rebuild).not.toHaveBeenCalled();
        expect(hydrate).not.toHaveBeenCalled();
    });

    it('the real paste panel keeps its text under a pushed row, and CANCEL draws the row', () => {
        const row = document.createElement('div');
        document.getElementById('mainList').appendChild(row);
        createPasteChipTrigger(row, { tit: '', desc: '' }).click();
        const panel = document.getElementById('pasteEntryPanel');
        const textarea = panel.querySelector('textarea');
        textarea.value = '- [ ] Half-edited entry';
        textarea.blur();
        insertTodo('a');
        vi.advanceTimersByTime(1000);
        expect(h.rebuild).not.toHaveBeenCalled();
        expect(document.contains(textarea)).toBe(true);
        expect(textarea.value).toBe('- [ ] Half-edited entry');

        panel.querySelector('.pasteEntryCancel').click();
        vi.advanceTimersByTime(0);
        expect(h.rebuild).toHaveBeenCalledTimes(1);
    });
});
