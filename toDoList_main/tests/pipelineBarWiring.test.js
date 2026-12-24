import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// The pipeline chips as main.js wires them: the real shell, rows and run deck.
// It covers what the dep-level pipelineBar.test.js can't — that the Ready count
// stays right while the task list is hidden behind Structure or Understanding,
// and that the chips sit in the top bar's arrow-key order.

localStorage.setItem('todoapp_onboardingComplete', 'true');

// Every project row has its own #projInput. jsdom answers a scoped '#id' lookup
// with the document's first match, where a browser stays in scope, so send those
// through the attribute form.
const scopedQuery = Element.prototype.querySelector;
Element.prototype.querySelector = function(selector) {
    return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
};

let main;
let listLogic;
let inject;
const realInnerWidth = window.innerWidth;

const settle = () => new Promise((r) => setTimeout(r, 20));
const $ = (id) => document.getElementById(id);
const count = () => $('pipelineReadyChip').querySelector('.pipelineChipCount').textContent;
const barCount = () => document.querySelector('.taskRunDeckBtn').textContent.replace(/\D/g, '');
const view = () => $('mainBar').getAttribute('data-view');

function injectEntry(project, title) {
    const item = listLogic.listItems(project).find((i) => i.tit === title);
    item.entryId = 'e-' + title;
    inject.markEntryPresentLocally('me/' + project, item.entryId);
}

function selectProject(name) {
    Array.from(document.querySelectorAll('#projChild'))
        .find((r) => r.querySelector('#projInput').value === name)
        .click();
}

