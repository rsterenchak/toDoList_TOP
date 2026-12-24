import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPipelineView } from '../src/pipelineView.js';

// The Pipeline view against stub deps: the rows it builds from the unrun entries,
// what each button asks for, and when it repaints. pipelineViewWiring.test.js
// covers the same view inside the real app.

function entry(title, priority, type) {
    return {
        tit: title,
        entryId: 'e-' + title,
        desc: '- [ ] **[' + priority + ']** ' + title + '\n  - Type: ' + type + '\n  - Description: Body of ' + title,
    };
}

let ready;
let linked;
let deps;
let countListener;
let view;

const $ = (sel) => view.el.querySelector(sel);
const titles = () => Array.from(view.el.querySelectorAll('.pipelineRowTitle'), (n) => n.textContent);
const runButtons = () => Array.from(view.el.querySelectorAll('.pipelineBtn--run'));

beforeEach(() => {
    ready = [entry('First thing', 'HIGH', 'feature'), entry('Second thing', 'LOW', 'bug')];
    linked = true;
    deps = {
        getReadyItems: () => ready.slice(),
        onReadyCount: (fn) => { countListener = fn; },
        openRunDeck: vi.fn(),
        hasLinkedRepo: () => linked,
        openInjectSettings: vi.fn(),
    };
    view = createPipelineView(deps);
    document.body.replaceChildren(view.el);
});

describe('the Ready section', () => {
    it('lists each unrun entry in order, with its chips and the count in the heading', () => {
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 2');
        expect(titles()).toEqual(['First thing', 'Second thing']);
        const chips = Array.from(view.el.querySelectorAll('.pipelineRow'), (row) =>
            Array.from(row.querySelectorAll('.runDeckChip'), (c) => c.textContent));
        expect(chips).toEqual([['HIGH', 'feature'], ['LOW', 'bug']]);
    });

    it('opens the deck on its own entry from each Run button', () => {
        runButtons()[1].click();
        expect(deps.openRunDeck).toHaveBeenLastCalledWith(ready[1]);
        runButtons()[0].click();
        expect(deps.openRunDeck).toHaveBeenLastCalledWith(ready[0]);
        expect(runButtons()[1].getAttribute('aria-label')).toBe('Run Second thing');
    });

    it('opens the whole deck from the heading button', () => {
        $('.pipelineRunDeckBtn').click();
        expect(deps.openRunDeck).toHaveBeenCalledWith();
    });

    it('repaints when the count listener fires', () => {
        ready = [ready[1], entry('Third thing', 'MEDIUM', 'feature'), ready[0]];
        countListener(3);
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 3');
        expect(titles()).toEqual(['Second thing', 'Third thing', 'First thing']);
        ready = [];
        countListener(0);
        expect($('#pipelineReadyTitle').textContent).toBe('Ready 0');
        expect(titles()).toEqual([]);
    });

    it('keeps focus on a Run button when a pass changes nothing, and still runs the current item', () => {
        runButtons()[1].focus();
        const replaced = entry('Second thing', 'LOW', 'bug');
        ready = [ready[0], replaced]; // a sync swaps the item objects
        countListener(2);
        expect(document.activeElement).toBe(runButtons()[1]);
        document.activeElement.click();
        expect(deps.openRunDeck.mock.calls[0][0]).toBe(replaced);
    });
});

describe('empty states', () => {
    it('says nothing is waiting, with the deck button disabled', () => {
        ready = [];
        view.render();
        expect($('.pipelineEmpty').textContent).toBe('Nothing waiting. Injected entries show up here.');
        expect($('.pipelineRunDeckBtn').disabled).toBe(true);
        expect(view.el.textContent).not.toContain('Link a repo');
    });

    it('offers Inject settings on a project with no repo, and clears once one is linked', () => {
        ready = [];
        linked = false;
        view.render();
        expect($('.pipelineEmpty').textContent).toBe('This project has no repo linked.');
        const link = Array.from(view.el.querySelectorAll('button')).find((b) => b.textContent === 'Link a repo');
        link.click();
        expect(deps.openInjectSettings).toHaveBeenCalledTimes(1);

        linked = true;
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        expect($('.pipelineEmpty').textContent).toBe('Nothing waiting. Injected entries show up here.');
    });
});
