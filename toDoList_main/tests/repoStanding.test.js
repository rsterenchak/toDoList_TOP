import { readStanding } from '../src/repoStanding.js';

// readStanding(): each of the five facts about a repo, and what each says with nothing to tell.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Early afternoon wherever the tests run, so "today" holds the hours before it.
const NOW = new Date(2027, 0, 1, 14, 0).getTime();
const ago = (ms) => new Date(NOW - ms).toISOString();
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

const EMPTY = { runs: [], ready: 0, waiting: [], shipped: [], builds: [], checks: [], reviewCount: 0, shape: null };
const read = (over) => readStanding({ ...EMPTY, ...over }, NOW);
// A fact as it is read on the page.
const words = (fact) => [[fact.figure, fact.detail].filter(Boolean).join(' '), fact.tail].filter(Boolean).join(' · ');
const shipped = (tit, before, entryId = 'e-' + tit) => ({ tit, entryId, shippedAt: ago(before) });

describe('now', () => {
    const run = (title, running, before) => ({ title, running, startedAt: NOW - before });

    test('names the run that is going, for how long, and what is ready', () => {
        const { now } = read({ runs: [run('Waits', false, 9 * MINUTE), run('Fix it', true, 4 * MINUTE)], ready: 2 });
        expect(words(now)).toBe('Running Fix it · 4m · 2 ready');
        expect(now).toMatchObject({ label: 'Now', state: 'running', title: 'Fix it' });
    });

    test('says Queued the same way while nothing is running yet', () => {
        const { now } = read({ runs: [run('Waits', false, 9 * MINUTE)], ready: 0 });
        expect(words(now)).toBe('Queued Waits · 9m · 0 ready');
        expect(now.state).toBe('queued');
    });

    test('says so with nothing in flight, and leaves out a ready count that is not known', () => {
        expect(words(read({ ready: 3 }).now)).toBe('Nothing running · 3 ready');
        expect(words(read({ ready: null }).now)).toBe('Nothing running');
        expect(words(read({ runs: [{ title: 'Run in progress', running: true }], ready: null }).now)).toBe('Running Run in progress');
    });
});

describe('held', () => {
    const entry = (phase, before) => ({ phase, endedAt: ago(before) });

    test('counts the held ones in amber with the age of the oldest, then the stuck ones', () => {
        const { held } = read({ waiting: [entry('held', 20 * MINUTE), entry('stuck', 9 * DAY), entry('held', 3 * HOUR + 5 * MINUTE)] });
        expect(words(held)).toBe('2 held · oldest 3 h · 1 stuck');
        expect(held.tone).toBe('amber');
    });

    test.each([
        [10 * 1000, '1 min'], [59 * MINUTE, '59 min'], [HOUR, '1 h'], [47 * HOUR, '47 h'], [2 * DAY, '2 days'],
    ])('says an age of %d ms as %s', (age, text) => {
        expect(read({ waiting: [entry('held', age)] }).held.detail).toBe('held · oldest ' + text);
    });

    test('has no age without a time, and no amber at zero', () => {
        expect(words(read({ waiting: [{ phase: 'held' }] }).held)).toBe('1 held');
        expect(read({}).held).toMatchObject({ figure: '0', detail: 'held', tail: '', tone: '' });
        expect(read({ waiting: [entry('stuck', HOUR)] }).held).toMatchObject({ figure: '0', tail: '1 stuck', tone: '' });
    });
});

describe('the week of the held fact', () => {
    const week = (over) => ({
        merged: 13, held: 15, failed: 0, share: 15 / 28, days: [{ merged: 13, held: 15 }], medianWaitMs: 3 * MINUTE, longestWaitMs: HOUR, ...over,
    });
    const held = (over, waiting = []) => read({ heldWeek: week(over), waiting }).held;

    test('is null until it is known', () => {
        expect(read({}).held.week).toBeNull();
    });

    test('says the share, the runs and the waits, beside what is held now', () => {
        const fact = held({}, [{ phase: 'held', endedAt: ago(3 * HOUR) }]);
        expect(words(fact)).toBe('1 held · oldest 3 h');
        expect(fact.week).toEqual({
            figure: '54%', unit: 'held first', runs: '15 of 28 runs', waits: 'waited 3 min, longest 1 h', days: [{ merged: 13, held: 15 }],
        });
        expect(words(held())).toBe('0 held');
    });

    test('has no waits while every held one is open', () => {
        const out = held({ merged: 0, held: 1, share: 1, medianWaitMs: null, longestWaitMs: null }).week;
        expect(out).toMatchObject({ figure: '100%', runs: '1 of 1 run', waits: '' });
    });

    test.each([[0, 'No runs this week'], [1, '1 run failed'], [3, '3 runs failed']])('with no share and %d failed says %s', (failed, figure) => {
        expect(held({ merged: 0, held: 0, failed, share: null }).week).toEqual({ figure, unit: '', runs: '', waits: '', days: [] });
    });
});

