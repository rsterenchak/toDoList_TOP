import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What inject.js does when the inject_targets read fails: it keeps the last list, saved
// on this device for the user who owns it, says how the read ended, and reads again by
// itself. Every test boots a fresh inject.js against a Supabase whose answers it steers.

const KEY = 'todoapp_injectTargets';
const SECOND = 1000;
const ROWS = [
    { id: 't1', repo: 'me/one', file_path: 'TODO.md' },
    { id: 't2', repo: 'me/two', file_path: 'TODO.md' },
];

let inject;
let answer; // () => the promise a read resolves to
let reads;
let session; // () => the promise getSession resolves to
let listeners;
let heard;
let idleTimers; // what the modules inject.js imports leave running

const good = (rows) => () => Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null });
const refused = () => Promise.resolve({ data: null, error: { code: 'PGRST003' } });
const silent = () => new Promise(() => {});
const signedIn = (id) => () => Promise.resolve({ data: { session: { user: { id }, access_token: 'a' } }, error: null });
const saved = () => JSON.parse(localStorage.getItem(KEY));
const save = (userId, rows) => localStorage.setItem(KEY, JSON.stringify({ userId, rows }));
const repos = () => inject.getCachedTargets().map((t) => t.repo);
const timers = () => vi.getTimerCount() - idleTimers;
const wait = (ms) => vi.advanceTimersByTimeAsync(ms);
const times = (type) => heard.filter((t) => t === type).length;

function setVisibility(value) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
}

function useWorker(fetchFn) {
    localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
    localStorage.setItem('todoapp_injectSharedSecret', 'secret');
    vi.stubGlobal('fetch', vi.fn(fetchFn));
    inject.initInjectConfig();
}

beforeEach(async () => {
    vi.useFakeTimers();
    localStorage.clear();
    answer = good(ROWS);
    session = signedIn('u1');
    reads = 0;
    heard = [];
    listeners = vi.spyOn(document, 'addEventListener');
    vi.resetModules();
    vi.doMock('../src/supabaseClient.js', () => ({
        supabase: {
            auth: { getSession: () => session() },
            from: () => ({ select: () => ({ order: () => { reads += 1; return answer(); } }) }),
        },
    }));
    inject = await import('../src/inject.js');
    idleTimers = vi.getTimerCount();
    ['injectTargetsReadChanged', 'injectTargetsLoaded', 'injectTargetsChanged'].forEach((type) => {
        document.addEventListener(type, () => heard.push(type));
    });
});

// A module lives as long as the page and never unhooks itself.
afterEach(() => {
    listeners.mock.calls.forEach(([type, fn, opts]) => document.removeEventListener(type, fn, opts));
    listeners.mockRestore();
    delete document.visibilityState;
    vi.doUnmock('../src/supabaseClient.js');
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
});

describe('the saved list', () => {
    it('is written by a good read, with the user it belongs to', async () => {
        await inject.loadInjectTargets();
        expect(saved()).toEqual({ userId: 'u1', rows: ROWS });
    });

    it('carries each repo\'s purpose, also when the Worker answers after the read', async () => {
        let reply;
        useWorker(() => new Promise((r) => { reply = r; }));
        await inject.loadInjectTargets();
        expect(saved().rows[0].purpose).toBeUndefined();
        reply({ ok: true, json: async () => ({ repos: [{ repo: 'me/one', purpose: 'assignment' }] }) });
        await wait(0);
        expect(saved().rows.map((r) => r.purpose)).toEqual(['assignment', undefined]);
    });

    it('is emptied by a good read with no rows, so the last deleted repo stays gone', async () => {
        save('u1', ROWS);
        answer = good([]);
        await inject.loadInjectTargets();
        expect(saved()).toEqual({ userId: 'u1', rows: [] });

        answer = refused;
        await inject.loadInjectTargets();
        expect(repos()).toEqual([]);
        expect(inject.targetsLoaded()).toBe(true);
    });

    it('is not written with no user to put on it, or by a failed read', async () => {
        session = () => Promise.resolve({ data: { session: null }, error: null });
        await inject.loadInjectTargets();
        expect(saved()).toBeNull();
        session = signedIn('u2');
        answer = refused;
        await inject.loadInjectTargets();
        expect(saved()).toBeNull();
    });
});

