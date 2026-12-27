import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import {
    buildTaskFilterBar,
    applyTaskFilter,
    setItemPhaseResolver,
    setAcceptAllHandler,
    acceptItems,
    firstFocusableInTaskFilterBar,
    taskFilterArrowTarget,
} from '../src/taskFilter.js';
import { setPhaseFilter } from '../src/prefs.js';

// The filter bar's "Accept all · N" button acknowledges every Review task (derived
// phase `accept`) in the selected project at once. taskFilter.js keeps `prefs` as
// its only hard dependency, so the phase test and the write are both injected:
// these tests register a light resolver reading a `ph` string off each row's
// __item, and a spy handler. The final block imports toDoRow.js for real so the
// registered handler, listLogic writers, toast and undo are exercised end to end.

function makeMainList() {
    const ml = document.createElement('div');
    ml.id = 'mainList';
    document.body.appendChild(ml);
    return ml;
}

function makeRow(tit, ph, opts) {
    const o = opts || {};
    const row = document.createElement('div');
    row.id = 'toDoChild';
    row.__item = { id: 'id-' + tit, tit: tit, status: 'active', ph: ph, completed: !!o.completed };
    return row;
}

function acceptBtn(bar) {
    return bar.querySelector('.taskAcceptAllBtn');
}

function mount(rows) {
    const bar = buildTaskFilterBar();
    document.body.appendChild(bar);
    const ml = makeMainList();
    rows.forEach((r) => ml.appendChild(r));
    applyTaskFilter();
    return bar;
}

beforeEach(() => {
    document.body.innerHTML = '';
    try { localStorage.clear(); } catch (e) { /* ignore */ }
    setItemPhaseResolver((item) => (item ? item.ph || null : null));
});

afterEach(() => {
    setItemPhaseResolver(null);
    setAcceptAllHandler(null);
    vi.restoreAllMocks();
});

describe('Accept all button — placement and count', () => {
    it('sits after the phase filters and before the blocked chip, which stays last', () => {
        const bar = mount([makeRow('a', 'accept')]);
        const btn = acceptBtn(bar);
        const phase = bar.querySelector('.taskPhaseFilters');
        const chip = bar.querySelector('.taskFilterBlockedChip');
        expect(btn.previousElementSibling).toBe(phase);
        // The run-deck button sits between Accept all and the chip.
        expect(btn.nextElementSibling).toBe(bar.querySelector('.taskRunDeckBtn'));
        expect(btn.nextElementSibling.nextElementSibling).toBe(chip);
        expect(bar.lastElementChild).toBe(chip);
    });

    it('counts committed, non-completed Review rows and reads "Accept all · N"', () => {
        const bar = mount([
            makeRow('a', 'accept'),
            makeRow('b', 'accept'),
            makeRow('c', 'done'),
            makeRow('d', 'draft'),
            makeRow('e', 'accept', { completed: true }),
            makeRow('', 'accept'), // uncommitted placeholder
        ]);
        const btn = acceptBtn(bar);
        expect(btn.hidden).toBe(false);
        expect(btn.querySelector('.taskAcceptAllCount').textContent).toBe('2');
        expect(btn.textContent).toBe('Accept all · 2');
        // The mobile label drops the " all" word span via CSS.
        expect(btn.querySelector('.taskAcceptAllWordAll').textContent).toBe(' all');
    });

    it('counts every Review row regardless of the active filter', () => {
        setPhaseFilter('inprogress');
        const bar = mount([makeRow('a', 'accept'), makeRow('b', 'accept'), makeRow('c', 'draft')]);
        expect(acceptBtn(bar).querySelector('.taskAcceptAllCount').textContent).toBe('2');
    });

    it('is hidden at a zero count and reappears when a Review row arrives', () => {
        const bar = mount([makeRow('a', 'done'), makeRow('b', 'draft')]);
        const btn = acceptBtn(bar);
        expect(btn.hidden).toBe(true);
        document.getElementById('mainList').appendChild(makeRow('c', 'accept'));
        applyTaskFilter();
        expect(btn.hidden).toBe(false);
        expect(btn.querySelector('.taskAcceptAllCount').textContent).toBe('1');
    });
});

