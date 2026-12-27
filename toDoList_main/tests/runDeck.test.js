import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';

// The viewer pulls in the whole Claude sheet, so only its dispatch is stubbed
// here; the countdown, the toast and the active-run state are the real modules.
const h = vi.hoisted(() => ({
    dispatch: null,
    refresh: null,
    phases: {},
    toast: null,
    inFlight: [],
    queueListeners: new Set(),
}));
vi.mock('../src/todoMdViewer.js', () => ({ dispatchEntryRun: (...a) => h.dispatch(...a) }));
vi.mock('../src/phase.js', () => ({
    PHASE: { DRAFT: 'draft' },
    derivePhase: (item) => h.phases[item.entryId] || 'draft',
}));
vi.mock('../src/inject.js', () => ({
    findTargetById: (id) => (id === 't1' ? { id: 't1', repo: 'o/r', file_path: 'TODO.md' } : null),
    refreshShippedMarkersForProject: (...a) => h.refresh(...a),
    showInjectToast: (...a) => h.toast(...a),
}));
vi.mock('../src/agentQueueStore.js', () => ({
    getInFlightRuns: () => h.inFlight,
    onQueueChange: (fn) => {
        h.queueListeners.add(fn);
        return () => h.queueListeners.delete(fn);
    },
}));
vi.mock('../src/listLogic.js', () => ({
    listLogic: { getProjectTargetId: (name) => (name === 'P' ? 't1' : null) },
}));

import { openRunDeck, parseDeckCard, runEntryAfterCountdown, isCountdownPending } from '../src/runDeck.js';
import { writeActiveRun, clearActiveRun, writeActiveRedeploy, clearActiveRedeploy } from '../src/runState.js';

const LOCKED = 'A redeploy is in progress. Run unlocks when it lands.';
const ABOUT_TO_START = 'Another run is about to start. Try again once it has.';

function items(...names) {
    return names.map((n) => ({ id: 'id-' + n, entryId: 'e-' + n, tit: n, desc: 'Body of ' + n }));
}

const $ = (sel) => document.querySelector(sel);
const topTitle = () => {
    const t = $('.runDeckCard--top .runDeckCardTitle');
    return t ? t.textContent : null;
};
const left = () => $('.runDeckCount').textContent;
const hint = () => $('.runDeckHint').textContent;
const isOpen = () => !!$('#runDeckBackdrop');

function press(key, target) {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    (target || document.body).dispatchEvent(e);
    return e;
}

function touch(node, type, x, y) {
    const e = new Event(type, { bubbles: true, cancelable: true });
    e.touches = type === 'touchend' ? [] : [{ clientX: x, clientY: y || 0 }];
    node.dispatchEvent(e);
}
function swipe(dx, dy) {
    const card = $('.runDeckCard--top');
    touch(card, 'touchstart', 100, 100);
    touch(card, 'touchmove', 100 + dx / 2, 100 + (dy || 0) / 2);
    touch(card, 'touchmove', 100 + dx, 100 + (dy || 0));
    touch(card, 'touchend');
    return card;
}

function startFakeRun(project) {
    writeActiveRun(project || 'P', { correlationId: 'c1', dispatchedAt: Date.now() });
}

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    document.body.innerHTML =
        '<div class="selectedProject"><input id="projInput"></div><button id="opener"></button>';
    document.getElementById('projInput').value = 'P';
    h.dispatch = vi.fn(async () => ({ ok: true, correlationId: 'c' }));
    h.refresh = vi.fn(async () => {});
    h.toast = vi.fn();
    h.phases = {};
    h.inFlight = [];
});

afterEach(() => {
    if (isOpen()) press('Escape');
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
});