describe('merged', () => {
    test('counts the last 24 hours, with the time and title of the newest', () => {
        const { merged } = read({ shipped: [shipped('Older', 30 * HOUR), shipped('New', 2 * HOUR), shipped('Edge', DAY)] });
        expect(words(merged)).toBe('2 in 24 h · last ' + clock(ago(2 * HOUR)));
        expect(merged.title).toBe('New');
    });

    test('gives the date of one from before today', () => {
        expect(words(read({ shipped: [shipped('Old', 3 * DAY)] }).merged)).toBe('0 in 24 h · last ' + day(ago(3 * DAY)));
    });

    test('says None yet with nothing shipped', () => {
        expect(words(read({}).merged)).toBe('None yet');
    });
});

describe('build', () => {
    const build = (n, committed, entryIds = []) => ({
        build: String(n), committed_at: ago(committed), uploaded_at: ago(committed - 10 * MINUTE), entry_ids: entryIds,
    });

    test('is the one from the newest commit, which holds every merge', () => {
        const fact = read({ builds: [build(67, 9 * HOUR), build(68, 2 * HOUR), build(66, DAY)], shipped: [shipped('A', 3 * HOUR)] }).build;
        expect(words(fact)).toBe('68 ' + clock(ago(2 * HOUR - 10 * MINUTE)) + ' · holds every merge');
        expect(fact).toMatchObject({ label: 'Build', tailTone: '' });
    });

    test('counts in amber what merged after its commit and is not among its entries', () => {
        const merges = [shipped('Before', 5 * HOUR), shipped('Named', HOUR), shipped('After', HOUR), shipped('Later', MINUTE)];
        const fact = read({ builds: [build(68, 2 * HOUR, ['e-Named'])], shipped: merges }).build;
        expect(fact).toMatchObject({ tail: '2 merged after it', tailTone: 'amber' });
    });

    test('leaves out what only an older build holds', () => {
        const builds = [build(68, 2 * HOUR), build(67, 9 * HOUR, ['e-Older'])];
        const older = shipped('Older', HOUR);
        expect(read({ builds, shipped: [older, shipped('Nowhere', HOUR)] }).build)
            .toMatchObject({ figure: '68', tail: '1 merged after it', tailTone: 'amber' });
        expect(read({ builds, shipped: [older] }).build).toMatchObject({ figure: '68', tail: 'holds every merge', tailTone: '' });
    });

    test.each(['build-pipeline', 'served-from-source'])('is live after each merge for a %s repo without builds', (shape) => {
        expect(read({ shape }).build).toMatchObject({ label: 'Live', figure: 'Live after each merge', tail: '' });
        expect(read({ shape, builds: [build(3, HOUR)] }).build).toMatchObject({ label: 'Build', figure: '3' });
    });

    test.each([null, undefined, 'console'])('is not recorded for shape %s', (shape) => {
        expect(read({ shape }).build).toMatchObject({ label: 'Build', figure: 'No build recorded' });
    });
});

describe('tested', () => {
    const many = (count, check) => Array.from({ length: count }, () => check);

    test('splits the checks by where they passed, and what is left', () => {
        const { tested } = read({ checks: many(20, { result: 'works', testedOn: 'simulator' }).concat(many(20, { result: null })) });
        expect(words(tested)).toBe('0 phone · 20 simulator · 20 not tried');
        expect(tested.shares).toEqual({ phone: 0, simulator: 20, untried: 20, fails: 0 });
    });

    test('counts a pass with no place as the phone, and names failures only above zero', () => {
        const { tested } = read({ checks: [
            { result: 'works', testedOn: 'phone' }, { result: 'works', testedOn: null },
            { result: 'fails', testedOn: 'simulator' }, { result: 'skipped', testedOn: 'phone' },
        ] });
        expect(words(tested)).toBe('2 phone · 0 simulator · 0 not tried · 1 don\'t work');
        expect(tested.tailTone).toBe('danger');
    });

    test('falls back to the merges nobody has reviewed, then to nothing', () => {
        expect(words(read({ reviewCount: 3 }).tested)).toBe('3 merged, not reviewed');
        expect(words(read({ reviewCount: 3, checks: [{ result: 'skipped' }] }).tested)).toBe('3 merged, not reviewed');
        expect(words(read({}).tested)).toBe('Nothing to test');
    });
});