function press(key) {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

beforeAll(async () => {
    window.innerWidth = 1300;
    ({ listLogic } = await import('../src/listLogic.js'));
    inject = await import('../src/inject.js');
    main = await import('../src/main.js');
    document.body.appendChild(main.component());
});

afterAll(() => {
    window.innerWidth = realInnerWidth;
    Element.prototype.querySelector = scopedQuery;
});

beforeEach(async () => {
    listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
    listLogic.addProject('Alpha');
    listLogic.addToDo('Alpha', 'a1');
    listLogic.addToDo('Alpha', 'a2');
    listLogic.addProject('Beta');
    listLogic.addToDo('Beta', 'b1');
    injectEntry('Alpha', 'a1');
    injectEntry('Alpha', 'a2');
    injectEntry('Beta', 'b1');
    $('sideMa').replaceChildren();
    $('mainList').replaceChildren();
    $('viewPillProjects').click();
    main.restoreFromStorage();
    selectProject('Alpha');
    await settle();
});

describe('Ready chip in the app', () => {
    it.each(['Pipeline', 'Projects', 'Understanding', 'Structure'])("matches the filter bar's count in %s", async (name) => {
        $('viewPill' + name).click();
        expect(count()).toBe('2');
        expect(barCount()).toBe('2');
    });

    it.each(['Pipeline', 'Understanding', 'Structure'])('follows an inject and a project switch made from %s', async (name) => {
        $('viewPill' + name).click();
        listLogic.addToDo('Alpha', 'a3');
        listLogic.listItems('Alpha').find((i) => i.tit === 'a2').entryId = '';
        document.dispatchEvent(new CustomEvent(inject.TODO_RUN_STATUS_EVENT));
        expect(view()).toBe(name.toLowerCase());
        expect(count()).toBe('1');
        expect(barCount()).toBe('1');

        injectEntry('Alpha', 'a2');
        document.dispatchEvent(new CustomEvent(inject.TODO_RUN_STATUS_EVENT));
        expect(count()).toBe('2');

        selectProject('Beta');
        await settle();
        expect(count()).toBe('1');
    });

    it('goes back to 0 when the last project is gone', async () => {
        document.querySelectorAll('#projChild').forEach((r) => r.remove());
        listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
        $('mainList').replaceChildren();
        await settle();
        expect(count()).toBe('0');
        expect($('pipelineReadyChip').disabled).toBe(true);
    });

    it('opens the same run deck from Structure, and Escape hands focus back', () => {
        const cards = () => Array.from(document.querySelectorAll('.runDeckCard'), (c) => c.textContent);
        document.querySelector('.taskRunDeckBtn').click();
        const fromFilterBar = cards();
        press('Escape');
        expect(fromFilterBar).toHaveLength(2);
        expect(cards()).toHaveLength(0);

        $('viewPillStructure').click();
        $('pipelineReadyChip').focus();
        $('pipelineReadyChip').click();
        expect(cards()).toEqual(fromFilterBar);
        press('Escape');
        expect(cards()).toHaveLength(0);
        expect(document.activeElement.id).toBe('pipelineReadyChip');
        expect(view()).toBe('structure');
    });
});

describe('top bar arrow keys', () => {
    const CHIPS = ['pipelineReadyChip', 'pipelineRunsChip', 'pipelineReposChip'];
    const AFTER_CHIPS = ['pomodoroToggle', 'musicToggle', 'focusModeToggle', 'usageSpendToggle', 'assistantToggle', 'settingsToggle'];

    // Presses `key` `times` times, and returns where focus was after each.
    function walk(fromId, key, times) {
        $(fromId).focus();
        const seen = [];
        for (let i = 0; i < times; i++) {
            press(key);
            seen.push(document.activeElement.id);
        }
        return seen;
    }

    // Empties the list, which is what takes the Ready count to 0.
    function disableReadyChip() {
        $('mainList').replaceChildren();
        window.dispatchEvent(new Event('resize')); // re-applies the task filter
        expect($('pipelineReadyChip').disabled).toBe(true);
    }

    it('ArrowRight carries on from the last view pill to the settings button', () => {
        const stops = ['viewPillProjects', 'viewPillUnderstanding', 'viewPillStructure', ...CHIPS, ...AFTER_CHIPS];
        expect(walk('viewPillPipeline', 'ArrowRight', stops.length)).toEqual(stops);
    });

    it("ArrowLeft walks back into the active view's pill and out to the sidebar button", () => {
        $('viewPillStructure').click();
        const stops = [
            ...AFTER_CHIPS.slice(0, -1).reverse(), ...CHIPS.slice().reverse(),
            'viewPillStructure', 'viewPillUnderstanding', 'viewPillProjects', 'viewPillPipeline', 'sidebarToggle',
        ];
        expect(walk('settingsToggle', 'ArrowLeft', stops.length)).toEqual(stops);
    });

    it('ArrowRight from the last pill skips the Ready chip while it is disabled', () => {
        disableReadyChip();
        $('viewPillStructure').focus();
        press('ArrowRight');
        expect(document.activeElement.id).toBe('pipelineRunsChip');
    });

    it('ArrowRight from the last pill lands on the pomodoro button when there are no chips', () => {
        const bar = $('pipelineBar');
        const next = bar.nextSibling;
        bar.remove();
        try {
            $('viewPillStructure').focus();
            press('ArrowRight');
            expect(document.activeElement.id).toBe('pomodoroToggle');
        } finally {
            next.before(bar);
        }
    });

    it('an arrow key on any pill never reaches the document-level pane handler', () => {
        const reached = [];
        const spy = (e) => reached.push(e.target.id + ' ' + e.key);
        document.addEventListener('keydown', spy);
        try {
            ['viewPillPipeline', 'viewPillProjects', 'viewPillUnderstanding', 'viewPillStructure'].forEach((id) => {
                ['ArrowLeft', 'ArrowRight'].forEach((key) => {
                    $(id).focus();
                    press(key);
                    expect($('navBar').contains(document.activeElement)).toBe(true);
                });
            });
        } finally {
            document.removeEventListener('keydown', spy);
        }
        expect(reached).toEqual([]);
    });

    it('walks the chips between the view pills and the pomodoro button', () => {
        $('pomodoroToggle').focus();
        const seen = [];
        for (let i = 0; i < 4; i++) { press('ArrowLeft'); seen.push(document.activeElement.id); }
        expect(seen).toEqual(['pipelineReposChip', 'pipelineRunsChip', 'pipelineReadyChip', 'viewPillProjects']);
        $('pipelineReposChip').focus();
        press('ArrowRight');
        expect(document.activeElement.id).toBe('pomodoroToggle');
    });

    it('skips the Ready chip while it is disabled', () => {
        disableReadyChip();
        $('pipelineRunsChip').focus();
        press('ArrowLeft');
        expect(document.activeElement.id).toBe('viewPillProjects');
    });
});
