import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The project drawer's buttons for the views that have no tab, in the real shell:
// which there are, what each opens, and that an offline shell has none of them.

localStorage.setItem('todoapp_onboardingComplete', 'true');

let main;
const realInnerWidth = window.innerWidth;
const BUTTONS = [
    ['drawerStreamBtn', 'Stream', 'projects'],
    ['drawerResultsBtn', 'Results', 'results'],
    ['drawerUnderstandingBtn', 'Understanding', 'understanding'],
    ['drawerStructureBtn', 'Structure', 'structure'],
];

const $ = (id) => document.getElementById(id);
const buttons = () => [...document.querySelectorAll('#drawerSettingsBtnWrap .drawerViewBtn')];
const current = () => buttons().filter((b) => b.getAttribute('aria-current') === 'page').map((b) => b.id);

function build() {
    document.body.replaceChildren(main.component());
    main.restoreFromStorage();
}

beforeAll(async () => {
    window.innerWidth = 390;
    main = await import('../src/main.js');
});

afterAll(() => { window.innerWidth = realInnerWidth; });

describe('with an account', () => {
    beforeEach(() => {
        localStorage.removeItem('todoapp_accessMode');
        build();
    });

    it('are Stream, Results, Understanding and Structure, above Settings', () => {
        expect(buttons().map((b) => [b.id, b.textContent])).toEqual(BUTTONS.map(([id, label]) => [id, label]));
        expect(buttons().every((b) => !b.hidden)).toBe(true);
        expect($('drawerViewBtns').nextElementSibling).toBe($('drawerSettingsBtn'));
        expect($('drawerViewBtns').querySelector('.agentNoRepoMarker')).toBeNull();
    });

    it.each(BUTTONS)('%s closes the drawer and opens its view, with no tab marked', (id, label, view) => {
        $('mobileTabPipeline').click();
        expect(current()).toEqual([]);
        $('sidebarToggle').click();
        expect($('sideBar').classList.contains('sidebar-open')).toBe(true);

        $(id).click();
        expect($('sideBar').classList.contains('sidebar-open')).toBe(false);
        expect($('mainBar').dataset.view).toBe(view);
        expect(localStorage.getItem('todoapp_active_view')).toBe(view);
        expect(current()).toEqual([id]);
        expect(document.querySelectorAll('.viewPill.active, .mobileTab.active')).toHaveLength(0);
    });
});

describe('without an account', () => {
    beforeEach(() => {
        localStorage.setItem('todoapp_accessMode', 'local');
        build();
    });

    it('are all hidden, and the bar is Stream alone', () => {
        expect(buttons()).toHaveLength(4);
        expect(buttons().every((b) => b.hidden)).toBe(true);
        expect([...$('mobileTabBar').children].map((t) => t.id)).toEqual(['mobileTabProjects']);
    });
});

it('are at least 44px tall', () => {
    const css = readFileSync(resolve(__dirname, '../src/style.css'), 'utf8');
    expect(css).toMatch(/\.drawerViewBtn,\s*#drawerSettingsBtn \{[^}]*min-height: 44px;/);
});
