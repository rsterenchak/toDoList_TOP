import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The way to Stream that main.js hands the Seed tasks dialog.
const seed = vi.hoisted(() => ({ showStream: null }));
vi.mock('../src/seedTasksModal.js', async (importOriginal) => ({
    ...(await importOriginal()),
    setSeedTasksStreamSwitch: (fn) => { seed.showStream = fn; },
}));

// The Pipeline tab's ready count and running dot as main.js wires them, on the
// desktop pill and the phone tab: the real shell, rows and filter. It covers that
// the count stays right while the task list is hidden behind another view, and that
// the top bar's arrow keys go straight from the view pills to the timer button. Also
// the drawer's way to Stream, and that another project keeps the view on screen.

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
// Stream has no pill with an account; the drawer opens it.
const open = (name) => $(name === 'Stream' ? 'drawerStreamBtn' : 'viewPill' + name).click();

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

let keysAfterStart;

beforeAll(async () => {
    window.innerWidth = 1300;
    ['todoapp_streamMode', 'todoapp_ideaProject'].forEach((key) => localStorage.setItem(key, 'ideas'));
    ({ listLogic } = await import('../src/listLogic.js'));
    inject = await import('../src/inject.js');
    runState = await import('../src/runState.js');
    main = await import('../src/main.js');
    keysAfterStart = Object.keys(localStorage);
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
    open('Stream');
    main.restoreFromStorage();
    selectProject('Alpha');
    await settle();
});

describe('the ready count on the Pipeline tab', () => {
    it.each(['Pipeline', 'Stream', 'Understanding', 'Structure'])("matches the filter bar's count in %s, with no chips in the bar", (name) => {
        open(name);
        expect(count()).toBe('2');
        expect(barCount()).toBe('2');
        expect($('pipelineBar')).toBeNull();
        expect(document.querySelector('.pipelineChip')).toBeNull();
        expect($('navBar').querySelector('.viewPill')).toBeNull();
    });

    it.each(['Pipeline', 'Understanding', 'Structure'])('follows an inject and a project switch made from %s', async (name) => {
        open(name);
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

it('removes what the Ideas list stored when the app starts', () => {
    expect(keysAfterStart).not.toContain('todoapp_streamMode');
    expect(keysAfterStart).not.toContain('todoapp_ideaProject');
});

describe('Stream, opened from the drawer', () => {
    it('closes the drawer, shows Stream, marks no tab, and is the current page in the drawer', () => {
        open('Pipeline');
        expect($('drawerStreamBtn').hasAttribute('aria-current')).toBe(false);
        $('sidebarToggle').click();
        expect($('sideBar').classList.contains('sidebar-open')).toBe(true);

        $('drawerStreamBtn').click();
        expect($('sideBar').classList.contains('sidebar-open')).toBe(false);
        expect(view()).toBe('projects');
        expect($('drawerStreamBtn').getAttribute('aria-current')).toBe('page');
        expect(document.querySelectorAll('.viewPill.active, .mobileTab.active')).toHaveLength(0);

        open('Results');
        expect($('drawerStreamBtn').hasAttribute('aria-current')).toBe(false);
    });

    it('is where the Seed tasks dialog ends, with the task list in front', () => {
        open('Pipeline');
        seed.showStream();
        expect(view()).toBe('projects');
    });
});

describe('picking another project', () => {
    const selected = () => document.querySelector('.selectedProject').querySelector('#projInput').value;

    it.each(['Pipeline', 'Testing', 'Results', 'Stream', 'Understanding', 'Structure'])(
        'keeps %s on screen, from a restored row and from one made in this session', async (name) => {
            const { createProjectByName } = await import('../src/projectCreate.js');
            open(name);
            createProjectByName('Gamma');
            await settle();
            expect(view()).toBe('projects'); // making one still opens Stream

            open(name);
            const shown = view();
            for (const project of ['Beta', 'Gamma', 'Alpha']) {
                // Whatever the two repo views show belongs to the last project.
                const stale = ['understandingView', 'structureView'].map((id) => {
                    const el = document.createElement('i');
                    $(id).appendChild(el);
                    return el;
                });
                selectProject(project);
                await settle();
                expect(selected()).toBe(project);
                expect(view()).toBe(shown);
                expect(localStorage.getItem('todoapp_active_view')).toBe(shown);
                expect(stale.map((el) => el.isConnected)).toEqual([name !== 'Understanding', name !== 'Structure']);
            }
            expect(count()).toBe('2');
        });
});

describe('the running dot on the Pipeline tab', () => {
    const startRun = (project) => runState.writeActiveRun(project, { correlationId: 'c-' + project, dispatchedAt: Date.now() });

    afterEach(() => ['Alpha', 'Beta'].forEach((p) => runState.clearActiveRun(p)));

    it.each(['Pipeline', 'Stream', 'Understanding', 'Structure'])('follows the Running strip in %s', (name) => {
        open(name);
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
        const uses = css.split('#viewPillPipeline.viewPill--running .agentWorkingMarker').slice(1);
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

    it('ArrowRight walks from the sidebar button to the settings button', () => {
        expect(walk('sidebarToggle', 'ArrowRight', BUTTONS.length)).toEqual(BUTTONS);
    });

    it('ArrowLeft walks back out to the sidebar button, with no view pill on the way', () => {
        $('viewPillStructure').click();
        const stops = [...BUTTONS.slice(0, -1).reverse(), 'sidebarToggle'];
        expect(walk('settingsToggle', 'ArrowLeft', stops.length)).toEqual(stops);
    });

    it('an arrow key on any pill never reaches the document-level pane handler', () => {
        const reached = [];
        const spy = (e) => reached.push(e.target.id + ' ' + e.key);
        document.addEventListener('keydown', spy);
        try {
            ['viewPillPipeline', 'viewPillTesting', 'viewPillResults', 'viewPillUnderstanding', 'viewPillStructure'].forEach((id) => {
                ['ArrowLeft', 'ArrowRight'].forEach((key) => {
                    $(id).focus();
                    press(key);
                    expect($('footBar').contains(document.activeElement)).toBe(true);
                });
            });
        } finally {
            document.removeEventListener('keydown', spy);
        }
        expect(reached).toEqual([]);
    });
});
