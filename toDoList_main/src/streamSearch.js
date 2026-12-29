// Stream's search: a field that finds tasks by the words in their titles and notes, over every project.
//
// createStreamSearch builds the field and the results from what main.js hands it, and
// only reads the items. Two attributes on #mainBar tell style.css what shows:
// `data-search-open` while the field is in use, which on most phone widths is what
// puts it over the project's name, and `data-search-results` while the results stand in
// place of the task list. The list stays in the page then, because Pipeline counts from
// its rows.

const MIN_LETTERS = 2;
const FIRST_RESULTS = 50;
const PAINT_GAP_MS = 120;

const GLASS_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
    + ' stroke-width="1.9" stroke-linecap="round" aria-hidden="true">'
    + '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>';

// ── MATCHING ──

// Without capitals and accents.
function fold(text) {
    return String(text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

function wordsOf(text) {
    const words = fold(text).split(/\s+/).filter(Boolean);
    return words.join('').length >= MIN_LETTERS ? words : [];
}

// Each item's folded text, kept until its title or notes change.
const foldedItems = new WeakMap();
function foldedItem(item) {
    let folded = foldedItems.get(item);
    if (!folded || folded.rawTitle !== item.tit || folded.rawNotes !== item.desc) {
        folded = { rawTitle: item.tit, rawNotes: item.desc, title: fold(item.tit), notes: fold(item.desc) };
        foldedItems.set(item, folded);
    }
    return folded;
}

// The tasks that hold every word of `text`, from `tasks` as { item, project }, each
// with `notesOnly` when no word is in the title. Open tasks before done ones, then
// those found by title, then the newest.
export function searchTasks(tasks, text) {
    const words = wordsOf(text);
    if (!words.length) return [];
    const found = [];
    tasks.forEach(function(task) {
        if (!task.item.tit) return; // the blank row for a new task
        const folded = foldedItem(task.item);
        if (!words.every(function(w) { return folded.title.includes(w) || folded.notes.includes(w); })) return;
        found.push({
            item: task.item,
            project: task.project,
            notesOnly: !words.some(function(w) { return folded.title.includes(w); }),
            created: Date.parse(task.item.created_at) || 0,
        });
    });
    return found.sort(function(a, b) {
        return (!!a.item.completed - !!b.item.completed)
            || (a.notesOnly - b.notesOnly)
            || (b.created - a.created);
    });
}

// ── THE FIELD AND THE RESULTS ──

function make(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (tag === 'button') node.type = 'button';
    return node;
}

function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
}

// deps: `host` (#mainBar), `getTasks` (every project's tasks as { item, project }),
// `openTask(item, project)`, `getOpenTaskId` (the task in the detail pane, or null),
// `isCompact` (the field is behind the button), `onListBack` (the task list shows again).
export function createStreamSearch(deps) {
    const el = make('div');
    el.id = 'streamSearch';
    el.setAttribute('role', 'search');

    const openBtn = make('button');
    openBtn.id = 'streamSearchBtn';
    openBtn.setAttribute('aria-label', 'Search every project');
    openBtn.innerHTML = GLASS_SVG;

    const field = make('div');
    field.id = 'streamSearchField';
    const glass = make('span', 'streamSearchGlass');
    glass.innerHTML = GLASS_SVG;
    const input = make('input');
    input.id = 'streamSearchInput';
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.placeholder = 'Search every project';
    input.setAttribute('aria-label', 'Search every project');
    input.setAttribute('aria-controls', 'streamSearchResults');
    const clearBtn = make('button');
    clearBtn.id = 'streamSearchClear';
    clearBtn.setAttribute('aria-label', 'Clear search');
    clearBtn.textContent = '×';
    field.append(glass, input, clearBtn);
    el.append(openBtn, field);

    const resultsEl = make('div');
    resultsEl.id = 'streamSearchResults';
    const countLine = make('p', 'streamSearchCount');
    countLine.setAttribute('role', 'status');
    countLine.setAttribute('aria-live', 'polite');
    const list = make('ul', 'streamSearchList');
    const moreBtn = make('button', 'streamSearchMore');
    moreBtn.hidden = true;
    resultsEl.append(countLine, list, moreBtn);

    let showing = false;
    let limit = FIRST_RESULTS;
    let paintedText = '';
    let lastPaint = -PAINT_GAP_MS;
    let paintTimer = null;
    // task id → its result, for the results in the list.
    const rows = new Map();

    function buildRow(id) {
        const button = make('button', 'streamSearchResult');
        const row = {
            el: make('li'),
            button: button,
            title: make('span', 'streamSearchTitle'),
            project: make('span', 'streamSearchProject'),
            notes: make('span', 'streamSearchFlag'),
            done: make('span', 'streamSearchFlag'),
            match: null,
        };
        row.notes.textContent = ' · in the notes';
        row.done.textContent = ' · done';
        const meta = make('span', 'streamSearchMeta');
        meta.append(row.project, row.notes, row.done);
        button.append(row.title, meta);
        button.addEventListener('click', function() { openResult(row); });
        row.el.appendChild(button);
        rows.set(id, row);
        return row;
    }

    function fillRow(row, match, openId) {
        row.match = match;
        setText(row.title, match.item.tit);
        setText(row.project, match.project);
        row.notes.hidden = !match.notesOnly;
        row.done.hidden = !match.item.completed;
        row.button.classList.toggle('is-done', !!match.item.completed);
        if (match.item.id === openId) row.button.setAttribute('aria-current', 'true');
        else row.button.removeAttribute('aria-current');
    }

    function openResult(row) {
        // Safari gives a pressed button no focus, and the task editor returns the focus
        // to where it was.
        row.button.focus({ preventScroll: true });
        deps.openTask(row.match.item, row.match.project);
        paint();
    }

    // Draw what is found now. A result that is still found keeps its button, so a sync
    // takes neither the focus nor the scroll position.
    function paint() {
        clearTimeout(paintTimer);
        paintTimer = null;
        if (!showing) return;
        lastPaint = Date.now();

        const text = input.value.trim();
        const isNewText = text !== paintedText;
        if (isNewText) limit = FIRST_RESULTS;
        paintedText = text;
        const scrollTop = isNewText ? 0 : resultsEl.scrollTop;
        const focused = list.contains(document.activeElement) ? document.activeElement : null;
        const focusedAt = focused ? resultButtons().indexOf(focused) : -1;

        const found = searchTasks(deps.getTasks(), text);
        const shown = found.slice(0, limit);
        const openId = deps.getOpenTaskId();
        const shownIds = new Set(shown.map(function(match) { return match.item.id; }));
        rows.forEach(function(row, id) {
            if (shownIds.has(id)) return;
            row.el.remove();
            rows.delete(id);
        });
        shown.forEach(function(match, i) {
            const row = rows.get(match.item.id) || buildRow(match.item.id);
            fillRow(row, match, openId);
            if (list.children[i] !== row.el) list.insertBefore(row.el, list.children[i] || null);
        });

        setText(countLine, found.length
            ? found.length + (found.length === 1 ? ' task found' : ' tasks found')
            : 'Nothing found for “' + text + '”');
        moreBtn.hidden = shown.length === found.length;
        setText(moreBtn, 'Show all ' + found.length);

        // A result that moved lost the focus, and one that went leaves it to the next.
        if (focused && document.activeElement !== focused) {
            const buttons = resultButtons();
            const next = focused.isConnected ? focused : buttons[Math.min(focusedAt, buttons.length - 1)];
            (next || input).focus({ preventScroll: true });
        }
        if (resultsEl.scrollTop !== scrollTop) resultsEl.scrollTop = scrollTop;
    }

    // Paint now, or once the gap since the last time is over.
    function refresh() {
        if (!showing || paintTimer !== null) return;
        const wait = Math.min(PAINT_GAP_MS, lastPaint + PAINT_GAP_MS - Date.now());
        if (wait <= 0) paint();
        else paintTimer = setTimeout(paint, wait);
    }

    function setShowing(show) {
        if (show === showing) return;
        showing = show;
        deps.host.toggleAttribute('data-search-results', show);
        if (show) return;
        clearTimeout(paintTimer);
        paintTimer = null;
        paintedText = '';
        rows.clear();
        list.replaceChildren();
        deps.onListBack();
    }

    function clear() {
        input.value = '';
        deps.host.removeAttribute('data-search-open');
        setShowing(false);
    }

    // The × and Escape: the focus stays with the search.
    function dismiss() {
        clear();
        (deps.isCompact() ? openBtn : input).focus();
    }

    openBtn.addEventListener('click', function() {
        deps.host.setAttribute('data-search-open', '');
        input.focus();
    });
    clearBtn.addEventListener('click', dismiss);
    input.addEventListener('input', function() {
        // Kept once set, so an emptied field stays open until it is closed.
        if (input.value) deps.host.setAttribute('data-search-open', '');
        setShowing(wordsOf(input.value).length > 0);
        refresh();
    });
    moreBtn.addEventListener('click', function() {
        const firstNew = resultButtons().length;
        limit = Infinity;
        paint();
        resultButtons()[firstNew].focus({ preventScroll: true });
    });
    // Coming back from the task editor, whose notes may have changed.
    resultsEl.addEventListener('focusin', function(e) {
        if (!resultsEl.contains(e.relatedTarget)) refresh();
    });

    function resultButtons() {
        return Array.from(list.querySelectorAll('.streamSearchResult'));
    }

    function onKeydown(e) {
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (e.key === 'Escape') {
            if (!deps.host.hasAttribute('data-search-open')) return;
            e.preventDefault();
            e.stopPropagation();
            dismiss();
            return;
        }
        if (!showing || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        const stops = resultButtons();
        if (!moreBtn.hidden) stops.push(moreBtn);
        const at = stops.indexOf(document.activeElement); // -1 in the field
        if (at === -1 && e.key === 'ArrowUp') return;
        e.preventDefault();
        e.stopPropagation();
        const next = e.key === 'ArrowDown' ? stops[at + 1] : (stops[at - 1] || input);
        if (next) next.focus();
    }
    el.addEventListener('keydown', onKeydown);
    resultsEl.addEventListener('keydown', onKeydown);

    return {
        el: el,
        resultsEl: resultsEl,
        input: input,
        clear: clear,
        refresh: refresh,
        isShowing: function() { return showing; },
        // Follow a change in the tasks or the projects. Without a project there is nothing
        // to search.
        sync: function(hasProjects) {
            el.hidden = !hasProjects;
            if (hasProjects) refresh();
            else clear();
        },
    };
}
