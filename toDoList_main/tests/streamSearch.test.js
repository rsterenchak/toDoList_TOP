import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFolderCollapsed } from '../src/prefs.js';
import { isRowFolderCollapsed } from '../src/sidebarFolders.js';
import { createStreamSearch, searchTasks } from '../src/streamSearch.js';

// Stream's search: what matches and in which order, the field and results on their own,
// and the search in the real app, where a result opens a task of any project. Where the
// field stands is in clockBand, streamHeaderLine and cornerGuardViews.test.js.

localStorage.setItem('todoapp_onboardingComplete', 'true');

let nextId = 0;
const task = (tit, extra = {}, project = 'Work') => ({
    project,
    item: { id: 't' + (nextId++), tit, desc: '', completed: false, created_at: null, ...extra },
});
const day = (n) => '2026-01-0' + n + 'T00:00:00.000Z';
const titlesOf = (found) => found.map((f) => f.item.tit);

function type(input, text) {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

function press(key, init = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    document.activeElement.dispatchEvent(event);
    return event;
}

describe('what matches', () => {
    it('needs every word, in the title or the notes, in any order', () => {
        const tasks = [
            task('Fix the login page'),
            task('Login', { desc: 'the page is broken, fix it' }),
            task('Fix the footer'),
        ];
        expect(titlesOf(searchTasks(tasks, 'page fix'))).toEqual(['Fix the login page', 'Login']);
        expect(titlesOf(searchTasks(tasks, '  FOOTER   fix '))).toEqual(['Fix the footer']);
    });

    it('takes no notice of capitals and accents, on either side', () => {
        const tasks = [task('Café crème'), task('Cafe opening hours')];
        expect(searchTasks(tasks, 'cafe')).toHaveLength(2);
        expect(titlesOf(searchTasks(tasks, 'CRÈME'))).toEqual(['Café crème']);
        expect(titlesOf(searchTasks(tasks, 'creme'))).toEqual(['Café crème']);
    });

    it('starts at two letters and skips the blank row', () => {
        const tasks = [task('ab'), task('', { desc: 'ab' })];
        expect(searchTasks(tasks, 'a')).toEqual([]);
        expect(searchTasks(tasks, '  ')).toEqual([]);
        expect(titlesOf(searchTasks(tasks, 'ab'))).toEqual(['ab']);
    });

    it('sees a title or notes that changed since the last search', () => {
        const one = task('Before');
        expect(searchTasks([one], 'after')).toEqual([]);
        one.item.tit = 'After';
        expect(searchTasks([one], 'after')).toHaveLength(1);
        one.item.desc = 'more words';
        expect(searchTasks([one], 'words')[0].notesOnly).toBe(true);
    });

    it('puts open before done, then title before notes, then the newest first', () => {
        const tasks = [
            task('done tea', { completed: true, created_at: day(9) }),
            task('done notes', { completed: true, desc: 'tea', created_at: day(9) }),
            task('no date tea'),
            task('open notes', { desc: 'tea', created_at: day(8) }),
            task('old tea', { created_at: day(1) }),
            task('new tea', { created_at: day(2) }),
        ];
        expect(titlesOf(searchTasks(tasks, 'tea'))).toEqual([
            'new tea', 'old tea', 'no date tea', 'open notes', 'done tea', 'done notes',
        ]);
    });
});

describe('the field and the results', () => {
    let tasks;
    let search;
    let compact;
    let openTask;
    let openId;
    const buttons = () => Array.from(search.resultsEl.querySelectorAll('.streamSearchResult'));
    const count = () => search.resultsEl.querySelector('[aria-live]').textContent;
    const more = () => search.resultsEl.querySelector('.streamSearchMore');
    const host = () => document.getElementById('host');

    beforeEach(() => {
        vi.useFakeTimers();
        document.body.innerHTML = '<div id="host"></div>';
        compact = false;
        openId = null;
        openTask = vi.fn((item) => { openId = item.id; });
        tasks = [];
        search = createStreamSearch({
            host: host(),
            getTasks: vi.fn(() => tasks),
            openTask,
            getOpenTaskId: () => openId,
            isCompact: () => compact,
            onListBack: vi.fn(),
        });
        host().append(search.el, search.resultsEl);
        return () => vi.useRealTimers();
    });

    it('says how many it found, and what it found nothing for', () => {
        tasks = [task('tea one'), task('tea two')];
        type(search.input, 't');
        expect(search.isShowing()).toBe(false);
        expect(host().hasAttribute('data-search-results')).toBe(false);
        type(search.input, 'tea');
        expect(host().hasAttribute('data-search-results')).toBe(true);
        expect(count()).toBe('2 tasks found');
        type(search.input, 'tea one');
        vi.advanceTimersByTime(120);
        expect(count()).toBe('1 task found');
        type(search.input, 'coffee <b>');
        vi.advanceTimersByTime(120);
        expect(count()).toBe('Nothing found for “coffee <b>”');
        expect(buttons()).toHaveLength(0);
    });

    it('names the project, the notes and a done task, and shows markup as text', () => {
        tasks = [
            task('<img src=x> tea', {}, '<i>Home</i>'),
            task('Shopping', { desc: 'tea', completed: true }),
        ];
        type(search.input, 'tea');
        expect(search.resultsEl.querySelector('img, i')).toBeNull();
        const seen = buttons().map((b) => Array.from(b.querySelectorAll('span span, .streamSearchTitle'))
            .filter((n) => !n.hidden).map((n) => n.textContent).join('|'));
        expect(seen).toEqual(['<img src=x> tea|<i>Home</i>', 'Shopping|Work| · in the notes| · done']);
    });

    it('shows fifty, and the rest on demand until the words change', () => {
        tasks = Array.from({ length: 60 }, (_, i) => task('tea ' + i));
        type(search.input, 'tea');
        expect(buttons()).toHaveLength(50);
        expect(more().hidden).toBe(false);
        expect(more().textContent).toBe('Show all 60');
        more().click();
        expect(buttons()).toHaveLength(60);
        expect(more().hidden).toBe(true);
        expect(document.activeElement).toBe(buttons()[50]);
        type(search.input, 'te');
        vi.advanceTimersByTime(120);
        expect(buttons()).toHaveLength(50);
    });

    it('paints at most once in 120ms while typing', () => {
        tasks = Array.from({ length: 600 }, (_, i) => task('tea ' + i));
        const paints = vi.fn(() => tasks);
        search = createStreamSearch({
            host: host(), getTasks: paints, openTask, getOpenTaskId: () => null,
            isCompact: () => false, onListBack: () => {},
        });
        ['te', 'tea', 'tea ', 'tea 1', 'tea 12'].forEach((text) => {
            type(search.input, text);
            vi.advanceTimersByTime(20);
        });
        expect(paints).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(20);
        expect(paints).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(500);
        expect(paints).toHaveBeenCalledTimes(2);
        expect(search.resultsEl.querySelectorAll('.streamSearchResult')).toHaveLength(16);
    });

    it('walks from the field through the results and back', () => {
        tasks = Array.from({ length: 51 }, (_, i) => task('tea ' + i));
        search.input.focus();
        type(search.input, 'tea');
        press('ArrowDown');
        expect(document.activeElement).toBe(buttons()[0]);
        press('ArrowDown');
        expect(document.activeElement).toBe(buttons()[1]);
        press('ArrowUp');
        press('ArrowUp');
        expect(document.activeElement).toBe(search.input);
        buttons()[49].focus();
        press('ArrowDown');
        press('ArrowDown');
        expect(document.activeElement).toBe(more());
    });

    it('Escape and the × empty it, and give the focus to the button on the phone', () => {
        tasks = [task('tea')];
        search.input.focus();
        type(search.input, 'tea');
        press('ArrowDown');
        press('Escape');
        expect(search.input.value).toBe('');
        expect(search.isShowing()).toBe(false);
        expect(document.activeElement).toBe(search.input);

        compact = true;
        const button = document.getElementById('streamSearchBtn');
        button.click();
        expect(host().hasAttribute('data-search-open')).toBe(true);
        expect(document.activeElement).toBe(search.input);
        type(search.input, 'tea');
        document.getElementById('streamSearchClear').click();
        expect(host().hasAttribute('data-search-open')).toBe(false);
        expect(host().hasAttribute('data-search-results')).toBe(false);
        expect(document.activeElement).toBe(button);

        button.click();
        press('Escape');
        expect(host().hasAttribute('data-search-open')).toBe(false);
        expect(document.activeElement).toBe(button);
    });

    it('marks the open result, which keeps the focus and its place', () => {
        tasks = [task('tea one'), task('tea two')];
        type(search.input, 'tea');
        search.resultsEl.scrollTop = 30;
        buttons()[1].click();
        expect(openTask).toHaveBeenCalledWith(tasks[1].item, 'Work');
        expect(buttons().map((b) => b.getAttribute('aria-current'))).toEqual([null, 'true']);
        expect(document.activeElement).toBe(buttons()[1]);
        expect(search.resultsEl.scrollTop).toBe(30);
    });

    it('keeps the focus on a result that moves, and hands it on from one that goes', () => {
        tasks = [task('tea one', { created_at: day(3) }), task('tea two', { created_at: day(2) }), task('tea three', { created_at: day(1) })];
        type(search.input, 'tea');
        const [first, second] = buttons();
        first.focus();
        tasks[0].item.completed = true;
        vi.advanceTimersByTime(120);
        search.refresh();
        expect(buttons()[2]).toBe(first);
        expect(document.activeElement).toBe(first);
        second.focus();
        tasks = [tasks[0], tasks[2]];
        vi.advanceTimersByTime(120);
        search.refresh();
        expect(second.isConnected).toBe(false);
        expect(document.activeElement).toBe(buttons()[0]);
    });

    it('is gone, words and all, while there is no project', () => {
        tasks = [task('tea')];
        type(search.input, 'tea');
        search.sync(false);
        expect(search.el.hidden).toBe(true);
        expect(search.isShowing()).toBe(false);
        search.sync(true);
        expect(search.el.hidden).toBe(false);
        expect(search.input.value).toBe('');
    });
});

describe('the search in the app', () => {
    // jsdom answers a scoped '#id' lookup with the document's first match, where a
    // browser stays in scope, so send those through the attribute form.
    const scopedQuery = Element.prototype.querySelector;
    const realInnerWidth = window.innerWidth;
    const $ = (id) => document.getElementById(id);
    const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
    const results = () => Array.from(document.querySelectorAll('.streamSearchResult'));
    const selected = () => document.querySelector('.selectedProject #projInput').value;
    const paneTitle = () => {
        const title = document.querySelector('#descDetailPane .descDetailHeaderTitle');
        return title && title.textContent;
    };
    const itemOf = (project, title) => listLogic.listItems(project).find((i) => i.tit === title);
    const rowOf = (name) => Array.from(document.querySelectorAll('#projChild'))
        .find((r) => r.querySelector('#projInput').value === name);
    let main;
    let listLogic;

    async function search(text) {
        type($('streamSearchInput'), text);
        await settle(130);
    }

    beforeAll(async () => {
        ['log', 'warn', 'error'].forEach((m) => vi.spyOn(console, m).mockImplementation(() => {}));
        Element.prototype.querySelector = function(selector) {
            return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
        };
        ({ listLogic } = await import('../src/listLogic.js'));
        main = await import('../src/main.js');
        document.body.replaceChildren(main.component());
    });

    afterAll(() => {
        window.innerWidth = realInnerWidth;
        Element.prototype.querySelector = scopedQuery;
        vi.restoreAllMocks();
    });

    beforeEach(async () => {
        window.innerWidth = 1300;
        listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'a1 tea');
        listLogic.addProject('Beta');
        ['b1', 'b2 tea', 'b3 tea'].forEach((t) => listLogic.addToDo('Beta', t));
        itemOf('Beta', 'b2 tea').desc = 'the notes of b2';
        listLogic.setToDoCompleted('Beta', itemOf('Beta', 'b3 tea'), true);
        $('sideMa').replaceChildren();
        $('mainList').replaceChildren();
        main.restoreFromStorage();
        $('drawerStreamBtn').click();
        rowOf('Alpha').click();
        await settle();
    });

    it('opens a task of another project in the pane, with the results still there', async () => {
        await search('tea');
        const result = results().find((b) => b.textContent.includes('b2 tea'));
        result.click();
        await settle(130);
        expect(selected()).toBe('Beta');
        expect($('mobileProjName').textContent).toBe('Beta');
        expect(paneTitle()).toBe('b2 tea');
        expect($('descInput').value).toBe('the notes of b2');
        expect(results()).toHaveLength(3);
        expect(result.getAttribute('aria-current')).toBe('true');
        expect(document.activeElement).toBe(result);
    });

    it('opens a done task, one the filter hides, and one in a closed folder', async () => {
        document.querySelector('.taskPhaseFilterPill[data-phase="inprogress"]').click();
        listLogic.setProjectFolder('Beta', 'Away');
        setFolderCollapsed('Away', true);
        main.rebuildFromMemory();
        expect(isRowFolderCollapsed(rowOf('Beta'))).toBe(true);
        await search('tea');
        results().find((b) => b.textContent.includes('b3 tea')).click();
        await settle();
        expect(paneTitle()).toBe('b3 tea');
        results().find((b) => b.textContent.includes('a1 tea')).click();
        await settle();
        expect(selected()).toBe('Alpha');
        expect(paneTitle()).toBe('a1 tea');
        const row = Array.from(document.querySelectorAll('#mainList #toDoChild')).find((r) => r.__item.tit === 'a1 tea');
        expect(row.classList.contains('taskFilterHidden')).toBe(true);
        document.querySelector('.taskPhaseFilterPill[data-phase="all"]').click();
    });

    it('opens the task editor below 1024px, and closing it leads back to the result', async () => {
        window.innerWidth = 390;
        $('streamSearchBtn').click();
        await search('tea');
        const result = results().find((b) => b.textContent.includes('b2 tea'));
        result.click();
        await settle();
        const editor = $('descEditorModalBackdrop');
        expect(editor.querySelector('textarea').value).toBe('the notes of b2');
        editor.querySelector('textarea').value = 'the notes of b2, with milk';
        press('Escape');
        await settle();
        expect($('descEditorModalBackdrop')).toBeNull();
        expect($('mainBar').hasAttribute('data-search-results')).toBe(true);
        expect(document.activeElement).toBe(result);
        await search('milk');
        expect(results()).toHaveLength(1);
        press('Escape');
        expect($('mainBar').hasAttribute('data-search-open')).toBe(false);
        expect(document.activeElement).toBe($('streamSearchBtn'));
    });

    it('keeps the words, the focus and the results through a sync', async () => {
        $('streamSearchInput').focus();
        await search('tea');
        const before = results();
        // What a sync leaves: new objects for the same tasks, and a new one.
        const items = listLogic.listItems('Beta');
        items.forEach((item, i) => { items[i] = { ...item }; });
        listLogic.addToDo('Beta', 'b4 tea');
        main.rebuildFromMemory();
        await settle(150);
        expect($('streamSearchInput').value).toBe('tea');
        expect(document.activeElement).toBe($('streamSearchInput'));
        expect(results()).toHaveLength(4);
        expect(before.every((b) => b.isConnected)).toBe(true);
        before[0].focus();
        main.rebuildFromMemory();
        await settle(150);
        expect(document.activeElement).toBe(before[0]);
    });

    it('keeps the focus in an empty field through a sync', async () => {
        $('streamSearchInput').focus();
        main.rebuildFromMemory();
        await settle();
        expect(document.activeElement).toBe($('streamSearchInput'));
    });

    it('updates a result whose task is ticked or edited in the pane', async () => {
        await search('tea');
        listLogic.setToDoCompleted('Alpha', itemOf('Alpha', 'a1 tea'), true);
        main.rebuildFromMemory();
        await settle(150);
        const result = results().find((b) => b.textContent.includes('a1 tea'));
        expect(result.classList.contains('is-done')).toBe(true);
        await search('notes');
        results()[0].click();
        await settle(130);
        $('descInput').focus();
        $('descInput').value = 'nothing here';
        $('descInput').dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
        await settle(150);
        expect(results()).toHaveLength(0);
    });

    it('brings back the list of the project selected now', async () => {
        await search('b2');
        results()[0].click();
        await settle(130);
        press('Escape');
        expect($('mainBar').hasAttribute('data-search-results')).toBe(false);
        expect(selected()).toBe('Beta');
        expect(document.querySelectorAll('#mainList #toDoChild').length).toBeGreaterThan(2);
    });

    it('is emptied on leaving Stream', async () => {
        await search('tea');
        $('viewPillPipeline').click();
        expect($('streamSearchInput').value).toBe('');
        expect($('mainBar').hasAttribute('data-search-results')).toBe(false);
        $('drawerStreamBtn').click();
        expect($('mainBar').hasAttribute('data-search-results')).toBe(false);
    });

    it('takes the task rows off the keyboard while results show', async () => {
        const row = Array.from(document.querySelectorAll('#mainList #toDoChild')).find((r) => r.__item.tit === 'a1 tea');
        const isOpen = () => row.querySelector('#descToggle').classList.contains('open');
        row.classList.add('todo-active');
        await search('tea');
        results()[0].focus();
        press('Enter', { ctrlKey: true });
        press('Delete', { ctrlKey: true });
        expect(isOpen()).toBe(false);
        press('Delete');
        press('ArrowRight');
        expect($('confirmModalBackdrop')).toBeNull();
        expect(document.activeElement).toBe(results()[0]);
        results()[2].focus();
        press('ArrowDown');
        expect(document.activeElement).toBe(results()[2]);
        document.activeElement.blur();
        press('ArrowDown');
        expect(document.activeElement).toBe(document.body);
        $('streamSearchInput').focus();
        press('Escape');
        row.focus();
        press('Delete', { ctrlKey: true });
        expect($('mainBar').hasAttribute('data-search-results')).toBe(false);
    });

    it('is where ArrowUp from the footer lands while results show', async () => {
        await search('tea');
        expect(main.firstFocusableInActiveMainView()).toBe($('streamSearchInput'));
        $('viewPillPipeline').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }));
        expect(document.activeElement).toBe($('streamSearchInput'));
    });

    it('is not there without a project', async () => {
        await vi.waitFor(() => expect($('streamSearch').hidden).toBe(false));
        listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
        $('sideMa').replaceChildren();
        $('mainList').replaceChildren();
        await vi.waitFor(() => expect($('streamSearch').hidden).toBe(true));
    });
});
