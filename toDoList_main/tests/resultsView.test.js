import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createResultsView } from '../src/resultsView.js';

// The Results view: against stub deps for its tiles, rows, range, late answers, a repo
// that can't be read and its empty states, then once inside the real app for its pill,
// its tab and what selecting another project does to it.

const ENDED = '2026-12-26T12:10:00Z';

// `counts` finished runs of each kind, as the Worker's run_history route answers them.
function runsOf(counts) {
    const pull = (over) => Object.assign({ number: 1, merged_at: null, asked_hold: false, gated: false, gate: null }, over);
    const run = (over) => Object.assign({ status: 'completed', conclusion: 'success', ended_at: ENDED, pulls: [] }, over);
    const kinds = {
        merged: () => run({ pulls: [pull({ merged_at: '2026-12-26T12:05:00Z' })] }),
        waited: () => run({ pulls: [pull({ asked_hold: true })] }),
        rule: () => run({ pulls: [pull({ gated: true, gate: { verdict: 'held', why: '', reasons: ['`CLAUDE.md` is on the never list.'] } })] }),
        failed: () => run({ conclusion: 'failure' }),
        running: () => run({ status: 'in_progress', conclusion: null, ended_at: null }),
    };
    return Object.keys(counts).flatMap((kind) => Array.from({ length: counts[kind] }, kinds[kind]));
}

function answer(repo, counts, over) {
    return Object.assign({ ok: true, repo, days: 7, truncated: false, verdicts_read: true, runs: runsOf(counts) }, over);
}

const ALPHA = { id: 't1', repo: 'me/Alpha', file_path: 'TODO.md' };
const BETA = { id: 't2', repo: 'me/Beta', file_path: 'TODO.md' };
const GAMMA = { id: 't3', repo: 'me/Gamma', file_path: 'TODO.md' };
const EMPTY = { id: 't4', repo: 'me/Empty', file_path: 'TODO.md' };

