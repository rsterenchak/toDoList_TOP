import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
    buildTaskFilterBar,
    applyTaskFilter,
    setItemPhaseResolver,
    setRunDeckHandler,
    addDraftCountListener,
    getDraftItems,
    triggerRunDeck,
    firstFocusableInTaskFilterBar,
    taskFilterArrowTarget,
} from '../src/taskFilter.js';
import { setPhaseFilter } from '../src/prefs.js';

// The filter bar's "▶ N" button opens the run deck over the entries that are
// injected but not yet run (derived phase `draft`). The phase test and the
// handler are both injected, so these tests drive a `ph` string off each row.

function makeRow(tit, ph, opts) {
    const row = document.createElement('div');
    row.id = 'toDoChild';
    row.__item = { id: 'id-' + tit, tit, status: 'active', ph, completed: !!(opts && opts.completed) };
    return row;
}

function mount(rows) {
    const bar = buildTaskFilterBar();
    document.body.appendChild(bar);
    const ml = document.createElement('div');
    ml.id = 'mainList';
    document.body.appendChild(ml);
    rows.forEach((r) => ml.appendChild(r));
    applyTaskFilter();
    return bar;
}

const deckBtn = (bar) => bar.querySelector('.taskRunDeckBtn');

// Count listeners outlive a test unless they are taken off again.
let removeListeners = [];
const listen = (fn) => removeListeners.push(addDraftCountListener(fn));

beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    setItemPhaseResolver((item) => (item ? item.ph || null : null));
});

afterEach(() => {
    setItemPhaseResolver(null);
    setRunDeckHandler(null);
    removeListeners.forEach((remove) => remove());
    removeListeners = [];
    vi.restoreAllMocks();
});

describe('run deck button', () => {
    it('sits directly after Accept all, with the blocked chip still last', () => {
        const bar = mount([makeRow('a', 'draft')]);
        const btn = deckBtn(bar);
        const chip = bar.querySelector('.taskFilterBlockedChip');
        expect(btn.previousElementSibling).toBe(bar.querySelector('.taskAcceptAllBtn'));
        expect(btn.nextElementSibling).toBe(chip);
        expect(bar.lastElementChild).toBe(chip);
    });

    it('counts committed, open draft rows whatever filter is active', () => {
        setPhaseFilter('done');
        const bar = mount([
            makeRow('a', 'draft'),
            makeRow('b', 'draft'),
            makeRow('c', 'running'),
            makeRow('d', 'accept'),
            makeRow('e', 'draft', { completed: true }),
            makeRow('', 'draft'), // uncommitted placeholder
        ]);
        const btn = deckBtn(bar);
        expect(btn.hidden).toBe(false);
        expect(btn.textContent).toBe('▶\uFE0E 2');
        expect(btn.getAttribute('aria-label')).toBe('Review 2 entries ready to run');
    });

    it('is hidden at zero and comes back when a draft arrives', () => {
        const bar = mount([makeRow('a', 'done')]);
        const btn = deckBtn(bar);
        expect(btn.hidden).toBe(true);
        document.getElementById('mainList').appendChild(makeRow('b', 'draft'));
        applyTaskFilter();
        expect(btn.hidden).toBe(false);
        expect(btn.textContent).toBe('▶\uFE0E 1');
        expect(btn.getAttribute('aria-label')).toBe('Review 1 entry ready to run');
    });

    it('carries the explicit [hidden] guard in the stylesheet', () => {
        const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');
        expect(css).toMatch(/\.taskRunDeckBtn\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
    });

    it('hands the handler only the draft items', () => {
        const handler = vi.fn();
        setRunDeckHandler(handler);
        const rows = [makeRow('a', 'draft'), makeRow('b', 'accept'), makeRow('c', 'draft'),
            makeRow('d', 'draft', { completed: true })];
        const bar = mount(rows);
        deckBtn(bar).click();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler.mock.calls[0][0]).toEqual([rows[0].__item, rows[2].__item]);
    });

    it('is a no-op without a handler and never changes the filter', () => {
        const bar = mount([makeRow('a', 'draft')]);
        expect(() => deckBtn(bar).click()).not.toThrow();
        expect(bar.querySelector('.taskPhaseFilterPill[data-phase="all"]').classList.contains('selected')).toBe(true);
    });

    it('joins the arrow-key order when visible and leaves it when hidden', () => {
        vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function () {
            if (this.hidden) return [];
            if (this.classList.contains('taskCyclePill') || this.classList.contains('taskFilterSeg')) return [];
            return [{ width: 10, height: 10 }];
        });
        const bar = mount([makeRow('a', 'accept'), makeRow('b', 'draft')]);
        const accept = bar.querySelector('.taskAcceptAllBtn');
        const btn = deckBtn(bar);
        expect(taskFilterArrowTarget(accept, 'ArrowRight')).toBe(btn);
        expect(taskFilterArrowTarget(btn, 'ArrowLeft')).toBe(accept);

        bar.querySelectorAll('.taskPhaseFilterPill').forEach((p) => { p.disabled = true; });
        accept.hidden = true;
        expect(firstFocusableInTaskFilterBar()).toBe(btn);

        document.getElementById('mainList').innerHTML = '';
        applyTaskFilter();
        expect(firstFocusableInTaskFilterBar()).toBe(null);
    });
});

