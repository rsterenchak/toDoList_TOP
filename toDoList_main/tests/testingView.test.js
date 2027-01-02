import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestingView } from '../src/testingView.js';
import { getTestChecks, setTestChecks } from '../src/prefs.js';
import { supabase } from '../src/supabaseClient.js';
import { loadTestChecks } from '../src/testChecks.js';
import { dismissUndoToast } from '../src/undoToast.js';
import { TODO_RUN_STATUS_EVENT } from '../src/inject.js';

// The Testing view: against stub deps for the order of the cards, each button, the note,
// the list and what a sync does, with the real testChecks.js behind it, then once inside
// the real app for its pill, its tab, the acceptance and what Pipeline leaves to it. The
// Supabase client is the stub without a session, so a mark waits on the device.

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-29T12:00:00Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString();

function task(title, project, days, checks, over = {}) {
    const lines = ['- [x] ' + title];
    if (checks.length) lines.push('  - Try by hand:', ...checks.map((c) => '    - ' + c));
    if (over.replaces) lines.push('  - Replaces checks of: ' + over.replaces);
    return {
        item: { id: 'i-' + title, tit: title, desc: lines.join('\n'), entryId: 'e-' + title, shippedAt: ago(days) },
        project,
        repo: 'me/' + project,
        prUrl: over.prUrl,
        prNumber: over.prNumber,
    };
}

const row = (title, body, over) => Object.assign({
    id: 'r-' + title + body, repo: 'me/Alpha', entry_id: 'e-' + title, title, body, result: null, note: '',
}, over);
const build = (repo, n, days) => ({ repo, build: String(n), committed_at: ago(days), uploaded_at: ago(days), entry_ids: [] });