describe('a failed read', () => {
    it.each([
        ['an error', refused],
        ['a throw', () => Promise.reject(new Error('offline'))],
    ])('keeps the list in memory (%s)', async (_, failing) => {
        await inject.loadInjectTargets();
        localStorage.removeItem(KEY);
        answer = failing;
        expect((await inject.loadInjectTargets()).map((t) => t.repo)).toEqual(['me/one', 'me/two']);
        expect(inject.findTargetById('t2').repo).toBe('me/two');
        expect(inject.targetsReadState()).toBe('failed');
    });

    it('takes the saved list when there is none in memory', async () => {
        save('u1', [{ ...ROWS[0], purpose: 'assignment' }]);
        answer = refused;
        await inject.loadInjectTargets();
        expect(repos()).toEqual(['me/one']);
        expect(inject.findTargetById('t1').purpose).toBe('assignment');
        expect(inject.targetsLoaded()).toBe(true);
    });

    it('never shows another user\'s list, saved or in memory', async () => {
        save('u1', ROWS);
        session = signedIn('u2');
        answer = refused;
        await inject.loadInjectTargets();
        expect(repos()).toEqual([]);
        expect(inject.targetsLoaded()).toBe(false);

        session = signedIn('u1');
        answer = good(ROWS);
        await inject.loadInjectTargets();
        session = signedIn('u2');
        answer = refused;
        await inject.loadInjectTargets();
        expect(repos()).toEqual([]);
        expect(inject.targetsLoaded()).toBe(false);
    });

    it('announces the list another user\'s failed read takes away', async () => {
        await inject.loadInjectTargets();
        answer = refused;
        await inject.loadInjectTargets();
        expect(times('injectTargetsReadChanged')).toBe(2);
        session = signedIn('u2');
        await inject.loadInjectTargets();
        await inject.loadInjectTargets();
        expect(repos()).toEqual([]);
        expect(times('injectTargetsReadChanged')).toBe(3);
    });

    it('keeps only the list in memory when the session can\'t be read', async () => {
        save('u1', ROWS);
        session = () => Promise.reject(new Error('offline'));
        answer = refused;
        await inject.loadInjectTargets();
        expect(repos()).toEqual([]);

        session = signedIn('u1');
        answer = good(ROWS);
        await inject.loadInjectTargets();
        session = () => Promise.resolve({ data: { session: null }, error: null });
        answer = refused;
        await inject.loadInjectTargets();
        expect(repos()).toEqual(['me/one', 'me/two']);
    });

    it('is also an empty answer to a read whose session could not be refreshed', async () => {
        await inject.loadInjectTargets();
        session = () => Promise.resolve({ data: { session: null }, error: new Error('auth is down') });
        answer = good([]);
        await inject.loadInjectTargets();
        expect(repos()).toEqual(['me/one', 'me/two']);
        expect(inject.targetsReadState()).toBe('failed');
        expect(saved().rows).toHaveLength(2);
    });

    it.each([
        ['broken text', '{'],
        ['another shape', '{"userId":"u1","rows":"x"}'],
    ])('takes a saved list it can\'t use for none (%s)', async (_, text) => {
        localStorage.setItem(KEY, text);
        answer = refused;
        await inject.loadInjectTargets();
        expect(inject.targetsLoaded()).toBe(false);
    });

    it('gets by without localStorage', async () => {
        vi.stubGlobal('localStorage', {
            getItem: () => { throw new Error('denied'); },
            setItem: () => { throw new Error('denied'); },
        });
        await inject.loadInjectTargets();
        answer = refused;
        await inject.loadInjectTargets();
        expect(repos()).toEqual(['me/one', 'me/two']);
        vi.unstubAllGlobals();
    });

    it('is a read with no answer after 8 seconds', async () => {
        save('u1', ROWS);
        answer = silent;
        inject.loadInjectTargets();
        await wait(8 * SECOND - 1);
        expect(inject.targetsReadState()).toBe('reading');
        await wait(1);
        expect(inject.targetsReadState()).toBe('failed');
        expect(repos()).toEqual(['me/one', 'me/two']);
    });

    it('holds the boot read up for 8 seconds at most when the Worker does not answer', async () => {
        useWorker((url, init) => new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }));
        inject.initInjectTargets();
        await wait(8 * SECOND - 1);
        expect(reads).toBe(0);
        await wait(1);
        expect(reads).toBe(1);
        expect(repos()).toEqual(['me/one', 'me/two']);
    });
});

