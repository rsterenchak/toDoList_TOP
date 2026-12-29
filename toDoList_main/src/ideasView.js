// The Ideas side of Stream: one list for every project of what the user would like their apps to do, and the switch between it and the task list.
//
// createIdeasView() builds #streamSwitch, #ideasTitle and #ideasView. An idea is a todo of its
// own project (`listIdeas` in listLogic.js). Claude reads ideas outside the app and
// answers with a stage and a note, which are only shown here. Whatever the view needs
// from the app arrives as deps (main.js wires them), so it imports nothing.
//
// Every repaint changes the elements that are there instead of building new ones, so
// a field keeps its text and focus, and a click keeps its button.

// Where an idea without an app goes: a project of this name, made on first use.
export const IDEAS_PROJECT = 'Ideas';
const NO_APP_TEXT = 'No app yet';

// How much of the window must be covered to count as a keyboard. iOS can report about
// 24px for as long as the app is open once a keyboard has closed.
const MIN_KEYBOARD_PX = 40;

const STAGE_LABELS = { new: 'New', talking: 'Talking', entry_ready: 'Entry ready', dropped: 'Dropped' };

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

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

// Makes `nodes` the children of `parent`, in that order. The ones already in it are
// moved only when they have to be, and keep the focus when they are.
function place(parent, nodes) {
    const focused = document.activeElement;
    Array.from(parent.children).forEach(function(child) {
        if (!nodes.includes(child)) child.remove();
    });
    nodes.forEach(function(node, i) {
        if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
    });
    if (document.activeElement !== focused && parent.contains(focused)) focused.focus({ preventScroll: true });
}

function projectLabel(name) {
    return name === IDEAS_PROJECT ? NO_APP_TEXT : name;
}