describe('the Testing view against stub deps', () => {
    let tasks;
    let active;
    let accepted;
    let deps;
    let view;
    let tasksChanged;
    let listeners;

    const $ = (sel) => view.el.querySelector(sel);
    const all = (sel) => Array.from(view.el.querySelectorAll(sel));
    const check = () => ($('.testingCard').hidden ? null : $('.testingCheck').textContent);
    const progress = () => $('.testingProgress').textContent;
    const button = (label) => all('button').find((b) => b.textContent === label);
    const isShown = (node) => !!node && !node.closest('[hidden]');
    const count = () => deps.onCount.mock.calls.at(-1)[0];
    const toast = () => document.querySelector('#undoToast .undoToastLabel').textContent;
    const field = () => $('#testingNoteField');
    const wait = (ms = 400) => vi.advanceTimersByTime(ms);
    const saved = (body) => Object.values(getTestChecks().waiting).find((m) => m.body === body);

    // Presses a button once the card has been on screen long enough.
    function press(label) {
        wait();
        button(label).click();
    }
    function undo() {
        document.querySelector('.undoToastButton').click();
    }
    // Puts the first check of the first change on the card, from the list.
    function openFirstCheck() {
        all('.testingChangeLine')[0].click();
        all('button.testingRow')[0].click();
    }
    function seed(rows, builds = []) {
        setTestChecks({ rows, builds, waiting: {} });
    }
    // What another device or the table itself changed arrives, and what waits here is sent.
    async function sync(rows, builds = []) {
        const tables = { test_checks: rows.slice(), app_builds: builds };
        const spies = [
            vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { user: { id: 'u' } } } }),
            vi.spyOn(supabase, 'from').mockImplementation((table) => ({
                select: () => ({ order: async () => ({ data: tables[table].slice(), error: null }) }),
                upsert: async (mark) => {
                    tables[table].push(mark);
                    return { error: null };
                },
            })),
        ];
        await loadTestChecks();
        spies.forEach((spy) => spy.mockRestore());
    }
    function show() {
        active = true;
        view.render();
    }
    function leave() {
        active = false;
        view.render();
    }
    function enter(key, over) {
        const event = new KeyboardEvent('keydown', Object.assign({ key, bubbles: true, cancelable: true }, over));
        field().dispatchEvent(event);
        return event;
    }
    // Every card from here on, by pressing Works.
    function runThrough() {
        const seen = [];
        while (check() && seen.length < 20) {
            seen.push(check());
            press('Works');
        }
        return seen;
    }

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
        localStorage.clear();
        listeners = vi.spyOn(document, 'addEventListener');
        active = false;
        accepted = new Set();
        tasks = [
            task('A2', 'Alpha', 1, ['a2 one']),
            task('A1', 'Alpha', 3, ['a1 one', 'a1 two']),
            task('B1', 'Beta', 5, ['b1 one'], { prUrl: 'https://github.com/me/Beta/pull/9', prNumber: 9 }),
        ];
        deps = {
            getTasks: () => tasks.filter((t) => !accepted.has(t.item.id)),
            onTasksChange: (fn) => { tasksChanged = fn; },
            acceptTasks: vi.fn((ids) => {
                ids.forEach((id) => accepted.add(id));
                document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));
                return ids;
            }),
            undoAccept: vi.fn((ids) => {
                ids.forEach((id) => accepted.delete(id));
                document.dispatchEvent(new CustomEvent(TODO_RUN_STATUS_EVENT));
            }),
            onCount: vi.fn(),
            isActive: () => active,
        };
        view = createTestingView(deps);
        document.body.replaceChildren(view.el);
    });

    // The view lives as long as the page and never unhooks itself.
    afterEach(() => {
        dismissUndoToast();
        deps.getTasks = () => []; // or it would accept the next test's changes
        listeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
        listeners.mockRestore();
        vi.useRealTimers();
        delete document.visibilityState;
    });

    describe('the cards', () => {
        it('come by project, then the oldest change, then the entry\'s own order, and end with what is older than 14 days', () => {
            tasks.splice(2, 0, task('A0', 'Alpha', 15, ['a0 one']));
            tasks.push(task('B0', 'Beta', 20, ['b0 one']));
            show();
            expect(progress()).toBe('0 of 6 done');
            expect(runThrough()).toEqual(['a1 one', 'a1 two', 'a2 one', 'b1 one', 'a0 one', 'b0 one']);
            expect(progress()).toBe('6 of 6 done');
        });

        it('show the project, the build when it is known, the title and the check', () => {
            seed([], [build('me/Alpha', 50, 2), build('me/Alpha', 51, 0.5)]);
            show();
            expect($('.testingPlace').textContent).toBe('Alpha · Build 51');
            expect($('.testingTitle').textContent).toBe('A1');
            expect(check()).toBe('a1 one');
            runThrough();
            expect(check()).toBe(null);
            undo();
            expect($('.testingPlace').textContent).toBe('Beta');
        });

        it('show titles, checks and notes that look like HTML as they are', () => {
            const html = '<img src=x onerror=alert(1)> & <b>bold</b>';
            tasks = [task(html, 'Alpha', 1, [html])];
            seed([row(html, html, { result: 'fails', note: html })]);
            show();
            all('.testingChangeLine')[0].click();
            all('button.testingRow')[0].click();
            expect([$('.testingTitle'), $('.testingCheck'), $('.testingCard .testingNote'), $('.testingRow .testingNote')].map((n) => n.textContent))
                .toEqual([html, html, html, html]);
            expect($('img, b')).toBe(null);
        });

        it('keep a second tap from marking the next check', () => {
            show();
            press('Works');
            expect(check()).toBe('a1 two');
            button('Works').click();
            wait(399);
            button("Doesn't work").click();
            expect(check()).toBe('a1 two');
            expect(saved('a1 two')).toBeUndefined();
            wait(1);
            button('Works').click();
            expect(saved('a1 two').result).toBe('works');
        });

        it('give the focus to the text of each new check, but not on the way in', () => {
            show();
            expect(document.activeElement).toBe(document.body);
            press('Works');
            expect(document.activeElement).toBe($('.testingCheck'));
            runThrough();
            expect(document.activeElement.textContent).toBe('Nothing to test');
        });

        it('say there is nothing to test, and how many checks wait for a build', () => {
            tasks = [];
            show();
            expect($('.testingEmpty').hidden).toBe(false);
            expect($('.testingEmpty').textContent).toBe('Nothing to test');
            expect(progress()).toBe('');
            tasks = [task('W', 'Alpha', 1, ['w one', 'w two'])];
            seed([], [build('me/Alpha', 51, 2)]);
            tasksChanged();
            expect($('.testingEmpty').textContent).toBe('Nothing to test2 checks wait for a build.');
            expect(count()).toBe(0);
        });
    });

    describe('the buttons', () => {
        it('Works marks the check and shows the next one', () => {
            show();
            press('Works');
            expect(saved('a1 one')).toMatchObject({ result: 'works', entry_id: 'e-A1' });
            expect([check(), progress()]).toEqual(['a1 two', '1 of 4 done']);
            expect(toast()).toBe('Works: a1 one');
        });

        it('Don\'t test marks it as skipped', () => {
            show();
            press("Don't test");
            expect(saved('a1 one').result).toBe('skipped');
            expect(check()).toBe('a1 two');
            expect(toast()).toBe('Skipped: a1 one');
        });

        it('Later puts it behind the others until the view is left', () => {
            show();
            press('Later');
            expect(saved('a1 one')).toBeUndefined();
            expect([check(), progress()]).toEqual(['a1 two', '0 of 4 done']);
            press('Later');
            expect(runThrough()).toEqual(['a2 one', 'b1 one', 'a1 one', 'a1 two']);

            accepted.clear();
            seed([]);
            tasksChanged();
            press('Later');
            leave();
            show();
            expect(check()).toBe('a1 one');
        });

        it('Later on the last one shows it again', () => {
            tasks = [task('B1', 'Beta', 5, ['b1 one'])];
            show();
            press('Later');
            expect(check()).toBe('b1 one');
        });
    });

    describe('the mark a check already has', () => {
        it('is the phone\'s pass after Works on a simulator\'s pass, and a second press takes it back', () => {
            seed([row('A1', 'a1 one', { result: 'works', tested_on: 'simulator', build: '49', marked_at: ago(1) })]);
            show();
            openFirstCheck();
            press('Works');
            expect(saved('a1 one')).toMatchObject({ result: 'works', tested_on: 'phone', marked_at: expect.any(String) });
            expect(toast()).toBe('Works: a1 one');
            expect(check()).toBe('a1 two');
            all('button.testingRow')[0].click();
            press('Works');
            expect(saved('a1 one')).toMatchObject({ result: null, tested_on: null, marked_at: null, build: null });
            expect(toast()).toBe('Mark taken back: a1 one');
        });

        it.each([
            ['Works', 'works', 'phone'],
            ["Doesn't work", 'fails', 'phone'],
            ["Doesn't work", 'fails', 'simulator'],
            ["Don't test", 'skipped', 'phone'],
        ])('is taken back by %s on a check marked %s on the %s', (label, result, testedOn) => {
            seed([row('A1', 'a1 one', { result, tested_on: testedOn, marked_at: ago(1) })]);
            show();
            openFirstCheck();
            press(label);
            expect(saved('a1 one')).toMatchObject({ result: null, tested_on: null, marked_at: null });
        });
    });

    describe('Doesn\'t work', () => {
        it('marks at once, then asks what went wrong in the place of the buttons', () => {
            show();
            press("Doesn't work");
            expect(saved('a1 one').result).toBe('fails');
            expect(check()).toBe('a1 one');
            expect($('.testingNoteLabel').textContent).toBe('What went wrong?');
            expect([isShown(field()), isShown(button('Next')), isShown(button('Works'))]).toEqual([true, true, false]);
            expect(document.activeElement).toBe(field());
            expect(toast()).toBe("Doesn't work: a1 one");
        });

        it.each([
            ['Next', () => button('Next').click()],
            ['Enter', () => expect(enter('Enter').defaultPrevented).toBe(true)],
        ])('%s saves the note and goes on', (_, send) => {
            show();
            press("Doesn't work");
            field().value = ' It jumps ';
            wait();
            send();
            expect(saved('a1 one')).toMatchObject({ result: 'fails', note: 'It jumps' });
            expect(check()).toBe('a1 two');
            expect(isShown(field())).toBe(false);
        });

        it('goes on with an empty note, and not on a double tap, Shift + Enter or a word being composed', () => {
            show();
            press("Doesn't work");
            button('Next').click();
            enter('Enter', { repeat: true });
            wait();
            enter('Enter', { shiftKey: true });
            enter('Enter', { isComposing: true });
            expect(check()).toBe('a1 one');
            button('Next').click();
            expect(saved('a1 one').note).toBe('');
            expect(check()).toBe('a1 two');
        });

        it('starts the next note empty', () => {
            show();
            press("Doesn't work");
            field().value = 'x';
            press('Next');
            press("Doesn't work");
            expect(field().value).toBe('');
        });

        it('keeps what was typed when the view is left, the app goes away, or another check is opened', () => {
            show();
            press("Doesn't work");
            field().value = 'typed';
            Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            expect(saved('a1 one').note).toBe('typed');
            expect(isShown(field())).toBe(true);
            field().value = '';
            all('.testingChangeLine')[1].click();
            all('button.testingRow')[0].click();
            expect(check()).toBe('a2 one');
            expect(saved('a1 one').note).toBe('');
            press("Doesn't work");
            field().value = 'more';
            leave();
            expect(saved('a2 one').note).toBe('more');
        });

        it('brings Next above the keyboard, which iOS lays over the page', () => {
            const seen = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
            vi.stubGlobal('visualViewport', seen);
            view = createTestingView(deps);
            document.body.replaceChildren(view.el);
            show();
            press("Doesn't work");
            const scrolled = vi.fn();
            button('Next').scrollIntoView = scrolled;
            seen.height = window.innerHeight - 336;
            seen.dispatchEvent(new Event('resize'));
            expect(view.el.style.getPropertyValue('--testing-keyboard')).toBe('336px');
            expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
            press('Next');
            seen.dispatchEvent(new Event('resize'));
            expect(view.el.style.getPropertyValue('--testing-keyboard')).toBe('0px');
            vi.unstubAllGlobals();
        });
    });

    describe('Undo', () => {
        it('takes a mark back and shows that check again', () => {
            show();
            press('Works');
            undo();
            expect([check(), progress()]).toEqual(['a1 one', '0 of 4 done']);
            expect(saved('a1 one')).toMatchObject({ result: null, marked_at: null });
            expect(document.activeElement).toBe($('.testingCheck'));
        });

        it('leaves the note field without saving what is in it', () => {
            show();
            press("Doesn't work");
            field().value = 'x';
            undo();
            expect(isShown(field())).toBe(false);
            expect(saved('a1 one')).toMatchObject({ result: null, note: '' });
        });

        it('puts everything back that was on a check marked before', () => {
            const before = { result: 'fails', note: 'jumps', build: '49', marked_at: ago(1), handled_at: ago(0.5) };
            seed([row('A1', 'a1 one', before)]);
            show();
            all('.testingChangeLine')[0].click();
            all('button.testingRow')[0].click();
            press('Works');
            expect(saved('a1 one')).toMatchObject({ result: 'works', note: '', handled_at: null });
            undo();
            expect(saved('a1 one')).toMatchObject(before);
        });

        it('puts a simulator\'s pass back whole after Works made it the phone\'s', () => {
            const before = { result: 'works', note: 'simulator run', build: '49', marked_at: ago(1), tested_on: 'simulator', handled_at: null };
            seed([row('A1', 'a1 one', before)], [build('me/Alpha', 51, 0.5)]);
            show();
            openFirstCheck();
            press('Works');
            expect(saved('a1 one')).toMatchObject({ result: 'works', note: '', build: '51', tested_on: 'phone' });
            undo();
            expect(saved('a1 one')).toMatchObject(before);
            expect(check()).toBe('a1 one');
        });

        it('works after the view was left', () => {
            show();
            press('Works');
            leave();
            undo();
            expect(saved('a1 one').result).toBe(null);
            expect(count()).toBe(4);
        });
    });

    describe('accepting', () => {
        it('follows the mark that leaves nothing untried and nothing failing', () => {
            show();
            press('Works');
            expect(deps.acceptTasks).not.toHaveBeenCalled();
            press("Don't test");
            expect(deps.acceptTasks.mock.calls).toEqual([[['i-A1']]]);
            expect(toast()).toBe('Accepted A1');
            expect([check(), progress()]).toEqual(['a2 one', '2 of 4 done']);
        });

        it('waits while a check fails', () => {
            show();
            press("Doesn't work");
            press('Next');
            press('Works');
            expect(deps.acceptTasks).not.toHaveBeenCalled();
            all('.testingChangeLine')[0].click();
            all('button.testingRow')[0].click();
            press('Works');
            expect(deps.acceptTasks.mock.calls).toEqual([[['i-A1']]]);
        });

        it('takes the tasks it replaces with it, and Undo takes back the mark and all of them', () => {
            tasks = [
                task('Old', 'Alpha', 4, ['old one']),
                task('New', 'Alpha', 2, ['new one'], { replaces: 'Old' }),
            ];
            show();
            expect(all('.testingChangeTitle').map((n) => n.textContent)).toEqual(['New']);
            press('Works');
            expect(deps.acceptTasks.mock.calls).toEqual([[['i-New', 'i-Old']]]);
            expect(check()).toBe(null);
            undo();
            expect(deps.undoAccept.mock.calls).toEqual([[['i-New', 'i-Old']]]);
            expect(check()).toBe('new one');
            expect(saved('new one').result).toBe(null);
        });

        it('ends a change without a task with its last mark', () => {
            tasks = [];
            seed([row('Widget', 'x', { id: 'r1', entry_id: null, created_at: ago(1) })]);
            show();
            expect($('.testingPlace').textContent).toBe('Alpha');
            press('Works');
            expect(toast()).toBe('Accepted Widget');
            expect(all('.testingChange')).toEqual([]);
            button('Tested').click();
            expect(all('.testingLinePane .testingRowBody').map((n) => n.textContent)).toEqual(['x']);
            undo();
            expect(check()).toBe('x');
        });
    });

    describe('accepting what was marked elsewhere', () => {
        const passed = (title, body, over) => row(title, body, { result: 'works', ...over });
        const finished = [passed('A1', 'a1 one'), passed('A1', 'a1 two', { result: 'skipped' })];

        it('happens when the other device\'s mark arrives, without a toast', async () => {
            show();
            press('Works');
            dismissUndoToast();
            await sync([passed('A1', 'a1 two')]);
            expect(deps.acceptTasks.mock.calls).toEqual([[['i-A1']]]);
            expect(document.getElementById('undoToast')).toBe(null);
            expect(check()).toBe('a2 one');
        });

        it('happens in every view, for every finished change at once, with what each replaces', async () => {
            tasks.push(task('B2', 'Beta', 1, ['b2 one'], { replaces: 'B1' }));
            await sync(finished.concat(passed('B2', 'b2 one')));
            expect(deps.acceptTasks.mock.calls).toEqual([[['i-A1', 'i-B2', 'i-B1']]]);
            expect(count()).toBe(1);
        });

        it('happens on entering, for what was marked before', () => {
            seed(finished);
            tasksChanged();
            expect(deps.acceptTasks).not.toHaveBeenCalled();
            show();
            expect(deps.acceptTasks.mock.calls).toEqual([[['i-A1']]]);
            expect(document.getElementById('undoToast')).toBe(null);
            expect(all('.testingChangeTitle').map((n) => n.textContent)).toEqual(['A2', 'B1']);
        });

        it('does not happen on leaving', () => {
            show();
            seed(finished);
            leave();
            expect(deps.acceptTasks).not.toHaveBeenCalled();
        });

        it.each([
            ['a check fails', [passed('A1', 'a1 one'), passed('A1', 'a1 two', { result: 'fails' })], []],
            ['a check is untried', [passed('A1', 'a1 one')], []],
            ['the change waits for a build', finished, [build('me/Alpha', 51, 4)]],
        ])('waits while %s', async (_, rows, builds) => {
            show();
            await sync(rows, builds);
            leave();
            show();
            expect(deps.acceptTasks).not.toHaveBeenCalled();
        });

        it('does not follow a task event, which can come before the mark that was taken back', async () => {
            seed(finished);
            accepted.add('i-A1');
            show();
            accepted.clear();
            tasksChanged();
            [TODO_RUN_STATUS_EVENT, 'listLogicHydrated', 'listLogicRemoteChange'].forEach((name) => {
                document.dispatchEvent(new CustomEvent(name));
            });
            await sync([finished[0], row('A1', 'a1 two')]);
            expect(deps.acceptTasks).not.toHaveBeenCalled();
        });

        it('leaves a press its one accept, also once the mark is sent', async () => {
            show();
            press('Works');
            press('Works');
            await sync([]);
            expect(deps.acceptTasks.mock.calls).toEqual([[['i-A1']]]);
        });

        it('is taken back by the Undo of the mark made here', async () => {
            show();
            press('Works');
            await sync([passed('A1', 'a1 two')]);
            undo();
            expect(deps.undoAccept.mock.calls).toEqual([[['i-A1']]]);
            expect(check()).toBe('a1 one');
            expect(saved('a1 one').result).toBe(null);
            await sync([passed('A1', 'a1 two')]);
            expect(deps.acceptTasks).toHaveBeenCalledTimes(1);
        });
    });

    describe('the count', () => {
        it('is told in every view, without what waits for a build and what is older than 14 days', () => {
            expect(count()).toBe(4);
            tasks.push(task('A0', 'Alpha', 15, ['a0 one']), task('G', 'Gamma', 1, ['g one']));
            seed([], [build('me/Gamma', 7, 3)]);
            tasksChanged();
            expect(count()).toBe(4);
            show();
            press('Works');
            expect(count()).toBe(3);
            press('Later');
            expect(count()).toBe(3);
        });
    });

    describe('all checks', () => {
        const lines = () => all('.testingChangeLine').map((n) => n.textContent);
        const open = (title) => all('.testingChangeLine').find((n) => n.textContent.startsWith(title)).click();

        it('lists every change under its project with how far it is', () => {
            seed([
                row('A1', 'a1 one', { result: 'works' }),
                row('A2', 'a2 one', { result: 'fails', note: 'It jumps', handled_at: ago(0.5) }),
            ]);
            show();
            expect(all('.testingProject').map((n) => n.textContent)).toEqual(['Alpha', 'Beta']);
            expect(lines()).toEqual(['A1 1 of 2', "A2 1 doesn't work", 'B1 0 of 1']);
            open('A2');
            expect(all('button.testingRow').map((n) => n.textContent)).toEqual(["a2 one Doesn't work Claude has it It jumps"]);
            expect(button('Test this change')).toBeUndefined(); // nothing in it is left to try
            open('B1');
            const link = $('.testingPrLink');
            expect([link.textContent, link.href, link.target, link.rel])
                .toEqual(['PR 9 ↗', 'https://github.com/me/Beta/pull/9', '_blank', 'noopener']);
            expect(document.activeElement).toBe(document.body);
        });

        it('says "Claude has it" only on a failing check', () => {
            seed([row('A1', 'a1 one', { result: 'works', handled_at: ago(0.5) })]);
            show();
            open('A1');
            expect(all('button.testingRow')[0].textContent).toBe('a1 one Works');
            all('button.testingRow')[0].click();
            expect(isShown($('.testingCard .testingClaude'))).toBe(false);
        });

        it('opens a check on the card, where its mark is pressed and can be taken back', () => {
            seed([row('A2', 'a2 one', { result: 'fails', note: 'It jumps', handled_at: ago(0.5) })]);
            show();
            open('A2');
            all('button.testingRow')[0].click();
            expect(check()).toBe('a2 one');
            expect(button("Doesn't work").getAttribute('aria-pressed')).toBe('true');
            expect(button('Works').getAttribute('aria-pressed')).toBe('false');
            expect(isShown($('.testingCard .testingClaude'))).toBe(true);
            expect($('.testingCard .testingNote').textContent).toBe('It jumps');
            press("Doesn't work");
            expect(saved('a2 one')).toMatchObject({ result: null, note: '' });
            expect(check()).toBe('a2 one');
            expect(button("Doesn't work").getAttribute('aria-pressed')).toBe('false');
            expect(toast()).toBe('Mark taken back: a2 one');
        });

        it('lets the note of a failing check be edited, which keeps "Claude has it"', () => {
            seed([row('A2', 'a2 one', { result: 'fails', note: 'It jumps', handled_at: ago(0.5) })]);
            show();
            open('A2');
            all('button.testingRow')[0].click();
            press('Edit note');
            expect(field().value).toBe('It jumps');
            field().value = 'It jumps twice';
            press('Next');
            expect(saved('a2 one')).toMatchObject({ result: 'fails', note: 'It jumps twice' });
            expect('handled_at' in saved('a2 one')).toBe(false);
            expect(check()).toBe('a1 one');
        });

        it('"Test this change" keeps the cards to it until they are done', () => {
            show();
            expect(button('Show all').hidden).toBe(true);
            tasks.push(task('B2', 'Beta', 1, ['b2 one', 'b2 two', 'b2 three']));
            tasksChanged();
            open('B2');
            button('Test this change').click();
            expect([check(), progress()]).toEqual(['b2 one', '0 of 3 done']);
            press('Later');
            expect(check()).toBe('b2 two');
            press('Works');
            press('Works');
            expect([check(), progress(), button('Show all').hidden]).toEqual(['b2 one', '2 of 3 done', false]);
            press('Works');
            expect([check(), progress(), button('Show all').hidden]).toEqual(['a1 one', '3 of 7 done', true]);
        });

        it('"Show all" ends that and leaves the card', () => {
            show();
            open('B1');
            button('Test this change').click();
            button('Show all').click();
            expect([check(), progress(), button('Show all').hidden]).toEqual(['b1 one', '0 of 4 done', true]);
            press('Works');
            expect(check()).toBe('a1 one');
        });

        it('puts what is older than 14 days under "Older"', () => {
            show();
            expect($('.testingOlder')).toBe(null);
            tasks.push(task('B0', 'Beta', 15, ['b0 one']));
            tasksChanged();
            const texts = Array.from($('.testingListBody').children, (n) => n.textContent);
            expect(texts.slice(-3)).toEqual(['Older', 'Beta', 'B0 0 of 1']);
        });

        it('opens what waits for a build, where nothing can be marked', () => {
            show();
            expect(button('Waits for a build')).toBeUndefined();
            seed([], [build('me/Beta', 7, 6)]);
            tasksChanged();
            expect(lines()).toEqual(['A1 0 of 2', 'A2 0 of 1']);
            button('Waits for a build').click();
            expect(lines()).toEqual(['A1 0 of 2', 'A2 0 of 1', 'B1 0 of 1']);
            open('B1');
            expect($('.testingLinePane .testingRow').tagName).toBe('DIV');
            expect(button('Test this change')).toBeUndefined();
            button('Waits for a build').click();
            expect($('.testingLinePane')).toBe(null);
        });

        it('opens the last 30 marks, newest first, with their notes', () => {
            show();
            expect(button('Tested')).toBeUndefined();
            seed(Array.from({ length: 32 }, (_, i) => row('Gone', 'g' + i, {
                result: i ? 'works' : 'fails', note: i ? '' : 'It jumps', marked_at: ago(i),
            })));
            tasksChanged();
            button('Tested').click();
            const tested = all('.testingLinePane .testingRow').map((n) => n.textContent);
            expect(tested).toHaveLength(30);
            expect([tested[0], tested[29]]).toEqual(["g0 Gone Doesn't work It jumps", 'g29 Gone Works']);
        });

        it('takes the place of the card below 1024px, and gives it back', () => {
            show();
            const isList = () => view.el.classList.contains('testingView--list');
            button('All checks').click();
            expect(isList()).toBe(true);
            expect(document.activeElement).toBe($('.testingListTitle'));
            tasksChanged();
            expect(isList()).toBe(true);
            button('Back').click();
            expect(isList()).toBe(false);
            expect(document.activeElement).toBe(button('All checks'));
            button('All checks').click();
            open('B1');
            all('button.testingRow')[0].click();
            expect([isList(), check()]).toEqual([false, 'b1 one']);
            button('All checks').click();
            leave();
            show();
            expect(isList()).toBe(false);
        });
    });

    describe('a sync', () => {
        it('leaves the card, the focus and typed words alone', () => {
            show();
            press("Doesn't work");
            field().value = 'half a sen';
            const changes = vi.fn();
            const watch = new MutationObserver(changes);
            watch.observe($('.testingCardPane'), { childList: true, subtree: true, characterData: true });
            tasks = [task('A00', 'Alpha', 6, ['a00 one'])].concat(tasks);
            seed([row('A1', 'a1 one', { result: 'fails', note: 'from elsewhere' })]);
            document.dispatchEvent(new CustomEvent('listLogicRemoteChange'));
            expect(check()).toBe('a1 one');
            expect(field().value).toBe('half a sen');
            expect(document.activeElement).toBe(field());
            const repainted = watch.takeRecords().filter((r) => isShown(r.target) && r.target !== $('.testingProgress'));
            expect(repainted).toEqual([]);
            watch.disconnect();
            press('Next');
            expect(check()).toBe('a00 one');
        });

        it('leaves a note from elsewhere alone when nothing was typed here', () => {
            show();
            press("Doesn't work");
            seed([row('A1', 'a1 one', { result: 'fails', note: 'from elsewhere' })]);
            tasksChanged();
            press('Next');
            expect(saved('a1 one')).toBeUndefined();
        });

        it('keeps a check that was marked elsewhere on the card, with that mark', () => {
            show();
            seed([row('A1', 'a1 one', { result: 'works' })]);
            tasksChanged();
            expect(check()).toBe('a1 one');
            expect(button('Works').getAttribute('aria-pressed')).toBe('true');
        });

        it('shows the next check when the one on the card is gone', () => {
            show();
            accepted.add('i-A1');
            tasksChanged();
            expect(check()).toBe('a2 one');
        });

        it('keeps the focus in the list and what is open there', () => {
            show();
            const line = () => all('.testingChangeLine').find((n) => n.textContent.startsWith('B1'));
            line().focus();
            line().click();
            expect(document.activeElement).toBe(line());
            seed([row('A1', 'a1 one', { result: 'works' })]);
            tasksChanged();
            expect(document.activeElement).toBe(line());
            expect(line().getAttribute('aria-expanded')).toBe('true');
        });
    });

    it('says while a mark still has to reach the account', async () => {
        seed([]);
        show();
        expect($('.testingUnsent').hidden).toBe(true);
        press('Works');
        expect($('.testingUnsent').hidden).toBe(false);
        expect($('.testingUnsent').textContent).toBe('Not saved to your account yet');
        setTestChecks({ rows: [], builds: [], waiting: {} });
        await loadTestChecks();
        tasksChanged();
        expect($('.testingUnsent').hidden).toBe(true);
    });
});

