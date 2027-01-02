import { vi } from 'vitest';
import { answerInParts } from './answerInParts.js';

// The needs_mockup card renders in-app A/B/C mockup previews. A Generate /
// Regenerate control calls the chat Worker (the existing chat proxy — no Worker
// change) with a machine-parseable prompt, parses the reply into three HTML
// variants, and renders them as sandboxed preview iframes right on the card.
// These tests drive that flow with a controllable fake Supabase client and a
// fully mocked inject.js whose chatWithWorker reply can be scripted, so no
// network is touched. The manual "Not quite right?" fallback hand-off is
// verified to survive beneath the previews.

// ── Supabase stub ────────────────────────────────────────────────────
let queueRows = [];
let queueError = null;

vi.mock('../src/supabaseClient.js', () => ({
    supabase: {
        from: () => ({
            select: () => ({
                eq: () => answerInParts(Promise.resolve({ data: queueRows, error: queueError })),
            }),
            insert: (row) => Promise.resolve({ data: [row], error: null }),
            update: (patch) => ({
                eq: () => Promise.resolve({ data: [patch], error: null }),
            }),
        }),
        channel: () => ({
            on() { return this; },
            subscribe() { return this; },
        }),
        removeChannel: () => {},
    },
}));

// ── inject.js stub ───────────────────────────────────────────────────
// Only chatWithWorker and findTargetById matter for these tests; the rest are
// inert stubs so the named imports agentView pulls resolve.
let chatReply = '';
let chatReject = null;
let chatCalls = [];
let genTruncated = false;
let targetById = null;

vi.mock('../src/inject.js', () => ({
    mintEntryId: () => 'mint',
    embedEntryMarker: (text, id) => String(text) + ' ' + id,
    injectEntry: () => Promise.resolve({ ok: true }),
    dispatchRun: () => Promise.resolve({ ok: true }),
    dispatchTriage: () => Promise.resolve({ ok: true }),
    pollRunStatus: () => Promise.resolve({ ok: true, found: false }),
    resolveEntryByMarker: () => Promise.resolve({ ok: true, found: false }),
    fetchRunResult: () => Promise.resolve({ ok: true, result: '' }),
    fetchActiveRuns: () => Promise.resolve({ ok: true, active: false }),
    readTodoMdFromWorker: () => Promise.resolve({ ok: false }),
    findTargetById: () => targetById,
    showInjectToast: () => {},
    isInjectConfigured: () => true,
    chatWithWorker: (messages, entryId, attach, repo) => {
        chatCalls.push({ messages, entryId, attach, repo });
        // A string rejects as a plain Error; an Error is rejected as-is so a
        // test can script the `reason` chatWithWorker attaches to real failures.
        if (chatReject) {
            return Promise.reject(chatReject instanceof Error ? chatReject : new Error(chatReject));
        }
        return Promise.resolve({ reply: chatReply, suggestedFiles: [] });
    },
    // Generate goes through the Worker's dedicated mockup route. Its calls land
    // in the same chatCalls log (tagged `route: 'mockup'`) so a test can follow
    // Generate → "use this" in call order.
    generateMockupsFromWorker: (prompt, repo, opts) => {
        chatCalls.push({ route: 'mockup', messages: [{ role: 'user', content: prompt }], repo, opts });
        if (chatReject) {
            return Promise.reject(chatReject instanceof Error ? chatReject : new Error(chatReject));
        }
        return Promise.resolve({ reply: chatReply, variants: 0, truncated: genTruncated, model: '' });
    },
}));

vi.mock('../src/claudeSheet.js', () => ({
    openChatWithSeed: () => {},
}));

import { listLogic } from '../src/listLogic.js';
import {
    subscribeAgentView,
    unsubscribeAgentView,
    renderAgentView,
} from '../src/agentView.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
async function flush(n = 6) {
    for (let i = 0; i < n; i++) await tick();
}

function mountDom(projectName) {
    document.body.innerHTML =
        (projectName
            ? '<div class="selectedProject"><input id="projInput" value="' + projectName + '"></div>'
            : '') +
        '<div id="agentView"></div>';
}

async function loadBoard() {
    subscribeAgentView();
    await flush();
}

