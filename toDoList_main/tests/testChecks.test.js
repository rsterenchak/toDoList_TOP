import { vi } from 'vitest';
import { readStanding } from '../src/repoStanding.js';

// testChecks.js: the merged changes that have checks to try by hand, the build that
// holds each, the marks set on them, and how those are kept on the device and sent to
// Supabase's `test_checks`. The stubbed client keeps both tables in memory.

const db = vi.hoisted(() => ({}));

vi.mock('../src/supabaseClient.js', () => {
    // Every write waits for `db.gate`, and fails while `db.down` is set.
    async function write(entry, apply) {
        db.writes.push(entry);
        await db.gate;
        if (db.down) return { error: { message: 'offline' } };
        apply();
        return { error: null };
    }
    const byKey = (row) => (r) => r.entry_id === row.entry_id && r.body === row.body;
    return {
        supabase: {
            auth: { getSession: () => Promise.resolve({ data: { session: db.session } }) },
            from: (table) => ({
                select: () => ({
                    order: () => {
                        db.reads.push(table);
                        if (db.down) return Promise.reject(new Error('offline'));
                        if (!db[table]) return Promise.resolve({ data: null, error: { code: '42P01', message: 'relation does not exist' } });
                        const data = JSON.parse(JSON.stringify(db[table]));
                        return db.readGate.then(() => ({ data, error: null }));
                    },
                }),
                upsert: (row, options) => write({ row, options }, () => {
                    const known = db.test_checks.find(byKey(row));
                    if (known) Object.assign(known, row);
                    else db.test_checks.push({ id: 'new-' + db.test_checks.length, ...row });
                }),
                update: (values) => ({
                    eq: (column, id) => write({ values, column, id }, () => {
                        Object.assign(db.test_checks.find((r) => r.id === id), values);
                    }),
                }),
            }),
            channel: () => {
                db.channels += 1;
                const channel = {
                    on: (type, filter, fn) => { db.pushes[filter.table] = fn; return channel; },
                    subscribe: (fn) => { db.status = fn; return channel; },
                };
                return channel;
            },
        },
    };
});

const REPO = 'owner/app';
const listened = [];
let mod;

// A fresh copy of the module over the same localStorage, as after a reload.
async function reload() {
    listened.splice(0).forEach(([target, type, fn]) => target.removeEventListener(type, fn));
    vi.resetModules();
    mod = await import('../src/testChecks.js');
}

async function flush() {
    for (let i = 0; i < 60; i++) await Promise.resolve();
}

function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
}

function task(title, shippedAt, checks, extra = {}) {
    const lines = ['- [x] ' + title];
    if (checks.length) lines.push('  - Try by hand:', ...checks.map((c) => '    - ' + c));
    (extra.replaces || []).forEach((t) => lines.push('  - Replaces checks of: ' + t));
    return {
        item: { id: 'todo-' + title, tit: title, desc: lines.join('\n'), entryId: 'entry-' + title, shippedAt },
        project: extra.project || 'App',
        repo: extra.repo || REPO,
    };
}

const day = (n) => new Date(Date.UTC(2026, 11, n)).toISOString();
const build = (n, committed, extra) => ({ repo: REPO, build: String(n), commit_sha: 'c' + n, committed_at: committed, entry_ids: [], uploaded_at: committed, ...extra });
const titles = (changes) => changes.map((c) => c.title);

beforeEach(async () => {
    localStorage.clear();
    Object.assign(db, {
        session: { user: { id: 'user-1' } }, test_checks: [], app_builds: [], writes: [], reads: [], pushes: {}, status: null,
        channels: 0, down: false, gate: Promise.resolve(), readGate: Promise.resolve(),
    });
    [window, document].forEach((target) => {
        const add = target.addEventListener.bind(target);
        vi.spyOn(target, 'addEventListener').mockImplementation((type, fn, options) => {
            listened.push([target, type, fn]);
            add(type, fn, options);
        });
    });
    await reload();
});

afterEach(() => { vi.restoreAllMocks(); });

