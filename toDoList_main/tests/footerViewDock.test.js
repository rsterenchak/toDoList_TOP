import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The view pills' home in the desktop footer line, in the real shell: where they
// sit, the arrow keys in, out and around them, and the ghost keeping off them.

localStorage.setItem('todoapp_onboardingComplete', 'true');

let main;
let listLogic;
const realInnerWidth = window.innerWidth;
const realClientRects = Element.prototype.getClientRects;
const PILLS = ['viewPillPipeline', 'viewPillTesting'];

const $ = (id) => document.getElementById(id);
const focused = () => document.activeElement.id;
const openStream = () => $('drawerStreamBtn').click();
const tabStops = () => PILLS.map((id) => $(id).getAttribute('tabindex'));

// Presses `key` from `fromId`; returns whether the document-level handlers saw it.
function press(key, fromId) {
    if (fromId) $(fromId).focus();
    const reached = vi.fn();
    document.addEventListener('keydown', reached);
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    document.removeEventListener('keydown', reached);
    return reached.mock.calls.length > 0;
}

beforeAll(async () => {
    window.innerWidth = 1300;
    // jsdom does no layout, and taskFilter.js reads an empty list as "not on screen".
    const { isRendered } = await import('../src/popoverNav.js');
    Element.prototype.getClientRects = function() { return isRendered(this) ? [{}] : []; };
    ({ listLogic } = await import('../src/listLogic.js'));
    main = await import('../src/main.js');
    document.body.appendChild(main.component());
    listLogic.listProjectsArray().forEach((p) => listLogic.removeProject(p));
    listLogic.addProject('Alpha');
    listLogic.addToDo('Alpha', 'a1');
    main.restoreFromStorage();
    await new Promise((r) => setTimeout(r, 20));
    // style.css isn't loaded here, so hide what its desktop rules hide in the bar.
    ['sidebarToggle', 'pomodoroToggle', 'musicToggle', 'focusModeToggle', 'usageSpendToggle', 'assistantToggle']
        .forEach((id) => { $(id).style.display = 'none'; });
    document.querySelectorAll('.mobileProjChev').forEach((el) => { el.style.display = 'none'; });
});

afterAll(() => {
    window.innerWidth = realInnerWidth;
    Element.prototype.getClientRects = realClientRects;
});

beforeEach(openStream);

describe('where the pills sit', () => {
    it('is the footer line, between the version label and the counts', () => {
        expect([...$('footBar').children].map((n) => n.id)).toEqual(['footVersion', 'viewSwitcher', 'footCounts']);
        expect([...$('viewSwitcher').children].map((n) => n.id)).toEqual(PILLS);
        expect($('viewSwitcher').getAttribute('role')).toBe('tablist');
        expect($('viewSwitcher').getAttribute('aria-label')).toBe('Switch view');
        expect($('navBar').querySelector('#viewSwitcher, .viewPill')).toBeNull();
    });

    it('leaves the project pill and its counts at the left of the top bar', () => {
        const ids = [...$('navBar').children].map((n) => n.id);
        expect(ids.slice(0, 4)).toEqual(['sidebarToggle', 'mobileProjHeader', 'mobileProjStats', 'pomodoroToggle']);
    });

    it.each(PILLS)('%s still switches view and marks itself active', (id) => {
        $(id).click();
        PILLS.forEach((other) => {
            expect($(other).classList.contains('active')).toBe(other === id);
            expect($(other).getAttribute('aria-pressed')).toBe(String(other === id));
            expect($(other).getAttribute('tabindex')).toBe(other === id ? '0' : '-1');
        });
        expect(document.body.dataset.view).toBe(id.replace('viewPill', '').toLowerCase());
    });
});