describe('parseDeckCard', () => {
    it('reads a structured entry and never surfaces the id marker', () => {
        const card = parseDeckCard({
            tit: 'Add a thing',
            desc: [
                '- [ ] **[HIGH]** Add a thing',
                '  - Type: Feature',
                '  - Description: First line of it.',
                '    Second line of it.',
                '  - Behavior:',
                '    1. ignored',
                '  - File: `src/a.js`, `src/b.js`',
                '  - Verify: 390x844 → /',
                '  <!-- id: 11111111-2222-3333-4444-555555555555 -->',
            ].join('\n'),
        });
        expect(card).toEqual({
            title: 'Add a thing',
            priority: 'HIGH',
            type: 'feature',
            body: 'First line of it.\nSecond line of it.',
            files: 'src/a.js, src/b.js',
            verify: '390x844 → /',
            unattended: false,
        });
    });

    it('says whether the entry is marked for the hourly timer, by the timer\'s own test', () => {
        const marked = (line) => parseDeckCard({ tit: 'A', desc: '- [ ] A\n  - Type: bug\n' + line + '\n  <!-- id: x -->' }).unattended;
        expect(marked('  - Unattended: yes')).toBe(true);
        expect(marked('  -  unattended:YES  \r')).toBe(true);
        expect(marked('  - Unattended: no')).toBe(false);
        expect(marked('  - Unattended: yes, once it is quiet')).toBe(false);
        expect(marked('  - Description: add the line `- Unattended: yes`')).toBe(false);
        expect(marked('  Unattended: yes')).toBe(false);
        expect(parseDeckCard(null).unattended).toBe(false);
    });

    it('uses plain text without its headline as the body', () => {
        const card = parseDeckCard({
            tit: 'Fix the button',
            desc: 'Fix the button\nIt is off by one.\n\nOn mobile only.\n<!-- id: abc -->',
        });
        expect(card.body).toBe('It is off by one.\n\nOn mobile only.');
        expect(card.priority).toBe('');
        expect(card.type).toBe('');
        expect(card.files).toBe('');
        expect(card.verify).toBe('');
    });

    it('keeps an opening line that says more than the title', () => {
        expect(parseDeckCard({ tit: 'Fix', desc: 'Fix the header\nand footer' }).body)
            .toBe('Fix the header\nand footer');
    });

    it('drops the headline and shown fields when a structured entry has no Description', () => {
        const card = parseDeckCard({
            tit: 'T', desc: '- [ ] **[low]** T\n  - Type: bug\n  - Note: keep me\n  - File: a.js',
        });
        expect(card.body).toBe('- Note: keep me');
        expect(card).toMatchObject({ priority: 'LOW', type: 'bug', files: 'a.js' });
    });

    it('survives an empty item', () => {
        expect(parseDeckCard({}).body).toBe('');
        expect(parseDeckCard(null).title).toBe('');
    });
});

describe('the deck', () => {
    it('shows the top card with up to two behind it and the count left', () => {
        openRunDeck(items('a', 'b', 'c', 'd'));
        expect(topTitle()).toBe('a');
        expect(document.querySelectorAll('.runDeckCard').length).toBe(3);
        expect(left()).toBe('4 left');
        const dialog = $('#runDeck');
        expect(dialog.getAttribute('role')).toBe('dialog');
        expect(dialog.getAttribute('aria-modal')).toBe('true');
    });

    it('ArrowLeft, the ✕ button and a left swipe each cycle the deck and dispatch nothing', () => {
        openRunDeck(items('a', 'b', 'c'));
        press('ArrowLeft');
        expect(topTitle()).toBe('b');
        $('.runDeckAction--later').click();
        expect(topTitle()).toBe('c');
        swipe(-120);
        expect(topTitle()).toBe('a');
        expect(left()).toBe('3 left');
        vi.advanceTimersByTime(10000);
        expect(h.dispatch).not.toHaveBeenCalled();
    });

    it('a short or vertical swipe snaps back and changes nothing', () => {
        openRunDeck(items('a', 'b'));
        const card = swipe(60);
        expect(card.style.transform).toBe('');
        expect(topTitle()).toBe('a');
        swipe(100, 300);
        expect(topTitle()).toBe('a');
        expect($('#undoToast')).toBe(null);
    });

    it('fades the matching stamp in as the card follows the finger', () => {
        openRunDeck(items('a'));
        const card = $('.runDeckCard--top');
        touch(card, 'touchstart', 100, 100);
        touch(card, 'touchmove', 145, 100);
        expect(card.style.transform).toContain('translateX(45px)');
        expect(card.querySelector('.runDeckStamp--run').style.opacity).toBe('0.5');
        expect(card.querySelector('.runDeckStamp--later').style.opacity).toBe('0');
        touch(card, 'touchend');
    });

    it('Enter, Space and a tap toggle the full text; a focused button keeps its own Enter', () => {
        openRunDeck(items('a'));
        const card = $('.runDeckCard--top');
        press('Enter', card);
        expect(card.classList.contains('runDeckCard--expanded')).toBe(true);
        press(' ', card);
        expect(card.classList.contains('runDeckCard--expanded')).toBe(false);
        card.click();
        expect(card.getAttribute('aria-expanded')).toBe('true');
        const e = press('Enter', $('.runDeckAction--later'));
        expect(e.defaultPrevented).toBe(false);
        expect(card.getAttribute('aria-expanded')).toBe('true');
    });

    it('keeps its keys from the document-level handlers only while open', () => {
        const appHandler = vi.fn();
        document.addEventListener('keydown', appHandler);
        openRunDeck(items('a', 'b'));
        press('ArrowLeft');
        expect(appHandler).not.toHaveBeenCalled();
        press('Escape');
        press('ArrowLeft');
        expect(appHandler).toHaveBeenCalledTimes(1);
        document.removeEventListener('keydown', appHandler);
    });
});