describe('the changes', () => {
    test('come by project in the order given, then oldest first, without those that have no checks', () => {
        const changes = mod.listChanges([
            task('B2', day(5), ['x'], { project: 'B' }),
            task('A2', day(4), ['x'], { project: 'A' }),
            task('B1', day(3), ['x'], { project: 'B' }),
            task('A0', null, ['x'], { project: 'A' }),
            task('None', day(1), [], { project: 'A' }),
        ]);
        expect(titles(changes)).toEqual(['B1', 'B2', 'A0', 'A2']);
    });

    test('carry their checks in the entry’s order with what is known of each', async () => {
        db.test_checks = [
            { id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'two', result: 'fails', note: 'n', build: '7', handled_at: day(9), marked_at: day(8) },
        ];
        await mod.loadTestChecks();
        const [change] = mod.listChanges([task('A', day(1), ['one', 'two'])]);
        expect(change).toMatchObject({ title: 'A', project: 'App', repo: REPO, build: null, waitsForBuild: false, testableSince: day(1), replaces: [] });
        expect(change.checks).toEqual([
            expect.objectContaining({ body: 'one', result: null, note: '', build: null, handledAt: null }),
            expect.objectContaining({ body: 'two', result: 'fails', note: 'n', build: '7', handledAt: day(9) }),
        ]);
    });

    test('rows without an entry join as changes, one per repo and title', async () => {
        db.test_checks = [
            { id: '2', repo: REPO, entry_id: null, title: 'Widget', body: 'second', created_at: day(3) },
            { id: '1', repo: 'Owner/App', entry_id: null, title: 'Widget', body: 'first', created_at: day(2) },
            { id: '3', repo: 'owner/other', entry_id: null, title: null, body: 'alone', created_at: day(1) },
        ];
        await mod.loadTestChecks();
        const changes = mod.listChanges([task('A', day(1), ['x']), task('Z', day(9), ['x'], { replaces: ['Nothing'] })]);
        expect(changes.map((c) => [c.title, c.project, c.checks.map((k) => k.body)])).toEqual([
            ['A', 'App', ['x']], ['Widget', 'App', ['first', 'second']], ['Z', 'App', ['x']], [null, null, ['alone']],
        ]);
        expect(changes[1]).toMatchObject({ entryId: null, testableSince: day(3) });
    });
});

describe('builds', () => {
    async function read(builds, ...tasks) {
        db.app_builds = builds;
        await mod.loadTestChecks();
        return mod.listChanges(tasks);
    }

    test('a repo without builds never waits', async () => {
        const [change] = await read([build(1, day(1), { repo: 'owner/other' })], task('A', day(5), ['x']));
        expect(change).toMatchObject({ build: null, waitsForBuild: false, testableSince: day(5) });
    });

    test('a change waits until a build holds it', async () => {
        const [change] = await read([build(1, day(4))], task('A', day(5), ['x']));
        expect(change).toMatchObject({ build: null, waitsForBuild: true, testableSince: null });
    });

    test('a build holds a change by its entry id, or by a later commit', async () => {
        const [named, later] = await read(
            [build(1, day(2), { entry_ids: ['entry-Named'] }), build(2, day(6))],
            task('Named', day(8), ['x'], { project: 'N' }), task('Later', day(5), ['x'], { project: 'L' }),
        );
        expect(named).toMatchObject({ build: '1', waitsForBuild: false });
        expect(later).toMatchObject({ build: '2', waitsForBuild: false });
    });

    test('shows the newest build that holds it, and since when the first one could be tried', async () => {
        const [change] = await read(
            [build(3, day(8), { uploaded_at: day(9) }), build(1, day(1)), build(2, day(6), { uploaded_at: day(7) })],
            task('A', day(5), ['x']),
        );
        expect(change).toMatchObject({ build: '3', testableSince: day(7) });
    });

    test('only an entry id holds a task without a shipped date', async () => {
        const changes = await read([build(1, day(6), { entry_ids: ['entry-Named'] })], task('Named', null, ['x']), task('Old', null, ['x']));
        expect(changes.map((c) => c.waitsForBuild)).toEqual([false, true]);
    });

    test('a row without an entry is held by a commit later than its own date', async () => {
        db.test_checks = [
            { id: '1', repo: REPO, entry_id: null, title: 'In', body: 'x', created_at: day(5) },
            { id: '2', repo: REPO, entry_id: null, title: 'Out', body: 'x', created_at: day(7) },
        ];
        const changes = await read([build(1, day(6))]);
        expect(changes.map((c) => [c.title, c.build, c.waitsForBuild])).toEqual([['In', '1', false], ['Out', null, true]]);
    });
});

