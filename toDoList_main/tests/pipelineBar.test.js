import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPipelineBar } from '../src/pipelineBar.js';
import { clearActiveRun, readActiveRun, writeActiveRun } from '../src/runState.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

let targets;
let storedTargets;
let selected;
let unavailable;
let calls;
let emitReady;
let documentListeners;

function mount() {
    const bar = createPipelineBar({
        onReadyCount(fn) { emitReady = fn; },
        openRunDeck() { calls.push('deck'); },
        readActiveRun,
        getSelectedProjectName: () => selected,
        openAssistantOnRuns() { calls.push('runs'); },
        isAssistantUnavailable: () => unavailable,
        showAssistantUnavailable(el) { calls.push('tooltip:' + el.id); },
        getTargets: () => targets,
        reloadTargets: async () => { targets = storedTargets; },
        openInjectSettings(...args) { calls.push('settings:' + args.length); },
    });
    document.body.appendChild(bar.el);
    return bar;
}

const chip = (name) => document.getElementById('pipeline' + name + 'Chip');
const part = (name, cls) => chip(name).querySelector('.' + cls).textContent;
const label = (name) => chip(name).getAttribute('aria-label');

beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    targets = [];
    selected = 'Alpha';
    unavailable = false;
    calls = [];
    documentListeners = vi.spyOn(document, 'addEventListener');
});

afterEach(() => {
    // The bar lives as long as the page and never unhooks itself.
    documentListeners.mock.calls.forEach(([type, fn]) => document.removeEventListener(type, fn));
    documentListeners.mockRestore();
});

describe('Ready chip', () => {
    it('shows the count it is told and opens the deck', () => {
        mount();
        emitReady(2);
        expect(part('Ready', 'pipelineChipGlyph')).toBe('▶︎');
        expect(part('Ready', 'pipelineChipCount')).toBe('2');
        expect(part('Ready', 'pipelineChipWord')).toBe('Ready');
        expect(label('Ready')).toBe('2 entries ready to run');
        chip('Ready').click();
        expect(calls).toEqual(['deck']);
        emitReady(1);
        expect(label('Ready')).toBe('1 entry ready to run');
    });

    it('stays mounted but disabled at 0', () => {
        mount();
        expect(chip('Ready').disabled).toBe(true);
        emitReady(3);
        expect(chip('Ready').disabled).toBe(false);
        emitReady(0);
        expect(chip('Ready').isConnected).toBe(true);
        expect(chip('Ready').hidden).toBe(false);
        expect(chip('Ready').disabled).toBe(true);
        expect(part('Ready', 'pipelineChipCount')).toBe('0');
        chip('Ready').click();
        expect(calls).toEqual([]);
    });
});

describe('Runs chip', () => {
    it('opens Runs', () => {
        mount();
        expect(part('Runs', 'pipelineChipLabel')).toBe('Runs');
        chip('Runs').click();
        expect(calls).toEqual(['runs']);
    });

    it("follows the selected project's run as it starts and ends", () => {
        const bar = mount();
        const running = () => chip('Runs').classList.contains('pipelineChip--running');
        writeActiveRun('Beta', { correlationId: 'b', dispatchedAt: Date.now() });
        expect(running()).toBe(false);
        writeActiveRun('Alpha', { correlationId: 'a', dispatchedAt: Date.now() });
        expect(running()).toBe(true);
        expect(part('Runs', 'pipelineChipLabel')).toBe('Running');
        expect(label('Runs')).toBe('Runs, one running');
        clearActiveRun('Alpha');
        expect(running()).toBe(false);
        expect(part('Runs', 'pipelineChipLabel')).toBe('Runs');
        expect(label('Runs')).toBe('Runs, none running');
        // A project switch fires no run event, so main.js asks for the repaint.
        selected = 'Beta';
        bar.refresh();
        expect(running()).toBe(true);
    });

    it('explains itself instead of opening on a project with no routed repo', () => {
        mount();
        unavailable = true;
        chip('Runs').click();
        expect(calls).toEqual(['tooltip:pipelineRunsChip']);
        expect(css).toMatch(/body\.claudeUnavailable #pipelineRunsChip\s*\{[^}]*opacity:/);
    });
});

describe('Repos chip', () => {
    it('counts enabled targets, legacy rows included, and opens Inject settings', () => {
        targets = [{ id: 1, enabled: true }, { id: 2, enabled: false }, { id: 3 }];
        mount();
        expect(part('Repos', 'pipelineChipWord')).toBe('Repos');
        expect(part('Repos', 'pipelineChipCount')).toBe('2');
        expect(label('Repos')).toBe('2 repos, open Inject settings');
        chip('Repos').click();
        // No options: the click event must not be taken for them.
        expect(calls).toEqual(['settings:0']);
    });

    it('repaints when the targets load', () => {
        mount();
        expect(part('Repos', 'pipelineChipCount')).toBe('0');
        targets = [{ id: 1, enabled: true }];
        document.dispatchEvent(new CustomEvent('injectTargetsLoaded'));
        expect(part('Repos', 'pipelineChipCount')).toBe('1');
        expect(label('Repos')).toBe('1 repo, open Inject settings');
    });

    it('follows a target added or removed, which is announced before the cache is re-read', async () => {
        targets = [{ id: 1 }];
        mount();
        storedTargets = [{ id: 1 }, { id: 2 }];
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        await vi.waitFor(() => expect(part('Repos', 'pipelineChipCount')).toBe('2'));
        storedTargets = [];
        document.dispatchEvent(new CustomEvent('injectTargetsChanged'));
        await vi.waitFor(() => expect(part('Repos', 'pipelineChipCount')).toBe('0'));
    });
});

describe('layout', () => {
    it('is hidden except at desktop widths', () => {
        expect(css).toMatch(/\n#pipelineBar\s*\{\s*display:\s*none;\s*\}/);
        expect(css).toMatch(/@media \(min-width: 1024px\)\s*\{\s*#pipelineBar\s*\{\s*display:\s*flex;/);
    });

    it('drops the words, not the glyphs or numbers, below 1200px', () => {
        const narrow = css.match(/@media \(min-width: 1024px\) and \(max-width: 1199px\)\s*\{([\s\S]*?\})\s*\}/)[1];
        expect(narrow).toMatch(/\.pipelineChipWord\s*\{\s*display:\s*none/);
        expect(narrow).toMatch(/\.pipelineChipIcon\s*\{\s*display:\s*inline-flex/);
        expect(narrow).not.toMatch(/pipelineChipCount|pipelineChipGlyph|pipelineChipLabel/);
    });
});