describe('the Testing view in the app', () => {
    let main;
    let listLogic;
    let inject;
    let from;
    const realInnerWidth = window.innerWidth;
    const scopedQuery = Element.prototype.querySelector;
    const $ = (id) => document.getElementById(id);
    const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
    const itemOf = (project, title) => listLogic.listItems(project).find((i) => i.tit === title);
    const check = () => document.querySelector('.testingCheck').textContent;
    const projectRow = (name) => Array.from(document.querySelectorAll('#projChild'))
        .find((r) => r.querySelector('#projInput').value === name);
    async function mark(sel) {
        await settle(410);
        document.querySelector(sel).click();
    }

    function ship(project, title, minute, lines) {
        listLogic.addToDo(project, title);
        Object.assign(itemOf(project, title), {
            entryId: 'e-' + title,
            desc: ['- [x] ' + title].concat(lines).join('\n'),
            shippedAt: new Date(Date.now() - 1000 * 60 * (60 - minute)).toISOString(),
        });
    }

    beforeAll(async () => {
        localStorage.clear();
        localStorage.setItem('todoapp_onboardingComplete', 'true');
        window.innerWidth = 1300;
        // jsdom answers a scoped '#id' lookup with the document's first match, where a
        // browser stays in scope, so send those through the attribute form.
        Element.prototype.querySelector = function(selector) {
            return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
        };
        ({ listLogic } = await import('../src/listLogic.js'));
        inject = await import('../src/inject.js');
        main = await import('../src/main.js');
        const { supabase } = await import('../src/supabaseClient.js');
        document.body.replaceChildren(main.component());
        const targets = ['Alpha', 'Beta'].map((name) => ({ id: 't-' + name, repo: 'me/' + name, file_path: 'TODO.md' }));
        from = vi.spyOn(supabase, 'from').mockReturnValue({ select: () => ({ order: async () => ({ data: targets, error: null }) }) });
        await inject.loadInjectTargets();
        from.mockRestore();
        listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
        ['Alpha', 'Beta'].forEach((name) => {
            listLogic.addProject(name);
            listLogic.setProjectTargetId(name, 't-' + name);
        });
        ship('Alpha', 'a1', 1, ['  - Try by hand:', '    - a1 one']);
        ship('Beta', 'b1', 2, ['  - Try by hand:', '    - b1 one']);
        ship('Beta', 'b2', 3, ['  - Try by hand:', '    - b2 one', '  - Replaces checks of: b1']);
        ship('Beta', 'b3', 4, ['  - Description: no checks']);
        main.restoreFromStorage();
        await settle();
    });

    afterAll(() => {
        window.innerWidth = realInnerWidth;
        Element.prototype.querySelector = scopedQuery;
    });

    it.each(['viewPillTesting', 'mobileTabTesting'])('%s opens it, says how much there is to test, and comes back after a reload', async (id) => {
        $('drawerStreamBtn').click();
        expect($(id).getAttribute('aria-label')).toBe('Testing, 2 to test');
        expect($(id).querySelector('.viewTabCount').textContent).toBe('2');
        $(id).click();
        expect($('mainBar').getAttribute('data-view')).toBe('testing');
        expect(localStorage.getItem('todoapp_active_view')).toBe('testing');
        ['viewPillTesting', 'mobileTabTesting'].forEach((other) => {
            expect($(other).classList.contains('active')).toBe(true);
            expect($(other).getAttribute('aria-pressed')).toBe('true');
        });
        expect($('descDetailPane').hidden).toBe(true);
        $('sideMa').replaceChildren();
        $('mainList').replaceChildren();
        main.restoreFromStorage();
        expect($('mainBar').getAttribute('data-view')).toBe('testing');
    });

    it('stays as it is when another project is selected', async () => {
        $('viewPillTesting').click();
        projectRow('Alpha').click();
        await settle();
        const before = $('testingView').innerHTML;
        projectRow('Beta').click();
        await settle();
        expect($('mainBar').getAttribute('data-view')).toBe('testing');
        expect($('testingView').innerHTML).toBe(before);
    });

    it('ArrowUp on its pill goes to the card, whose controls come before the list\'s', () => {
        $('viewPillTesting').click();
        $('taskFilterBar').style.display = 'none'; // as style.css has it outside Stream
        $('viewPillTesting').focus();
        $('viewPillTesting').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        expect(document.activeElement).toBe(document.querySelector('.testingCheck'));
        $('taskFilterBar').style.display = '';
        const order = Array.from(document.querySelectorAll('#testingView button'), (b) => b.textContent);
        expect(order.indexOf('Works')).toBeLessThan(order.findIndex((t) => t.startsWith('a1')));
    });

    it('keeps its changes out of Pipeline, which says how many there are and leads to them', () => {
        $('viewPillPipeline').click();
        expect(document.querySelector('.pipelineReviewLine').textContent).toBe('1 merged, not reviewed');
        const line = document.querySelector('.pipelineTestingLine');
        expect(line.textContent).toBe('2 more in Testing');
        line.click();
        expect($('mainBar').getAttribute('data-view')).toBe('testing');
    });

    it('accepts a finished change with what it replaces, as Pipeline\'s Accept does, and Undo takes it back', async () => {
        const reviewed = () => [['Alpha', 'a1'], ['Beta', 'b1'], ['Beta', 'b2'], ['Beta', 'b3']]
            .map(([project, title]) => !!itemOf(project, title).entryReviewedAt);
        $('viewPillTesting').click();
        expect(check()).toBe('a1 one');
        await mark('.testingMark--works');
        expect(reviewed()).toEqual([true, false, false, false]);
        await mark('.testingMark--works');
        expect(reviewed()).toEqual([true, true, true, false]);
        expect($('viewPillTesting').getAttribute('aria-label')).toBe('Testing');
        expect(document.querySelector('.pipelineTestingLine')).not.toBe(null); // Pipeline repaints on the way in
        document.querySelector('.undoToastButton').click();
        expect(reviewed()).toEqual([true, false, false, false]);
        expect(check()).toBe('b2 one');
    });

    it('drops a change that is accepted from Stream', () => {
        $('viewPillTesting').click();
        listLogic.markEntriesReviewed([itemOf('Beta', 'b2').id, itemOf('Beta', 'b1').id]);
        document.dispatchEvent(new CustomEvent(inject.TODO_RUN_STATUS_EVENT));
        expect(document.querySelector('.testingCard').hidden).toBe(true);
        $('viewPillPipeline').click();
        expect(document.querySelector('.pipelineTestingLine')).toBe(null);
    });
});