describe('replaced changes', () => {
    test('a later task in the same repo hides the change it names and lists its task', () => {
        const old = task('Old', day(1), ['x']);
        const changes = mod.listChanges([old, task('New', day(2), ['y'], { replaces: ['Old'] })]);
        expect(titles(changes)).toEqual(['New']);
        expect(changes[0].replaces).toEqual([old]);
    });

    test('an earlier task, or one of another repo, hides nothing', () => {
        const changes = mod.listChanges([
            task('Before', day(1), ['y'], { replaces: ['Old'] }),
            task('Old', day(2), ['x']),
            task('Elsewhere', day(3), ['y'], { replaces: ['Old'], repo: 'owner/other' }),
        ]);
        expect(titles(changes)).toEqual(['Before', 'Old', 'Elsewhere']);
    });

    test('a task that replaces a replacement also lists what that one had replaced', () => {
        const a = task('A', day(1), ['x']);
        const b = task('B', day(2), ['x'], { replaces: ['A'] });
        const changes = mod.listChanges([task('C', day(3), ['x'], { replaces: ['B'] }), b, a]);
        expect(titles(changes)).toEqual(['C']);
        expect(changes[0].replaces).toEqual([b, a]);
    });
});

describe('one repo', () => {
    test('has the checks Testing lists for it, without a change that only rows made and that passed', async () => {
        const row = (id, title, body, result) => ({ id, repo: 'Owner/App', entry_id: null, title, body, result, created_at: day(2) });
        db.test_checks = [row('1', 'Passed', 'p', 'works'), row('2', 'Open', 'o1', 'works'), row('3', 'Open', 'o2', null), row('4', 'Broken', 'b', 'fails')];
        await mod.loadTestChecks();
        const tasks = [task('A', day(1), ['x']), task('B', day(1), ['y'], { repo: 'owner/other' })];
        const bodies = (repo) => mod.listRepoChecks(tasks, repo).map((c) => c.body).sort();
        expect(bodies(REPO)).toEqual(['b', 'o1', 'o2', 'x']);
        expect(bodies('owner/other')).toEqual(['y']);
    });

    test('has its own builds', async () => {
        db.app_builds = [build(1, day(1)), build(2, day(2), { repo: 'owner/other' }), build(3, day(3), { repo: 'Owner/App' })];
        await mod.loadTestChecks();
        expect(mod.listRepoBuilds(REPO).map((b) => b.build)).toEqual(['1', '3']);
    });
});

describe('the history', () => {
    test('holds the marks of no listed change, newest first', async () => {
        const row = (id, title, body, result, marked) => ({ id, repo: REPO, entry_id: 'entry-' + title, title, body, result, note: 'n' + id, build: id, marked_at: marked });
        db.test_checks = [
            row('1', 'Gone', 'x', 'works', day(3)), row('2', 'Gone', 'y', 'skipped', day(5)), row('3', 'Gone', 'z', null, null),
            row('4', 'Here', 'x', 'works', day(6)), row('5', 'Here', 'reworded since', 'fails', day(4)),
        ];
        await mod.loadTestChecks();
        const history = mod.listHistory(mod.listChanges([task('Here', day(1), ['x'])]));
        expect(history.map((h) => h.body)).toEqual(['y', 'reworded since', 'x']);
        expect(history[0]).toMatchObject({ title: 'Gone', repo: REPO, result: 'skipped', note: 'n2', build: '2', markedAt: day(5) });
    });
});