const COUNTS = {
    'me/Alpha': { merged: 61, waited: 4, rule: 1, failed: 2 },
    'me/Beta': { merged: 18, waited: 1, failed: 1 },
    'me/Gamma': { merged: 25, waited: 5, failed: 1 },
    'me/Empty': {},
};

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the Results view against stub deps', () => {
    let deps;
    let view;
    let targets;
    let loaded;
    let active;
    let asked;
    let documentListeners;

    const $ = (sel) => view.el.querySelector(sel);
    const all = (sel) => Array.from(view.el.querySelectorAll(sel));
    const text = (sel) => all(sel).map((n) => n.textContent);
    const tiles = () => text('.resultsTileNumber');
    const row = (name) => all('.resultsRow').find((n) => n.querySelector('.resultsRowName').textContent === name);
    const rangeBtn = (label) => all('.resultsRange button').find((b) => b.textContent === label);
    const notes = () => all('.resultsNote').filter((n) => !n.hidden).map((n) => n.textContent);

    // Answers the newest open request for `repo`.
    async function settle(repo, value) {
        const at = asked.map((a) => a.repo).lastIndexOf(repo);
        asked[at].resolve(value || answer(repo, COUNTS[repo]));
        await flush();
    }

    beforeEach(() => {
        documentListeners = vi.spyOn(document, 'addEventListener');
        targets = [ALPHA, BETA, GAMMA, EMPTY];
        loaded = true;
        active = true;
        asked = [];
        deps = {
            getTargets: () => targets,
            targetsLoaded: () => loaded,
            reloadTargets: vi.fn(async () => {}),
            readHistory: vi.fn((target, days) => new Promise((done) => {
                asked.push({ repo: target.repo, days, resolve: done });
            })),
            isActive: () => active,
            openInjectSettings: vi.fn(),
        };
        view = createResultsView(deps);
        document.body.replaceChildren(view.el);
    });

    // The view lives as long as the page and never unhooks itself.
    afterEach(() => {
        documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
        documentListeners.mockRestore();
    });

    async function showAll() {
        view.render();
        for (const t of targets) await settle(t.repo);
    }

    it('adds 68, 20 and 31 runs up in the four tiles', async () => {
        await showAll();
        expect(tiles()).toEqual(['104', '10', '1', '4']);
        expect(text('.resultsTileLabel')).toEqual(['Merged on its own', 'Waited for you', 'Stopped by a rule', 'Failed']);
    });

    it('gives each repo a row with its total, a bar and words that add up to it, in target order', async () => {
        await showAll();
        expect(text('.resultsRowName')).toEqual(['Alpha', 'Beta', 'Gamma']);
        expect(text('.resultsRowTotal')).toEqual(['68 runs', '20 runs', '31 runs']);
        const words = (name) => Array.from(row(name).querySelectorAll('.resultsWords > li'), (n) => n.textContent);
        expect(words('Alpha')).toEqual(['61 merged', '4 waited', '1 stopped by a rule', '2 failed']);
        // No word and no segment for a zero.
        expect(words('Beta')).toEqual(['18 merged', '1 waited', '1 failed']);
        const bar = row('Beta').querySelector('.resultsBar');
        expect(bar.getAttribute('aria-hidden')).toBe('true');
        expect(Array.from(bar.children, (n) => [n.className, n.style.flexGrow])).toEqual([
            ['resultsOutcome--merged', '18'], ['resultsOutcome--waited', '1'], ['resultsOutcome--failed', '1'],
        ]);
        ['Alpha', 'Beta', 'Gamma'].forEach((name) => {
            const sum = words(name).reduce((n, w) => n + parseInt(w, 10), 0);
            expect(row(name).querySelector('.resultsRowTotal').textContent).toBe(sum + ' runs');
        });
    });

    it('names the repos without runs in one last line, and counts no run that is still going', async () => {
        targets = [ALPHA, EMPTY, BETA];
        view.render();
        await settle('me/Alpha', answer('me/Alpha', { merged: 1, running: 1 }));
        await settle('me/Empty');
        await settle('me/Beta', answer('me/Beta', { running: 1 }));
        expect(tiles()).toEqual(['1', '0', '0', '0']);
        expect(text('.resultsRowTotal')).toEqual(['1 run']);
        expect(notes()).toEqual(['No runs: Empty, Beta']);
        expect(view.el.querySelector('.resultsRepos').lastElementChild.textContent).toBe('No runs: Empty, Beta');
    });

    it('asks once for a repo with two targets, and never for a disabled one or the defaults row', () => {
        targets = [ALPHA, { id: 't9', repo: 'ME/alpha', file_path: 'docs/TODO.md' }, { ...BETA, enabled: false }, { id: 'd', repo: '*' }];
        view.render();
        expect(asked.map((a) => [a.repo, a.days])).toEqual([['me/Alpha', 7]]);
    });

    it('says what is still being read, and counts what has arrived', async () => {
        view.render();
        expect(asked.map((a) => a.repo)).toEqual(['me/Alpha', 'me/Beta', 'me/Gamma', 'me/Empty']);
        expect($('.resultsProgress').textContent).toBe('Reading 0 of 4 repos');
        expect(row('Beta').textContent).toContain('Reading runs…');
        await settle('me/Beta');
        await settle('me/Empty');
        expect($('.resultsProgress').textContent).toBe('Reading 2 of 4 repos');
        expect(tiles()).toEqual(['18', '1', '0', '1']);
        expect(row('Alpha').textContent).toContain('Reading runs…');
        await settle('me/Alpha');
        await settle('me/Gamma');
        expect($('.resultsProgress').hidden).toBe(true);
    });

    it('notes a truncated answer once, under the rows', async () => {
        targets = [ALPHA, BETA];
        view.render();
        await settle('me/Alpha', answer('me/Alpha', { merged: 1 }, { truncated: true }));
        await settle('me/Beta', answer('me/Beta', { merged: 1 }, { truncated: true }));
        expect(notes()).toEqual(['Only the newest 500 runs of each repo are counted.']);
    });

    describe('the range', () => {
        it('starts at 7 days, and a new one asks every repo again', async () => {
            await showAll();
            expect($('.resultsRange').getAttribute('role')).toBe('group');
            expect($('.resultsRange').getAttribute('aria-label')).toBe('Range');
            const pressed = () => all('.resultsRange button').map((b) => [b.textContent, b.getAttribute('aria-pressed')]);
            expect(pressed()).toEqual([['7 days', 'true'], ['30 days', 'false'], ['90 days', 'false']]);

            asked = [];
            rangeBtn('30 days').click();
            expect(pressed()).toEqual([['7 days', 'false'], ['30 days', 'true'], ['90 days', 'false']]);
            expect(asked.map((a) => a.days)).toEqual([30, 30, 30, 30]);
            expect(tiles()).toEqual(['0', '0', '0', '0']);
            await settle('me/Alpha', answer('me/Alpha', { merged: 200, failed: 9 }));
            expect(tiles()).toEqual(['200', '0', '0', '9']);
        });

        it('does nothing on the range already chosen', async () => {
            await showAll();
            asked = [];
            rangeBtn('7 days').click();
            expect(asked).toEqual([]);
            expect(tiles()[0]).toBe('104');
        });

        it('drops an answer for a range that is no longer chosen', async () => {
            targets = [ALPHA];
            view.render();
            const late = asked[0];
            rangeBtn('30 days').click();
            late.resolve(answer('me/Alpha', { merged: 5 }));
            await flush();
            expect(tiles()[0]).toBe('0');
            expect(row('Alpha').textContent).toContain('Reading runs…');
            await settle('me/Alpha', answer('me/Alpha', { merged: 50 }));
            expect(tiles()[0]).toBe('50');
        });

        it('goes back within five minutes without a request, through the real cache', async () => {
            const { readRunHistory } = await import('../src/runHistory.js');
            const fetchMock = vi.fn(async (_, init) => {
                const body = JSON.parse(init.body);
                const answered = answer(body.repo, { merged: body.days });
                return { ok: true, status: 200, json: async () => answered, text: async () => JSON.stringify(answered) };
            });
            vi.stubGlobal('fetch', fetchMock);
            localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example');
            localStorage.setItem('todoapp_injectSharedSecret', 's');
            const inject = await import('../src/inject.js');
            inject.initInjectConfig();
            deps.readHistory = readRunHistory;
            targets = [ALPHA];
            view.render();
            await vi.waitFor(() => expect(tiles()[0]).toBe('7'));
            rangeBtn('30 days').click();
            await vi.waitFor(() => expect(tiles()[0]).toBe('30'));
            expect(fetchMock).toHaveBeenCalledTimes(2);
            rangeBtn('7 days').click();
            await vi.waitFor(() => expect(tiles()[0]).toBe('7'));
            expect(fetchMock).toHaveBeenCalledTimes(2);
            vi.unstubAllGlobals();
            localStorage.clear();
            inject.initInjectConfig();
        });
    });

    describe('a repo that can\'t be read', () => {
        beforeEach(async () => {
            view.render();
            await settle('me/Alpha');
            await settle('me/Beta', { ok: false, reason: 'Timed out' });
            await settle('me/Gamma');
            await settle('me/Empty');
        });

        it('says so in its row while the others count', () => {
            expect(row('Beta').textContent).toContain("Couldn't read its runs.");
            expect(tiles()).toEqual(['86', '9', '1', '3']);
            expect($('.resultsProgress').hidden).toBe(true);
            expect(notes()).toEqual(['No runs: Empty']);
        });

        it('is asked for again alone', async () => {
            asked = [];
            const alphaRow = row('Alpha');
            row('Beta').querySelector('button').click();
            expect(asked.map((a) => [a.repo, a.days])).toEqual([['me/Beta', 7]]);
            expect(row('Beta').textContent).toContain('Reading runs…');
            expect(row('Alpha')).toBe(alphaRow);
            await settle('me/Beta');
            expect(tiles()).toEqual(['104', '10', '1', '4']);
        });

        it('hands focus to the new button when it fails once more', async () => {
            row('Beta').querySelector('button').focus();
            row('Beta').querySelector('button').click();
            await settle('me/Beta', { ok: false, reason: 'Timed out' });
            expect(document.activeElement).toBe(row('Beta').querySelector('button'));
        });
    });

    describe('the targets', () => {
        it('offers to link a repo when there is none', () => {
            targets = [];
            view.render();
            expect($('.resultsEmpty').hidden).toBe(false);
            expect($('.resultsEmpty p').textContent).toBe('No repo is linked yet.');
            ['.resultsRange', '.resultsTiles', '.resultsRepos'].forEach((sel) => expect($(sel).hidden).toBe(true));
            const link = $('.resultsEmpty button');
            expect(link.textContent).toBe('Link a repo');
            link.click();
            expect(deps.openInjectSettings).toHaveBeenCalledTimes(1);
        });

        it('says it is reading, not that none is linked, until they are in', () => {
            targets = [];
            loaded = false;
            view.render();
            expect($('.resultsEmpty').hidden).toBe(true);
            expect($('.resultsProgress').textContent).toBe('Reading runs…');
            targets = [ALPHA];
            loaded = true;
            document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
            expect(asked.map((a) => a.repo)).toEqual(['me/Alpha']);
        });

        it('reads a repo linked during the visit without asking for the others again', async () => {
            targets = [ALPHA];
            await showAll();
            asked = [];
            targets = [ALPHA, BETA];
            document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
            await flush();
            expect(deps.reloadTargets).toHaveBeenCalledTimes(1);
            expect(asked.map((a) => a.repo)).toEqual(['me/Beta']);
            targets = [BETA];
            document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
            expect(text('.resultsRowName')).toEqual(['Beta']);
        });
    });

    it('asks for nothing while another view is on screen, and drops answers that land after leaving', async () => {
        targets = [ALPHA];
        view.render();
        active = false;
        view.render();
        document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        await settle('me/Alpha');
        expect(asked).toHaveLength(1);
        expect(deps.reloadTargets).not.toHaveBeenCalled();
        expect(tiles()[0]).toBe('0');
    });
});