describe('Accept all button — click', () => {
    it('passes only the Review items to the registered handler', () => {
        const handler = vi.fn();
        setAcceptAllHandler(handler);
        const rows = [makeRow('a', 'accept'), makeRow('b', 'done'), makeRow('c', 'accept'),
            makeRow('d', 'accept', { completed: true })];
        const bar = mount(rows);
        acceptBtn(bar).click();
        expect(handler).toHaveBeenCalledTimes(1);
        const items = handler.mock.calls[0][0];
        expect(items).toEqual([rows[0].__item, rows[2].__item]);
    });

    it('is a no-op without a handler and does not change the phase filter', () => {
        const bar = mount([makeRow('a', 'accept')]);
        expect(() => acceptBtn(bar).click()).not.toThrow();
        expect(bar.querySelector('.taskPhaseFilterPill[data-phase="all"]').classList.contains('selected')).toBe(true);
    });
});

describe('acceptItems — the same handler for items from any project', () => {
    it('hands over exactly the given items, whatever the list on screen holds', () => {
        const handler = vi.fn();
        setAcceptAllHandler(handler);
        mount([makeRow('a', 'accept')]);
        const elsewhere = [{ id: 'x', tit: 'Elsewhere' }, { id: 'y', tit: 'Also elsewhere' }];
        acceptItems(elsewhere);
        expect(handler.mock.calls).toEqual([[elsewhere]]);
    });

    it('is a no-op with no items and without a handler', () => {
        const handler = vi.fn();
        setAcceptAllHandler(handler);
        acceptItems([]);
        expect(handler).not.toHaveBeenCalled();
        setAcceptAllHandler(null);
        expect(() => acceptItems([{ id: 'x' }])).not.toThrow();
    });
});

describe('Accept all button — arrow-key order', () => {
    it('is a focus stop after the phase pills when visible, skipped when hidden', () => {
        const rect = [{ width: 10, height: 10 }];
        vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function () {
            if (this.hidden) return [];
            if (this.classList && (this.classList.contains('taskCyclePill') || this.classList.contains('taskFilterSeg'))) return [];
            return rect;
        });
        const bar = mount([makeRow('a', 'accept')]);
        const pills = bar.querySelectorAll('.taskPhaseFilterPill');
        const btn = acceptBtn(bar);
        expect(taskFilterArrowTarget(pills[pills.length - 1], 'ArrowRight')).toBe(btn);
        expect(taskFilterArrowTarget(btn, 'ArrowLeft')).toBe(pills[pills.length - 1]);

        document.getElementById('mainList').innerHTML = '';
        applyTaskFilter();
        expect(btn.hidden).toBe(true);
        expect(taskFilterArrowTarget(pills[pills.length - 1], 'ArrowRight')).toBe(null);
        expect(firstFocusableInTaskFilterBar()).toBe(pills[0]);
    });
});