describe('targetsReadState', () => {
    it('is reading until the first read ends, and is left alone while a later one is out', async () => {
        expect(inject.targetsReadState()).toBe('reading');
        const first = inject.loadInjectTargets();
        expect(inject.targetsReadState()).toBe('reading');
        await first;
        expect(inject.targetsReadState()).toBe('read');

        answer = silent;
        inject.loadInjectTargets();
        await wait(8 * SECOND - 1);
        expect(inject.targetsReadState()).toBe('read');
        await wait(1);
        expect(inject.targetsReadState()).toBe('failed');
    });

    it('announces a change, once the list is in, and nothing else', async () => {
        const seen = [];
        document.addEventListener('injectTargetsReadChanged', () => {
            seen.push([inject.targetsReadState(), repos().length]);
        });
        await inject.loadInjectTargets();
        await inject.loadInjectTargets();
        expect(seen).toEqual([['read', 2]]);
        answer = refused;
        await inject.loadInjectTargets();
        await inject.loadInjectTargets();
        expect(seen).toEqual([['read', 2], ['failed', 2]]);
    });
});

describe('reading again by itself', () => {
    it('waits 5, 15 and 30 seconds, then a minute each time, on one timer', async () => {
        answer = refused;
        await Promise.all([inject.loadInjectTargets(), inject.loadInjectTargets()]);
        expect(timers()).toBe(1);
        let expected = 2;
        for (const seconds of [5, 15, 30, 60, 60]) {
            await wait(seconds * SECOND - 1);
            expect(reads).toBe(expected);
            await wait(1);
            expected += 1;
            expect(reads).toBe(expected);
        }
        expect(times('injectTargetsLoaded')).toBe(0);
    });

    it('stops at the first good read, which announces the targets once', async () => {
        answer = refused;
        await inject.initInjectTargets();
        expect(times('injectTargetsLoaded')).toBe(1);
        answer = good(ROWS);
        await wait(5 * SECOND);
        expect(repos()).toEqual(['me/one', 'me/two']);
        expect(times('injectTargetsLoaded')).toBe(2);
        expect(times('injectTargetsChanged')).toBe(0);
        expect(timers()).toBe(0);

        await inject.loadInjectTargets();
        expect(times('injectTargetsLoaded')).toBe(2);
        // The next failure starts over at 5 seconds.
        answer = refused;
        await inject.loadInjectTargets();
        const before = reads;
        await wait(5 * SECOND);
        expect(reads).toBe(before + 1);
    });

    it('refreshes the inject buttons with that read', async () => {
        const repainted = vi.fn();
        document.addEventListener('mainListRendered', repainted);
        answer = refused;
        await inject.loadInjectTargets();
        expect(repainted).not.toHaveBeenCalled();
        answer = good(ROWS);
        await inject.loadInjectTargets();
        await wait(0);
        expect(repainted).toHaveBeenCalledTimes(1);
    });

    it('announces it once when the boot read is the one that succeeds', async () => {
        answer = refused;
        await inject.loadInjectTargets();
        answer = good(ROWS);
        await inject.initInjectTargets();
        await wait(0);
        expect(times('injectTargetsLoaded')).toBe(1);
    });

    it('waits for the page to be visible, and reads at once on coming back', async () => {
        answer = refused;
        await inject.loadInjectTargets();
        setVisibility('hidden');
        await wait(10 * 60 * SECOND);
        expect(reads).toBe(1);

        setVisibility('visible');
        expect(reads).toBe(2);
        await wait(0);
        setVisibility('hidden');
        answer = good(ROWS);
        setVisibility('visible');
        await wait(0);
        expect(inject.targetsReadState()).toBe('read');

        // With nothing to make up for, coming back reads nothing.
        const before = reads;
        setVisibility('hidden');
        setVisibility('visible');
        await wait(60 * SECOND);
        expect(reads).toBe(before);
    });

    it('starts no timer for a read that fails while the page is hidden', async () => {
        setVisibility('hidden');
        answer = refused;
        await inject.loadInjectTargets();
        expect(timers()).toBe(0);
        setVisibility('visible');
        expect(reads).toBe(2);
    });
});