describe('the Results view in the app', () => {
    let main;
    let listLogic;
    const realInnerWidth = window.innerWidth;
    const scopedQuery = Element.prototype.querySelector;
    const $ = (id) => document.getElementById(id);
    const shown = () => $('mainBar').getAttribute('data-view');
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const projectRow = (name) => Array.from(document.querySelectorAll('#projChild'))
        .find((r) => r.querySelector('#projInput').value === name);

    beforeAll(async () => {
        localStorage.setItem('todoapp_onboardingComplete', 'true');
        window.innerWidth = 1300;
        // jsdom answers a scoped '#id' lookup with the document's first match, where a
        // browser stays in scope, so send those through the attribute form.
        Element.prototype.querySelector = function(selector) {
            return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
        };
        ({ listLogic } = await import('../src/listLogic.js'));
        main = await import('../src/main.js');
        document.body.replaceChildren(main.component());
        listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
        listLogic.addProject('Alpha');
        listLogic.addToDo('Alpha', 'a1');
        listLogic.addProject('Beta');
        main.restoreFromStorage();
        await settle();
    });

    afterAll(() => {
        window.innerWidth = realInnerWidth;
        Element.prototype.querySelector = scopedQuery;
    });

    it.each(['viewPillResults', 'mobileTabResults'])('%s opens it, and marks both navigators', (id) => {
        $('viewPillProjects').click();
        $(id).click();
        expect(shown()).toBe('results');
        expect(document.body.dataset.view).toBe('results');
        expect(localStorage.getItem('todoapp_active_view')).toBe('results');
        ['viewPillResults', 'mobileTabResults'].forEach((other) => {
            expect($(other).classList.contains('active')).toBe(true);
            expect($(other).getAttribute('aria-pressed')).toBe('true');
        });
        expect($('descDetailPane').hidden).toBe(true);
        $('viewPillProjects').click();
        expect($('viewPillResults').classList.contains('active')).toBe(false);
        expect($('descDetailPane').hidden).toBe(false);
    });

    it('stays as it is when another project is selected', async () => {
        projectRow('Alpha').click();
        $('viewPillResults').click();
        await settle();
        const before = $('resultsView').innerHTML;
        const changes = vi.fn();
        const watch = new MutationObserver(changes);
        watch.observe($('resultsView'), { childList: true, subtree: true, attributes: true, characterData: true });
        projectRow('Beta').click();
        await settle();
        watch.disconnect();
        expect(shown()).toBe('results');
        expect(projectRow('Beta').classList.contains('selectedProject')).toBe(true);
        expect($('resultsView').innerHTML).toBe(before);
        expect(changes).not.toHaveBeenCalled();
    });

    it('ArrowUp on its pill lands inside it', () => {
        $('viewPillResults').click();
        $('taskFilterBar').style.display = 'none'; // as style.css has it outside Stream
        $('viewPillResults').focus();
        $('viewPillResults').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        expect($('resultsView').contains(document.activeElement)).toBe(true);
        $('taskFilterBar').style.display = '';
    });

    it('hides what Pipeline hides, but keeps the phone\'s running banner', () => {
        const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');
        ['#taskFilterBar', '#bulkDescActions', '#todoMdViewerStrip'].forEach((sel) => {
            expect(css).toContain('#mainBar[data-view="results"] ' + sel);
        });
        expect(css).toContain('body[data-view="results"] #mainSec');
        expect(css).not.toMatch(/body\[data-view="results"\] (#runBanner|\{)/);
    });
});
