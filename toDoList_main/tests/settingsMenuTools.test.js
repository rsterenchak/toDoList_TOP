import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The view rows and the Tools section of the top bar's menu, in the real shell: what they list, what
// each item opens, and that the bar's arrow keys pass over the buttons it replaces.

localStorage.setItem('todoapp_onboardingComplete', 'true');

let main;
let pomodoro;
let music;
let focusMode;
const realInnerWidth = window.innerWidth;

const $ = (id) => document.getElementById(id);
const items = () => [...document.querySelectorAll('#settingsMenu [role="menuitem"]')];
const labelOf = (item) => item.querySelector('.settingsMenuItemLabel').textContent;
const item = (label) => items().find((el) => labelOf(el) === label);
const stateOf = (label) => item(label).querySelector('.settingsMenuItemState').textContent;
const VIEW_ROWS = [['Stream', 'projects'], ['Results', 'results'], ['Understanding', 'understanding'], ['Structure', 'structure']];
const press = (key) => document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

function openMenu() {
    if (!$('settingsMenu')) $('settingsToggle').click();
}

// style.css isn't loaded here, so hide what its desktop rules hide.
const HIDDEN = ['musicToggle', 'focusModeToggle', 'usageSpendToggle', 'assistantToggle', 'pomodoroToggle', 'sidebarToggle'];
const setHidden = (id, hidden) => { $(id).style.display = hidden ? 'none' : ''; };

beforeAll(async () => {
    window.innerWidth = 1300;
    pomodoro = await import('../src/pomodoro.js');
    music = await import('../src/music.js');
    focusMode = await import('../src/focusMode.js');
    main = await import('../src/main.js');
    document.body.appendChild(main.component());
    main.restoreFromStorage();
    await new Promise((r) => setTimeout(r, 20));
});

afterAll(() => { window.innerWidth = realInnerWidth; });

beforeEach(() => {
    HIDDEN.forEach((id) => setHidden(id, true));
    document.body.classList.remove('claudeUnavailable');
    document.body.classList.add('chatPaneCollapsed');
});

afterEach(() => {
    press('Escape');
    if ($('settingsMenu')) $('settingsToggle').click();
    pomodoro.ensurePomodoro().reset();
    localStorage.removeItem('todoapp_accessMode');
    document.querySelectorAll('.claudeUnavailableTooltip, #usageSpendBackdrop').forEach((el) => el.remove());
});

describe('what the menu lists', () => {
    it('opens with the views that have no pill, then Tools between dividers, then Theme and the rest', () => {
        openMenu();
        const menu = $('settingsMenu');
        expect(menu.firstElementChild).toBe(item('Stream'));
        expect(menu.children[4].className).toBe('settingsMenuDivider');
        expect(menu.children[5].textContent).toBe('Tools');
        expect(items().map(labelOf).slice(0, 11)).toEqual([
            'Stream', 'Results', 'Understanding', 'Structure', 'Timer', 'Music', 'Focus mode', 'API spend', 'Assistant', 'Theme', 'Toggle floating ghost',
        ]);
        expect(item('Assistant').nextElementSibling.className).toBe('settingsMenuDivider');
        expect(item('Assistant').nextElementSibling.nextElementSibling).toBe(item('Theme'));
    });

    it('opens with focus on Stream, and the arrows walk on from there', () => {
        openMenu();
        expect(document.activeElement).toBe(item('Stream'));
        press('ArrowDown');
        expect(document.activeElement).toBe(item('Results'));
        press('ArrowUp');
        press('ArrowUp');
        expect(document.activeElement).toBe(items().at(-1));
    });

    it('leaves out the view rows, API spend and Assistant without an account', () => {
        localStorage.setItem('todoapp_accessMode', 'local');
        openMenu();
        expect($('settingsMenu').firstElementChild.textContent).toBe('Tools');
        expect(items().map(labelOf).slice(0, 4)).toEqual(['Timer', 'Music', 'Focus mode', 'Theme']);
        VIEW_ROWS.forEach(([label]) => expect(item(label)).toBeUndefined());
        expect(item('API spend')).toBeUndefined();
        expect(item('Assistant')).toBeUndefined();
    });

    it('stays open when it scrolls inside itself, and closes when the page scrolls', () => {
        openMenu();
        $('settingsMenu').dispatchEvent(new Event('scroll'));
        expect($('settingsMenu')).not.toBeNull();
        document.dispatchEvent(new Event('scroll'));
        expect($('settingsMenu')).toBeNull();
    });
});