describe('saving a mark', () => {
    const tasks = [task('A', day(1), ['one', 'two'])];
    const mark = (fields, index = 0) => {
        const [change] = mod.listChanges(tasks);
        return mod.saveMark(change, change.checks[index], fields);
    };
    const check = (index = 0) => mod.listChanges(tasks)[0].checks[index];

    test('is on the device at once and then upserted on the unique key', async () => {
        db.app_builds = [build(4, day(3))];
        await mod.loadTestChecks();
        const saved = mark({ result: 'fails', note: 'jumps' });
        expect(check()).toMatchObject({ result: 'fails', note: 'jumps', build: '4' });
        expect(mod.hasWaitingMarks()).toBe(true);
        await saved;
        expect(db.writes).toEqual([{
            row: {
                user_id: 'user-1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'fails', note: 'jumps',
                build: '4', marked_at: expect.any(String), tested_on: 'phone', handled_at: null,
            },
            options: { onConflict: 'user_id,entry_id,body' },
        }]);
        expect(mod.hasWaitingMarks()).toBe(false);
        expect(check()).toMatchObject({ result: 'fails', note: 'jumps' });
    });

    test('goes by id for a check without an entry', async () => {
        db.test_checks = [{ id: 'row-1', repo: REPO, entry_id: null, title: 'Widget', body: 'x', result: null, note: '', created_at: day(1) }];
        await mod.loadTestChecks();
        const [change] = mod.listChanges([]);
        await mod.saveMark(change, change.checks[0], { result: 'works' });
        expect(db.writes).toEqual([{ values: { result: 'works', note: '', build: null, marked_at: expect.any(String), tested_on: 'phone', handled_at: null }, column: 'id', id: 'row-1' }]);
        expect(mod.listChanges([])[0].checks[0].result).toBe('works');
    });

    test('a null result takes the mark back', async () => {
        await mark({ result: 'works', note: 'fine' });
        await mark({ result: null });
        expect(db.test_checks).toEqual([expect.objectContaining({ result: null, note: 'fine', build: null, marked_at: null })]);
        expect(check().result).toBe(null);
        expect(mod.listHistory([])).toEqual([]);
    });

    test('a note alone keeps handled_at, a new result clears it', async () => {
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'fails', note: '', build: '2', marked_at: day(2), handled_at: day(3) }];
        await mod.loadTestChecks();
        await mark({ note: 'more' });
        expect(db.writes[0].row).not.toHaveProperty('handled_at');
        expect(db.test_checks[0]).toMatchObject({ note: 'more', result: 'fails', build: '2', marked_at: day(2), handled_at: day(3) });
        expect(check().handledAt).toBe(day(3));
        await mark({ result: 'works' });
        expect(db.test_checks[0]).toMatchObject({ result: 'works', note: 'more', handled_at: null });
        expect(check().handledAt).toBe(null);
    });

    test('restoreMark puts back everything a check had before a mark', async () => {
        const before = { result: 'fails', note: 'jumps', build: '2', marked_at: day(2), handled_at: day(3) };
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', ...before }];
        await mod.loadTestChecks();
        const change = mod.listChanges(tasks)[0];
        await mod.saveMark(change, change.checks[0], { result: 'works', note: '' });
        expect(db.test_checks[0]).toMatchObject({ result: 'works', note: '', handled_at: null });
        await mod.restoreMark(change, change.checks[0]);
        expect(db.test_checks[0]).toMatchObject(before);
        expect(check()).toEqual(change.checks[0]);
    });

    test('a new result says it was tried on the phone, a take-back clears that, and a restore puts it back', async () => {
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'works', tested_on: 'simulator' }];
        await mod.loadTestChecks();
        const change = mod.listChanges(tasks)[0];
        expect(change.checks.map((c) => c.testedOn)).toEqual(['simulator', null]);

        await mark({ note: 'a note alone' });
        expect(db.test_checks[0].tested_on).toBe('simulator');
        await mark({ result: 'fails' });
        expect(db.test_checks[0].tested_on).toBe('phone');
        expect(check().testedOn).toBe('phone');
        await mark({ result: null });
        expect(db.test_checks[0].tested_on).toBe(null);
        await mod.restoreMark(change, change.checks[0]);
        expect(db.test_checks[0].tested_on).toBe('simulator');
        expect(check().testedOn).toBe('simulator');
    });

    test('Works on a simulator\'s pass makes it the phone\'s, for the repo standing too, and a restore puts the old row back', async () => {
        const before = { result: 'works', note: 'ran', build: '2', marked_at: day(2), tested_on: 'simulator', handled_at: null };
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', ...before }];
        db.app_builds = [build(4, day(3))];
        await mod.loadTestChecks();
        const change = mod.listChanges(tasks)[0];
        const shares = () => readStanding({
            runs: [], ready: 0, waiting: [], heldWeek: null, shipped: [], builds: [], checks: mod.listRepoChecks(tasks, REPO), reviewCount: 0,
        }, Date.now()).tested.shares;
        expect(shares()).toMatchObject({ phone: 0, simulator: 1 });

        const pressedAt = Date.now();
        await mark({ result: 'works', note: '' });
        expect(db.test_checks[0]).toMatchObject({ result: 'works', note: '', build: '4', tested_on: 'phone' });
        expect(Date.parse(db.test_checks[0].marked_at)).toBeGreaterThanOrEqual(pressedAt);
        expect(shares()).toMatchObject({ phone: 1, simulator: 0 });

        await mod.restoreMark(change, change.checks[0]);
        expect(db.test_checks[0]).toMatchObject(before);
        expect(shares()).toMatchObject({ phone: 0, simulator: 1 });
    });

    test('Works on the phone\'s own pass keeps its build and time', async () => {
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'works', build: '2', marked_at: day(2), tested_on: 'phone' }];
        await mod.loadTestChecks();
        await mark({ result: 'works' });
        expect(db.test_checks[0]).toMatchObject({ build: '2', marked_at: day(2), tested_on: 'phone' });
    });

    test('a note after a new result that was not sent yet still clears handled_at', async () => {
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'fails', handled_at: day(3) }];
        await mod.loadTestChecks();
        db.down = true;
        await mark({ result: 'works' });
        db.down = false;
        await mark({ note: 'n' });
        expect(db.test_checks[0]).toMatchObject({ result: 'works', note: 'n', handled_at: null });
    });

    test('two quick marks on one check go out one after another, and the last wins', async () => {
        const gate = deferred();
        db.gate = gate.promise;
        const first = mark({ result: 'works' });
        await flush();
        const second = mark({ result: 'fails' });
        await flush();
        expect(db.writes.map((w) => w.row.result)).toEqual(['works']);
        gate.resolve();
        await Promise.all([first, second]);
        expect(db.writes.map((w) => w.row.result)).toEqual(['works', 'fails']);
        expect(db.test_checks).toHaveLength(1);
        expect(db.test_checks[0].result).toBe('fails');
        expect(check().result).toBe('fails');
        expect(mod.hasWaitingMarks()).toBe(false);
    });

    test('a read that started before the mark was sent does not bring the old row back', async () => {
        const gate = deferred();
        db.readGate = gate.promise;
        const load = mod.loadTestChecks();
        await flush();
        await mark({ result: 'works' });
        db.readGate = Promise.resolve();
        gate.resolve();
        await load;
        expect(check().result).toBe('works');
    });
});

