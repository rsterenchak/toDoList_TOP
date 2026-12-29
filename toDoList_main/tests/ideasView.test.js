import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIdeasView, describeAge } from '../src/ideasView.js';
import { listLogic } from '../src/listLogic.js';
import { findLiveTask, trackNotesEdit } from '../src/toDoRow.js';
import { getStreamMode } from '../src/prefs.js';

// The Ideas side of Stream: the view against the real data model with the rest of the
// app stubbed, then inside the real app for the switch, the focus, the key handlers and
// what must leave it alone.

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const key = (node, k, over) => node.dispatchEvent(
    new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, over)));

function resetModel() {
    ['log', 'warn', 'error'].forEach((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    listLogic._reset();
    listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
}

// An idea with what Claude and the clock would have put on it.
function idea(project, title, over) {
    return Object.assign(listLogic.addIdea(project, title), over);
}

describe('describeAge', () => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    it.each([
        ['2026-12-28T11:59:40Z', 'just now'],
        ['2026-12-28T11:20:00Z', '40m ago'],
        ['2026-12-28T09:00:00Z', '3h ago'],
        ['2026-12-20T12:00:00Z', '8d ago'],
        [null, ''],
    ])('%s is "%s"', (iso, text) => {
        expect(describeAge(iso, now)).toBe(text);
    });

    it('is a date after a month', () => {
        expect(describeAge('2026-09-05T12:00:00Z', now)).toMatch(/2026/);
    });
});

describe('the Ideas view against the data model', () => {
    let deps;
    let view;
    let active;
    let wide;
    let touch;
    let linked;
    let last;
    let mic;
    let listeners;

    const $ = (sel) => view.el.querySelector(sel);
    const all = (sel) => Array.from(view.el.querySelectorAll(sel));
    const lists = () => all('.ideaRows');
    const titles = (list) => Array.from(list.querySelectorAll('.ideaRowTitle')).map((n) => n.textContent);
    const live = () => titles(lists()[0]);
    const row = (title) => all('.ideaRow').find((n) => n.querySelector('.ideaRowTitle').textContent === title);
    const openRow = (title) => row(title).querySelector('button').click();
    const chips = (scope) => Array.from(view.el.querySelectorAll(scope + ' .ideaChip'));
    const chip = (scope, name) => chips(scope).find((c) => c.textContent === name);
    const chosen = (scope) => chips(scope).filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.textContent);
    const action = (label) => all('.ideaBtn').find((b) => b.textContent === label);
    const box = () => $('#ideaInput');
    const type = (text) => { box().value = text; key(box(), 'Enter'); };
    const notesField = () => $('#ideaNewNotes');
    const newBtn = () => $('.ideaNewBtn');
    const order = (sel) => Array.from($(sel).children).map((n) => n.className);
    const resize = (toWide) => { wide = toWide; window.dispatchEvent(new Event('resize')); };
    const counts = () => Array.from(view.switchEl.querySelectorAll('button')).map((b) => b.textContent);
    // Types in a field of the open idea and leaves it.
    function edit(id, text) {
        const field = $('#' + id);
        field.focus();
        field.value = text;
        field.blur();
    }

    beforeEach(() => {
        resetModel();
        ['Alpha', 'Beta', 'Plain'].forEach((name) => listLogic.addProject(name));
        listeners = [vi.spyOn(document, 'addEventListener'), vi.spyOn(window, 'addEventListener')];
        active = true;
        wide = true;
        touch = false;
        linked = ['Alpha', 'Beta'];
        last = '';
        mic = null;
        deps = {
            getIdeas: listLogic.listIdeas,
            addIdea: listLogic.addIdea,
            renameIdea: vi.fn(listLogic.renameIdea),
            moveIdea: listLogic.moveIdea,
            saveIdea: vi.fn(),
            setDropped: listLogic.setToDoCompleted,
            setIsIdea: vi.fn((project, item, isIdea) => listLogic.setToDoStatus(project, item, isIdea ? 'idea' : 'active')),
            deleteIdea: listLogic.removeToDoByItem,
            findLive: findLiveTask,
            trackNotesEdit,
            getProjects: () => linked.slice(),
            ensureIdeasProject: vi.fn(() => {
                if (!listLogic.listProjectsArray().includes('Ideas')) listLogic.addProject('Ideas');
            }),
            getLastProject: () => last,
            setLastProject: (name) => { last = name; },
            setMode: vi.fn(),
            isActive: () => active,
            isTouch: () => touch,
            isWide: () => wide,
            mountMic: vi.fn((field, opts) => {
                if (!mic) return null;
                mic.field = field;
                mic.opts = opts;
                return mic.button;
            }),
            showUndoToast: vi.fn(),
            showConfirmModal: vi.fn(),
        };
    });

    function mount() {
        view = createIdeasView(deps);
        document.body.replaceChildren(view.switchEl, view.el);
        view.show();
    }

    // The view lives as long as the page and never unhooks itself.
    afterEach(async () => {
        await wait();
        const targets = [document, window];
        const calls = listeners.map((spy) => spy.mock.calls.slice());
        vi.restoreAllMocks();
        calls.forEach((list, i) => list.forEach(([t, fn]) => targets[i].removeEventListener(t, fn)));
        document.body.replaceChildren();
    });

    describe('the switch', () => {
        it('counts the ideas that are not dropped, and takes the task count it is given', () => {
            idea('Alpha', 'one');
            idea('Beta', 'two');
            idea('Beta', 'gone', { completed: true });
            mount();
            view.setTaskCount(7);
            expect(counts()).toEqual(['Tasks 7', 'Ideas 2']);
        });

        it('says which side is on and asks for the other', () => {
            mount();
            const [tasks, ideas] = view.switchEl.querySelectorAll('button');
            expect([tasks, ideas].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
            tasks.click();
            expect(deps.setMode).toHaveBeenLastCalledWith('tasks');
            ideas.click();
            expect(deps.setMode).toHaveBeenLastCalledWith('ideas');
        });

        it('counts on while Ideas is not on screen', () => {
            mount();
            active = false;
            view.hide();
            const item = idea('Alpha', 'one');
            document.dispatchEvent(new CustomEvent('listLogicIdeasChange'));
            expect(counts()[1]).toBe('Ideas 1');
            expect(live()).toEqual([]);
            expect(item.status).toBe('idea');
        });
    });

    describe('the box', () => {
        it('has the focus on a computer, and not on a phone', () => {
            mount();
            expect(document.activeElement).toBe(box());
            touch = true;
            box().blur();
            view.show();
            expect(document.activeElement).not.toBe(box());
        });

        it('saves on Enter, empties and keeps the focus', () => {
            mount();
            type('  Dark icons ');
            expect(live()).toEqual(['Dark icons']);
            expect(row('Dark icons').querySelector('.ideaStage').textContent).toBe('New');
            expect(listLogic.listItems('Alpha').some((i) => i.tit === 'Dark icons' && i.status === 'idea')).toBe(true);
            expect(box().value).toBe('');
            expect(document.activeElement).toBe(box());
        });

        it('saves nothing for a blank line, another key, or an Enter that ends a composition', () => {
            mount();
            type('   ');
            box().value = 'half';
            key(box(), 'a');
            key(box(), 'Enter', { isComposing: true });
            expect(listLogic.listIdeas()).toEqual([]);
            expect(box().value).toBe('half');
        });

        it('has the mic where the browser offers one, which adds what was said', () => {
            mount();
            expect(all('.ideaMic')).toHaveLength(0);
            mic = { button: Object.assign(document.createElement('button'), { className: 'ideaMic' }) };
            mount();
            expect($('.ideaBox').contains(mic.button)).toBe(true);
            mic.field.value = 'Said out loud';
            mic.opts.onFinal('Said out loud');
            expect(live()).toEqual(['Said out loud']);
        });
    });

    describe('the chips', () => {
        it('are the linked projects and then No app yet, with the last one used first', () => {
            last = 'Beta';
            mount();
            expect(chips('.ideaFor').map((c) => c.textContent)).toEqual(['Beta', 'Alpha', 'No app yet']);
            expect(chosen('.ideaFor')).toEqual(['Beta']);
        });

        it('file the idea in the chosen project, and stay in order until the next visit', () => {
            mount();
            chip('.ideaFor', 'Beta').click();
            type('For beta');
            expect(listLogic.listIdeas()[0].project).toBe('Beta');
            expect(chips('.ideaFor').map((c) => c.textContent)).toEqual(['Alpha', 'Beta', 'No app yet']);
            expect(chosen('.ideaFor')).toEqual(['Beta']);
            view.show();
            expect(chips('.ideaFor')[0].textContent).toBe('Beta');
        });

        it('No app yet makes the Ideas project once and is remembered', () => {
            mount();
            chip('.ideaFor', 'No app yet').click();
            expect(deps.ensureIdeasProject).not.toHaveBeenCalled();
            type('Homeless');
            expect(listLogic.listIdeas()[0].project).toBe('Ideas');
            expect(row('Homeless').querySelector('.ideaRowProject').textContent).toBe('No app yet');
            view.show();
            expect(chosen('.ideaFor')).toEqual(['No app yet']);
            expect(chips('.ideaFor').map((c) => c.textContent)).toEqual(['Alpha', 'Beta', 'No app yet']);
        });

        it('never show the Ideas project under its own name', () => {
            listLogic.addProject('Ideas');
            linked = ['Alpha', 'Ideas'];
            mount();
            expect(chips('.ideaFor').map((c) => c.textContent)).toEqual(['Alpha', 'No app yet']);
        });

        it('fall back to one that is there when the chosen project is gone', () => {
            mount();
            chip('.ideaFor', 'Beta').click();
            linked = ['Alpha'];
            type('Still saved');
            expect(listLogic.listIdeas()[0].project).toBe('Alpha');
        });
    });

    describe('the rows', () => {
        beforeEach(() => {
            idea('Alpha', 'old', { created_at: '2026-01-01T00:00:00Z' });
            idea('Beta', 'asked', { created_at: '2026-01-03T00:00:00Z', ideaStage: 'talking', ideaNote: 'Which screen?' });
            idea('Beta', 'ready', { created_at: '2026-01-02T00:00:00Z', ideaStage: 'entry_ready' });
            idea('Alpha', 'gone', { created_at: '2026-01-04T00:00:00Z', completed: true });
            mount();
        });

        it('are newest first, each with its project, note or age, and stage', () => {
            expect(live()).toEqual(['asked', 'ready', 'old']);
            expect(all('.ideaRow').map((n) => n.querySelector('.ideaStage').textContent)).toEqual(['Talking', 'Entry ready', 'New']);
            expect(row('asked').querySelector('.ideaRowMeta').textContent).toBe('Beta · Which screen?');
            expect(row('old').querySelector('.ideaRowMeta').textContent).toMatch(/^Alpha · .*2026/);
        });

        it('keep dropped ones under a closed line', () => {
            const line = $('.ideasDroppedBtn');
            expect(line.textContent).toBe('Dropped 1');
            expect(line.getAttribute('aria-expanded')).toBe('false');
            expect(row('gone')).toBeUndefined();
            line.click();
            expect(line.getAttribute('aria-expanded')).toBe('true');
            expect(titles(lists()[1])).toEqual(['gone']);
            expect(lists()[1].hidden).toBe(false);
        });

        it('are buttons that say whether they are open', () => {
            const button = row('old').querySelector('button');
            expect(button.getAttribute('aria-expanded')).toBe('false');
            button.click();
            expect(button.getAttribute('aria-expanded')).toBe('true');
            expect(document.getElementById(button.getAttribute('aria-controls'))).toBe($('.ideaDetail'));
            button.click();
            expect(button.getAttribute('aria-expanded')).toBe('false');
            expect($('.ideaDetail')).toBeNull();
        });
    });

    describe('the card on the phone', () => {
        const button = () => $('.ideaProjectBtn');
        const chipLine = () => $('.ideaFor');
        const press = (node) => {
            const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            node.dispatchEvent(e);
            return e.defaultPrevented;
        };

        beforeEach(() => {
            wide = false;
            touch = true;
            mic = { button: Object.assign(document.createElement('button'), { className: 'ideaMic' }) };
        });

        it('stands after the list, and on the page from 1024px, with its parts in the order they are seen', () => {
            mount();
            expect(order('.ideasMain')).toEqual(['ideasLists', 'ideaBox']);
            expect(order('.ideasSide')).toEqual([]);
            expect(order('.ideaBox')).toEqual(['ideaInput', 'ideaFor', 'ideaProjectBtn', 'ideaMic']);
            expect($('.ideasEmpty').textContent)
                .toBe('No ideas yet. Write one down below, and talk it over with Claude later.');
            expect(document.activeElement).not.toBe(box());
            resize(true);
            expect(order('.ideasMain')).toEqual(['ideaNewBtn', 'ideasLists']);
            expect(order('.ideasSide')).toEqual(['ideaBox']);
            expect(order('.ideaBox')).toEqual(
                ['ideaFormTitle', 'ideaInput', 'ideaMic', 'ideaField', 'ideaFor', 'ideaBtn ideaBtn--main']);
            expect(chipLine().hidden).toBe(false);
            expect($('.ideasEmpty').textContent).toBe('Your ideas will be listed here.');
        });

        it('keeps its text and focus when a resize moves it', () => {
            mount();
            box().focus();
            box().value = 'half an idea';
            [true, false].forEach((toWide) => {
                resize(toWide);
                expect(box().value).toBe('half an idea');
                expect(document.activeElement).toBe(box());
            });
        });

        it('has the chips behind a button that names the project', () => {
            mount();
            expect(button().textContent).toBe('Alpha ▾');
            expect(button().getAttribute('aria-label')).toBe('For Alpha');
            expect(button().getAttribute('aria-expanded')).toBe('false');
            expect(chipLine().hidden).toBe(true);

            button().click();
            expect(button().getAttribute('aria-expanded')).toBe('true');
            expect(chipLine().hidden).toBe(false);
            chip('.ideaFor', 'Beta').click();
            expect(button().getAttribute('aria-label')).toBe('For Beta');
            expect(chipLine().hidden).toBe(true);
            type('For beta');
            expect(listLogic.listIdeas()[0].project).toBe('Beta');
        });

        it('closes the chips on the button again and on Escape, and hands their focus on', () => {
            mount();
            button().click();
            button().click();
            expect(chipLine().hidden).toBe(true);
            button().click();
            chip('.ideaFor', 'Beta').focus();
            key(document.activeElement, 'Escape');
            expect(chipLine().hidden).toBe(true);
            expect(button().getAttribute('aria-expanded')).toBe('false');
            expect(document.activeElement).toBe(button());
        });

        it('leaves the focus in the field when something beside it is tapped', () => {
            mount();
            expect(press(button())).toBe(false);
            box().focus();
            button().click();
            [button(), chip('.ideaFor', 'Beta'), mic.button].forEach((n) => expect(press(n)).toBe(true));
            expect(press(box())).toBe(false);
            resize(true);
            expect(press(mic.button)).toBe(false);
        });

        it('scrolls the list to the new idea on Enter', () => {
            mount();
            $('.ideasLists').scrollTop = 300;
            box().focus();
            type('   ');
            expect($('.ideasLists').scrollTop).toBe(300);
            type('Newest');
            expect($('.ideasLists').scrollTop).toBe(0);
            expect(document.activeElement).toBe(box());
        });

        describe('over the keyboard', () => {
            const lift = () => document.documentElement.style.getPropertyValue('--idea-lift');
            // The part of the window that is seen: `covered` px short at the bottom.
            function see(covered, offsetTop = 0) {
                const seen = window.visualViewport;
                seen.offsetTop = offsetTop;
                seen.height = window.innerHeight - offsetTop - covered;
                seen.dispatchEvent(new Event(offsetTop ? 'scroll' : 'resize'));
            }

            beforeEach(() => {
                window.visualViewport = Object.assign(new EventTarget(), { offsetTop: 0, height: window.innerHeight });
            });
            afterEach(() => {
                delete window.visualViewport;
                document.documentElement.style.removeProperty('--idea-lift');
            });

            it('is lifted by what is covered, and follows it', () => {
                mount();
                see(300);
                expect(lift()).toBe('');
                box().focus();
                expect(lift()).toBe('300px');
                see(340);
                expect(lift()).toBe('340px');
                see(250, 90);
                expect(lift()).toBe('250px');
                see(39);
                expect(lift()).toBe('');
                see(40);
                expect(lift()).toBe('40px');
            });

            it('goes back at once when the focus leaves, and stays there with 24px left over', () => {
                mount();
                box().focus();
                see(300);
                box().blur();
                expect(lift()).toBe('');
                see(24);
                box().focus();
                expect(lift()).toBe('');
            });

            it('stays while the focus is elsewhere in the card', () => {
                mount();
                box().focus();
                see(300);
                button().focus();
                expect(lift()).toBe('300px');
            });

            it('is never lifted from 1024px, for another field or once Ideas is left', () => {
                idea('Alpha', 'words');
                mount();
                box().focus();
                see(300);
                resize(true);
                expect(lift()).toBe('');
                resize(false);
                expect(lift()).toBe('300px');
                active = false;
                view.hide();
                expect(lift()).toBe('');
                active = true;
                openRow('words');
                $('#ideaTitle').focus();
                see(300);
                expect(lift()).toBe('');
            });

            it('stays down in a browser without visualViewport', () => {
                delete window.visualViewport;
                mount();
                box().focus();
                expect(lift()).toBe('');
            });
        });
    });

    describe('the form on the page', () => {
        const saved = () => listLogic.listIdeas().map(({ item }) => [item.tit, item.desc]);
        const fill = (words, text) => { box().value = words; notesField().value = text; };

        it.each([
            ['Enter in the words field', () => key(box(), 'Enter')],
            ['Add idea', () => action('Add idea').click()],
            ['Ctrl and Enter in the notes', () => key(notesField(), 'Enter', { ctrlKey: true })],
            ['Cmd and Enter in the notes', () => key(notesField(), 'Enter', { metaKey: true })],
        ])('%s adds the idea with its notes and is ready for the next', (_, add) => {
            idea('Alpha', 'old', { created_at: '2026-01-01T00:00:00Z' });
            mount();
            $('.ideasLists').scrollTop = 300;
            fill('Dark icons', 'one\ntwo');
            box().blur();
            add();
            expect(saved()).toEqual([['Dark icons', 'one\ntwo'], ['old', '']]);
            expect(deps.saveIdea).toHaveBeenCalledTimes(1);
            expect(deps.saveIdea).toHaveBeenCalledWith('Alpha', listLogic.listIdeas()[0].item);
            expect([box().value, notesField().value]).toEqual(['', '']);
            expect(document.activeElement).toBe(box());
            expect($('.ideasLists').scrollTop).toBe(0);
        });

        it('sends no notes when there are none', () => {
            mount();
            fill('Dark icons', ' \n');
            action('Add idea').click();
            expect(saved()).toEqual([['Dark icons', '']]);
            expect(deps.saveIdea).not.toHaveBeenCalled();
        });

        it('leaves Enter in the notes a new line', () => {
            mount();
            fill('Dark icons', 'one');
            const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
            notesField().dispatchEvent(e);
            key(notesField(), 'Enter', { ctrlKey: true, isComposing: true });
            expect(e.defaultPrevented).toBe(false);
            expect(saved()).toEqual([]);
        });

        it('adds nothing without words, and goes to their field', () => {
            mount();
            fill('  ', 'only notes');
            notesField().focus();
            key(notesField(), 'Enter', { ctrlKey: true });
            expect(document.activeElement).toBe(box());
            box().blur();
            action('Add idea').click();
            expect(document.activeElement).toBe(box());
            expect(saved()).toEqual([]);
            expect(notesField().value).toBe('only notes');
        });

        it('gives way to an open idea, and comes back as it was', () => {
            idea('Alpha', 'words');
            mount();
            fill('half', 'some notes');
            expect(newBtn().getAttribute('aria-pressed')).toBe('true');
            openRow('words');
            expect(order('.ideasSide')).toEqual(['ideaDetail']);
            expect(newBtn().getAttribute('aria-pressed')).toBe('false');

            newBtn().click();
            expect(order('.ideasSide')).toEqual(['ideaBox']);
            expect(newBtn().getAttribute('aria-pressed')).toBe('true');
            expect([box().value, notesField().value]).toEqual(['half', 'some notes']);
            expect(document.activeElement).toBe(box());

            openRow('words');
            openRow('words');
            expect(order('.ideasSide')).toEqual(['ideaBox']);
            expect(newBtn().getAttribute('aria-pressed')).toBe('true');
            expect([box().value, notesField().value]).toEqual(['half', 'some notes']);
        });

        it('saves the open idea when + New idea closes it', () => {
            const item = idea('Alpha', 'words');
            mount();
            openRow('words');
            $('#ideaNotes').focus();
            $('#ideaNotes').value = 'typed';
            newBtn().click();
            expect(item.desc).toBe('typed');
            expect(document.activeElement).toBe(box());
        });

        it('keeps words, notes and focus through a narrow window, and saves the notes from there', () => {
            mount();
            fill('half', 'some notes');
            box().focus();
            resize(false);
            expect(notesField()).toBeNull();
            expect(newBtn()).toBeNull();
            expect(document.activeElement).toBe(box());
            resize(true);
            expect([box().value, notesField().value]).toEqual(['half', 'some notes']);
            expect(document.activeElement).toBe(box());
            resize(false);
            key(box(), 'Enter');
            expect(saved()).toEqual([['half', 'some notes']]);
            type('next');
            expect(saved().find(([words]) => words === 'next')).toEqual(['next', '']);
        });

        it('is on the page again when the window gets wider with no idea open', () => {
            idea('Alpha', 'words');
            wide = false;
            mount();
            openRow('words');
            resize(true);
            expect(order('.ideasSide')).toEqual(['ideaDetail']);
            expect(order('.ideasMain')).toEqual(['ideaNewBtn', 'ideasLists']);
            resize(false);
            expect(order('.ideasMain')).toEqual(['ideasLists', 'ideaBox']);
            expect(row('words').contains($('.ideaDetail'))).toBe(true);
            openRow('words');
            resize(true);
            expect(order('.ideasSide')).toEqual(['ideaBox']);
        });
    });

    it('says so when there are no ideas', () => {
        mount();
        expect($('.ideasEmpty').hidden).toBe(false);
        expect($('.ideasDroppedBtn').hidden).toBe(true);
        type('First');
        expect($('.ideasEmpty').hidden).toBe(true);
    });

    describe('an open idea', () => {
        let item;
        beforeEach(() => {
            item = idea('Alpha', 'words', { desc: 'notes', ideaStage: 'talking', ideaNote: 'Which screen?' });
            mount();
            openRow('words');
        });

        it('stands in the right column, and under its row on a phone', () => {
            expect($('.ideasSide').contains($('.ideaDetail'))).toBe(true);
            wide = false;
            window.dispatchEvent(new Event('resize'));
            expect(row('words').contains($('.ideaDetail'))).toBe(true);
            wide = true;
            window.dispatchEvent(new Event('resize'));
            expect($('.ideasSide').contains($('.ideaDetail'))).toBe(true);
        });

        it('shows the words, notes, stage and note', () => {
            expect($('#ideaTitle').value).toBe('words');
            expect($('#ideaNotes').value).toBe('notes');
            expect($('.ideaDetail .ideaStage').textContent).toBe('Talking');
            expect($('.ideaDetailNote').textContent).toBe('Which screen?');
        });

        it('saves an edit on leaving the field, and nothing for a visit', async () => {
            $('#ideaTitle').focus();
            $('#ideaTitle').value = 'half';
            expect(deps.renameIdea).not.toHaveBeenCalled();
            edit('ideaTitle', 'new\n words');
            edit('ideaNotes', 'more notes');
            await wait();
            expect(item).toMatchObject({ tit: 'new words', desc: 'more notes' });
            expect(deps.renameIdea).toHaveBeenCalledTimes(1);
            expect(deps.saveIdea).toHaveBeenCalledTimes(1);
            expect(live()).toEqual(['new words']);

            edit('ideaTitle', 'new words');
            edit('ideaNotes', 'more notes');
            expect(deps.renameIdea).toHaveBeenCalledTimes(1);
            expect(deps.saveIdea).toHaveBeenCalledTimes(1);
        });

        it('takes back a title that was emptied', () => {
            edit('ideaTitle', '  ');
            expect($('#ideaTitle').value).toBe('words');
            expect(item.tit).toBe('words');
        });

        it('saves on the idea as it is now, not the object a sync has replaced', () => {
            const items = listLogic.listItems('Alpha');
            const now = Object.assign({}, item);
            items[items.indexOf(item)] = now;
            edit('ideaTitle', 'after the sync');
            edit('ideaNotes', 'typed after the sync');
            expect(now).toMatchObject({ tit: 'after the sync', desc: 'typed after the sync' });
            expect(deps.saveIdea).toHaveBeenCalledWith('Alpha', now);
        });

        it('saves what is typed when Ideas is left or the page is hidden', () => {
            $('#ideaNotes').focus();
            $('#ideaNotes').value = 'one';
            window.dispatchEvent(new Event('pagehide'));
            expect(item.desc).toBe('one');
            $('#ideaNotes').value = 'two';
            view.hide();
            expect(item.desc).toBe('two');
        });

        it('moves to another project and stays open', () => {
            expect(chosen('.ideaDetail')).toEqual(['Alpha']);
            chip('.ideaDetail', 'Beta').click();
            expect(listLogic.listIdeas()[0]).toMatchObject({ project: 'Beta', item });
            expect(chosen('.ideaDetail')).toEqual(['Beta']);
            chip('.ideaDetail', 'No app yet').click();
            expect(listLogic.listIdeas()[0].project).toBe('Ideas');
            edit('ideaNotes', 'still the same idea');
            expect(item.desc).toBe('still the same idea');
        });

        it('has a chip for its own project even when that one is not linked', () => {
            idea('Plain', 'elsewhere');
            view.paint();
            openRow('elsewhere');
            expect(chips('.ideaDetail').map((c) => c.textContent)).toEqual(['Plain', 'Alpha', 'Beta', 'No app yet']);
            expect(chosen('.ideaDetail')).toEqual(['Plain']);
        });

        it('Drop it drops it with an undo, and hands the focus on', () => {
            idea('Alpha', 'next', { created_at: '2026-01-01T00:00:00Z' });
            view.paint();
            action('Drop it').click();
            expect(item.completed).toBe(true);
            expect(live()).toEqual(['next']);
            expect($('.ideaDetail')).toBeNull();
            expect(document.activeElement).toBe(row('next').querySelector('button'));
            expect(order('.ideasSide')).toEqual(['ideaBox']);
            const toast = deps.showUndoToast.mock.calls[0][0];
            expect(toast.label).toBe('Idea dropped');
            toast.onUndo();
            expect(item.completed).toBe(false);
            expect(live()).toContain('words');
        });

        it('Make it a task sets it active, with an undo', () => {
            action('Make it a task').click();
            expect(item.status).toBe('active');
            expect(live()).toEqual([]);
            const toast = deps.showUndoToast.mock.calls[0][0];
            expect(toast.label).toBe('Now a task in Alpha');
            toast.onUndo();
            expect(live()).toEqual(['words']);
        });

        it('a dropped one has Bring it back and Delete, and Delete asks first', () => {
            item.completed = true;
            $('.ideasDroppedBtn').click();
            expect(all('.ideaBtn').filter((b) => !b.hidden).map((b) => b.textContent)).toEqual(['Bring it back', 'Delete']);
            action('Delete').click();
            const ask = deps.showConfirmModal.mock.calls[0][0];
            expect(ask.message).toContain('words');
            expect(listLogic.listIdeas()).toHaveLength(1);

            action('Bring it back').click();
            expect(item.completed).toBe(false);
            expect(live()).toEqual(['words']);

            ask.onConfirm();
            expect(listLogic.listIdeas()).toEqual([]);
            expect($('.ideaDetail')).toBeNull();
        });
    });

    describe('changes from elsewhere', () => {
        let item;
        const announce = (name = 'listLogicIdeasChange') => document.dispatchEvent(new CustomEvent(name));
        beforeEach(() => {
            item = idea('Alpha', 'words', { desc: 'notes' });
            mount();
        });

        it.each(['listLogicIdeasChange', 'listLogicHydrated'])('%s repaints, with the box focused too', (name) => {
            box().value = 'half an idea';
            idea('Beta', 'from the phone');
            item.ideaStage = 'talking';
            announce(name);
            expect(live()).toContain('from the phone');
            expect(row('words').querySelector('.ideaStage').textContent).toBe('Talking');
            expect(box().value).toBe('half an idea');
            expect(document.activeElement).toBe(box());
        });

        it('leave a field alone while it is typed in, and show once the focus is gone', async () => {
            openRow('words');
            $('#ideaNotes').focus();
            $('#ideaNotes').value = 'typing';
            const before = $('.ideasMain').innerHTML;
            Object.assign(item, { tit: 'reworded', ideaNote: 'Which screen?' });
            idea('Beta', 'from the phone');
            announce();
            expect($('.ideasMain').innerHTML).toBe(before);
            expect($('#ideaNotes').value).toBe('typing');
            expect(counts()[1]).toBe('Ideas 2');

            // From one field to the next is still typing.
            $('#ideaTitle').focus();
            await wait();
            expect($('.ideasMain').innerHTML).toBe(before);

            $('#ideaTitle').blur();
            await wait();
            expect(live()).toContain('from the phone');
            expect($('#ideaTitle').value).toBe('reworded');
            expect($('.ideaDetailNote').textContent).toBe('Which screen?');
            expect(item).toMatchObject({ tit: 'reworded', desc: 'typing' });
        });

        it('keep the elements they do not change, so a click under way still lands', () => {
            openRow('words');
            const nodes = [row('words'), $('.ideaDetail'), action('Drop it')];
            idea('Beta', 'from the phone');
            announce();
            expect([row('words'), $('.ideaDetail'), action('Drop it')]).toEqual(nodes);
            nodes.forEach((n) => expect(n.isConnected).toBe(true));
        });

        it('take out an idea that got an entry id, and close it', () => {
            openRow('words');
            item.entryId = 'e-1';
            announce();
            expect(live()).toEqual([]);
            expect($('.ideaDetail')).toBeNull();
            expect(order('.ideasSide')).toEqual(['ideaBox']);
        });
    });
});

describe('Ideas in the app', () => {
    let main;
    const realInnerWidth = window.innerWidth;
    const scopedQuery = Element.prototype.querySelector;
    const $ = (id) => document.getElementById(id);
    const settle = () => wait(20);
    const side = (label) => Array.from(document.querySelectorAll('.streamSwitchBtn')).find((b) => b.textContent.startsWith(label));
    const shown = () => $('mainBar').getAttribute('data-stream');
    const projectRow = (name) => Array.from(document.querySelectorAll('#projChild'))
        .find((r) => r.querySelector('#projInput').value === name);
    const tasks = () => Array.from(document.querySelectorAll('#mainList #toDoChild'))
        .map((r) => r.__item.tit).filter(Boolean);
    const badge = (name) => projectRow(name).querySelector('.projBadge').textContent;

    beforeAll(async () => {
        window.innerWidth = 1300;
        // See the same lines in resultsView.test.js.
        Element.prototype.querySelector = function(selector) {
            return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
        };
        main = await import('../src/main.js');
        document.body.replaceChildren(main.component());
    });

    beforeEach(async () => {
        resetModel(); // clears localStorage too
        localStorage.setItem('todoapp_onboardingComplete', 'true');
        ['Alpha', 'Beta'].forEach((name) => listLogic.addProject(name));
        ['a1', 'a2', 'a3', 'a4'].forEach((t) => listLogic.addToDo('Alpha', t));
        listLogic.setToDoCompleted('Alpha', listLogic.listItems('Alpha').find((i) => i.tit === 'a4'), true);
        listLogic.addIdea('Alpha', 'idea a');
        listLogic.setToDoCompleted('Alpha', listLogic.addIdea('Alpha', 'dropped a'), true);
        listLogic.addIdea('Beta', 'idea b');
        main.rebuildFromMemory();
        $('viewPillProjects').click();
        if (!projectRow('Alpha').classList.contains('selectedProject')) projectRow('Alpha').click();
        await settle();
    });

    afterEach(() => vi.restoreAllMocks());
    afterAll(() => {
        window.innerWidth = realInnerWidth;
        Element.prototype.querySelector = scopedQuery;
    });

    it('opens on Tasks, counts both sides, and hides the pane while Ideas is up', () => {
        expect(shown()).toBeNull();
        expect(side('Tasks').textContent).toBe('Tasks 3');
        expect(side('Ideas').textContent).toBe('Ideas 2');
        expect($('ideasTitle').hidden).toBe(true);
        side('Ideas').click();
        expect($('ideasTitle').hidden).toBe(false);
        expect($('ideasTitle').textContent).toBe('Ideas every project');
        expect(side('Tasks').textContent).toBe('Tasks 3');
        expect(shown()).toBe('ideas');
        expect(document.body.getAttribute('data-stream')).toBe('ideas');
        expect($('descDetailPane').hidden).toBe(true);
        expect(document.activeElement).toBe($('ideaInput'));
        expect(localStorage.getItem('todoapp_streamMode')).toBe('ideas');
        side('Tasks').click();
        expect(shown()).toBeNull();
        expect($('ideasTitle').hidden).toBe(true);
        expect($('descDetailPane').hidden).toBe(false);
    });

    it('stays on Ideas through a sync, a wake and another project', async () => {
        side('Ideas').click();
        $('ideaInput').value = 'half an idea';
        document.dispatchEvent(new CustomEvent('listLogicHydrated'));
        projectRow('Beta').click();
        await settle();
        expect(shown()).toBe('ideas');
        expect($('ideaInput').value).toBe('half an idea');
        expect(side('Tasks').textContent).toBe('Tasks 0');
        $('viewPillResults').click();
        expect(shown()).toBeNull();
        expect($('ideasTitle').hidden).toBe(true);
        $('viewPillProjects').click();
        expect(shown()).toBe('ideas');
    });

    it('is reached from the view pills, with an idea open too', () => {
        side('Ideas').click();
        const up = () => {
            $('viewPillProjects').focus();
            key($('viewPillProjects'), 'ArrowUp');
            return document.activeElement.id;
        };
        expect(up()).toBe('ideaInput');
        document.querySelector('.ideaRowBtn').click();
        expect(up()).toBe('ideaTitle');
    });

    it('creating a project by hand goes to Tasks', () => {
        side('Ideas').click();
        $('projButton').click();
        expect(getStreamMode()).toBe('tasks');
        expect(shown()).toBeNull();
    });

    it('No app yet makes a project in the sidebar without selecting it', async () => {
        side('Ideas').click();
        Array.from(document.querySelectorAll('.ideaFor .ideaChip')).find((c) => c.textContent === 'No app yet').click();
        $('ideaInput').value = 'homeless';
        key($('ideaInput'), 'Enter');
        await settle();
        expect(projectRow('Ideas')).toBeTruthy();
        expect(projectRow('Alpha').classList.contains('selectedProject')).toBe(true);
        expect(shown()).toBe('ideas');
        expect(side('Ideas').textContent).toBe('Ideas 3');
        expect(side('Tasks').textContent).toBe('Tasks 3');
    });

    it('hides the switch with no projects, and shows the page that makes one', async () => {
        side('Ideas').click();
        listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
        main.rebuildFromMemory();
        await settle();
        expect($('streamSwitch').hidden).toBe(true);
        expect(shown()).toBeNull();
        expect(getStreamMode()).toBe('ideas');
    });

    it('leaves the task list\'s keys alone', () => {
        side('Ideas').click();
        $('ideaInput').blur();
        const row = document.querySelector('#mainList #toDoChild.todo-active') || document.querySelectorAll('#mainList #toDoChild')[1];
        row.classList.add('todo-active');
        const toggle = row.querySelector('#descToggle');
        const opened = vi.fn();
        toggle.addEventListener('click', opened);
        ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Delete'].forEach((k) => {
            const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
            document.body.dispatchEvent(e);
            expect(e.defaultPrevented).toBe(false);
        });
        ['Enter', 'Delete'].forEach((k) => key(document.body, k, { ctrlKey: true }));
        expect(opened).not.toHaveBeenCalled();
        expect($('confirmModal')).toBeNull();
        expect(document.activeElement).toBe(document.body);
    });

    it('ideas are nowhere in Tasks', async () => {
        expect(tasks()).toEqual(['a1', 'a2', 'a3', 'a4']);
        expect(document.querySelector('.completedLabel').textContent).toBe('Completed (1)');
        expect($('footOpen').textContent).toBe('3 OPEN');
        expect($('footDone').textContent).toBe('1 DONE');
        expect(badge('Alpha')).toBe('3');
        expect(badge('Beta')).toBe('0');
        projectRow('Beta').click();
        await settle();
        expect(document.querySelector('.emptyStateNoTodos')).toBeTruthy();
    });

    it('making an idea a task puts it in its project\'s list', async () => {
        side('Ideas').click();
        const open = (t) => Array.from(document.querySelectorAll('.ideaRowBtn')).find((b) => b.textContent.includes(t)).click();
        open('idea a');
        Array.from(document.querySelectorAll('.ideaBtn')).find((b) => b.textContent === 'Make it a task').click();
        await settle();
        expect(tasks()).toEqual(['a1', 'a2', 'a3', 'idea a', 'a4']);
        expect(side('Tasks').textContent).toBe('Tasks 4');
        // Another project's task stays out of the list that is drawn.
        open('idea b');
        Array.from(document.querySelectorAll('.ideaBtn')).find((b) => b.textContent === 'Make it a task').click();
        await settle();
        expect(tasks()).toEqual(['a1', 'a2', 'a3', 'idea a', 'a4']);
        expect(badge('Beta')).toBe('1');
    });
});