// How long ago an idea was written down, '' when that is not known.
export function describeAge(iso, now) {
    const then = Date.parse(iso);
    if (!then) return '';
    const ms = now - then;
    if (ms < MINUTE_MS) return 'just now';
    if (ms < HOUR_MS) return Math.floor(ms / MINUTE_MS) + 'm ago';
    if (ms < DAY_MS) return Math.floor(ms / HOUR_MS) + 'h ago';
    if (ms < 30 * DAY_MS) return Math.floor(ms / DAY_MS) + 'd ago';
    return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// One line of project chips. `onPick(name)` hears a tap. paint() takes the names in
// order and the one that is chosen, or null for none.
function createChips(onPick) {
    const node = el('div', 'ideaChips');
    node.setAttribute('role', 'group');
    const chips = new Map(); // project name → its button

    function paint(names, selected) {
        names.forEach(function(name) {
            if (!chips.has(name)) {
                const chip = buildButton('ideaChip', projectLabel(name), function() { onPick(name); });
                chip.title = projectLabel(name);
                chips.set(name, chip);
            }
            chips.get(name).setAttribute('aria-pressed', String(name === selected));
        });
        place(node, names.map(function(name) { return chips.get(name); }));
    }

    // Bring the chosen chip into the line. Only the line scrolls, never the page.
    function reveal() {
        const chosen = node.querySelector('[aria-pressed="true"]');
        if (chosen) node.scrollLeft = chosen.offsetLeft - (node.clientWidth - chosen.offsetWidth) / 2;
    }

    return { el: node, paint: paint, reveal: reveal };
}

// The row of one idea: a button with its words, its project and note, and its stage.
function createRow(onOpen) {
    const title = el('span', 'ideaRowTitle');
    const project = el('span', 'ideaRowProject');
    const note = el('span', 'ideaRowNote');
    const meta = el('span', 'ideaRowMeta');
    meta.append(project, note);
    const words = el('span', 'ideaRowWords');
    words.append(title, ' ', meta);
    const stage = el('span', 'ideaStage');
    const button = buildButton('ideaRowBtn', null, onOpen);
    button.append(words, ' ', stage);
    const node = el('li', 'ideaRow');
    node.append(button);

    function update(idea, isOpen, now) {
        title.textContent = idea.item.tit;
        project.textContent = projectLabel(idea.project);
        const more = idea.item.ideaNote || describeAge(idea.item.created_at, now);
        note.textContent = more ? ' · ' + more : '';
        stage.textContent = STAGE_LABELS[idea.stage];
        node.dataset.stage = idea.stage;
        button.setAttribute('aria-expanded', String(isOpen));
        if (isOpen) button.setAttribute('aria-controls', 'ideaDetail');
        else button.removeAttribute('aria-controls');
    }

    return { node: node, button: button, update: update };
}

// deps:
//   getIdeas(), addIdea, renameIdea, moveIdea — as in listLogic.js
//   saveIdea(project, item)          — keep and send an item whose notes changed
//   setDropped(project, item, dropped)
//   setIsIdea(project, item, isIdea) — makes it a task, or an idea again
//   deleteIdea(project, item)
//   findLive(item, project)          — findLiveTask in toDoRow.js
//   trackNotesEdit                   — the one in toDoRow.js
//   getProjects()                    — the projects that have a chip
//   ensureIdeasProject()             — make IDEAS_PROJECT when there is none
//   getLastProject(), setLastProject(name)
//   setMode('tasks' | 'ideas')       — the switch was used
//   isActive()                       — true while Ideas is on screen
//   isTouch()                        — true where a focused field opens a keyboard
//   isWide()                         — true where there is a page beside the list, for
//                                      the form for a new idea or the open one
//   mountMic(field, opts)            — mountMicButton in voiceInput.js
//   showUndoToast, showConfirmModal
export function createIdeasView(deps) {

    // ── the switch ──

    const switchEl = el('div', 'streamSwitch');
    switchEl.id = 'streamSwitch';
    switchEl.setAttribute('role', 'group');
    switchEl.setAttribute('aria-label', 'Show in Stream');
    function buildSide(mode, label) {
        const btn = buildButton('streamSwitchBtn', label + ' ', function() { deps.setMode(mode); });
        const count = el('span', 'streamSwitchCount', '0');
        btn.append(count);
        switchEl.append(btn);
        return { btn: btn, count: count };
    }
    const tasksSide = buildSide('tasks', 'Tasks');
    const ideasSide = buildSide('ideas', 'Ideas');

    // Stands on the phone where the project's name is in Tasks: beside the switch, or above
    // it with the clock band.
    const titleEl = el('div');
    titleEl.id = 'ideasTitle';
    titleEl.append(el('span', 'ideasTitleName', 'Ideas'), ' ', el('span', 'ideasTitleScope', 'every project'));

    function paintSwitch() {
        const active = deps.isActive();
        titleEl.hidden = !active;
        tasksSide.btn.setAttribute('aria-pressed', String(!active));
        ideasSide.btn.setAttribute('aria-pressed', String(active));
    }

    // ── the box for a new idea ──
    // The form on the page where there is one. On the phone it is a card under the list,
    // near the thumb, with the chips behind a button and without the notes.

    const input = el('input', 'ideaInput');
    input.id = 'ideaInput';
    input.type = 'text';
    input.autocomplete = 'off';
    input.placeholder = "What's the idea?";
    input.setAttribute('aria-label', 'New idea');
    input.setAttribute('enterkeyhint', 'done');
    const box = el('div', 'ideaBox');
    const mic = deps.mountMic(input, {
        className: 'micButton ideaMic',
        ariaLabel: 'Add an idea by voice',
        overlay: true,
        onFinal: addTyped,
    });
    const formTitle = el('h2', 'ideaFormTitle', 'New idea');
    const newNotes = el('textarea', 'ideaField');
    newNotes.id = 'ideaNewNotes';
    newNotes.rows = 4;
    newNotes.placeholder = 'Notes, if you have any';
    newNotes.setAttribute('aria-label', 'Notes');
    const addBtn = buildButton('ideaBtn ideaBtn--main', 'Add idea', addTyped);

    // The project the next idea goes to, and the one that stays first in the line
    // while Ideas is open.
    let boxProject = '';
    let firstProject = '';
    const boxChips = createChips(function(name) {
        boxProject = name;
        paintBoxChips();
        setPicking(false);
    });
    boxChips.el.setAttribute('aria-label', 'For');
    const boxFor = el('div', 'ideaFor');
    const boxForLabel = el('span', 'ideaForLabel', 'For');
    boxForLabel.setAttribute('aria-hidden', 'true'); // the group is named the same
    boxFor.id = 'ideaFor';
    boxFor.append(boxForLabel, boxChips.el);

    // The phone's button for the chips. True while they are open there.
    let isPicking = false;
    const projectName = el('span', 'ideaProjectName');
    const projectBtn = buildButton('ideaProjectBtn', null, function() { setPicking(!isPicking); });
    projectBtn.setAttribute('aria-controls', 'ideaFor');
    projectBtn.append(projectName, ' ▾');

    function setPicking(on) {
        const hadFocus = boxFor.contains(document.activeElement);
        isPicking = on;
        paintPicking();
        if (on) boxChips.reveal();
        if (boxFor.hidden && hadFocus) projectBtn.focus({ preventScroll: true });
    }

    function paintPicking() {
        boxFor.hidden = !isPicking && !deps.isWide();
        projectBtn.setAttribute('aria-expanded', String(isPicking));
    }

    function linkedProjects() {
        return deps.getProjects().filter(function(name) { return name !== IDEAS_PROJECT; });
    }

    function paintBoxChips() {
        const names = linkedProjects();
        if (names.includes(firstProject)) names.unshift(names.splice(names.indexOf(firstProject), 1)[0]);
        names.push(IDEAS_PROJECT);
        if (!names.includes(boxProject)) boxProject = names[0];
        boxChips.paint(names, boxProject);
        projectName.textContent = projectLabel(boxProject);
        projectBtn.setAttribute('aria-label', 'For ' + projectLabel(boxProject));
    }

    function addTyped() {
        if (!input.value.trim()) return input.focus();
        paintBoxChips(); // the chosen project can be gone by now
        if (boxProject === IDEAS_PROJECT) deps.ensureIdeasProject();
        const item = deps.addIdea(boxProject, input.value);
        if (!item) return;
        // On the phone too: they can be from before the window got narrower.
        if (newNotes.value.trim()) {
            item.desc = newNotes.value;
            deps.saveIdea(boxProject, item);
        }
        deps.setLastProject(boxProject);
        input.value = '';
        newNotes.value = '';
        paint();
        lists.scrollTop = 0; // where the new idea is
        if (deps.isWide()) input.focus({ preventScroll: true });
    }

    input.addEventListener('keydown', function(event) {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        addTyped();
    });
    newNotes.addEventListener('keydown', function(event) {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
        event.preventDefault();
        addTyped();
    });
    newNotes.addEventListener('input', function() { fitField(newNotes); });
    document.addEventListener('keydown', function(event) {
        if (event.key === 'Escape' && isPicking && deps.isActive()) setPicking(false);
    });
    // A tap beside the field would take its focus, and with it the keyboard, and the card
    // would drop away under the finger.
    box.addEventListener('mousedown', function(event) {
        if (event.target !== input && document.activeElement === input && !deps.isWide()) event.preventDefault();
    });

    // ── the lift over the keyboard ──
    // iOS lays its keyboard over the page and only shifts the page until the field shows.
    // --idea-lift is how much of the window the keyboard covers; style.css puts the card
    // above that.

    function setLift(px) {
        const style = document.documentElement.style;
        if (px) style.setProperty('--idea-lift', px + 'px');
        else style.removeProperty('--idea-lift');
    }

    function measureLift() {
        const seen = window.visualViewport;
        const isLifted = seen && deps.isActive() && !deps.isWide() && box.contains(document.activeElement);
        const covered = isLifted ? Math.round(window.innerHeight - seen.offsetTop - seen.height) : 0;
        setLift(covered >= MIN_KEYBOARD_PX ? covered : 0);
    }

    box.addEventListener('focusin', measureLift);
    box.addEventListener('focusout', function(event) {
        if (!box.contains(event.relatedTarget)) setLift(0);
    });
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', measureLift);
        window.visualViewport.addEventListener('scroll', measureLift);
    }

    // ── the lists ──

    const list = el('ul', 'ideaRows');
    list.setAttribute('aria-label', 'Ideas');
    const emptyLine = el('p', 'ideasEmpty');

    let showsDropped = false;
    const droppedBtn = buildButton('ideasDroppedBtn', null, function() {
        showsDropped = !showsDropped;
        paint();
    });
    droppedBtn.setAttribute('aria-controls', 'ideasDropped');
    const droppedList = el('ul', 'ideaRows');
    droppedList.id = 'ideasDropped';
    droppedList.setAttribute('aria-label', 'Dropped ideas');

    // ── one open idea ──

    // The open idea, or null: its id, its project, its object when it was opened, the
    // title its field was last given, and the edit trackNotesEdit follows.
    let open = null;

    const detail = el('section', 'ideaDetail');
    detail.id = 'ideaDetail';
    detail.setAttribute('aria-label', 'Open idea');
    const detailStage = el('span', 'ideaStage');
    const detailNote = el('p', 'ideaDetailNote');
    const answer = el('div', 'ideaDetailAnswer');
    answer.append(detailStage, detailNote);

    function buildField(id, label, rows) {
        const field = el('textarea', 'ideaField');
        field.id = id;
        field.rows = rows;
        const name = el('label', 'ideaFieldLabel', label);
        name.htmlFor = id;
        field.addEventListener('input', function() { fitField(field); });
        field.addEventListener('blur', function() {
            saveEdits();
            // One tick later, so the focus has settled on its next element.
            setTimeout(paint, 0);
        });
        return { field: field, label: name };
    }
    const title = buildField('ideaTitle', 'Idea', 1);
    const notes = buildField('ideaNotes', 'Notes', 4);
    title.field.addEventListener('keydown', function(event) {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault(); // an idea's words are one line
        saveEdits();
        if (deps.isTouch()) title.field.blur(); // puts the keyboard away
    });

    const moveLabel = el('span', 'ideaFieldLabel', 'For');
    moveLabel.setAttribute('aria-hidden', 'true');
    const moveChips = createChips(moveOpen);
    moveChips.el.setAttribute('aria-label', 'Move to');

    const dropBtn = buildButton('ideaBtn', 'Drop it', dropOpen);
    const taskBtn = buildButton('ideaBtn ideaBtn--main', 'Make it a task', makeOpenATask);
    const backBtn = buildButton('ideaBtn ideaBtn--main', 'Bring it back', bringOpenBack);
    const deleteBtn = buildButton('ideaBtn ideaBtn--danger', 'Delete', deleteOpen);
    const actions = el('div', 'ideaDetailActions');
    actions.append(taskBtn, dropBtn, backBtn, deleteBtn);

    detail.append(answer, title.label, title.field, notes.label, notes.field, moveLabel, moveChips.el, actions);

    // The page beside the list: the form for a new idea, or the open one.
    const side = el('div', 'ideasSide');
    const newBtn = buildButton('ideaNewBtn', '+ New idea', function() {
        closeOpen();
        paint();
        input.focus({ preventScroll: true });
    });

    // Scrolls, with the button above it or the card under it standing still.
    const lists = el('div', 'ideasLists');
    lists.append(list, emptyLine, droppedBtn, droppedList);
    const main = el('div', 'ideasMain');
    const root = el('div', 'ideasView');
    root.id = 'ideasView';
    root.append(main, side);

    // Puts the parts where they go at this width, in the DOM too, so Tab follows the
    // screen. The box moves straight from one column to the other, or it would lose the
    // focus. An idea that opens under its row is put there by paintDetail().
    function placeParts() {
        const wide = deps.isWide();
        if (wide) {
            isPicking = false;
            place(side, [open ? detail : box]);
            place(main, [newBtn, lists]);
        } else {
            place(main, [lists, box]);
            place(side, []);
        }
        place(box, (wide ? [formTitle, input, mic, newNotes, boxFor, addBtn] : [input, boxFor, projectBtn, mic]).filter(Boolean));
        paintPicking();
        newBtn.setAttribute('aria-pressed', String(!open));
        emptyLine.textContent = wide ? 'Your ideas will be listed here.'
            : 'No ideas yet. Write one down below, and talk it over with Claude later.';
        if (wide && !open) fitField(newNotes);
    }

    // As tall as its text, so only the page or the list around it scrolls. Measuring it
    // makes that shorter for a moment, which would move the scroll.
    function fitField(field) {
        const scroller = deps.isWide() ? side : lists;
        const top = scroller.scrollTop;
        field.style.height = 'auto';
        const border = field.offsetHeight - field.clientHeight;
        field.style.height = field.scrollHeight + border + 'px';
        scroller.scrollTop = top;
    }

    function setField(field, text) {
        if (field.value !== text) field.value = text;
        fitField(field);
    }

    // The idea is looked up each time, because a sync replaces the item objects.
    // `project` is '' once it is gone.
    function liveOpen() {
        return deps.findLive(open.item, open.project);
    }

    function isTyping() {
        return document.activeElement === title.field || document.activeElement === notes.field;
    }

    function saveEdits() {
        if (!open) return;
        if (title.field.value !== open.title) {
            const words = title.field.value.replace(/\s+/g, ' ').trim() || open.title;
            const live = liveOpen();
            if (live.project && words !== open.title) deps.renameIdea(live.project, live.item, words);
            setField(title.field, words);
            open.title = title.field.value;
        }
        if (open.notes.isChanged()) {
            open.notes.write();
            const live = liveOpen();
            if (live.project) deps.saveIdea(live.project, live.item);
            open.notes.markSaved();
        }
    }

    function openIdea(idea) {
        saveEdits();
        notes.field.value = idea.item.desc || '';
        const item = idea.item;
        open = { id: item.id, item: item, project: idea.project, title: item.tit, notes: null };
        open.notes = deps.trackNotesEdit(notes.field, item, liveOpen);
        paint();
        side.scrollTop = 0;
        moveChips.reveal();
    }

    function closeOpen() {
        if (!open) return;
        saveEdits();
        open = null;
        detail.remove();
        side.scrollTop = 0;
    }

    // What an action on the open idea works on, or null when the idea is gone.
    function takeOpen() {
        if (!open) return null;
        saveEdits();
        const live = liveOpen();
        if (live.project) return live;
        closeOpen();
        paint();
        return null;
    }

    // The open idea is leaving its list. Close it, and hand the focus to the row that
    // takes its place.
    function leaveRow(act) {
        const buttons = function() { return Array.from(main.querySelectorAll('.ideaRowBtn')); };
        const at = buttons().indexOf(rows.get(open.id).button);
        closeOpen();
        act();
        paint();
        const left = buttons();
        (left[at] || left[left.length - 1] || ideasSide.btn).focus({ preventScroll: true });
    }

    function dropOpen() {
        const live = takeOpen();
        if (!live) return;
        leaveRow(function() { deps.setDropped(live.project, live.item, true); });
        deps.showUndoToast({
            label: 'Idea dropped',
            onUndo: function() { restore(live, function(now) { deps.setDropped(now.project, now.item, false); }); },
        });
    }

    function makeOpenATask() {
        const live = takeOpen();
        if (!live) return;
        leaveRow(function() { deps.setIsIdea(live.project, live.item, false); });
        deps.showUndoToast({
            label: 'Now a task in ' + live.project,
            onUndo: function() { restore(live, function(now) { deps.setIsIdea(now.project, now.item, true); }); },
        });
    }

    function restore(was, act) {
        const now = deps.findLive(was.item, was.project);
        if (now.project) act(now);
        paint();
    }

    function bringOpenBack() {
        const live = takeOpen();
        if (!live) return;
        deps.setDropped(live.project, live.item, false);
        paint();
        rows.get(open.id).button.focus();
    }

    function deleteOpen() {
        const live = takeOpen();
        if (!live) return;
        const id = open.id;
        deps.showConfirmModal({
            message: 'Delete "' + live.item.tit + '"? This can\'t be undone.',
            confirmLabel: 'Delete',
            onConfirm: function() {
                const now = deps.findLive(live.item, live.project);
                if (!now.project) return paint();
                const act = function() { deps.deleteIdea(now.project, now.item); };
                if (open && open.id === id) leaveRow(act);
                else { act(); paint(); }
            },
        });
    }

    function moveOpen(name) {
        const live = takeOpen();
        if (!live || live.project === name) return;
        if (name === IDEAS_PROJECT) deps.ensureIdeasProject();
        deps.moveIdea(live.project, live.item, name);
        open.project = name;
        paint();
    }

    function paintDetail(idea) {
        const item = idea.item;
        const isDropped = idea.stage === 'dropped';
        open.project = idea.project;
        detail.dataset.stage = idea.stage;
        detailStage.textContent = STAGE_LABELS[idea.stage];
        detailNote.textContent = item.ideaNote || '';
        detailNote.hidden = !item.ideaNote;

        // The fields' height can be read only once they are on screen.
        const row = rows.get(open.id).node;
        if (!deps.isWide() && detail.parentNode !== row) row.append(detail);
        setField(title.field, item.tit);
        open.title = title.field.value;
        setField(notes.field, item.desc || '');
        open.notes.markSaved();

        // Its own project has a chip here even when that one is not linked.
        const names = linkedProjects();
        if (idea.project !== IDEAS_PROJECT && !names.includes(idea.project)) names.unshift(idea.project);
        moveChips.paint(names.concat(IDEAS_PROJECT), idea.project);

        dropBtn.hidden = isDropped;
        taskBtn.hidden = isDropped;
        backBtn.hidden = !isDropped;
        deleteBtn.hidden = !isDropped;
    }

    // ── painting ──

    // The rows on screen by idea id, so an idea keeps its element.
    let rows = new Map();

    function paint() {
        paintSwitch();
        const ideas = deps.getIdeas();
        const live = ideas.filter(function(idea) { return idea.stage !== 'dropped'; });
        const dropped = ideas.filter(function(idea) { return idea.stage === 'dropped'; });
        ideasSide.count.textContent = String(live.length);
        // An open field stays as it is. Leaving it paints what has changed since.
        if (!deps.isActive() || isTyping()) return;

        const opened = open && ideas.find(function(idea) { return idea.item.id === open.id; });
        if (!opened || (opened.stage === 'dropped' && !showsDropped)) closeOpen();

        paintBoxChips();
        const now = Date.now();
        const next = new Map();
        ideas.forEach(function(idea) {
            const id = idea.item.id;
            const row = rows.get(id) || createRow(function() { toggle(id); });
            row.update(idea, !!open && open.id === id, now);
            next.set(id, row);
        });
        rows = next;
        const nodesOf = function(some) { return some.map(function(idea) { return rows.get(idea.item.id).node; }); };
        place(list, nodesOf(live));
        place(droppedList, showsDropped ? nodesOf(dropped) : []);
        list.hidden = live.length === 0;
        emptyLine.hidden = live.length > 0;
        droppedBtn.hidden = dropped.length === 0;
        droppedBtn.textContent = 'Dropped ' + dropped.length;
        droppedBtn.setAttribute('aria-expanded', String(showsDropped));
        droppedList.hidden = !showsDropped || dropped.length === 0;

        placeParts();
        if (open) paintDetail(opened);
    }

    function toggle(id) {
        if (open && open.id === id) {
            closeOpen();
            paint();
            return;
        }
        const idea = deps.getIdeas().find(function(entry) { return entry.item.id === id; });
        if (idea) openIdea(idea);
        else paint();
    }

    // Ideas has just come on screen. main.js calls this once per visit, never for a
    // sync or another project.
    function show() {
        firstProject = deps.getLastProject();
        boxProject = firstProject;
        isPicking = false;
        paint();
        boxChips.el.scrollLeft = 0;
        if (boxProject === IDEAS_PROJECT) boxChips.reveal();
        if (!deps.isTouch()) input.focus({ preventScroll: true });
    }

    // Ideas has just left the screen. A hidden field does not always blur by itself.
    function hide() {
        saveEdits();
        paintSwitch();
        setLift(0);
    }

    function setTaskCount(count) {
        tasksSide.count.textContent = String(count);
    }

    document.addEventListener('listLogicIdeasChange', paint);
    document.addEventListener('listLogicHydrated', paint);
    // A page that is hidden may never come back, so what is typed is saved then.
    window.addEventListener('pagehide', saveEdits);
    document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'hidden') saveEdits();
    });
    // The width decides where an open idea and the box stand.
    window.addEventListener('resize', function() {
        fitOpen();
        placeParts();
        measureLift();
    });
    function fitOpen() {
        if (!open || !deps.isActive()) return;
        if (side.contains(detail) === deps.isWide()) {
            fitFields();
            return;
        }
        saveEdits();
        detail.remove(); // takes the focus out of a field, so the paint runs
        paint();
    }
    function fitFields() {
        (open ? [title.field, notes.field] : [newNotes]).forEach(fitField);
    }
    // The page also changes its width when the rail or the chat beside it does.
    if (window.ResizeObserver) new window.ResizeObserver(fitFields).observe(side, { box: 'border-box' });
    placeParts();
    paint();

    return { el: root, titleEl: titleEl, switchEl: switchEl, show: show, hide: hide, paint: paint, setTaskCount: setTaskCount };
}