describe('running an entry', () => {
    it.each([
        ['ArrowRight', () => press('ArrowRight')],
        ['the ▶ button', () => $('.runDeckAction--run').click()],
        ['a right swipe', () => swipe(120)],
    ])('%s starts the countdown and dispatches exactly once when it elapses', async (_, start) => {
        openRunDeck(items('a', 'b'));
        start();
        expect(topTitle()).toBe('b');
        expect(left()).toBe('1 left');
        expect($('#undoToast').textContent).toContain('Run starts in 5s: a');
        await vi.advanceTimersByTimeAsync(4900);
        expect(h.dispatch).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
        expect(h.dispatch.mock.calls[0][0]).toMatchObject({
            entryId: 'e-a', projectName: 'P', title: 'a', target: { repo: 'o/r' },
        });
        await vi.advanceTimersByTimeAsync(20000);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
        expect(topTitle()).toBe('b');
    });

    it('UNDO puts the card back on top and dispatches nothing', async () => {
        openRunDeck(items('a', 'b'));
        press('ArrowRight');
        $('.undoToastButton').click();
        expect(topTitle()).toBe('a');
        expect(left()).toBe('2 left');
        await vi.advanceTimersByTimeAsync(10000);
        expect(h.dispatch).not.toHaveBeenCalled();
    });

    it('still dispatches when another toast replaces the countdown toast', async () => {
        const { showUndoToast } = await import('../src/undoToast.js');
        openRunDeck(items('a'));
        press('ArrowRight');
        showUndoToast({ label: 'Deleted something' });
        expect(h.dispatch).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
    });

    it('refuses a second run while a countdown is pending', async () => {
        openRunDeck(items('a', 'b'));
        press('ArrowRight');
        press('ArrowRight');
        expect(topTitle()).toBe('b');
        expect(hint()).toBe(ABOUT_TO_START);
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
    });

    it('starts another run while the project has one going, and repaints when it lands', async () => {
        startFakeRun();
        openRunDeck(items('a', 'b'));
        expect($('.runDeckStatusText').textContent).toBe('A run is in progress');
        expect($('.runDeckSpinner').hidden).toBe(false);
        expect($('.runDeckAction--run').disabled).toBe(false);
        expect(hint()).not.toBe(LOCKED);
        $('.runDeckAction--run').click();
        expect(topTitle()).toBe('b');
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch.mock.calls.map((c) => c[0].entryId)).toEqual(['e-a']);

        clearActiveRun('P');
        expect($('.runDeckSpinner').hidden).toBe(true);
    });

    it('is locked during a redeploy, and ignores another project\'s run', () => {
        startFakeRun('Other');
        writeActiveRedeploy('P', { startedAt: Date.now() });
        openRunDeck(items('a'));
        expect($('.runDeckAction--run').disabled).toBe(true);
        expect($('.runDeckStatusText').textContent).toBe('A redeploy is in progress');
        const card = swipe(150);
        expect(card.style.transform).toBe('');
        press('ArrowRight');
        expect(topTitle()).toBe('a');
        expect(hint()).toBe(LOCKED);
        expect($('#undoToast')).toBe(null);
        clearActiveRedeploy('P');
        expect(hint()).not.toBe(LOCKED);
    });

    it('stays enabled for a run from another device, and says it is going until it lands', () => {
        const queueChanged = (runs) => {
            h.inFlight = runs;
            h.queueListeners.forEach((fn) => fn());
        };
        const elsewhere = { projectName: 'P', state: 'running', createdAt: Date.now(), startedAt: null, correlationId: 'x' };
        openRunDeck(items('a'));
        queueChanged([{ ...elsewhere, projectName: 'Other' }]);
        expect($('.runDeckAction--run').disabled).toBe(false);

        queueChanged([elsewhere]);
        expect($('.runDeckAction--run').disabled).toBe(false);
        expect($('.runDeckStatusText').textContent).toBe('A run is in progress');
        expect(hint()).not.toBe(LOCKED);

        queueChanged([]);
        expect($('.runDeckStatusText').textContent).toBe('No run in progress');

        press('Escape');
        expect(h.queueListeners.size).toBe(0);
    });

    it('puts the card back on top when the dispatch is refused or throws', async () => {
        h.dispatch = vi.fn(async () => ({ ok: false }));
        openRunDeck(items('a', 'b'));
        press('ArrowRight');
        await vi.advanceTimersByTimeAsync(5000);
        expect(topTitle()).toBe('a');
        h.dispatch = vi.fn(async () => { throw new Error('offline'); });
        press('ArrowRight');
        await vi.advanceTimersByTimeAsync(5000);
        expect(topTitle()).toBe('a');
        expect(left()).toBe('2 left');
    });

    it('puts the card back when the project has no target to run against', async () => {
        document.getElementById('projInput').value = 'Unrouted';
        openRunDeck(items('a'));
        press('ArrowRight');
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalled();
        expect(topTitle()).toBe('a');
    });
});

