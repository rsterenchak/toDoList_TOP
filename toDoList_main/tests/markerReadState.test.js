import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getPresentMarkersForRepo, hasMarkersForRepo, initInjectConfig, markEntryPresentLocally, markerReadState, refreshShippedMarkers, resolveEntryRunState,
    TODO_RUN_STATUS_EVENT,
} from '../src/inject.js';

// How the latest read of a repo's TODO.md ended, driven through real reads with a
// mocked fetch. The Pipeline view tells "not read yet" from "nothing waiting" by it.

// A new repo for each case: the marker cache and the read states outlive a test.
let repoSeq = 0;
let target;
let heard;
const realFetch = globalThis.fetch;
const state = () => markerReadState(target.repo);
const listen = () => heard.push(state());

const answerWith = (content) => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ content }) }));
};
const failWith = (status) => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status, json: async () => ({}) }));
};

beforeEach(() => {
    localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
    localStorage.setItem('todoapp_injectSharedSecret', 'secret');
    initInjectConfig();
    repoSeq += 1;
    target = { repo: 'me/ReadState-' + repoSeq, file_path: 'TODO.md' };
    heard = [];
    document.addEventListener(TODO_RUN_STATUS_EVENT, listen);
});

afterEach(() => {
    document.removeEventListener(TODO_RUN_STATUS_EVENT, listen);
    globalThis.fetch = realFetch;
    localStorage.clear();
    vi.useRealTimers();
});

describe('markerReadState', () => {
    it('is none before any ask, reading while one is out, and read after a good one', async () => {
        expect(state()).toBe('none');
        answerWith('- [ ] waiting\n  <!-- id: rs-1 -->');
        const read = refreshShippedMarkers(target);
        expect(state()).toBe('reading');
        await read;
        expect(state()).toBe('read');
        // The listeners the read is announced to already see how it ended.
        expect(heard).toEqual(['read']);
    });

    it('is failed after a bad first read, and says so to the listeners', async () => {
        failWith(500);
        await refreshShippedMarkers(target);
        expect(state()).toBe('failed');
        expect(heard).toEqual(['failed']);
        expect(hasMarkersForRepo(target.repo)).toBe(false);
    });

    it('is failed after a bad read over an older good one, which stays cached, and read after the next', async () => {
        answerWith('- [ ] waiting\n  <!-- id: rs-3 -->');
        await refreshShippedMarkers(target);
        failWith(502);
        await refreshShippedMarkers(target, true);
        expect(state()).toBe('failed');
        expect(hasMarkersForRepo(target.repo)).toBe(true);
        expect(resolveEntryRunState('rs-3')).toBe('pending');

        answerWith('- [x] waiting\n  <!-- id: rs-3 -->');
        await refreshShippedMarkers(target, true);
        expect(state()).toBe('read');
        expect(heard).toEqual(['read', 'failed', 'read']);
    });

    it('gives up on a read that never answers after 20 seconds, and lets the next one through', async () => {
        vi.useFakeTimers();
        globalThis.fetch = vi.fn((url, init) => new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }));
        refreshShippedMarkers(target);
        await vi.advanceTimersByTimeAsync(19000);
        expect(state()).toBe('reading');
        await vi.advanceTimersByTimeAsync(1100);
        expect(state()).toBe('failed');
        expect(heard).toEqual(['failed']);

        answerWith('');
        await refreshShippedMarkers(target, true);
        expect(state()).toBe('read');
    });
});

describe('getPresentMarkersForRepo', () => {
    it('lists every entry in file order, checked or not, with one injected since at the end', async () => {
        expect(getPresentMarkersForRepo(target.repo)).toEqual([]);
        answerWith([
            '- [ ] third\n  <!-- id: pm-3 -->', '- [x] first\n  <!-- id: pm-1 -->', '- [ ] no marker',
            '- [ ] second\n  - Type: bug\n  <!-- id: pm-2 -->',
        ].join('\n\n'));
        await refreshShippedMarkers(target);
        expect(getPresentMarkersForRepo(target.repo)).toEqual(['pm-3', 'pm-1', 'pm-2']);
        markEntryPresentLocally(target.repo, 'pm-0');
        expect(getPresentMarkersForRepo(target.repo)).toEqual(['pm-3', 'pm-1', 'pm-2', 'pm-0']);
        expect(getPresentMarkersForRepo('me/never-read')).toEqual([]);
    });
});
