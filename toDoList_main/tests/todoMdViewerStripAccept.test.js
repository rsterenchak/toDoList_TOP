import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { placeViewerCard, dismissDesktopTodoViewer } from '../src/todoMdViewer.js';
import {
    triggerAcceptAll,
    setAcceptAllHandler,
    setItemPhaseResolver,
} from '../src/taskFilter.js';
import { listLogic } from '../src/listLogic.js';

// The desktop TODO.md rail strip's review count is the accept-all control: a
// "✓ Accept N" button that runs the same triggerAcceptAll() path as the filter
// bar's Accept all button (so the undo toast is shared), hidden at zero.

const realInnerWidth = window.innerWidth;
function setWidth(w) {
    Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
}

function makeCard() {
    const card = document.createElement('div');
    card.id = 'todoMdViewerCard';
    card.className = 'todoMdViewerCard';
    card.dataset.projectName = 'proj';
    const header = document.createElement('div');
    header.className = 'todoMdViewerHeader';
    const meta = document.createElement('div');
    meta.className = 'todoMdViewerMeta';
    header.appendChild(meta);
    card.appendChild(header);
    const body = document.createElement('div');
    body.className = 'todoMdViewerBody';
    card.appendChild(body);
    return card;
}

function mountDesktopShell() {
    const mainBar = document.createElement('div');
    mainBar.id = 'mainBar';
    const filterBar = document.createElement('div');
    filterBar.id = 'taskFilterBar';
    const mainList = document.createElement('div');
    mainList.id = 'mainList';
    mainBar.appendChild(filterBar);
    mainBar.appendChild(mainList);
    const pane = document.createElement('div');
    pane.id = 'descDetailPane';
    document.body.appendChild(mainBar);
    document.body.appendChild(pane);
    return { mainBar, mainList };
}

// Shipped-but-unreviewed items derive to PHASE.ACCEPT via `shippedAt`.
function reviewItem(i) {
    return { id: 'r' + i, tit: 'review ' + i, shippedAt: '2026-12-20T00:00:00Z' };
}
function doneItem(i) {
    return { id: 'd' + i, tit: 'done ' + i, shippedAt: '2026-12-20T00:00:00Z', entryReviewedAt: '2026-12-20T01:00:00Z' };
}

function addRow(mainList, item) {
    const row = document.createElement('div');
    row.id = 'toDoChild';
    row.__item = item;
    mainList.appendChild(row);
}

function stripButton() {
    return document.querySelector('#todoMdViewerStrip .todoMdViewerStripReview');
}

beforeEach(() => {
    document.body.innerHTML = '';
    setWidth(1300);
    setItemPhaseResolver((item) => (item ? item.ph || null : null));
});

afterEach(() => {
    try { dismissDesktopTodoViewer(); } catch (e) { /* ignore */ }
    document.body.innerHTML = '';
    setWidth(realInnerWidth);
    setAcceptAllHandler(null);
    setItemPhaseResolver(null);
    vi.restoreAllMocks();
});

describe('TODO.md strip accept control — label and visibility', () => {
    it('is a button reading "✓ Accept N" with an accept-all aria-label', () => {
        vi.spyOn(listLogic, 'listItems').mockReturnValue(
            [reviewItem(1), reviewItem(2), reviewItem(3), doneItem(1)]);
        mountDesktopShell();
        placeViewerCard(makeCard());
        const btn = stripButton();
        expect(btn).not.toBeNull();
        expect(btn.tagName).toBe('BUTTON');
        expect(btn.type).toBe('button');
        expect(btn.hidden).toBe(false);
        expect(btn.textContent).toBe('✓ Accept 3');
        expect(btn.getAttribute('aria-label')).toBe('Accept all 3 shipped tasks awaiting review');
        expect(btn.textContent).not.toMatch(/to review/);
    });

    it('is hidden at a zero count', () => {
        vi.spyOn(listLogic, 'listItems').mockReturnValue([doneItem(1)]);
        mountDesktopShell();
        placeViewerCard(makeCard());
        const btn = stripButton();
        expect(btn.hidden).toBe(true);
        expect(btn.textContent).toBe('');
        expect(btn.hasAttribute('aria-label')).toBe(false);
    });
});

describe('TODO.md strip accept control — click', () => {
    it('hands the Review items in the list to the accept handler', () => {
        vi.spyOn(listLogic, 'listItems').mockReturnValue([reviewItem(1), reviewItem(2)]);
        const { mainList } = mountDesktopShell();
        const a = { id: 'a', tit: 'a', status: 'active', ph: 'accept' };
        const b = { id: 'b', tit: 'b', status: 'active', ph: 'done' };
        const c = { id: 'c', tit: 'c', status: 'active', ph: 'accept' };
        const d = { id: 'd', tit: 'd', status: 'active', ph: 'accept', completed: true };
        [a, b, c, d].forEach((it) => addRow(mainList, it));
        placeViewerCard(makeCard());
        const handler = vi.fn();
        setAcceptAllHandler(handler);

        const stripClick = vi.fn();
        document.getElementById('todoMdViewerStrip').addEventListener('click', stripClick);
        stripButton().click();

        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler.mock.calls[0][0]).toEqual([a, c]);
        // The click stops propagation so it never reaches the strip.
        expect(stripClick).not.toHaveBeenCalled();
    });
});

describe('triggerAcceptAll', () => {
    it('is a no-op with nothing in Review', () => {
        const ml = document.createElement('div');
        ml.id = 'mainList';
        document.body.appendChild(ml);
        addRow(ml, { id: 'x', tit: 'x', status: 'active', ph: 'done' });
        const handler = vi.fn();
        setAcceptAllHandler(handler);
        expect(() => triggerAcceptAll()).not.toThrow();
        expect(handler).not.toHaveBeenCalled();
    });

    it('is a no-op with no handler registered', () => {
        const ml = document.createElement('div');
        ml.id = 'mainList';
        document.body.appendChild(ml);
        addRow(ml, { id: 'x', tit: 'x', status: 'active', ph: 'accept' });
        expect(() => triggerAcceptAll()).not.toThrow();
    });
});

describe('desktop CSS', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, '../src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

    it('hides the filter-bar Accept all on desktop whenever the strip exists', () => {
        expect(css).toMatch(/#mainBar:has\(#todoMdViewerStrip\)\s+\.taskAcceptAllBtn\s*\{\s*display:\s*none;?\s*\}/);
        expect(css).not.toMatch(/margin-bottom:\s*-34px/);
    });

    it('lets each phase pill size to its label on desktop', () => {
        expect(css).toMatch(/\.taskPhaseFilterPill\s*\{\s*flex:\s*1 1 auto;?\s*\}/);
    });

    it('right-aligns the strip accept control', () => {
        const m = css.match(/\.todoMdViewerStripReview\s*\{([^}]*)\}/);
        expect(m).not.toBeNull();
        expect(m[1]).toMatch(/margin-left:\s*auto/);
        expect(m[1]).toMatch(/height:\s*26px/);
    });
});