describe('the Testing view\'s styles', () => {
    const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');
    const rule = (selector) => css.split('\n' + selector + ' {')[1].split('}')[0];

    it('hides what Pipeline hides, and takes the full pane', () => {
        ['#taskFilterBar', '#bulkDescActions', '#todoMdViewerStrip'].forEach((sel) => {
            expect(css).toContain('#mainBar[data-view="testing"] ' + sel);
        });
        expect(css).toContain('body[data-view="testing"] #mainSec');
    });

    it('has two marks of 56px, a field iOS does not zoom in on, and a card of at most 560px', () => {
        expect(rule('.testingMark')).toContain('min-height: 56px;');
        expect(rule('.testingMarks')).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
        expect(rule('.testingNoteField')).toContain('font-size: 16px;');
        expect(rule('.testingColumn')).toContain('max-width: 560px;');
    });

    it('sets the list beside the card from 1024px, 320 to 400px wide and scrolling by itself', () => {
        const desktop = css.slice(css.indexOf('/* Testing: the list at the left'));
        expect(desktop).toMatch(/grid-template-columns: clamp\(320px, 34%, 400px\) minmax\(0, 1fr\);/);
        expect(desktop).toMatch(/\.testingListBody \{[^}]*overflow-y: auto;/);
        expect(desktop).toMatch(/\.testingListBtn,\s*\.testingBackBtn \{ display: none; \}/);
    });
});
