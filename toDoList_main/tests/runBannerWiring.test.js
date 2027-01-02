import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerInParts } from './answerInParts.js';
import { clearActiveRun, writeActiveRun } from '../src/runState.js';

// The banner as main.js wires it: the real shell, the real project rows and the
// real Pipeline view, with only the agent_queue reads faked. It covers what the
// dep-level runBanner.test.js can't — that a tap really moves the app to the
// run's project and to the Pipeline view, which then lists the run the banner
// named, and that the Pipeline tab's dot follows the same runs.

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
let store;
let queueRows = [];
const realInnerWidth = window.innerWidth;

const settle = () => new Promise((r) => setTimeout(r, 20));
const banner = () => document.getElementById('runBanner');
const view = () => document.getElementById('mainBar').getAttribute('data-view');
const selected = () => document.querySelector('.selectedProject #projInput').value;

function query(rows) {
    return Object.assign(answerInParts(Promise.resolve({ data: rows, error: null })), {
        eq: (col, value) => answerInParts(Promise.resolve({ data: rows.filter((r) => r[col] === value), error: null })),
    });
}

function row(project, over) {
    return Object.assign({
        id: 'q-' + project,
        project_id: listLogic.getProjectId(project),
        state: 'running',
        created_at: new Date().toISOString(),
        correlation_id: 'c-' + project,
        entry_id: 'e-' + project,
        draft: '- [ ] **[HIGH]** Ship ' + project,
    }, over);
}

async function show(rows) {
    queueRows = rows;
    await store.loadAllQueueRows();
    store.notifyQueueChange();
}

beforeAll(async () => {
    window.innerWidth = 390;
    const { supabase } = await import('../src/supabaseClient.js');
    const from = supabase.from;
    supabase.from = (table) => (table === 'agent_queue'
        ? { ...from(table), select: () => query(queueRows) }
        : from(table));
    ({ listLogic } = await import('../src/listLogic.js'));
    store = await import('../src/agentQueueStore.js');
    main = await import('../src/main.js');
    document.body.appendChild(main.component());
});

beforeEach(async () => {
    listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
    ['Alpha', 'Beta'].forEach((p) => {
        listLogic.addProject(p);
        listLogic.addToDo(p, p + ' task');
    });
    document.getElementById('sideMa').replaceChildren();
    document.getElementById('mainList').replaceChildren();
    document.getElementById('drawerStreamBtn').click();
    main.restoreFromStorage();
    await settle();
});

afterEach(() => { window.innerWidth = realInnerWidth; });

describe('the running banner in the app', () => {
    it('takes one run in another project to that project\'s Pipeline view', async () => {
        window.innerWidth = 390;
        await show([row('Beta')]);
        expect(selected()).toBe('Alpha');
        expect(banner().hidden).toBe(false);
        expect(banner().querySelector('.runBannerText').textContent).toBe('Beta · Ship Beta');

        banner().click();
        await settle();
        expect(selected()).toBe('Beta');
        expect(view()).toBe('pipeline');
        expect(document.getElementById('claudeSheet').classList.contains('open')).toBe(false);
        expect(document.querySelector('#pipelineView .pipelineRun .runBannerText').textContent).toBe('Beta · Ship Beta');
        // The run is now in the selected project, so another tap switches nothing.
        expect(banner().getAttribute('aria-label')).toBe('1 run in progress, open Pipeline');
    });

    it.each(['Understanding', 'Structure'])('goes to Pipeline from %s too', async (name) => {
        window.innerWidth = 390;
        document.getElementById('drawer' + name + 'Btn').click();
        await show([row('Beta')]);
        banner().click();
        await settle();
        expect(selected()).toBe('Beta');
        expect(view()).toBe('pipeline');
    });

    it('is repeated by the Pipeline view, where a tap on the run stays put', async () => {
        document.getElementById('mobileTabPipeline').click();
        await show([row('Beta')]);
        const strip = () => document.querySelector('#pipelineView .pipelineRun');
        expect(strip().querySelector('.runBannerText').textContent).toBe('Beta · Ship Beta');
        strip().querySelector('button').click();
        await settle();
        expect(selected()).toBe('Beta');
        expect(view()).toBe('pipeline');
        expect(strip().querySelector('button')).toBeNull();

        await show([]);
        expect(document.querySelector('.pipelineRunning').textContent).toBe('Nothing running');
    });

    it('stops the Pipeline view\'s clock when that view is left', async () => {
        document.getElementById('drawerStreamBtn').click();
        await show([row('Alpha')]);
        const started = vi.spyOn(window, 'setInterval');
        const stopped = vi.spyOn(window, 'clearInterval');
        document.getElementById('mobileTabPipeline').click();
        expect(started).toHaveBeenCalledTimes(1);
        document.getElementById('drawerStructureBtn').click();
        expect(stopped).toHaveBeenCalledWith(started.mock.results[0].value);
        started.mockRestore();
        stopped.mockRestore();
    });

    it('changes no selection with two runs', async () => {
        window.innerWidth = 390;
        await show([row('Alpha'), row('Beta', { state: 'dispatched' })]);
        banner().click();
        await settle();
        expect(selected()).toBe('Alpha');
        expect(view()).toBe('pipeline');
    });
});

describe('the Pipeline tab\'s dot', () => {
    const dotted = () => document.getElementById('mobileTabPipeline').classList.contains('mobileTab--running');

    it('shows in every view while a run is in flight in any project', async () => {
        await show([]);
        expect(dotted()).toBe(false);
        await show([row('Beta')]);
        for (const id of ['drawerStreamBtn', 'drawerUnderstandingBtn', 'drawerStructureBtn', 'mobileTabPipeline']) {
            document.getElementById(id).click();
            expect(selected()).toBe('Alpha');
            expect(dotted()).toBe(true);
        }
        await show([]);
        expect(dotted()).toBe(false);
    });

    it('covers a Run backlog run, which has no queue row', async () => {
        await show([]);
        writeActiveRun('Alpha', { correlationId: 'backlog', dispatchedAt: Date.now() });
        expect(dotted()).toBe(true);
        clearActiveRun('Alpha');
        expect(dotted()).toBe(false);
    });
});