describe('running an entry without the deck', () => {
    let hooks;
    const calls = () => [hooks.onUndo, hooks.onStarted, hooks.onFailed].map((fn) => fn.mock.calls.length);

    beforeEach(() => {
        hooks = { onUndo: vi.fn(), onStarted: vi.fn(), onFailed: vi.fn() };
    });

    it('opens no dialog, counts down, and dispatches exactly once at 5000 ms', async () => {
        runEntryAfterCountdown(items('a')[0], hooks);
        expect(isOpen()).toBe(false);
        expect($('.undoToastLabel').textContent).toBe('Run starts in 5s: a');
        expect($('.undoToastSpoken').textContent).toBe('Run starts in 5 seconds: a');
        await vi.advanceTimersByTimeAsync(4999);
        expect(h.dispatch).not.toHaveBeenCalled();
        expect(isCountdownPending()).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(h.dispatch.mock.calls).toEqual([[{
            entryId: 'e-a', projectName: 'P', title: 'a', target: { id: 't1', repo: 'o/r', file_path: 'TODO.md' },
        }]]);
        await vi.advanceTimersByTimeAsync(20000);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
        expect(calls()).toEqual([0, 1, 0]);
        expect(isCountdownPending()).toBe(false);
    });

    it('UNDO dispatches nothing', async () => {
        runEntryAfterCountdown(items('a')[0], hooks);
        $('.undoToastButton').click();
        expect(isCountdownPending()).toBe(false);
        await vi.advanceTimersByTimeAsync(10000);
        expect(h.dispatch).not.toHaveBeenCalled();
        expect(calls()).toEqual([1, 0, 0]);
    });

    it('runs for the project selected at the tap, and survives a replaced toast', async () => {
        const { showUndoToast } = await import('../src/undoToast.js');
        runEntryAfterCountdown(items('a')[0], hooks);
        document.getElementById('projInput').value = 'Other';
        showUndoToast({ label: 'Deleted something' });
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch.mock.calls[0][0].projectName).toBe('P');
        expect(calls()).toEqual([0, 1, 0]);
    });

    it('runs for the project it is given while another one is selected', async () => {
        document.getElementById('projInput').value = 'Other';
        writeActiveRedeploy('Other', { startedAt: Date.now() }); // locks only its own project
        runEntryAfterCountdown(items('a')[0], hooks, 'P');
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch.mock.calls.map((c) => [c[0].projectName, c[0].target.id])).toEqual([['P', 't1']]);
        expect(calls()).toEqual([0, 1, 0]);
    });

    it('is refused while the project it is given is redeploying', async () => {
        document.getElementById('projInput').value = 'Other';
        writeActiveRedeploy('P', { startedAt: Date.now() });
        runEntryAfterCountdown(items('a')[0], hooks, 'P');
        expect(h.toast).toHaveBeenLastCalledWith(LOCKED);
        expect(calls()).toEqual([0, 0, 1]);
        expect(isCountdownPending()).toBe(false);
    });

    it.each([
        ['refused', async () => ({ ok: false })],
        ['thrown', async () => { throw new Error('offline'); }],
    ])('a %s dispatch fails', async (_, dispatch) => {
        h.dispatch = vi.fn(dispatch);
        runEntryAfterCountdown(items('a')[0], hooks);
        await vi.advanceTimersByTimeAsync(5000);
        expect(calls()).toEqual([0, 0, 1]);
        expect(isCountdownPending()).toBe(false);
    });

    it('fails on a project with no target', async () => {
        document.getElementById('projInput').value = 'Unrouted';
        runEntryAfterCountdown(items('a')[0], hooks);
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch).not.toHaveBeenCalled();
        expect(h.toast).toHaveBeenCalled();
        expect(calls()).toEqual([0, 0, 1]);
    });

    it('starts nothing during another countdown or a redeploy', async () => {
        const first = { onUndo: vi.fn(), onStarted: vi.fn(), onFailed: vi.fn() };
        runEntryAfterCountdown(items('a')[0], first);
        runEntryAfterCountdown(items('b')[0], hooks);
        expect(h.toast).toHaveBeenLastCalledWith(ABOUT_TO_START);
        expect($('.undoToastLabel').textContent).toBe('Run starts in 5s: a');
        $('.undoToastButton').click();
        writeActiveRedeploy('P', { startedAt: Date.now() });
        runEntryAfterCountdown(items('b')[0], hooks);
        expect(h.toast).toHaveBeenLastCalledWith(LOCKED);
        expect(calls()).toEqual([0, 0, 2]);
        expect(isCountdownPending()).toBe(false);
        await vi.advanceTimersByTimeAsync(10000);
        expect(h.dispatch).not.toHaveBeenCalled();
    });

    it('counts down and dispatches while the project has a run going', async () => {
        startFakeRun();
        runEntryAfterCountdown(items('b')[0], hooks);
        expect(h.toast).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
        expect(calls()).toEqual([0, 1, 0]);
    });

    it('locks the deck, which leaves the toast and its UNDO alone', async () => {
        runEntryAfterCountdown(items('a')[0], hooks);
        h.phases = { 'e-a': 'accept' }; // the deck's own countdown would stop on this
        openRunDeck(items('b', 'c'));
        await vi.advanceTimersByTimeAsync(0);
        $('.runDeckAction--run').click();
        expect(topTitle()).toBe('b');
        expect(hint()).toBe(ABOUT_TO_START);
        press('Escape');
        expect($('.undoToastLabel').textContent).toBe('Run starts in 5s: a');

        openRunDeck(items('b', 'c'));
        press('ArrowRight');
        expect(hint()).toBe(ABOUT_TO_START);
        $('.undoToastButton').click();
        expect(hint()).not.toBe(ABOUT_TO_START);
        expect(calls()).toEqual([1, 0, 0]);
        press('ArrowRight');
        expect(topTitle()).toBe('c');
        await vi.advanceTimersByTimeAsync(5000);
        expect(h.dispatch.mock.calls.map((c) => c[0].entryId)).toEqual(['e-b']);
    });

    it('waits for a dispatch the deck left behind', async () => {
        let settle;
        h.dispatch = vi.fn(() => new Promise((r) => { settle = r; }));
        openRunDeck(items('a'));
        press('ArrowRight');
        await vi.advanceTimersByTimeAsync(5000);
        expect($('.runDeckStatusText').textContent).toBe('Starting the run…');
        press('Escape');
        runEntryAfterCountdown(items('b')[0], hooks);
        expect(calls()).toEqual([0, 0, 1]);
        settle({ ok: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(isCountdownPending()).toBe(false);
    });
});