describe('arrow keys along the footer line', () => {
    it('ArrowLeft on the first pill lands on the version label, and ArrowRight returns to the active pill', () => {
        $('viewPillTesting').click();
        expect(press('ArrowLeft', 'viewPillPipeline')).toBe(false);
        expect(focused()).toBe('footVersion');
        expect(press('ArrowRight')).toBe(false);
        expect(focused()).toBe('viewPillTesting');
        expect(tabStops()).toEqual(['-1', '0']);
    });

    it.each([
        ['drawerStreamBtn', 'projects'],
        ['drawerResultsBtn', 'results'],
        ['drawerUnderstandingBtn', 'understanding'],
        ['drawerStructureBtn', 'structure'],
    ])('with %s\'s view on screen no pill is active, the first is the tab stop, and ArrowRight from the version label lands on it', (id, view) => {
        $('viewPillTesting').click();
        $(id).click();
        expect(document.body.dataset.view).toBe(view);
        PILLS.forEach((id) => {
            expect($(id).classList.contains('active')).toBe(false);
            expect($(id).getAttribute('aria-pressed')).toBe('false');
        });
        expect(tabStops()).toEqual(['0', '-1']);

        expect(press('ArrowRight', 'footVersion')).toBe(false);
        expect(focused()).toBe('viewPillPipeline');
        PILLS.slice(1).forEach((id) => {
            press('ArrowRight');
            expect(focused()).toBe(id);
        });
    });

    it('ArrowRight on the last pill does nothing, and never reaches the pane handlers', () => {
        expect(press('ArrowRight', 'viewPillTesting')).toBe(false);
        expect(focused()).toBe('viewPillTesting');
    });

    it.each(PILLS)('ArrowDown on %s does nothing, and never reaches the pane handlers', (id) => {
        expect(press('ArrowDown', id)).toBe(false);
        expect(focused()).toBe(id);
    });

    it('leaves the version label its other keys, and every modified arrow alone', () => {
        expect(press('ArrowUp', 'footVersion')).toBe(true);
        $('viewPillTesting').focus();
        const e = new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true });
        $('viewPillTesting').dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);
    });
});

describe('ArrowUp in and out of the pane', () => {
    it('from the first pill lands on the filter bar while Stream is on screen', () => {
        expect(press('ArrowUp', 'viewPillPipeline')).toBe(false);
        expect($('taskFilterBar').contains(document.activeElement)).toBe(true);
    });

    it('from the Pipeline pill lands inside the Pipeline view', () => {
        $('viewPillPipeline').click();
        $('taskFilterBar').style.display = 'none'; // as style.css has it outside Stream
        expect(press('ArrowUp', 'viewPillPipeline')).toBe(false);
        expect($('pipelineView').contains(document.activeElement)).toBe(true);
        $('taskFilterBar').style.display = '';
    });

    it('from the filter bar lands on the first control showing in the top bar', () => {
        press('ArrowUp', 'viewPillPipeline');
        expect(press('ArrowUp')).toBe(false);
        expect(focused()).toBe('settingsToggle');

        $('pomodoroToggle').style.display = '';
        press('ArrowUp', 'viewPillPipeline');
        press('ArrowUp');
        expect(focused()).toBe('pomodoroToggle');
        $('pomodoroToggle').style.display = 'none';
    });

    it('from the filter bar stays put when there is no top bar', () => {
        $('navBar').style.display = 'none';
        press('ArrowUp', 'viewPillPipeline');
        const from = document.activeElement;
        expect(press('ArrowUp')).toBe(false);
        expect(document.activeElement).toBe(from);
        $('navBar').style.display = '';
    });

    it('from the new-task input goes by the filter bar, or straight to the top bar without one', () => {
        const input = () => document.querySelector('#mainList #toDoChild:has(#addGlyph) #toDoInput');
        input().focus();
        press('ArrowUp');
        expect($('taskFilterBar').contains(document.activeElement)).toBe(true);

        $('taskFilterBar').style.display = 'none';
        input().focus();
        press('ArrowUp');
        expect(focused()).toBe('settingsToggle');
        $('taskFilterBar').style.display = '';
    });
});

describe('the ghost', () => {
    it("keeps its pointer box above the pills, wherever it wanders", async () => {
        const { createCompanion } = await import('../src/companion.js');
        const realMatchMedia = window.matchMedia;
        const realInnerHeight = window.innerHeight;
        window.matchMedia = () => ({ matches: true });
        window.innerHeight = 900;
        localStorage.setItem('todoapp_companion_enabled', 'true');
        const pillsTop = 844;
        $('viewSwitcher').getBoundingClientRect = () => ({ top: pillsTop });
        const frames = [];
        const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((fn) => frames.push(fn));
        vi.useFakeTimers();
        const random = vi.spyOn(Math, 'random').mockReturnValue(1);

        const ghost = createCompanion(document);
        const bottom = () => ghost.getPosition().y + 56 + 10;
        expect(bottom()).toBeLessThanOrEqual(pillsTop);
        vi.advanceTimersByTime(2500);
        let steps = 0;
        while (frames.length && steps++ < 2000) {
            frames.shift()();
            expect(bottom()).toBeLessThanOrEqual(pillsTop);
        }
        expect(steps).toBeGreaterThan(10);

        ghost.destroy();
        random.mockRestore();
        vi.useRealTimers();
        raf.mockRestore();
        window.matchMedia = realMatchMedia;
        window.innerHeight = realInnerHeight;
    });
});