describe('Accept all button — phone label', () => {
    // The bodies of every max-width: 480px block in style.css, comments removed.
    function phoneBlocks() {
        const css = readFileSync(resolve(process.cwd(), 'src/style.css'), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '');
        const blocks = [];
        const open = /@media\s*\(max-width:\s*480px\)\s*\{/g;
        let m;
        while ((m = open.exec(css))) {
            let depth = 1;
            let i = open.lastIndex;
            while (i < css.length && depth > 0) {
                if (css[i] === '{') depth++;
                else if (css[i] === '}') depth--;
                i++;
            }
            blocks.push(css.slice(open.lastIndex, i - 1));
        }
        return blocks.join('\n');
    }

    // Selector list -> declarations, one entry per rule in the phone blocks.
    function phoneRules() {
        return Array.from(phoneBlocks().matchAll(/([^{}]+)\{([^{}]*)\}/g))
            .map((r) => ({ selectors: r[1].split(',').map((s) => s.trim()), body: r[2] }));
    }

    it('shortens to "✓ N" at 480px and below without depending on the run deck button', () => {
        const rules = phoneRules();
        const hides = (sel) => rules.some((r) =>
            r.selectors.includes(sel) && /display:\s*none/.test(r.body));
        expect(hides('.taskAcceptAllBtn .taskAcceptAllWord')).toBe(true);
        expect(hides('.taskAcceptAllBtn .taskAcceptAllSep')).toBe(true);
        expect(rules.some((r) =>
            r.selectors.includes('.taskAcceptAllBtn::before') && /content:\s*'✓/.test(r.body))).toBe(true);
        // No label rule may be gated on the run deck button.
        expect(phoneBlocks()).not.toMatch(
            /\.taskRunDeckBtn[^{},]*(\.taskAcceptAllWord|\.taskAcceptAllSep|::before)/);
    });

    it('tightens the row gap whenever Accept all shows, so two-digit counts fit at 375px', () => {
        const gap = phoneRules().find((r) =>
            r.selectors.includes('#taskFilterBar:has(.taskAcceptAllBtn:not([hidden]))'));
        expect(gap).toBeTruthy();
        expect(gap.body).toMatch(/gap:\s*4px/);
    });

    it('still drops the cycle pill dots only when both buttons show', () => {
        const dots = phoneRules().filter((r) => r.selectors.some((s) => s.includes('.taskFilterDots')));
        expect(dots).toHaveLength(1);
        expect(dots[0].selectors).toEqual([
            '#taskFilterBar:has(.taskAcceptAllBtn:not([hidden]) + .taskRunDeckBtn:not([hidden])) .taskFilterDots',
        ]);
    });

    it('keeps the full wording in the aria-label', () => {
        const bar = mount([makeRow('a', 'accept'), makeRow('b', 'accept')]);
        expect(acceptBtn(bar).getAttribute('aria-label')).toMatch(/^Accept all 2 /);
    });
});

describe('Accept all — end to end through toDoRow, listLogic and undo', () => {
    it('accepts every Review task, shows the undo toast, and undo restores Review', async () => {
        vi.resetModules();
        const tf = await import('../src/taskFilter.js');
        const { listLogic } = await import('../src/listLogic.js');
        await import('../src/toDoRow.js');
        const { derivePhase } = await import('../src/phase.js');

        listLogic._reset();
        listLogic.addProject('P');
        const items = [];
        for (let i = 0; i < 3; i++) {
            listLogic.addToDo('P', 'Shipped ' + i);
            const list = listLogic.listItems('P');
            const it = list[list.length - 1];
            listLogic.stampEntryShipped(it.id);
            items.push(it);
        }
        listLogic.addToDo('P', 'Plain');
        const plain = listLogic.listItems('P').slice(-1)[0];

        const bar = tf.buildTaskFilterBar();
        document.body.appendChild(bar);
        const ml = makeMainList();
        items.concat([plain]).forEach((it) => {
            const row = document.createElement('div');
            row.id = 'toDoChild';
            row.__item = it;
            ml.appendChild(row);
        });
        tf.applyTaskFilter();

        const btn = bar.querySelector('.taskAcceptAllBtn');
        expect(btn.querySelector('.taskAcceptAllCount').textContent).toBe('3');
        items.forEach((it) => expect(derivePhase(it)).toBe('accept'));

        btn.click();

        items.forEach((it) => {
            expect(it.entryReviewedAt).toBeTruthy();
            expect(derivePhase(it)).toBe('done');
        });
        expect(plain.entryReviewedAt).toBeFalsy();
        tf.applyTaskFilter();
        expect(btn.hidden).toBe(true);

        const toast = document.getElementById('undoToast');
        expect(toast).toBeTruthy();
        expect(toast.textContent).toContain('Accepted 3 tasks');

        const undo = Array.from(toast.querySelectorAll('button'))
            .find((b) => /undo/i.test(b.textContent));
        undo.click();

        items.forEach((it) => {
            expect(it.entryReviewedAt).toBeNull();
            expect(it.shippedAt).toBeTruthy();
            expect(derivePhase(it)).toBe('accept');
        });
        tf.applyTaskFilter();
        expect(btn.hidden).toBe(false);
        expect(btn.querySelector('.taskAcceptAllCount').textContent).toBe('3');

        listLogic._reset();
    });
});