describe('the countdown toast', () => {
    const label = () => $('.undoToastLabel').textContent;
    const LEAVE_MS = 220; // the outgoing card's own timer, which outlives the toast

    it('steps the number once a second, never shows 0, and dispatches once at 5000 ms', async () => {
        openRunDeck(items('a'));
        press('ArrowRight');
        expect(label()).toBe('Run starts in 5s: a');
        await vi.advanceTimersByTimeAsync(999);
        expect(label()).toBe('Run starts in 5s: a');
        for (const n of [4, 3, 2, 1]) {
            await vi.advanceTimersByTimeAsync(n === 4 ? 1 : 1000);
            expect(label()).toBe('Run starts in ' + n + 's: a');
        }
        await vi.advanceTimersByTimeAsync(999);
        expect(label()).toBe('Run starts in 1s: a');
        expect(h.dispatch).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect($('#undoToast')).toBe(null);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(20000);
        expect(h.dispatch).toHaveBeenCalledTimes(1);
    });

    it('reads the seconds from the clock, so a late tick catches up', async () => {
        openRunDeck(items('a'));
        press('ArrowRight');
        vi.setSystemTime(Date.now() + 1500); // the tab slept: the clock moved, the timers did not
        await vi.advanceTimersByTimeAsync(1000);
        expect(label()).toBe('Run starts in 3s: a');
        await vi.advanceTimersByTimeAsync(500);
        expect(label()).toBe('Run starts in 2s: a');
    });

    it('drains one bar over the countdown, a fifth per tick when it cannot slide', async () => {
        openRunDeck(items('a'));
        press('ArrowRight');
        expect(document.querySelectorAll('#undoToast .undoToastBar')).toHaveLength(1);
        const bar = $('.undoToastBar');
        expect(bar.style.animationDuration).toBe('5000ms');
        expect(bar.style.width).toBe('100%');
        await vi.advanceTimersByTimeAsync(1000);
        expect(bar.style.width).toBe('80%');
        await vi.advanceTimersByTimeAsync(3000);
        expect(bar.style.width).toBe('20%');
    });

    it('tells screen readers the start once and hides the ticking label from them', async () => {
        openRunDeck(items('a'));
        press('ArrowRight');
        expect($('.undoToastLabel').getAttribute('aria-hidden')).toBe('true');
        expect($('.undoToastSpoken').textContent).toBe('Run starts in 5 seconds: a');
        await vi.advanceTimersByTimeAsync(2000);
        expect($('.undoToastSpoken').textContent).toBe('Run starts in 5 seconds: a');
    });

    it.each([
        ['UNDO', () => $('.undoToastButton').click()],
        ['Escape', () => press('Escape')],
    ])('%s stops the ticker and takes the bar away', async (_, stop) => {
        openRunDeck(items('a', 'b'));
        press('ArrowRight');
        await vi.advanceTimersByTimeAsync(LEAVE_MS);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        stop();
        expect($('.undoToastBar')).toBe(null);
        await vi.advanceTimersByTimeAsync(0); // jsdom queues one timer when focus moves
        expect(vi.getTimerCount()).toBe(0);
    });

    it('a replacing toast stops the ticker and shows no countdown of its own', async () => {
        const { showUndoToast } = await import('../src/undoToast.js');
        openRunDeck(items('a'));
        press('ArrowRight');
        await vi.advanceTimersByTimeAsync(LEAVE_MS);
        const ticking = $('.undoToastLabel');
        showUndoToast({ label: 'Deleted something' });
        expect($('.undoToastBar')).toBe(null);
        expect(vi.getTimerCount()).toBe(2); // the deck's dispatch and the new toast's own timer
        await vi.advanceTimersByTimeAsync(2000);
        expect(label()).toBe('Deleted something');
        expect(ticking.textContent).toBe('Run starts in 5s: a');
    });

    it('a plain toast has no number, bar or hidden line and still lasts five seconds', async () => {
        const { showUndoToast } = await import('../src/undoToast.js');
        const toast = showUndoToast({ label: 'Deleted something' });
        expect(toast.className).toBe('');
        expect([...toast.children].map((n) => n.className)).toEqual(['undoToastLabel', 'undoToastButton']);
        expect(toast.textContent).toBe('Deleted somethingUNDO');
        expect($('.undoToastLabel').hasAttribute('aria-hidden')).toBe(false);
        await vi.advanceTimersByTimeAsync(4999);
        expect(toast.isConnected).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(toast.isConnected).toBe(false);
    });
});

