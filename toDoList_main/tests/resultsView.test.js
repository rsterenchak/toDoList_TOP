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
            openPipeline: vi.fn(),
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

    it('starts its heading with a button back to Pipeline, also with no repo linked', () => {
        targets = [];
        view.render();
        const back = $('.resultsHead').firstElementChild;
        expect(back.textContent).toBe('Pipeline');
        expect(back.hidden).toBe(false);
        back.click();
        expect(deps.openPipeline).toHaveBeenCalledTimes(1);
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

    describe('the gate and the reasons', () => {
        const line = () => $('.resultsGate');
        const reasonBtn = (label) => all('.resultsReasonBtn').find((b) => b.querySelector('.resultsReasonLabel').textContent === label);
        const reasons = () => all('.resultsReasonBtn').map((b) => ['Count', 'Label', 'Where'].map((part) => b.querySelector('.resultsReason' + part).textContent));
        const opened = (label) => Array.from(reasonBtn(label).closest('.resultsReason').querySelectorAll('.resultsRun'));

        let nextNumber;
        beforeEach(() => { nextNumber = 1; });
        const pull = (over) => {
            const number = nextNumber++;
            return Object.assign({
                number, url: 'https://github.com/me/x/pull/' + number, title: '[Claude] fix: thing ' + number,
                merged_at: null, asked_hold: false, gated: false, gate: null,
            }, over);
        };
        const gated = (verdict, over) => pull({ gated: true, gate: Object.assign({ verdict, why: '', reasons: [] }, over) });
        const run = (pulls, over) => Object.assign({
            url: 'https://github.com/me/x/actions/runs/1', status: 'completed', conclusion: 'success', ended_at: ENDED, pulls,
        }, over);
        const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
        const inTime = { merged_at: '2026-12-26T12:05:00Z' };
        const asked = () => run([pull({ asked_hold: true })]);
        const reporting = () => run([gated('would-merge', { why: 'report' })]);
        const NEVER = '`CLAUDE.md` is on the never list.';

        async function show(byRepo, over) {
            targets = Object.keys(byRepo).map((name) => ({ id: name, repo: 'me/' + name }));
            view.render();
            for (const name of Object.keys(byRepo)) {
                await settle('me/' + name, answer('me/' + name, {}, Object.assign({ runs: byRepo[name] }, over)));
            }
        }

        // The numbers of the entry: 12 pull requests through the gate, 10 waits, 1 rule, 4 failures.
        const everything = () => ({
            Alpha: [
                ...times(5, () => run([Object.assign(gated('merged'), inTime)])),
                ...times(4, reporting),
                run([gated('held', { reasons: [NEVER] })]),
                run([]),
                run([], { conclusion: 'failure' }),
            ],
            Beta: [...times(2, reporting), ...times(4, asked), run([]), run([], { conclusion: 'cancelled' })],
        });

        it('adds the gate up in one line between the totals and the repos', async () => {
            await show(everything());
            expect(line().hidden).toBe(false);
            expect(line().textContent).toBe('Merge gate 12 checked · 11 passed · 5 merged by it · 1 stopped');
            expect(line().querySelector('strong').textContent).toBe('Merge gate');
            const order = all('.resultsTiles, .resultsGate, .resultsRepos, .resultsReasons').map((n) => n.classList[0]);
            expect(order).toEqual(['resultsTiles', 'resultsGate', 'resultsRepos', 'resultsReasons']);
        });

        it('has no gate line without a gated run', async () => {
            await show({ Alpha: [asked(), run([])] });
            expect(line().hidden).toBe(true);
            expect(notes()).toEqual([]);
        });

        it('counts the verdicts it couldn\'t read, and names the repos whose reasons it couldn\'t', async () => {
            targets = [ALPHA, BETA, GAMMA];
            view.render();
            await settle('me/Alpha', answer('me/Alpha', {}, { verdicts_read: false, runs: times(2, () => run([pull({ gated: true })])) }));
            await settle('me/Beta', answer('me/Beta', {}, { runs: [reporting()] }));
            await settle('me/Gamma', answer('me/Gamma', {}, { verdicts_read: false, runs: [asked()] }));
            expect(line().textContent).toBe('Merge gate 3 checked · 1 passed · 0 merged by it · 0 stopped · 2 unread');
            expect(notes()).toEqual(["Couldn't read the gate's reasons for Alpha, Gamma."]);
            expect($('.resultsGateBox').hidden).toBe(false);
        });

        it('lists rules, then waits, then failures, with the count and the repos of each', async () => {
            await show(everything());
            expect($('.resultsReasons h3').textContent).toBe("Why runs didn't merge on their own");
            expect(reasons()).toEqual([
                ['1', 'A file on the never list', 'Alpha 1'],
                ['6', 'The gate was only reporting', 'Alpha 4 · Beta 2'],
                ['4', 'The entry asked to be held', 'Beta 4'],
                ['2', 'Merged nothing', 'Alpha 1 · Beta 1'],
                ['1', 'Ended in an error', 'Alpha 1'],
                ['1', 'Was cancelled', 'Beta 1'],
            ]);
            const kinds = all('.resultsReason').map((n) => n.className.split('--')[1]);
            expect(kinds).toEqual(['rule', 'waited', 'waited', 'failed', 'failed', 'failed']);
        });

        it('names the repo with the most runs first', async () => {
            await show({ Alpha: [asked()], Beta: [asked(), asked()] });
            expect(reasons()).toEqual([['3', 'The entry asked to be held', 'Beta 2 · Alpha 1']]);
        });

        it('says every run merged only once there are runs and all are in', async () => {
            const empty = () => $('.resultsReasons > p');
            targets = [ALPHA, BETA];
            view.render();
            await settle('me/Alpha', answer('me/Alpha', { merged: 3 }));
            expect(empty().textContent).toBe('Reading runs…');
            await settle('me/Beta', answer('me/Beta', { merged: 1 }));
            expect(empty().textContent).toBe('Every run merged on its own.');
            await show({ Alpha: [] });
            expect(empty().textContent).toBe('No runs to show.');
            await show({ Alpha: [asked()] });
            expect(empty().hidden).toBe(true);
        });

        it('opens a reason on the run behind it, with the gate\'s own sentence', async () => {
            await show({ Alpha: [run([gated('held', { reasons: [NEVER] })])] });
            const btn = reasonBtn('A file on the never list');
            expect(btn.getAttribute('aria-expanded')).toBe('false');
            expect(opened('A file on the never list')).toEqual([]);
            btn.click();
            expect(btn.getAttribute('aria-expanded')).toBe('true');
            const [only] = opened('A file on the never list');
            expect(Array.from(only.querySelectorAll('p'), (n) => n.textContent)).toEqual(['thing 1', 'Alpha · Dec 26', NEVER]);
            const link = only.querySelector('a');
            expect([link.textContent, link.href, link.target, link.rel])
                .toEqual(['PR 1 ↗', 'https://github.com/me/x/pull/1', '_blank', 'noopener']);
            btn.click();
            expect(btn.getAttribute('aria-expanded')).toBe('false');
            expect(only.closest('[hidden]')).not.toBe(null);
        });

        it('links to the run when it opened no pull request', async () => {
            await show({ Alpha: [run([])] });
            reasonBtn('Merged nothing').click();
            const [only] = opened('Merged nothing');
            expect(only.querySelector('p').textContent).toBe('No pull request');
            expect(only.querySelector('a').textContent).toBe('Run ↗');
            expect(only.querySelector('a').href).toBe('https://github.com/me/x/actions/runs/1');
        });

        it('lists a run that broke two rules under both, and counts it once', async () => {
            const moved = '`src/a.js` is deleted.';
            await show({ Alpha: [run([gated('held', { reasons: [NEVER, moved] })])] });
            expect(tiles()).toEqual(['0', '0', '1', '0']);
            [['A file on the never list', NEVER], ['Deletes or moves a file', moved]].forEach(([label, sentence]) => {
                reasonBtn(label).click();
                expect(opened(label)).toHaveLength(1);
                expect(opened(label)[0].querySelector('.resultsRunRule').textContent).toBe(sentence);
            });
        });

        it('shows the ten newest first, then all of them', async () => {
            const at = (i) => ({ ended_at: '2026-12-' + String(i + 1).padStart(2, '0') + 'T12:00:00Z' });
            await show({
                Alpha: times(12, (i) => run([pull({ asked_hold: true, title: 'a' + i })], at(i * 2))),
                Beta: times(11, (i) => run([pull({ asked_hold: true, title: 'b' + i })], at(i * 2 + 1))),
            });
            const label = 'The entry asked to be held';
            reasonBtn(label).click();
            const titles = () => opened(label).map((n) => n.querySelector('p').textContent);
            expect(titles()).toEqual(['a11', 'b10', 'a10', 'b9', 'a9', 'b8', 'a8', 'b7', 'a7', 'b6']);
            const more = $('.resultsReasonBody > button');
            expect(more.textContent).toBe('Show all 23');
            more.focus();
            more.click();
            expect(titles()).toHaveLength(23);
            expect(titles()[22]).toBe('a0');
            expect(more.hidden).toBe(true);
            expect(document.activeElement).toBe(opened(label)[10].querySelector('a'));
        });

        it('has no "Show all" for ten runs', async () => {
            await show({ Alpha: times(10, asked) });
            reasonBtn('The entry asked to be held').click();
            expect(opened('The entry asked to be held')).toHaveLength(10);
            expect($('.resultsReasonBody > button').hidden).toBe(true);
        });

        it('draws no link to another host', async () => {
            const url = ['https://github.com.evil.example/me/x/pull/1', 'javascript:alert(1)', 'http://github.com/me/x/pull/1'];
            await show({ Alpha: [...url.map((u) => run([pull({ asked_hold: true, url: u })])), run([], { url: url[0] })] });
            reasonBtn('The entry asked to be held').click();
            reasonBtn('Merged nothing').click();
            expect(all('.resultsRun')).toHaveLength(4);
            expect(all('.resultsReasons a')).toEqual([]);
        });

        it('shows text that looks like HTML as it is', async () => {
            const title = '<img src=x onerror=alert(1)> & <b>bold</b>';
            const sentence = '`<script>x</script>` is on the never list.';
            await show({ Alpha: [run([Object.assign(gated('held', { reasons: [sentence] }), { title: '[Claude] feature: ' + title })])] });
            reasonBtn('A file on the never list').click();
            const [only] = opened('A file on the never list');
            expect(only.querySelector('.resultsRunTitle').textContent).toBe(title);
            expect(only.querySelector('.resultsRunRule').textContent).toBe(sentence);
            expect(only.querySelector('img, b, script')).toBe(null);
        });

        it('keeps an open row, and the focus in it, when an answer arrives, and closes it on a new range', async () => {
            const label = 'The entry asked to be held';
            targets = [ALPHA, BETA];
            view.render();
            await settle('me/Alpha', answer('me/Alpha', {}, { runs: [asked()] }));
            reasonBtn(label).click();
            const link = opened(label)[0].querySelector('a');
            link.focus();
            // Another reason comes in above it, and a newer run above the one in it.
            await settle('me/Beta', answer('me/Beta', {}, {
                runs: [reporting(), reporting(), reporting(), run([pull({ asked_hold: true })], { ended_at: '2026-12-27T12:00:00Z' })],
            }));
            expect(reasons().map((r) => r[0])).toEqual(['3', '2']);
            expect(reasonBtn(label).getAttribute('aria-expanded')).toBe('true');
            expect(opened(label)).toHaveLength(2);
            expect(opened(label)[1].contains(link)).toBe(true);
            expect(document.activeElement).toBe(link);

            rangeBtn('30 days').click();
            await settle('me/Alpha', answer('me/Alpha', {}, { runs: [asked()] }));
            expect(reasonBtn(label).getAttribute('aria-expanded')).toBe('false');
        });
    });

    describe('the targets', () => {
        it('offers to link a repo when there is none', () => {
            targets = [];
            view.render();
            expect($('.resultsEmpty').hidden).toBe(false);
            expect($('.resultsReasons').hidden).toBe(true);
            expect($('.resultsGateBox').hidden).toBe(true);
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
        $('drawerStreamBtn').click();
        $(id).click();
        expect(shown()).toBe('results');
        expect(document.body.dataset.view).toBe('results');
        expect(localStorage.getItem('todoapp_active_view')).toBe('results');
        ['viewPillResults', 'mobileTabResults'].forEach((other) => {
            expect($(other).classList.contains('active')).toBe(true);
            expect($(other).getAttribute('aria-pressed')).toBe('true');
        });
        expect($('descDetailPane').hidden).toBe(true);
        $('drawerStreamBtn').click();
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