describe('triggerRunDeck', () => {
    it('hands the handler the same entries as the button', () => {
        const handler = vi.fn();
        setRunDeckHandler(handler);
        const rows = [makeRow('a', 'draft'), makeRow('b', 'running'), makeRow('c', 'draft')];
        const bar = mount(rows);
        deckBtn(bar).click();
        triggerRunDeck();
        expect(handler).toHaveBeenCalledTimes(2);
        expect(handler.mock.calls[1][0]).toEqual([rows[0].__item, rows[2].__item]);
        expect(handler.mock.calls[1]).toEqual(handler.mock.calls[0]);
    });

    it('is a no-op with nothing to run, and without a handler', () => {
        const handler = vi.fn();
        setRunDeckHandler(handler);
        mount([makeRow('a', 'done')]);
        triggerRunDeck();
        expect(handler).not.toHaveBeenCalled();
        setRunDeckHandler(null);
        document.getElementById('mainList').appendChild(makeRow('b', 'draft'));
        expect(() => triggerRunDeck()).not.toThrow();
    });
});

describe('getDraftItems', () => {
    it('gives the entries the button counts, in list order', () => {
        const rows = [makeRow('a', 'draft'), makeRow('b', 'accept'), makeRow('c', 'draft'),
            makeRow('d', 'draft', { completed: true })];
        mount(rows);
        expect(getDraftItems()).toEqual([rows[0].__item, rows[2].__item]);
    });
});

describe('triggerRunDeck with a first entry', () => {
    it('puts that entry on top and keeps the others in order behind it', () => {
        const handler = vi.fn();
        setRunDeckHandler(handler);
        const items = ['a', 'b', 'c'].map((t) => makeRow(t, 'draft'));
        mount(items);
        triggerRunDeck(items[1].__item);
        expect(handler.mock.calls[0][0].map((i) => i.tit)).toEqual(['b', 'a', 'c']);
    });

    it('ignores an entry that is no longer waiting', () => {
        const handler = vi.fn();
        setRunDeckHandler(handler);
        const gone = makeRow('gone', 'running');
        mount([makeRow('a', 'draft'), gone, makeRow('b', 'draft')]);
        triggerRunDeck(gone.__item);
        expect(handler.mock.calls[0][0].map((i) => i.tit)).toEqual(['a', 'b']);
    });
});

describe('draft count listener', () => {
    it("hears the button's count on every pass, zero included", () => {
        const heard = [];
        listen((n) => heard.push(n));
        const bar = mount([makeRow('a', 'draft'), makeRow('b', 'draft'), makeRow('c', 'draft', { completed: true })]);
        expect(heard).toEqual([2]);
        expect(deckBtn(bar).textContent).toBe('▶\uFE0E 2');
        document.getElementById('mainList').replaceChildren();
        applyTaskFilter();
        expect(heard).toEqual([2, 0]);
    });

    it('is optional', () => {
        expect(() => mount([makeRow('a', 'draft')])).not.toThrow();
    });

    it('tells every listener, and drops the ones that were removed', () => {
        const first = vi.fn();
        const second = vi.fn();
        listen(first);
        const removeSecond = addDraftCountListener(second);
        mount([makeRow('a', 'draft')]);
        expect(first).toHaveBeenLastCalledWith(1);
        expect(second).toHaveBeenLastCalledWith(1);
        removeSecond();
        applyTaskFilter();
        expect(first).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenCalledTimes(1);
    });
});
