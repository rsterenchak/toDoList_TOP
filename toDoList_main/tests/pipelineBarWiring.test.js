import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// The Pipeline tab's ready count and running dot as main.js wires them, on the
// desktop pill and the phone tab: the real shell, rows and filter. It covers that
// the count stays right while the task list is hidden behind another view, and that
// the top bar's arrow keys go straight from the view pills to the timer button.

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
let runState;
const realInnerWidth = window.innerWidth;

const settle = () => new Promise((r) => setTimeout(r, 20));
const $ = (id) => document.getElementById(id);
const TABS = ['viewPillPipeline', 'mobileTabPipeline'];
const RUNNING_CLASS = { viewPillPipeline: 'viewPill--running', mobileTabPipeline: 'mobileTab--running' };
// What the pill and the phone tab show and say, as one value: they always agree.
function status() {
    const [pill, tab] = TABS.map((id) => {
        const count = $(id).querySelector('.viewTabCount');
        return {
            count: count.hidden ? null : count.textContent,
            running: $(id).classList.contains(RUNNING_CLASS[id]),
            name: $(id).getAttribute('aria-label'),
        };
    });
    expect(tab).toEqual(pill);
    return pill;
}
const count = () => status().count;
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
    runState = await import('../src/runState.js');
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

describe('the ready count on the Pipeline tab', () => {
    it.each(['Pipeline', 'Projects', 'Understanding', 'Structure'])("matches the filter bar's count in %s, with no chips in the bar", (name) => {
        $('viewPill' + name).click();
        expect(count()).toBe('2');
        expect(barCount()).toBe('2');
        expect($('pipelineBar')).toBeNull();
        expect(document.querySelector('.pipelineChip')).toBeNull();
        expect($('viewSwitcher').nextElementSibling.id).toBe('pomodoroToggle');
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

    it('is gone when the last project is', async () => {
        document.querySelectorAll('#projChild').forEach((r) => r.remove());
        listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
        $('mainList').replaceChildren();
        await settle();
        expect(status()).toEqual({ count: null, running: false, name: 'Pipeline' });
    });

    it('comes after the label and before the dot, both hidden from assistive tech', () => {
        TABS.forEach((id) => {
            const spans = Array.from($(id).children).slice(-2);
            expect(spans.map((n) => n.className)).toEqual(['viewTabCount', 'agentWorkingMarker']);
            expect(spans.every((n) => n.getAttribute('aria-hidden') === 'true')).toBe(true);
        });
        expect($('viewPillPipeline').firstChild.textContent).toBe('PIPELINE');
        expect($('mobileTabPipeline').children[1].textContent).toBe('Pipeline');
    });
});

describe('the running dot on the Pipeline tab', () => {
    const startRun = (project) => runState.writeActiveRun(project, { correlationId: 'c-' + project, dispatchedAt: Date.now() });

    afterEach(() => ['Alpha', 'Beta'].forEach((p) => runState.clearActiveRun(p)));

    it.each(['Pipeline', 'Projects', 'Understanding', 'Structure'])('follows the Running strip in %s', (name) => {
        $('viewPill' + name).click();
        expect(status()).toEqual({ count: '2', running: false, name: 'Pipeline, 2 ready' });
        startRun('Alpha');
        expect(status()).toEqual({ count: '2', running: true, name: 'Pipeline, 2 ready, a run going' });
        runState.clearActiveRun('Alpha');
        expect(status()).toEqual({ count: '2', running: false, name: 'Pipeline, 2 ready' });
    });

    it('is named on its own when nothing is ready', () => {
        listLogic.listItems('Alpha').forEach((i) => { i.entryId = ''; });
        document.dispatchEvent(new CustomEvent(inject.TODO_RUN_STATUS_EVENT));
        expect(status()).toEqual({ count: null, running: false, name: 'Pipeline' });
        startRun('Alpha');
        expect(status()).toEqual({ count: null, running: true, name: 'Pipeline, a run going' });
    });

    it('is shown by its class alone, breathing only when motion is allowed', () => {
        const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');
        const uses = css.split('#viewPillPipeline.viewPill--running .agentWorkingMarker,').slice(1);
        expect(uses).toHaveLength(2);
        expect(uses[0]).toMatch(/^[^{]*\{\s*display: inline-block;/);
        expect(uses[1]).toMatch(/^[^{]*\{\s*animation: agentDotBreathe/);
        expect(css).toMatch(/\.viewTabCount\[hidden\] \{ display: none; \}/);
    });
});

describe('top bar arrow keys', () => {
    const BUTTONS = ['pomodoroToggle', 'musicToggle', 'focusModeToggle', 'usageSpendToggle', 'assistantToggle', 'settingsToggle'];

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

    it('ArrowRight carries on from the last view pill to the settings button', () => {
        const stops = ['viewPillProjects', 'viewPillUnderstanding', 'viewPillStructure', ...BUTTONS];
        expect(walk('viewPillPipeline', 'ArrowRight', stops.length)).toEqual(stops);
    });

    it("ArrowLeft walks back into the active view's pill and out to the sidebar button", () => {
        $('viewPillStructure').click();
        const stops = [
            ...BUTTONS.slice(0, -1).reverse(),
            'viewPillStructure', 'viewPillUnderstanding', 'viewPillProjects', 'viewPillPipeline', 'sidebarToggle',
        ];
        expect(walk('settingsToggle', 'ArrowLeft', stops.length)).toEqual(stops);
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
});