describe('refresh on open', () => {
    it('forces a marker read and drops cards that are no longer draft', async () => {
        h.phases = { 'e-a': 'accept' };
        openRunDeck(items('a', 'b'));
        expect(h.refresh).toHaveBeenCalledWith('P', true);
        await vi.advanceTimersByTimeAsync(0);
        expect(topTitle()).toBe('b');
        expect(left()).toBe('1 left');
    });

    it('shows the empty message once nothing is left', async () => {
        h.phases = { 'e-a': 'done' };
        openRunDeck(items('a'));
        await vi.advanceTimersByTimeAsync(0);
        expect($('.runDeckEmpty').textContent).toBe('Nothing waiting. Injected entries show up here.');
        expect($('.runDeckAction--later').disabled).toBe(true);
        expect($('.runDeckAction--run').disabled).toBe(true);
        press('ArrowLeft');
        press('ArrowRight');
        press('Enter');
        expect($('#undoToast')).toBe(null);
    });

    it('cancels a countdown whose entry turns out to have shipped', async () => {
        let settle;
        h.refresh = vi.fn(() => new Promise((r) => { settle = r; }));
        openRunDeck(items('a', 'b'));
        press('ArrowRight');
        h.phases = { 'e-a': 'accept' };
        settle();
        await vi.advanceTimersByTimeAsync(10000);
        expect(h.dispatch).not.toHaveBeenCalled();
        expect(left()).toBe('1 left');
    });
});