describe('the state on the right of each row', () => {
    it('shows the time left as m:ss while the timer is running or paused', () => {
        const timer = pomodoro.ensurePomodoro();
        openMenu();
        expect(stateOf('Timer')).toBe('');
        expect(item('Timer').querySelector('.settingsMenuItemState').style.display).toBe('none');
        $('settingsToggle').click();

        timer.setMode('short');
        timer.start();
        openMenu();
        expect(stateOf('Timer')).toMatch(/^(5:00|4:59)$/);
        $('settingsToggle').click();
        timer.pause();
        openMenu();
        expect(stateOf('Timer')).toMatch(/^(5:00|4:59)$/);
    });

    it.each([['PLAYING', 'Playing'], ['BUFFERING', 'Playing'], ['PAUSED', ''], ['IDLE', '']])(
        'reads music %s as "%s"', (status, text) => {
            const state = music.ensureMusic().getState();
            const spy = vi.spyOn(music.ensureMusic(), 'getState').mockReturnValue({ ...state, status });
            openMenu();
            expect(stateOf('Music')).toBe(text);
            spy.mockRestore();
        });
});

describe('what each item opens', () => {
    it.each(VIEW_ROWS)('%s opens its view, and alone reads Open while it is on screen', (label, view) => {
        $('viewPillPipeline').click();
        openMenu();
        VIEW_ROWS.forEach(([other]) => expect(stateOf(other)).toBe(''));
        item(label).click();
        expect($('settingsMenu')).toBeNull();
        expect(document.body.dataset.view).toBe(view);
        expect(localStorage.getItem('todoapp_active_view')).toBe(view);
        openMenu();
        VIEW_ROWS.forEach(([other]) => expect(stateOf(other)).toBe(other === label ? 'Open' : ''));
    });

    it('puts no no-repo marker on a view row', () => {
        openMenu();
        expect($('settingsMenu').querySelector('.agentNoRepoMarker')).toBeNull();
    });

    it('Timer opens the timer popover, which stays open, and focus comes back to Menu', () => {
        openMenu();
        item('Timer').click();
        expect($('settingsMenu')).toBeNull();
        expect($('pomodoroPopover')).not.toBeNull();
        press('Escape');
        expect($('pomodoroPopover')).toBeNull();
        expect(document.activeElement.id).toBe('settingsToggle');
    });

    it('Music opens the music popover, which stays open, and focus comes back to Menu', () => {
        openMenu();
        item('Music').click();
        expect($('settingsMenu')).toBeNull();
        expect($('musicPopover').classList.contains('open')).toBe(true);
        press('Escape');
        expect($('musicPopover').classList.contains('open')).toBe(false);
        expect(document.activeElement.id).toBe('settingsToggle');
    });

    it('Focus mode enters focus mode', () => {
        vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
        const activate = vi.spyOn(focusMode.ensureFocusMode(), 'activate').mockImplementation(() => {});
        openMenu();
        item('Focus mode').click();
        expect(activate).toHaveBeenCalledTimes(1);
        activate.mockRestore();
        focusMode.destroyFocusMode();
        vi.unstubAllGlobals();
    });

    it('API spend opens the spend panel, which gives focus back to Menu', () => {
        openMenu();
        item('API spend').click();
        expect($('usageSpendModal')).not.toBeNull();
        $('usageSpendClose').click();
        expect($('usageSpendModal')).toBeNull();
        expect(document.activeElement.id).toBe('settingsToggle');
    });

    it('Assistant opens and closes the pane, and reads Open while it is open', () => {
        const open = () => !document.body.classList.contains('chatPaneCollapsed');
        openMenu();
        expect(stateOf('Assistant')).toBe('');
        item('Assistant').click();
        expect(open()).toBe(true);
        expect($('assistantToggle').getAttribute('aria-expanded')).toBe('true');
        openMenu();
        expect(stateOf('Assistant')).toBe('Open');
        item('Assistant').click();
        expect(open()).toBe(false);
    });

    it('Assistant explains itself at the Menu button on a project with no repo', () => {
        document.body.classList.add('claudeUnavailable');
        $('settingsToggle').getBoundingClientRect = () => ({ top: 10, bottom: 46, left: 1200, right: 1280, width: 80, height: 36 });
        openMenu();
        item('Assistant').click();
        delete $('settingsToggle').getBoundingClientRect;
        const tip = document.querySelector('.claudeUnavailableTooltip');
        expect(tip.style.top).toBe('54px');
        expect(tip.style.right).toBe('20px');
        expect(document.body.classList.contains('chatPaneCollapsed')).toBe(true);
    });
});

describe('the bar around it', () => {
    it('the arrows walk between Menu and the timer when it shows, and stay on Menu when it does not', () => {
        $('settingsToggle').focus();
        press('ArrowLeft');
        expect(document.activeElement.id).toBe('settingsToggle');

        setHidden('pomodoroToggle', false);
        press('ArrowLeft');
        expect(document.activeElement.id).toBe('pomodoroToggle');
        press('ArrowRight');
        expect(document.activeElement.id).toBe('settingsToggle');
    });

    it('ArrowLeft with nothing showing to the left stays put rather than falling through to the pane handler', () => {
        const reached = vi.fn();
        document.addEventListener('keydown', reached);
        $('settingsToggle').focus();
        press('ArrowLeft');
        document.removeEventListener('keydown', reached);
        expect(document.activeElement.id).toBe('settingsToggle');
        expect(reached).not.toHaveBeenCalled();
    });
});