// The reply contract is marker-delimited RAW HTML — each variant document
// preceded by a ===VARIANT X=== sentinel line — not JSON.
function sentinel(a, b, c) {
    return '===VARIANT A===\n' + a + '\n===VARIANT B===\n' + b + '\n===VARIANT C===\n' + c;
}
const ABC = sentinel('<p>Alpha</p>', '<p>Bravo</p>', '<p>Charlie</p>');

beforeEach(() => {
    listLogic._reset();
    queueRows = [];
    queueError = null;
    chatReply = ABC;
    chatReject = null;
    chatCalls = [];
    genTruncated = false;
    targetById = null;
    listLogic.addProject('Mocky');
    mountDom('Mocky');
});

afterEach(() => {
    unsubscribeAgentView();
    vi.restoreAllMocks();
});

// Generate the previews, then return the rendered "use this" buttons.
async function generateAndGetUseButtons() {
    document.querySelector('.agentMockupGenerate').click();
    await flush();
    return Array.from(document.querySelectorAll('.agentMockupUse'));
}

const FINISHED_ENTRY =
    '- [ ] **[MEDIUM]** Recolor the chip\n'
    + '  - Type: feature\n'
    + '  - Description: Make the chip use the accent token.\n'
    + '  - File: toDoList_main/src/style.css';