describe('closing', () => {
    it.each([
        ['the × button', () => $('.runDeckClose').click()],
        ['a backdrop click', () => $('#runDeckBackdrop').click()],
        ['Escape', () => press('Escape')],
    ])('%s closes the deck and returns focus', (_, close) => {
        document.getElementById('opener').focus();
        openRunDeck(items('a'));
        expect(document.activeElement).toBe($('.runDeckCard--top'));
        close();
        expect(isOpen()).toBe(false);
        expect(document.activeElement.id).toBe('opener');
    });

    it('a click inside the panel does not close it', () => {
        openRunDeck(items('a'));
        $('.runDeckHint').click();
        expect(isOpen()).toBe(true);
    });

    it('during the countdown dispatches nothing and clears the toast', async () => {
        openRunDeck(items('a'));
        press('ArrowRight');
        press('Escape');
        expect($('#undoToast')).toBe(null);
        await vi.advanceTimersByTimeAsync(10000);
        expect(h.dispatch).not.toHaveBeenCalled();
    });

    it('stops listening for run changes', () => {
        openRunDeck(items('a'));
        const btn = $('.runDeckAction--run');
        press('Escape');
        startFakeRun();
        expect(btn.disabled).toBe(false);
    });

    it('counts as an open modal for the app\'s keyboard guards', async () => {
        const { readFileSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        const modals = readFileSync(resolve(__dirname, '../src/modals.js'), 'utf8');
        const guard = modals.slice(modals.indexOf('export function isAnyModalOrPopoverOpen'));
        expect(guard).toContain("getElementById('runDeckBackdrop')");
    });
});