describe('without a connection', () => {
    const tasks = [task('A', day(1), ['one'])];
    const save = (result) => {
        const [change] = mod.listChanges(tasks);
        return mod.saveMark(change, change.checks[0], { result });
    };
    const result = () => mod.listChanges(tasks)[0].checks[0].result;

    test('a mark survives a reload, outranks the row and is sent on the next load', async () => {
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'works' }];
        await mod.loadTestChecks();
        db.down = true;
        await save('fails');
        await reload();
        expect(result()).toBe('fails');
        expect(mod.hasWaitingMarks()).toBe(true);
        await mod.loadTestChecks();
        expect(result()).toBe('fails');
        db.down = false;
        await mod.loadTestChecks();
        expect(db.test_checks[0].result).toBe('fails');
        expect(mod.hasWaitingMarks()).toBe(false);
    });

    test.each([['online', window], ['visibilitychange', document]])('a waiting mark is tried again on %s', async (type, target) => {
        db.down = true;
        mod.startTestChecks();
        await save('works');
        db.down = false;
        target.dispatchEvent(new Event(type));
        await vi.waitFor(() => expect(mod.hasWaitingMarks()).toBe(false));
        expect(db.test_checks[0].result).toBe('works');
        // With nothing left to do, coming back asks for nothing.
        await flush();
        const reads = db.reads.length;
        target.dispatchEvent(new Event(type));
        await flush();
        expect(db.reads).toHaveLength(reads);
    });

    test('a missing table keeps what is known and leaves the other one read', async () => {
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'works' }];
        await mod.loadTestChecks();
        db.test_checks = undefined;
        db.app_builds = [build(9, day(5))];
        await expect(mod.loadTestChecks()).resolves.toBeUndefined();
        expect(mod.listChanges(tasks)[0]).toMatchObject({ build: '9', checks: [{ result: 'works' }] });
    });

    test('a read that never answers counts as failed and lets the next one through', async () => {
        vi.useFakeTimers();
        try {
            db.readGate = new Promise(() => {});
            const load = mod.loadTestChecks();
            await vi.advanceTimersByTimeAsync(8000);
            await load;
            db.readGate = Promise.resolve();
            db.app_builds = [build(9, day(5))];
            await mod.loadTestChecks();
            expect(mod.listChanges(tasks)[0].build).toBe('9');
        } finally {
            vi.useRealTimers();
        }
    });

    test('nothing is read or sent without an account', async () => {
        db.session = null;
        await save('works');
        await mod.loadTestChecks();
        localStorage.setItem('todoapp_accessMode', 'local');
        db.session = { user: { id: 'user-1' } };
        mod.startTestChecks();
        await mod.loadTestChecks();
        expect([db.reads, db.writes, db.channels]).toEqual([[], [], 0]);
        expect(result()).toBe('works');
    });
});

