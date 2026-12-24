// The Pipeline view: the selected project's entries that are ready to run, each with a Run button that opens the run deck on it.
//
// createPipelineView() builds #pipelineView and repaints it on every pass of the
// task filter, which is the one place that knows the unrun entries. Nothing here
// starts a run: the deck keeps its countdown and its one-run-per-project lock.
// Whatever the view needs from the app arrives as deps (main.js wires them), so
// this module imports neither main.js, toDoRow.js nor claudeSheet.js.
import { parseDeckCard, buildEntryChips, EMPTY_TEXT } from './runDeck.js';

const UNLINKED_TEXT = 'This project has no repo linked.';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function buildButton(className, text, onClick) {
    const btn = el('button', className, text);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
}

// deps:
//   getReadyItems()      — the selected project's unrun entries, in list order
//   onReadyCount(fn)     — register for every pass of the filter that counts them
//   openRunDeck(item)    — open the run deck, with `item` on top when one is given
//   hasLinkedRepo()      — true when the selected project has a routed inject target
//   openInjectSettings()
export function createPipelineView(deps) {
    const root = el('div');
    root.id = 'pipelineView';

    // ── ready ──

    const ready = el('section', 'pipelineSection');
    ready.setAttribute('aria-labelledby', 'pipelineReadyTitle');
    const readyHead = el('div', 'pipelineSectionHead');
    const readyTitle = el('h2', 'pipelineSectionTitle');
    readyTitle.id = 'pipelineReadyTitle';
    const deckBtn = buildButton('pipelineBtn pipelineRunDeckBtn', 'Run deck', function() {
        deps.openRunDeck();
    });
    deckBtn.setAttribute('aria-haspopup', 'dialog');
    readyHead.append(readyTitle, deckBtn);
    const readyBody = el('div', 'pipelineSectionBody');
    ready.append(readyHead, readyBody);

    const column = el('div', 'pipelineViewColumn');
    column.append(ready);
    root.append(column);

    // The items behind the rows on screen, and what those rows were built from.
    let items = [];
    let painted = null;

    // A row finds its item by position, since a sync can replace the item objects
    // under rows that otherwise stay as they are.
    function buildRow(card, index) {
        const title = card.title || 'Untitled entry';
        const row = el('li', 'pipelineRow');
        const text = el('div', 'pipelineRowText');
        const chips = buildEntryChips(card);
        if (chips) text.append(chips);
        text.append(el('div', 'pipelineRowTitle', title));
        const runBtn = buildButton('pipelineBtn pipelineBtn--run', 'Run', function() {
            deps.openRunDeck(items[index]);
        });
        runBtn.setAttribute('aria-label', 'Run ' + title);
        runBtn.setAttribute('aria-haspopup', 'dialog');
        row.append(text, runBtn);
        return row;
    }

    function buildBody(cards, linked) {
        if (cards.length) {
            const list = el('ul', 'pipelineRows');
            list.append(...cards.map(buildRow));
            return [list];
        }
        if (linked) return [el('p', 'pipelineEmpty', EMPTY_TEXT)];
        return [
            el('p', 'pipelineEmpty', UNLINKED_TEXT),
            buildButton('pipelineBtn', 'Link a repo', function() { deps.openInjectSettings(); }),
        ];
    }

    function render() {
        items = deps.getReadyItems();
        const cards = items.map(parseDeckCard);
        const linked = deps.hasLinkedRepo();
        // Filter passes are frequent and mostly change nothing. Leaving the rows
        // alone then keeps focus on a Run button, and a tap in progress alive.
        const next = JSON.stringify([linked, cards]);
        if (next === painted) return;
        painted = next;
        readyTitle.textContent = 'Ready ' + cards.length;
        deckBtn.disabled = cards.length === 0;
        readyBody.replaceChildren(...buildBody(cards, linked));
    }

    deps.onReadyCount(render);
    // Linking or unlinking a repo leaves the task list, and so the filter, alone.
    document.addEventListener('injectTargetsChanged', render);
    render();

    return { el: root, render };
}
