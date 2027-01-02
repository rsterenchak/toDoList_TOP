// The Testing view: the checks of merged changes that only a person can try, one card at a time, beside a list of all of them.
//
// createTestingView() builds #testingView. testChecks.js knows the changes, their checks
// and the marks; this module decides which check is next, shows it, and accepts a change
// once every check of it is tried and none fails, wherever they were marked. It covers
// every linked repo, so selecting another project leaves it alone. The card's elements
// are made once and painted in place, and a check stays on the card until the user moves
// on, so a sync never takes the focus or typed words. Below 1024px style.css shows either
// the card or the list, by `testingView--list` on the view. Whatever it needs from the
// app arrives as deps (main.js wires them).
import { TODO_RUN_STATUS_EVENT } from './inject.js';
import {
    hasWaitingMarks,
    listChanges,
    listHistory,
    onTestChecksChange,
    restoreMark,
    saveMark,
} from './testChecks.js';
import { showUndoToast } from './undoToast.js';
import { isDictating, mountMicButton, stopDictation } from './voiceInput.js';

const OLD_MS = 14 * 24 * 60 * 60 * 1000;
const LOCK_MS = 400;
const HISTORY_LIMIT = 30;
const RESULT_WORDS = { works: 'Works', fails: "Doesn't work", skipped: 'Skipped' };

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

function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
    node.hidden = text === '';
}

function changeKey(change) {
    return change.entryId || change.repo + '\n' + change.title;
}

function placeName(change) {
    return change.project || String(change.repo || '').split('/').pop();
}

function isOld(change) {
    return Date.now() - Date.parse(change.testableSince) > OLD_MS; // never when it isn't known
}

function hasPassed(checks) {
    return checks.every(function(check) { return check.result && check.result !== 'fails'; });
}

function countFailing(change) {
    return change.checks.filter(function(check) { return check.result === 'fails'; }).length;
}

function describeProgress(change) {
    const failing = countFailing(change);
    if (failing) return failing + (failing === 1 ? " doesn't work" : " don't work");
    return change.checks.filter(function(check) { return check.result; }).length + ' of ' + change.checks.length;
}