describe('staying current', () => {
    const tasks = [task('A', day(1), ['one'])];

    test('listeners hear of new marks, new builds and a mark that was sent, and of nothing else', async () => {
        const heard = vi.fn();
        const stop = mod.onTestChecksChange(heard);
        await mod.loadTestChecks();
        expect(heard).not.toHaveBeenCalled();
        db.app_builds = [build(1, day(2))];
        await mod.loadTestChecks();
        expect(heard).toHaveBeenCalledTimes(1);
        const [change] = mod.listChanges(tasks);
        const saved = mod.saveMark(change, change.checks[0], { result: 'works' });
        expect(heard).toHaveBeenCalledTimes(2);
        await saved;
        expect(heard).toHaveBeenCalledTimes(3);
        stop();
        db.app_builds = [];
        await mod.loadTestChecks();
        expect(heard).toHaveBeenCalledTimes(3);
    });

    test('a push on either table reads again, and so does a connection that came back', async () => {
        mod.startTestChecks();
        mod.startTestChecks();
        expect(db.channels).toBe(1);
        db.status('SUBSCRIBED');
        await flush();
        expect(db.reads).toEqual(['test_checks', 'app_builds']);
        db.test_checks = [{ id: '1', repo: REPO, entry_id: 'entry-A', title: 'A', body: 'one', result: 'works' }];
        db.pushes.test_checks({});
        await flush();
        expect(mod.listChanges(tasks)[0].checks[0].result).toBe('works');
        db.app_builds = [build(3, day(2))];
        db.pushes.app_builds({});
        await flush();
        expect(mod.listChanges(tasks)[0].build).toBe('3');
        db.status('CHANNEL_ERROR');
        db.app_builds.push(build(4, day(3)));
        db.status('SUBSCRIBED');
        await flush();
        expect(mod.listChanges(tasks)[0].build).toBe('4');
        const reads = db.reads.length;
        db.status('SUBSCRIBED');
        await flush();
        expect(db.reads).toHaveLength(reads);
    });
});