describe('AGENT view — needs_mockup in-app A/B/C previews', () => {
    it('renders the Generate control and the tucked fallback hand-off beneath it', async () => {
        queueRows = [{ id: 'g1', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        const genBtn = document.querySelector('.agentMockupGenerate');
        expect(genBtn).toBeTruthy();
        expect(genBtn.textContent).toBe('Generate mockups');
        // No previews until Generate is tapped.
        expect(document.querySelectorAll('.agentMockupFrame').length).toBe(0);
        // The manual hand-off is retained, tucked inside a collapsible fallback.
        const fallback = document.querySelector('.agentMockupFallback');
        expect(fallback).toBeTruthy();
        expect(fallback.querySelector('.agentMockupOpen')).toBeTruthy();
        expect(fallback.querySelector('.agentMockupPaste')).toBeTruthy();
        expect(fallback.querySelector('.agentMockupSave')).toBeTruthy();
    });

    it('Generate sends a mockups-only grounded prompt and renders three sandboxed preview iframes', async () => {
        queueRows = [{
            id: 'g2',
            state: 'needs_mockup',
            context: { title: 'Restyle the chip', description: 'Purple it', region: 'Header', tokens: 'accent', change: 'recolor' },
        }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        // The chat Worker was called once with the grounded, marker-delimited prompt.
        expect(chatCalls.length).toBe(1);
        const content = chatCalls[0].messages[0].content;
        expect(content).toContain('Task: Restyle the chip');
        expect(content).toContain('Purple it');
        expect(content).toContain('- Region: Header');
        expect(content).toContain('- Tokens: accent');
        expect(content).toContain('- Change: recolor');
        expect(content).toContain('Do NOT write a TODO.md entry');
        expect(content).toContain('===VARIANT A===');
        expect(content).toContain('RAW HTML');
        // The brittle JSON contract is gone.
        expect(content).not.toContain('{"A":');

        // Three preview iframes, sandboxed with scripts OFF (empty sandbox).
        const frames = document.querySelectorAll('.agentMockupFrame');
        expect(frames.length).toBe(3);
        frames.forEach((f) => {
            expect(f.tagName).toBe('IFRAME');
            expect(f.getAttribute('sandbox')).toBe('');
        });
        // Each srcdoc carries its variant HTML plus the injected app tokens.
        expect(frames[0].getAttribute('srcdoc')).toContain('<p>Alpha</p>');
        expect(frames[1].getAttribute('srcdoc')).toContain('<p>Bravo</p>');
        expect(frames[2].getAttribute('srcdoc')).toContain('<p>Charlie</p>');
        expect(frames[0].getAttribute('srcdoc')).toContain('--accent');
        // After a successful generation the button offers a re-run.
        expect(document.querySelector('.agentMockupGenerate').textContent).toBe('Regenerate');
        // No error surfaced.
        expect(document.querySelector('.agentMockupGenError').hidden).toBe(true);
    });

    it('injects the app style into an existing <head> when the variant is a full document', async () => {
        chatReply = sentinel(
            '<!doctype html><html><head><title>x</title></head><body><b>A</b></body></html>',
            '<p>B</p>',
            '<p>C</p>',
        );
        queueRows = [{ id: 'g2b', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        const doc = document.querySelector('.agentMockupFrame').getAttribute('srcdoc');
        // The style is spliced into the document's own head, not double-wrapped.
        expect(doc).toContain('<title>x</title>');
        expect(doc).toContain('<b>A</b>');
        expect(doc).toContain('--text-primary');
        expect(doc.indexOf('<style>')).toBeGreaterThan(doc.indexOf('<head>'));
    });

    it('parses a reply whose variant documents are each wrapped in a ```html code fence', async () => {
        chatReply = sentinel(
            '```html\n<p>Alpha</p>\n```',
            '```html\n<p>Bravo</p>\n```',
            '```html\n<p>Charlie</p>\n```',
        );
        queueRows = [{ id: 'g3', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        const frames = document.querySelectorAll('.agentMockupFrame');
        expect(frames.length).toBe(3);
        // The fence markers are peeled, not carried into the preview.
        expect(frames[0].getAttribute('srcdoc')).toContain('<p>Alpha</p>');
        expect(frames[0].getAttribute('srcdoc')).not.toContain('```');
        expect(document.querySelector('.agentMockupGenError').hidden).toBe(true);
    });

    it('parses full HTML documents with unescaped quotes and newlines — the case JSON could not survive', async () => {
        // Real variant documents carry class="…"/style="…" attributes and many
        // newlines; as JSON string values these would need escaping and almost
        // always break JSON.parse. As marker-delimited raw HTML they parse fine.
        const docA = '<!doctype html>\n<html>\n<head><style>\n.chip { color: var(--accent); }\n</style></head>\n'
            + '<body>\n<span class="chip" style="border: 1px solid var(--accent)">Alpha</span>\n</body>\n</html>';
        const docB = '<div class="b">\n<p style="margin: 0">Bravo said "hi"</p>\n</div>';
        const docC = '<div class="c">\n<p>Charlie</p>\n</div>';
        chatReply = 'Here are the three mockups:\n\n' + sentinel(docA, docB, docC);
        queueRows = [{ id: 'g3b', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        const frames = document.querySelectorAll('.agentMockupFrame');
        expect(frames.length).toBe(3);
        expect(frames[0].getAttribute('srcdoc')).toContain('class="chip"');
        expect(frames[1].getAttribute('srcdoc')).toContain('Bravo said "hi"');
        expect(frames[2].getAttribute('srcdoc')).toContain('Charlie');
        expect(document.querySelector('.agentMockupGenError').hidden).toBe(true);
    });

    it('Regenerate re-runs the call and replaces the tiles', async () => {
        queueRows = [{ id: 'g4', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();
        expect(document.querySelector('.agentMockupFrame').getAttribute('srcdoc')).toContain('Alpha');

        chatReply = sentinel('<p>Zed</p>', '<p>Yak</p>', '<p>Xen</p>');
        document.querySelector('.agentMockupGenerate').click();
        await flush();

        expect(chatCalls.length).toBe(2);
        const frames = document.querySelectorAll('.agentMockupFrame');
        expect(frames.length).toBe(3);
        expect(frames[0].getAttribute('srcdoc')).toContain('Zed');
        expect(frames[0].getAttribute('srcdoc')).not.toContain('Alpha');
    });

    it('keeps generated previews after a realtime board repaint instead of wiping them', async () => {
        queueRows = [{ id: 'g4b', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();
        expect(document.querySelectorAll('.agentMockupFrame').length).toBe(3);

        // A realtime push (any row change in the project) rebuilds the whole
        // board from _rows — regression: this used to wipe the transient
        // previews. They must survive from the module-level cache.
        renderAgentView();
        await flush();

        const frames = document.querySelectorAll('.agentMockupFrame');
        expect(frames.length).toBe(3);
        expect(frames[0].getAttribute('srcdoc')).toContain('Alpha');
        expect(frames[1].getAttribute('srcdoc')).toContain('Bravo');
        expect(frames[2].getAttribute('srcdoc')).toContain('Charlie');
        // No second chat call — the previews were restored from cache, not
        // regenerated — and the control offers a Regenerate.
        expect(chatCalls.length).toBe(1);
        expect(document.querySelector('.agentMockupGenerate').textContent).toBe('Regenerate');
    });

    it('keeps the button in the disabled "Generating…" state after a repaint fires mid-generation', async () => {
        queueRows = [{ id: 'g4c', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        // Kick off a generation. The request is in flight (not yet flushed).
        document.querySelector('.agentMockupGenerate').click();

        // A realtime push (any row change in the project) rebuilds the whole board
        // from _rows while the request is still pending — regression: this used to
        // tear down the "Generating…" button and rebuild a fresh idle one, so the
        // user saw an inert "Generate mockups" and had to click a second time.
        renderAgentView();

        // The rebuilt button must reflect the in-flight generation, not reset to idle.
        const midBtn = document.querySelector('.agentMockupGenerate');
        expect(midBtn.textContent).toBe('Generating…');
        expect(midBtn.disabled).toBe(true);

        // Clicking the still-disabled button must NOT fire a second generation.
        midBtn.click();

        // Let the original in-flight request settle; the visible card renders the
        // previews and offers Regenerate, from a single generation call.
        await flush();
        expect(chatCalls.length).toBe(1);
        expect(document.querySelectorAll('.agentMockupFrame').length).toBe(3);
        expect(document.querySelector('.agentMockupGenerate').textContent).toBe('Regenerate');
    });

    it('shows a non-blocking error and keeps the fallback usable when the reply is unparseable', async () => {
        chatReply = 'Sorry, here are some ideas but no JSON at all.';
        queueRows = [{ id: 'g5', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        expect(document.querySelectorAll('.agentMockupFrame').length).toBe(0);
        const err = document.querySelector('.agentMockupGenError');
        expect(err.hidden).toBe(false);
        expect(err.textContent.length).toBeGreaterThan(0);
        // The generate control re-enables so the user can retry.
        const genBtn = document.querySelector('.agentMockupGenerate');
        expect(genBtn.disabled).toBe(false);
        // The fallback hand-off is untouched and still fully present.
        expect(document.querySelector('.agentMockupFallback .agentMockupPaste')).toBeTruthy();
    });

    it('shows a non-blocking error when the chat call rejects', async () => {
        chatReject = 'network boom';
        queueRows = [{ id: 'g6', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        expect(document.querySelectorAll('.agentMockupFrame').length).toBe(0);
        const err = document.querySelector('.agentMockupGenError');
        expect(err.hidden).toBe(false);
        expect(document.querySelector('.agentMockupGenerate').disabled).toBe(false);
    });

    it('surfaces the failure cause the error carries instead of generic copy', async () => {
        // chatWithWorker attaches the Worker's own `{ error, detail }` body to the
        // thrown error as `reason`; the banner has to show it, not swallow it.
        const boom = new Error('Upstream 502 — model overloaded');
        boom.reason = 'Upstream 502 — model overloaded';
        chatReject = boom;
        queueRows = [{ id: 'g6b', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        const err = document.querySelector('.agentMockupGenError');
        expect(err.hidden).toBe(false);
        expect(err.textContent).toContain('Upstream 502 — model overloaded');
        expect(err.textContent).toContain('fallback below');
    });

    it('keeps the generic copy when the error names no cause', async () => {
        chatReject = new Error('');
        queueRows = [{ id: 'g6c', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        const err = document.querySelector('.agentMockupGenError');
        expect(err.hidden).toBe(false);
        expect(err.textContent).toBe('Couldn’t generate mockups — try again, or use the fallback below.');
    });

    it('points the generation at the project repo when a target is routed, null otherwise', async () => {
        queueRows = [{ id: 'g7', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        // No target routed → repo is null (Worker falls back to its default).
        document.querySelector('.agentMockupGenerate').click();
        await flush();
        expect(chatCalls[0].repo).toBeNull();
        // Generate uses the Worker's mockup route, bounded by a 180s timeout —
        // not a chat turn.
        expect(chatCalls[0].route).toBe('mockup');
        expect(chatCalls[0].opts).toEqual({ timeoutMs: 180000 });
    });

    it('renders the variants that parsed and notes a truncated reply without blocking', async () => {
        genTruncated = true;
        chatReply = '===VARIANT A===\n<p>Alpha</p>\n===VARIANT B===\n<p>Bravo</p>';
        queueRows = [{ id: 'g6t', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        expect(document.querySelectorAll('.agentMockupFrame').length).toBe(2);
        const err = document.querySelector('.agentMockupGenError');
        expect(err.hidden).toBe(false);
        expect(err.textContent).toBe('Only 2 of 3 variants fit — Regenerate for a full set.');
        const genBtn = document.querySelector('.agentMockupGenerate');
        expect(genBtn.disabled).toBe(false);
        expect(genBtn.textContent).toBe('Regenerate');
    });

    it('shows no truncation note when the reply was not truncated', async () => {
        chatReply = '===VARIANT A===\n<p>Alpha</p>\n===VARIANT B===\n<p>Bravo</p>';
        queueRows = [{ id: 'g6u', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        document.querySelector('.agentMockupGenerate').click();
        await flush();

        expect(document.querySelectorAll('.agentMockupFrame').length).toBe(2);
        expect(document.querySelector('.agentMockupGenError').hidden).toBe(true);
    });

    it('names the linked repo (not toDoList_TOP) and drops the toDoList_main/src pin when a repo is routed', async () => {
        // Route Mocky at a non-toDoList_TOP linked repo.
        listLogic.setProjectTargetId('Mocky', 't-mg');
        targetById = { repo: 'rsterenchak/matchingGame-test', file_path: 'TODO.md' };

        queueRows = [{ id: 'g8', state: 'needs_mockup', context: { title: 'T', description: 'd' } }];
        await loadBoard();

        // Fallback hand-off prompt is grounded at the linked repo, not toDoList_TOP.
        const fallbackPrompt = document.querySelector('.agentMockupPrompt').textContent;
        expect(fallbackPrompt).toContain('`rsterenchak/matchingGame-test` repo');
        expect(fallbackPrompt).not.toContain('toDoList_TOP PWA');
        expect(fallbackPrompt).not.toContain('toDoList_main/src/');

        // Generate prompt names the linked repo too.
        document.querySelector('.agentMockupGenerate').click();
        await flush();
        expect(chatCalls[0].repo).toBe('rsterenchak/matchingGame-test');
        const genPrompt = chatCalls[0].messages[0].content;
        expect(genPrompt).toContain('`rsterenchak/matchingGame-test` repo');
        expect(genPrompt).not.toContain('toDoList_TOP PWA');

        // The chosen-variant entry prompt is grounded at the linked repo, with no
        // hardcoded toDoList_main/src/ path pin.
        chatReply = FINISHED_ENTRY;
        document.querySelectorAll('.agentMockupUse')[0].click();
        await flush();
        const entryPrompt = chatCalls[1].messages[0].content;
        expect(entryPrompt).toContain('`rsterenchak/matchingGame-test` repo');
        expect(entryPrompt).not.toContain('toDoList_TOP PWA');
        expect(entryPrompt).not.toContain('toDoList_main/src/');
    });
});

describe('AGENT view — needs_mockup "use this" → drafted', () => {
    it('renders a "use this" control on each preview tile', async () => {
        queueRows = [{ id: 'u1', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        const useBtns = await generateAndGetUseButtons();
        expect(useBtns.length).toBe(3);
        useBtns.forEach((b) => {
            expect(b.textContent).toBe('use this');
            expect(b.disabled).toBe(false);
        });
    });

    it('marks the tile selected and disables every "use this" while the entry is generated', async () => {
        queueRows = [{ id: 'u2', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        const useBtns = await generateAndGetUseButtons();
        // The second chat call (the entry) resolves asynchronously; assert the
        // synchronous pending state before flushing.
        chatReply = FINISHED_ENTRY;
        useBtns[1].click();

        const tiles = document.querySelectorAll('.agentMockupTile');
        expect(tiles[1].classList.contains('is-selected')).toBe(true);
        expect(tiles[0].classList.contains('is-selected')).toBe(false);
        expect(useBtns[1].textContent).toBe('Creating entry…');
        useBtns.forEach((b) => { expect(b.disabled).toBe(true); });
    });

    it('generates the finished entry from the chosen variant and flips the row to drafted', async () => {
        const spy = vi.spyOn(listLogic, 'setAgentRunState');
        queueRows = [{
            id: 'u3',
            state: 'needs_mockup',
            context: { title: 'Recolor the chip', description: 'Accent it', region: 'Header', tokens: 'accent', change: 'recolor' },
        }];
        await loadBoard();

        const useBtns = await generateAndGetUseButtons();
        chatReply = FINISHED_ENTRY;
        useBtns[1].click();
        await flush();

        // A second chat call carried the entry prompt for the chosen variant B.
        expect(chatCalls.length).toBe(2);
        const content = chatCalls[1].messages[0].content;
        expect(content).toContain('Task: Recolor the chip');
        expect(content).toContain('- Region: Header');
        expect(content).toContain('Chosen mockup (variant B)');
        expect(content).toContain('<p>Bravo</p>');
        expect(content).toContain('Return ONLY the finished entry');
        // The turn carries no seed/attachments and targets the (null) repo.
        expect(chatCalls[1].entryId).toBeNull();
        expect(chatCalls[1].attach).toBeNull();
        expect(chatCalls[1].repo).toBeNull();

        // The reply was written to the row as its draft, flipping it to drafted.
        expect(spy).toHaveBeenCalledWith('u3', { draft: FINISHED_ENTRY, state: 'drafted' });
    });

    it('strips a wrapping code fence from the entry reply before saving', async () => {
        const spy = vi.spyOn(listLogic, 'setAgentRunState');
        queueRows = [{ id: 'u4', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        const useBtns = await generateAndGetUseButtons();
        chatReply = '```\n' + FINISHED_ENTRY + '\n```';
        useBtns[0].click();
        await flush();

        expect(spy).toHaveBeenCalledWith('u4', { draft: FINISHED_ENTRY, state: 'drafted' });
    });

    it('shows a non-blocking error and re-enables the tiles when the reply is empty', async () => {
        const spy = vi.spyOn(listLogic, 'setAgentRunState');
        queueRows = [{ id: 'u5', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        const useBtns = await generateAndGetUseButtons();
        chatReply = '   ';
        useBtns[0].click();
        await flush();

        // No write attempted on an empty reply.
        expect(spy).not.toHaveBeenCalled();
        const err = document.querySelector('.agentMockupUseError');
        expect(err.hidden).toBe(false);
        expect(err.textContent.length).toBeGreaterThan(0);
        // The tiles re-enable and the selection ring clears so the user can retry.
        document.querySelectorAll('.agentMockupUse').forEach((b) => { expect(b.disabled).toBe(false); });
        expect(document.querySelector('.agentMockupTile.is-selected')).toBeNull();
    });

    it('shows a non-blocking error and re-enables when the chat call rejects', async () => {
        queueRows = [{ id: 'u6', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        const useBtns = await generateAndGetUseButtons();
        chatReject = 'network boom';
        useBtns[0].click();
        await flush();

        const err = document.querySelector('.agentMockupUseError');
        expect(err.hidden).toBe(false);
        document.querySelectorAll('.agentMockupUse').forEach((b) => { expect(b.disabled).toBe(false); });
    });

    it('surfaces a save failure and re-enables the tiles', async () => {
        vi.spyOn(listLogic, 'setAgentRunState').mockResolvedValue({ ok: false, error: 'save boom' });
        queueRows = [{ id: 'u7', state: 'needs_mockup', context: { title: 'T' } }];
        await loadBoard();

        const useBtns = await generateAndGetUseButtons();
        chatReply = FINISHED_ENTRY;
        useBtns[0].click();
        await flush();

        const err = document.querySelector('.agentMockupUseError');
        expect(err.hidden).toBe(false);
        expect(err.textContent).toContain('save boom');
        document.querySelectorAll('.agentMockupUse').forEach((b) => { expect(b.disabled).toBe(false); });
    });
});