// deps:
//   getTasks()           — the shipped tasks not accepted yet, of every project routed to an
//                          enabled target, as { item, project, repo, prUrl, prNumber }, in
//                          sidebar order, the last two only when known
//   onTasksChange(fn)    — register for whatever can change that list
//   acceptTasks(ids)     — accept those tasks. Returns the ids it accepted
//   undoAccept(ids)      — take that back
//   onCount(n)           — told how many checks can be tried now, in every view
//   isActive()           — true while this is the view on screen
export function createTestingView(deps) {
    const root = el('div');
    root.id = 'testingView';

    // ── what is known ──

    let tasks = [];
    let changes = [];

    function readChanges() {
        tasks = deps.getTasks();
        changes = listChanges(tasks).filter(function(change) {
            // A change without a task has nothing to accept, so it ends with its last mark.
            return change.entryId || !hasPassed(change.checks);
        });
    }

    function testableChanges() {
        return changes.filter(function(change) { return !change.waitsForBuild; });
    }

    function untriedIn(list) {
        return list.flatMap(function(change) {
            return change.checks.filter(function(check) { return !check.result; })
                .map(function(check) { return { change: change, check: check }; });
        });
    }

    // ── this sitting ──
    // From entering the view until leaving it.

    // The check on the card as { change, check }, null when there is none to try.
    let card = null;
    let isNoting = false;
    let savedText = ''; // what the note field held when it was opened or last kept
    let later = []; // check keys, in the order they were put off
    let done = new Map(); // check key → the key of its change
    let onlyChange = null; // the key of the change the cards keep to
    let isListOpen = false;
    let unfolded = new Set(); // what is open in the list
    let lockedUntil = 0;
    let shownCard = '';

    function resetSitting() {
        card = null;
        isNoting = false;
        later = [];
        done = new Map();
        onlyChange = null;
        isListOpen = false;
        unfolded = new Set();
    }

    function isInScope(key) {
        return !onlyChange || key === onlyChange;
    }

    // What is left to try, in the order the cards come.
    function getQueue() {
        const all = testableChanges();
        const fresh = all.filter(function(change) { return !isOld(change); });
        return untriedIn(fresh.concat(all.filter(isOld)))
            .filter(function(entry) { return isInScope(changeKey(entry.change)); })
            .sort(function(a, b) { return later.indexOf(a.check.key) - later.indexOf(b.check.key); });
    }

    // Marks and accepts are heard back while they are being made. The repaint waits until
    // the card has moved on as well.
    let isActing = false;
    function act(change) {
        isActing = true;
        try { change(); } finally { isActing = false; }
    }

    function lock() {
        lockedUntil = Date.now() + LOCK_MS;
    }

    // A button of the card, deaf for a moment after the card changes.
    function buildCardButton(className, text, onClick) {
        return buildButton(className, text, function() {
            if (Date.now() >= lockedUntil) onClick();
        });
    }

    function goTo(entry) {
        keepNote();
        card = entry;
        isNoting = false;
        isListOpen = false;
        if (entry && !isInScope(changeKey(entry.change))) onlyChange = null;
        refresh();
        root.scrollTop = 0;
        (card ? checkText : emptyText).focus({ preventScroll: true });
    }

    function goNext() { goTo(null); }

    // ── marking ──

    function taskIdsOf(change) {
        return tasks.filter(function(task) { return change.entryId && task.item.entryId === change.entryId; })
            .concat(change.replaces)
            .map(function(task) { return task.item.id; });
    }

    // Change key → the tasks accepted with it since its last mark here, which Undo takes back.
    const acceptedIds = new Map();

    // Accept what is finished by marks from elsewhere. Not on a task event: another device's
    // Undo can bring the task back before it takes back the mark.
    function acceptFinished() {
        if (isActing) return;
        readChanges();
        const finished = testableChanges().filter(function(change) { return change.entryId && hasPassed(change.checks); });
        if (!finished.length) return;
        finished.forEach(function(change) { acceptedIds.set(changeKey(change), taskIdsOf(change)); });
        act(function() { deps.acceptTasks(finished.flatMap(taskIdsOf)); });
    }

    // Pressing the mark a check has takes it back, except Works on a pass from the simulator,
    // which makes it the phone's.
    function mark(pressed) {
        const { change, check } = card;
        const isPhonePass = pressed === 'works' && check.testedOn === 'simulator';
        const result = check.result === pressed && !isPhonePass ? null : pressed;
        const hasPassedNow = !!result && hasPassed(change.checks.map(function(other) {
            return other.key === check.key ? { result: result } : other;
        }));
        acceptedIds.delete(changeKey(change));
        act(function() {
            // The note says what went wrong, so it goes with a mark that no longer says so.
            saveMark(change, check, { result: result, note: result === 'fails' ? check.note : '' });
            if (hasPassedNow) acceptedIds.set(changeKey(change), deps.acceptTasks(taskIdsOf(change)));
        });
        later = later.filter(function(key) { return key !== check.key; });
        if (!result) done.delete(check.key);
        else if (!check.result) done.set(check.key, changeKey(change));
        lock();

        if (result === 'fails') openNote(check.note);
        else if (result) goNext();
        else refresh();

        const word = result ? RESULT_WORDS[result] : 'Mark taken back';
        showUndoToast({
            label: hasPassedNow ? 'Accepted ' + change.title : word + ': ' + check.body,
            onUndo: function() { undo(change, check); },
        });
    }

    // `check` is as it was before the mark.
    function undo(change, check) {
        const accepted = acceptedIds.get(changeKey(change)) || [];
        act(function() {
            if (accepted.length) deps.undoAccept(accepted);
            restoreMark(change, check);
        });
        if (!check.result) done.delete(check.key);
        if (!deps.isActive()) {
            refresh();
            return;
        }
        if (card && card.check.key === check.key) isNoting = false; // its note goes with the mark
        goTo({ change: change, check: check });
    }

    function putOff() {
        const key = card.check.key;
        later = later.filter(function(other) { return other !== key; }).concat(card.check.result ? [] : key);
        goNext();
    }

    // ── the note ──

    function openNote(text) {
        isNoting = true;
        noteField.value = text;
        savedText = text;
        refresh();
        // Right in the tap, or iOS keeps the keyboard closed.
        noteField.focus({ preventScroll: true });
        followKeyboard();
    }

    // What was typed is kept however the note is left.
    function keepNote() {
        if (!isNoting) return;
        if (isDictating()) stopDictation();
        const text = noteField.value.trim();
        if (text === savedText) return;
        savedText = text;
        act(function() { saveMark(card.change, card.check, { note: text }); });
    }

    function sendNote() {
        if (Date.now() >= lockedUntil) goNext();
    }

    // iOS lays the keyboard over the page, so the view gets that much more room to scroll,
    // and Next is brought above it.
    function followKeyboard() {
        const seen = window.visualViewport;
        if (!seen) return;
        const covered = isNoting ? Math.max(0, window.innerHeight - seen.height - seen.offsetTop) : 0;
        root.style.setProperty('--testing-keyboard', Math.round(covered) + 'px');
        if (covered && nextBtn.scrollIntoView) nextBtn.scrollIntoView({ block: 'nearest' });
    }
    if (window.visualViewport) window.visualViewport.addEventListener('resize', followKeyboard);

    // ── the card ──

    const progress = el('p', 'testingProgress');
    const showAllBtn = buildButton('pipelineBtn', 'Show all', function() {
        onlyChange = null;
        refresh();
        (card ? checkText : emptyText).focus({ preventScroll: true });
    });
    const listBtn = buildButton('pipelineBtn testingListBtn', 'All checks', function() { swapTo(true); });
    const bar = el('div', 'testingBar');
    bar.append(progress, showAllBtn, listBtn);

    const place = el('p', 'testingPlace');
    const title = el('h2', 'testingTitle');
    const checkText = el('p', 'testingCheck');
    checkText.tabIndex = -1; // takes the focus with each new check, which reads it out
    const claudeLine = el('p', 'testingClaude', 'Claude has it');
    const savedNote = el('p', 'testingNote');
    const editNoteBtn = buildCardButton('pipelineBtn testingEditNote', 'Edit note', function() { openNote(card.check.note); });

    const markButtons = {
        works: buildCardButton('testingMark testingMark--works', 'Works', function() { mark('works'); }),
        fails: buildCardButton('testingMark testingMark--fails', "Doesn't work", function() { mark('fails'); }),
        skipped: buildCardButton('pipelineBtn', "Don't test", function() { mark('skipped'); }),
    };
    const marks = el('div', 'testingMarks');
    marks.append(
        markButtons.works,
        markButtons.fails,
        buildCardButton('pipelineBtn', 'Later', putOff),
        markButtons.skipped
    );

    const noteLabel = el('label', 'testingNoteLabel', 'What went wrong?');
    noteLabel.htmlFor = 'testingNoteField';
    const noteField = el('textarea', 'testingNoteField');
    noteField.id = 'testingNoteField';
    noteField.rows = 2;
    noteField.setAttribute('enterkeyhint', 'next');
    noteField.addEventListener('keydown', function(e) {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        if (!e.repeat) sendNote();
    });
    const mic = mountMicButton(noteField, { ariaLabel: 'Dictate the note', overlay: true, continuous: true });
    const noteRow = el('div', 'testingNoteRow');
    noteRow.append(noteField, mic || '');
    const nextBtn = buildButton('testingMark testingNext', 'Next', sendNote);
    const noteBox = el('div', 'testingNoteBox');
    noteBox.append(noteLabel, noteRow, nextBtn);

    const checkBox = el('section', 'testingCard');
    checkBox.setAttribute('aria-label', 'Check to try');
    checkBox.append(place, title, checkText, claudeLine, savedNote, editNoteBtn, marks, noteBox);

    const emptyText = el('p', 'pipelineEmptyTitle', 'Nothing to test');
    emptyText.tabIndex = -1;
    const emptyHint = el('p', 'pipelineEmptyHint');
    const emptyBox = el('div', 'pipelineEmpty testingEmpty');
    emptyBox.append(emptyText, emptyHint);

    const cardPane = el('div', 'testingCardPane');
    cardPane.append(bar, checkBox, emptyBox);

    function findCheck(key) {
        for (const change of testableChanges()) {
            const check = change.checks.find(function(other) { return other.key === key; });
            if (check) return { change: change, check: check };
        }
        return null;
    }

    function paintCard() {
        if (card) {
            const latest = findCheck(card.check.key);
            if (!latest) {
                keepNote();
                isNoting = false;
            }
            card = latest;
        }
        if (!getQueue().length && !(card && isInScope(changeKey(card.change)))) onlyChange = null;
        const queue = getQueue();
        card = card || queue[0] || null;

        const shown = JSON.stringify([card && card.check.key, isNoting]);
        if (shown !== shownCard) lock();
        shownCard = shown;

        const doneCount = Array.from(done.values()).filter(isInScope).length;
        const total = doneCount + queue.length;
        setText(progress, total ? doneCount + ' of ' + total + ' done' : '');
        showAllBtn.hidden = !onlyChange;
        checkBox.hidden = !card;
        emptyBox.hidden = !!card;
        root.classList.toggle('testingView--noting', isNoting);
        if (!card) {
            const waiting = untriedIn(changes).length; // no other check is left untried
            setText(emptyHint, waiting ? waiting + (waiting === 1 ? ' check waits' : ' checks wait') + ' for a build.' : '');
            return;
        }
        const { change, check } = card;
        setText(place, placeName(change) + (change.build ? ' · Build ' + change.build : ''));
        setText(title, change.title);
        setText(checkText, check.body);
        const isFailing = check.result === 'fails' && !isNoting;
        claudeLine.hidden = !isFailing || !check.handledAt;
        setText(savedNote, isFailing ? check.note : '');
        setText(editNoteBtn, check.note ? 'Edit note' : 'Add a note');
        editNoteBtn.hidden = !isFailing;
        marks.hidden = isNoting;
        noteBox.hidden = !isNoting;
        Object.keys(markButtons).forEach(function(result) {
            markButtons[result].setAttribute('aria-pressed', String(check.result === result));
        });
    }

    // ── all checks ──

    const listTitle = el('h2', 'testingListTitle', 'All checks');
    listTitle.tabIndex = -1;
    const backBtn = buildButton('pipelineBtn testingBackBtn', 'Back', function() { swapTo(false); });
    const listHead = el('div', 'testingListHead');
    listHead.append(listTitle, backBtn);
    const listBody = el('div', 'testingListBody');
    const listPane = el('div', 'testingListPane');
    listPane.append(listHead, listBody);

    // Below 1024px, where one is in the place of the other.
    function swapTo(isList) {
        isListOpen = isList;
        root.classList.toggle('testingView--list', isListOpen);
        root.scrollTop = 0;
        (isList ? listTitle : listBtn).focus({ preventScroll: true });
    }

    // Opens on a tap, and keeps the focus when the list is built again under it.
    function buildUnfolder(className, key, isOpen, paneId) {
        const btn = buildButton(className, null, function() {
            if (!unfolded.delete(key)) unfolded.add(key);
            paintList();
        });
        btn.dataset.key = key;
        btn.setAttribute('aria-expanded', String(isOpen));
        if (isOpen) btn.setAttribute('aria-controls', paneId);
        return btn;
    }

    function appendMark(node, check) {
        if (check.result) {
            node.append(' ', el('span', 'testingState testingState--' + check.result, RESULT_WORDS[check.result]));
        }
        if (check.result === 'fails' && check.handledAt) node.append(' ', el('span', 'testingClaude', 'Claude has it'));
        if (check.note) node.append(' ', el('span', 'testingNote', check.note));
    }

    // One check under an open change. A tap opens it on the card, unless its change waits.
    function buildCheckRow(change, check) {
        const row = el('li');
        const isCurrent = !!card && card.check.key === check.key;
        const body = change.waitsForBuild
            ? el('div', 'testingRow')
            : buildButton('testingRow', null, function() { goTo({ change: change, check: check }); });
        body.dataset.key = 'check\n' + check.key;
        if (isCurrent) body.setAttribute('aria-current', 'true');
        body.append(el('span', 'testingRowBody', check.body));
        appendMark(body, check);
        row.append(body);
        return row;
    }

    function buildPrLink(change) {
        const task = tasks.find(function(other) { return change.entryId && other.item.entryId === change.entryId; });
        if (!task || !task.prUrl) return '';
        const link = el('a', 'pipelineRunLink testingPrLink', (task.prNumber != null ? 'PR ' + task.prNumber : 'PR') + ' ↗');
        link.href = task.prUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.dataset.key = 'pr\n' + changeKey(change);
        return link;
    }

    function buildChange(change, index) {
        const key = 'change\n' + changeKey(change);
        const isOpen = unfolded.has(key);
        const paneId = 'testingChange' + index;
        const line = buildUnfolder('testingChangeLine', key, isOpen, paneId);
        line.append(
            el('span', 'testingChangeTitle', change.title),
            ' ',
            el('span', 'testingChangeState' + (countFailing(change) ? ' testingState--fails' : ''), describeProgress(change))
        );
        const node = el('li', 'testingChange');
        node.append(line);
        if (!isOpen) return node;

        const checks = el('ul', 'testingRows');
        checks.append(...change.checks.map(function(check) { return buildCheckRow(change, check); }));
        const actions = el('div', 'testingChangeActions');
        if (!change.waitsForBuild && untriedIn([change]).length) {
            const testBtn = buildButton('pipelineBtn', 'Test this change', function() {
                onlyChange = changeKey(change);
                goNext();
            });
            testBtn.dataset.key = 'test\n' + changeKey(change);
            actions.append(testBtn);
        }
        actions.append(buildPrLink(change));
        const pane = el('div', 'testingChangePane');
        pane.id = paneId;
        pane.append(checks, actions);
        node.append(pane);
        return node;
    }

    // `list` under the names of its projects, whose headings are of the given level.
    function buildProjects(list, level) {
        const names = Array.from(new Set(list.map(placeName)));
        return names.flatMap(function(name) {
            const rows = el('ul', 'testingRows');
            rows.append(...list.filter(function(change) { return placeName(change) === name; })
                .map(function(change) { return buildChange(change, changes.indexOf(change)); }));
            return [el('h' + level, 'testingProject', name), rows];
        });
    }

    function buildHistoryRow(entry) {
        const row = el('li', 'testingRow');
        row.append(el('span', 'testingRowBody', entry.body), ' ', el('span', 'testingRowTitle', entry.title));
        appendMark(row, entry);
        return row;
    }

    // A line that opens into a list. `build` makes what is in it.
    function buildLine(name, count, build) {
        if (!count) return [];
        const isOpen = unfolded.has(name);
        const paneId = 'testingLine' + name.replace(/ /g, '');
        const line = buildUnfolder('testingLine', name, isOpen, paneId);
        line.textContent = name;
        if (!isOpen) return [line];
        const pane = el('div', 'testingLinePane');
        pane.id = paneId;
        pane.append(...build());
        return [line, pane];
    }

    // Built again only when it shows something else, and then with the focus where it was.
    let paintedList = '';
    function paintList() {
        const ready = testableChanges();
        const old = ready.filter(isOld);
        const waiting = changes.filter(function(change) { return change.waitsForBuild; });
        const history = listHistory(changes).slice(0, HISTORY_LIMIT);
        const next = JSON.stringify([
            changes, old.map(changeKey), history, Array.from(unfolded), card && card.check.key,
            tasks.map(function(task) { return [task.item.entryId, task.prUrl, task.prNumber]; }),
        ]);
        if (next === paintedList) return;
        paintedList = next;

        const nodes = buildProjects(ready.filter(function(change) { return !old.includes(change); }), 3);
        if (old.length) nodes.push(el('h3', 'testingOlder', 'Older'), ...buildProjects(old, 4));
        nodes.push(
            ...buildLine('Waits for a build', waiting.length, function() { return buildProjects(waiting, 3); }),
            ...buildLine('Tested', history.length, function() {
                const rows = el('ul', 'testingRows');
                rows.append(...history.map(buildHistoryRow));
                return [rows];
            })
        );
        if (!nodes.length) nodes.push(el('p', 'testingNone', 'No checks yet.'));

        const focusedKey = listBody.contains(document.activeElement) ? document.activeElement.dataset.key : null;
        listBody.replaceChildren(...nodes);
        if (!focusedKey) return;
        const again = Array.from(listBody.querySelectorAll('[data-key]')).find(function(node) { return node.dataset.key === focusedKey; });
        (again || listTitle).focus({ preventScroll: true });
    }

    // ── the view ──

    const unsentLine = el('p', 'testingUnsent', 'Not saved to your account yet');
    unsentLine.setAttribute('role', 'status');

    const column = el('div', 'testingColumn');
    column.append(cardPane, listPane, unsentLine);
    root.append(column);

    function refresh() {
        if (isActing) return;
        readChanges();
        deps.onCount(untriedIn(testableChanges().filter(function(change) { return !isOld(change); })).length);
        if (!deps.isActive()) return;
        paintCard();
        paintList();
        root.classList.toggle('testingView--list', isListOpen);
        unsentLine.hidden = !hasWaitingMarks();
    }

    // main.js calls this on the way in and on leaving.
    function render() {
        if (!deps.isActive()) {
            keepNote();
            resetSitting();
        } else {
            acceptFinished();
        }
        refresh();
        root.scrollTop = 0;
    }

    onTestChecksChange(function() {
        acceptFinished();
        refresh();
    });
    deps.onTasksChange(refresh);
    [TODO_RUN_STATUS_EVENT, 'injectTargetsLoaded', 'injectTargetsReadChanged', 'listLogicHydrated', 'listLogicRemoteChange'].forEach(function(name) {
        document.addEventListener(name, refresh);
    });
    // The app can be closed from here without another word.
    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState !== 'hidden') return;
        keepNote();
        refresh();
    });
    refresh();

    return { el: root, render };
}
