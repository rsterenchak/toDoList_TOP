// The run deck: a dialog that shows the project's unrun entries one card at a time, to run or save for later.
// Right (swipe, ▶, ArrowRight) starts a five-second countdown and then
// dispatches the entry through the viewer's dispatchEntryRun; left moves the
// card to the back of the deck. The Pipeline view's Run button starts the same
// countdown with no dialog, through runEntryAfterCountdown, and the app has one
// countdown at a time. It belongs to this module, not to the undo toast:
// undoToast.js also fires its onDismiss when a toast is replaced, so only the
// timer here ever dispatches. A run already going stops nothing: GitHub keeps the
// next one waiting its turn, and only a redeploy disables Run. main.js registers
// openRunDeck as the filter bar's "▶ N" handler and hands runEntryAfterCountdown to
// the Pipeline view.

import { listLogic } from './listLogic.js';
import { hasAccount } from './accessMode.js';
import { derivePhase, PHASE } from './phase.js';
import { wireModalDismiss } from './modalDismiss.js';
import { showUndoToast, dismissUndoToast } from './undoToast.js';
import { findTargetById, refreshShippedMarkersForProject, showInjectToast } from './inject.js';
import { dispatchEntryRun } from './todoMdViewer.js';
import { onQueueChange } from './agentQueueStore.js';
import { isEntryRunBlocked, isProjectRunLocked } from './runLock.js';
import {
    activeProjectNameForViewer,
    ACTIVE_RUN_CHANGE_EVENT,
} from './runState.js';

const COUNTDOWN_MS = 5000;
const SWIPE_COMMIT_PX = 90;
// Movement below this is still a tap; past it the gesture picks an axis.
const SWIPE_SLOP_PX = 8;
// Matches the .runDeckCard--leaving-* transition in style.css.
const LEAVE_MS = 220;
const VISIBLE_CARDS = 3;

// U+FE0E keeps the triangle a text glyph on iOS rather than a colour emoji.
const RUN_GLYPH = '▶\uFE0E';

const HINT_DEFAULT = '← later · run → · tap the card for the full text';
export const HINT_LOCKED = 'A redeploy is in progress. Run unlocks when it lands.';
const HINT_COUNTDOWN = 'Another run is about to start. Try again once it has.';
export const EMPTY_TEXT = 'Nothing waiting. Injected entries show up here.';

const ENTRY_TYPES = ['feature', 'bug', 'modify'];


// ── CARD PARSING ──

const ID_MARKER_RE = /<!--\s*id:[\s\S]*?-->/gi;
// The mark the hourly timer looks for, tested as .github/scripts/unattended.cjs does.
const UNATTENDED_RE = /^\s*-\s*Unattended:\s*yes\s*$/im;
const CHECKBOX_RE = /^\s*- \[[ xX]\]/;
const PRIORITY_RE = /\*\*\[(HIGH|MEDIUM|LOW)\]\*\*/i;
const FIELD_NAMES = 'Type|Description|Files?|Verify|Screenshot|Style|Behavior|Acceptance criteria';
const KNOWN_FIELD_RE = new RegExp('^\\s*(?:[-*]\\s+)?(?:\\*\\*)?(?:' + FIELD_NAMES + '):', 'i');
const BULLET_FIELD_RE = /^\s*[-*]\s+(?:\*\*)?[A-Za-z][\w ]{0,30}:(?:\s|$|\*)/;

function indentOf(line) {
    return line.match(/^\s*/)[0].length;
}

// Locate one `- Name: value` field: its text (the first line plus whatever
// continues it, up to the next field at the same depth) and the lines it covers.
// Returns null when the field is absent.
function readField(lines, name) {
    const re = new RegExp('^\\s*(?:[-*]\\s+)?(?:\\*\\*)?' + name + ':(?:\\*\\*)?\\s*(.*)$', 'i');
    const start = lines.findIndex(function (line) { return re.test(line); });
    if (start === -1) return null;
    const depth = indentOf(lines[start]);
    const parts = [lines[start].match(re)[1]];
    let end = start + 1;
    for (; end < lines.length; end++) {
        const line = lines[end];
        if (CHECKBOX_RE.test(line)) break;
        const isField = KNOWN_FIELD_RE.test(line) || BULLET_FIELD_RE.test(line);
        if (isField && indentOf(line) <= depth) break;
        parts.push(line.trim());
    }
    return { text: parts.join('\n').trim(), start: start, end: end };
}

// Remove the entry's headline: its checkbox line, or — in plain text — an
// opening line that only repeats the task's title.
function withoutHeadline(lines, title) {
    let idx = lines.findIndex(function (line) { return CHECKBOX_RE.test(line); });
    if (idx === -1) {
        const first = lines.findIndex(function (line) { return line.trim().length > 0; });
        if (first !== -1 && title && lines[first].trim() === title) idx = first;
    }
    return idx === -1 ? lines : lines.filter(function (_, i) { return i !== idx; });
}

// Read a task into what one card shows. Pure. `priority` ('HIGH' | 'MEDIUM' |
// 'LOW') and `type` (lowercase) are '' when the entry names none. The body is
// the Description field when there is one, and otherwise the text minus its
// headline and the fields the card already shows on their own. The entry's id
// marker comment is dropped before anything is read, so it can never surface.
// `unattended` is true when the entry is marked for the hourly timer. The deck shows
// nothing of it; the Pipeline view does.
export function parseDeckCard(item) {
    const rawTitle = String((item && item.tit) || '').trim();
    const text = String((item && item.desc) || '').replace(ID_MARKER_RE, '');
    const lines = text.split(/\r?\n/).filter(function (line) { return !/^\s*```/.test(line); });

    const priority = (text.match(PRIORITY_RE) || rawTitle.match(PRIORITY_RE) || [])[1] || '';
    const title = rawTitle.replace(ID_MARKER_RE, '').replace(PRIORITY_RE, '').trim();

    const type = readField(lines, 'Type');
    const description = readField(lines, 'Description');
    const files = readField(lines, 'Files?');
    const verify = readField(lines, 'Verify');

    let body;
    if (description) {
        body = description.text;
    } else {
        const shown = [type, files, verify].filter(Boolean);
        const rest = lines.map(function (line, i) {
            const covered = shown.some(function (f) { return i >= f.start && i < f.end; });
            return covered ? null : line;
        }).filter(function (line) { return line !== null; });
        body = withoutHeadline(rest, title).join('\n').trim();
    }

    return {
        title: title,
        priority: priority.toUpperCase(),
        type: type ? type.text.split('\n')[0].replace(/[*`]/g, '').trim().toLowerCase() : '',
        body: body,
        files: files ? files.text.replace(/`/g, '') : '',
        verify: verify ? verify.text : '',
        unattended: UNATTENDED_RE.test(text),
    };
}


// ── DOM HELPERS ──

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function buildActionButton(modifier, glyph, word, label) {
    const btn = el('button', 'runDeckAction runDeckAction--' + modifier);
    btn.type = 'button';
    btn.setAttribute('aria-label', label);
    const face = el('span', 'runDeckActionFace', glyph);
    face.setAttribute('aria-hidden', 'true');
    btn.appendChild(face);
    btn.appendChild(el('span', 'runDeckActionWord', word));
    return btn;
}

// The priority and type chips of a parsed entry, or null when it names neither.
export function buildEntryChips(data) {
    if (!data.priority && !data.type) return null;
    const chips = el('div', 'runDeckChips');
    if (data.priority) chips.appendChild(el('span', 'runDeckChip', data.priority));
    if (data.type) {
        const chip = el('span', 'runDeckChip', data.type);
        if (ENTRY_TYPES.indexOf(data.type) !== -1) chip.classList.add('runDeckChip--' + data.type);
        chips.appendChild(chip);
    }
    return chips;
}

function buildCard(item) {
    const data = parseDeckCard(item);
    const card = el('div', 'runDeckCard');

    const chips = buildEntryChips(data);
    if (chips) card.appendChild(chips);

    card.appendChild(el('div', 'runDeckCardTitle', data.title || 'Untitled entry'));

    if (data.body) {
        const body = el('div', 'runDeckCardBody');
        body.appendChild(el('div', 'runDeckCardText', data.body));
        card.appendChild(body);
    }
    [['FILES', data.files], ['VERIFY', data.verify]].forEach(function (pair) {
        if (!pair[1]) return;
        const meta = el('div', 'runDeckMeta');
        meta.appendChild(el('div', 'runDeckMetaLabel', pair[0]));
        meta.appendChild(el('div', 'runDeckMetaValue', pair[1]));
        card.appendChild(meta);
    });

    const runStamp = el('span', 'runDeckStamp runDeckStamp--run', RUN_GLYPH + ' RUN');
    const laterStamp = el('span', 'runDeckStamp runDeckStamp--later', 'LATER');
    runStamp.setAttribute('aria-hidden', 'true');
    laterStamp.setAttribute('aria-hidden', 'true');
    card.appendChild(runStamp);
    card.appendChild(laterStamp);
    return card;
}

// Clamp the collapsed body to the whole lines that fit between the title and
// the FILES / VERIFY blocks, so the cut always lands on an ellipsis.
function clampBody(card) {
    const body = card.querySelector('.runDeckCardBody');
    if (!body) return;
    const text = body.firstElementChild;
    text.style.webkitLineClamp = 'none';
    const lineHeight = parseFloat(window.getComputedStyle(text).lineHeight);
    if (!lineHeight || !body.clientHeight) return;
    text.style.webkitLineClamp = String(Math.max(1, Math.floor((body.clientHeight + 1) / lineHeight)));
}


// ── THE COUNTDOWN ──

// The one countdown in the app, whichever surface started it, from the tap until
// its dispatch has settled. `timer` is null once the dispatch has begun.
let countdown = null;

// Set while the deck is open, so it repaints on a countdown it did not start.
let repaintOpenDeck = null;

export function isCountdownPending() {
    return !!countdown;
}

function setCountdown(next) {
    countdown = next;
    if (repaintOpenDeck) repaintOpenDeck();
}

// Show the toast and dispatch `item` for `projectName` when the time is up. Ends
// in exactly one of hooks.onUndo, onStarted and onFailed, unless it is cancelled.
function startCountdown(item, projectName, hooks) {
    const mine = { projectName: projectName, timer: null };
    mine.timer = setTimeout(function () {
        mine.timer = null;
        setCountdown(mine); // an open deck says the run is starting
        startRun(item, projectName).then(function (ok) {
            setCountdown(null);
            if (ok) hooks.onStarted();
            else hooks.onFailed();
        });
    }, COUNTDOWN_MS);
    setCountdown(mine);

    const entryTitle = parseDeckCard(item).title || 'Untitled entry';
    showUndoToast({
        countdownMs: COUNTDOWN_MS,
        label: function (secondsLeft) { return 'Run starts in ' + secondsLeft + 's: ' + entryTitle; },
        spokenLabel: 'Run starts in ' + (COUNTDOWN_MS / 1000) + ' seconds: ' + entryTitle,
        onUndo: function () {
            if (cancelCountdown(mine)) hooks.onUndo();
        },
    });
    return mine;
}

// False when `mine` is no longer counting down, so there is nothing to cancel.
function cancelCountdown(mine) {
    if (countdown !== mine || !mine.timer) return false;
    clearTimeout(mine.timer);
    setCountdown(null);
    return true;
}

// Resolves true once the run is dispatched. dispatchEntryRun raises its own
// toast for every refusal, so a false only has to undo what the tap changed.
function startRun(item, projectName) {
    const targetId = hasAccount() ? listLogic.getProjectTargetId(projectName) : null;
    const target = targetId ? findTargetById(targetId) : null;
    if (!target) {
        showInjectToast('This project has no TODO.md target', 'error');
        return Promise.resolve(false);
    }
    return Promise.resolve(dispatchEntryRun({
        entryId: item.entryId,
        projectName: projectName,
        target: target,
        title: item.tit,
    })).then(function (res) { return !!(res && res.ok); }, function () { return false; });
}

// Why a run can't be started right now, or '' when it can.
function refusalHint(projectName) {
    if (isEntryRunBlocked(projectName)) return HINT_LOCKED;
    return countdown ? HINT_COUNTDOWN : '';
}

// Run one entry without the deck: the countdown toast, then the dispatch. The
// project is `projectName`, or else the one selected at the tap, whatever is on
// screen five seconds later. `hooks` are { onUndo, onStarted, onFailed }.
export function runEntryAfterCountdown(item, hooks, projectName = activeProjectNameForViewer()) {
    const refusal = refusalHint(projectName);
    if (refusal) {
        showInjectToast(refusal);
        hooks.onFailed();
        return;
    }
    startCountdown(item, projectName, hooks);
}


// ── THE DECK ──

// Open the deck over `items` (the filter bar passes the project's `draft`
// rows). A second call while it is open is ignored.
export function openRunDeck(items) {
    if (document.getElementById('runDeckBackdrop')) return;

    const projectName = activeProjectNameForViewer();
    const opener = document.activeElement;

    let deck = (items || []).filter(Boolean);
    let pending = null;   // { item, countdown } while a countdown of this deck runs
    let expanded = false; // the top card shows its full text
    let closed = false;

    const backdrop = el('div');
    backdrop.id = 'runDeckBackdrop';
    const panel = el('div');
    panel.id = 'runDeck';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'runDeckTitle');

    const header = el('div', 'runDeckHeader');
    const title = el('div', 'runDeckTitle', 'READY TO RUN');
    title.id = 'runDeckTitle';
    const count = el('div', 'runDeckCount');
    const closeBtn = el('button', 'runDeckClose', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close');
    header.appendChild(title);
    header.appendChild(count);
    header.appendChild(closeBtn);

    const status = el('div', 'runDeckStatus');
    status.setAttribute('role', 'status');
    const spinner = el('span', 'runDeckSpinner');
    spinner.setAttribute('aria-hidden', 'true');
    const statusText = el('span', 'runDeckStatusText');
    status.appendChild(spinner);
    status.appendChild(statusText);

    const stack = el('div', 'runDeckStack');

    const actions = el('div', 'runDeckActions');
    const laterBtn = buildActionButton('later', '✕', 'Later', 'Save for later');
    const runBtn = buildActionButton('run', RUN_GLYPH, 'Run', 'Run this entry');
    actions.appendChild(laterBtn);
    actions.appendChild(runBtn);

    const hint = el('div', 'runDeckHint', HINT_DEFAULT);
    hint.setAttribute('aria-live', 'polite');

    [header, status, stack, actions, hint].forEach(function (node) { panel.appendChild(node); });
    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);

    // ── paint ──

    function setHint(text) {
        if (hint.textContent !== text) hint.textContent = text;
    }

    // Everything outside the stack. Safe to run mid-swipe: it never rebuilds the
    // card under the finger.
    function paintChrome() {
        const running = isProjectRunLocked(projectName);
        const blocked = isEntryRunBlocked(projectName);
        const dispatching = !!countdown && !countdown.timer && countdown.projectName === projectName;
        count.textContent = deck.length + ' left';
        spinner.hidden = !running && !dispatching;
        statusText.textContent = running
            ? (blocked ? 'A redeploy is in progress' : 'A run is in progress')
            : (dispatching ? 'Starting the run…' : 'No run in progress');
        laterBtn.disabled = deck.length === 0;
        runBtn.disabled = deck.length === 0 || blocked;
        // During a countdown the hint stays as it is, until a tap is refused.
        if (blocked) setHint(HINT_LOCKED);
        else if (!isCountdownPending()) setHint(HINT_DEFAULT);
    }

    function topCard() {
        return stack.querySelector('.runDeckCard--top');
    }

    function paintStack() {
        const hadFocus = stack.contains(document.activeElement);
        expanded = false;
        stack.querySelectorAll('.runDeckCard:not(.runDeckCard--leaving), .runDeckEmpty')
            .forEach(function (node) { node.remove(); });

        if (!deck.length) {
            stack.appendChild(el('div', 'runDeckEmpty', EMPTY_TEXT));
            if (hadFocus) closeBtn.focus();
            return;
        }
        // Back to front, so the top card paints last without a z-index per card.
        for (let i = Math.min(deck.length, VISIBLE_CARDS) - 1; i >= 0; i--) {
            const card = buildCard(deck[i]);
            card.classList.add(i === 0 ? 'runDeckCard--top' : 'runDeckCard--behind' + i);
            if (i === 0) {
                card.tabIndex = 0;
                card.setAttribute('role', 'button');
                card.setAttribute('aria-expanded', 'false');
                wireTopCard(card, deck[0]);
            } else {
                card.setAttribute('aria-hidden', 'true');
            }
            stack.appendChild(card);
            clampBody(card);
        }
        if (hadFocus) topCard().focus();
    }

    function paint() {
        paintStack();
        paintChrome();
    }

    function toggleExpanded() {
        const card = topCard();
        if (!card) return;
        expanded = !expanded;
        card.classList.toggle('runDeckCard--expanded', expanded);
        card.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        if (!expanded) card.scrollTop = 0;
        clampBody(card);
    }

    // Repaint the stack while the outgoing card slides off above it. That element
    // is spent: it takes no input and leaves the DOM when it is gone.
    function advance(side) {
        const card = topCard();
        card.classList.remove('runDeckCard--top', 'runDeckCard--dragging');
        card.classList.add('runDeckCard--leaving');
        paint();
        card.setAttribute('aria-hidden', 'true');
        void card.offsetWidth; // settle the drag position so the exit transitions from it
        card.style.transform = '';
        card.classList.add('runDeckCard--leaving-' + side);
        setTimeout(function () { card.remove(); }, LEAVE_MS);
    }

    // ── actions ──

    function later() {
        if (!deck.length) return;
        deck.push(deck.shift());
        advance('left');
    }

    // Returns false when the run is refused, so a swipe knows to snap back.
    function run() {
        if (!deck.length) return false;
        const refusal = refusalHint(projectName);
        if (refusal) {
            setHint(refusal);
            return false;
        }
        const item = deck.shift();
        const settle = function (ok) {
            pending = null;
            if (!ok && !closed) putBack(item);
        };
        pending = {
            item: item,
            countdown: startCountdown(item, projectName, {
                onUndo: function () { settle(false); },
                onStarted: function () { settle(true); },
                onFailed: function () { settle(false); },
            }),
        };
        advance('right');
        return true;
    }

    // Take back this deck's own countdown, never one started outside it.
    function cancelPending() {
        if (!pending) return;
        if (cancelCountdown(pending.countdown)) dismissUndoToast();
        pending = null;
    }

    function putBack(item) {
        deck.unshift(item);
        paint();
    }

    // ── input ──

    function wireTopCard(card, item) {
        let start = null;      // { x, y } of the touch being tracked
        let dx = 0;
        let horizontal = false;
        let swiped = false;    // swallow the click a finished drag may still emit

        const runStamp = card.querySelector('.runDeckStamp--run');
        const laterStamp = card.querySelector('.runDeckStamp--later');

        function follow() {
            card.style.transform = 'translateX(' + dx + 'px) rotate(' + (dx * 0.04).toFixed(2) + 'deg)';
            const strength = Math.min(1, Math.abs(dx) / SWIPE_COMMIT_PX);
            runStamp.style.opacity = dx > 0 ? String(strength) : '0';
            laterStamp.style.opacity = dx < 0 ? String(strength) : '0';
        }

        function snapBack() {
            card.classList.remove('runDeckCard--dragging');
            card.style.transform = '';
            runStamp.style.opacity = '';
            laterStamp.style.opacity = '';
        }

        card.addEventListener('touchstart', function (e) {
            swiped = false;
            if (e.touches.length !== 1) {
                if (horizontal) snapBack();
                start = null;
                horizontal = false;
                return;
            }
            start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
            dx = 0;
            horizontal = false;
        }, { passive: true });

        card.addEventListener('touchmove', function (e) {
            if (!start) return;
            const moveX = e.touches[0].clientX - start.x;
            const moveY = e.touches[0].clientY - start.y;
            if (!horizontal) {
                if (Math.max(Math.abs(moveX), Math.abs(moveY)) < SWIPE_SLOP_PX) return;
                if (Math.abs(moveX) <= Math.abs(moveY)) {
                    start = null; // a vertical scroll, not a swipe
                    return;
                }
                horizontal = true;
                swiped = true;
                card.classList.add('runDeckCard--dragging');
            }
            if (e.cancelable) e.preventDefault();
            dx = moveX;
            follow();
        }, { passive: false });

        function finish(commit) {
            const wasSwipe = horizontal;
            start = null;
            horizontal = false;
            if (!wasSwipe) return;
            // The deck can change under the finger (a card dropped on refresh);
            // a touch on a card that is no longer on top does nothing.
            const live = deck[0] === item && card === topCard();
            if (commit && live && dx <= -SWIPE_COMMIT_PX) { later(); return; }
            if (commit && live && dx >= SWIPE_COMMIT_PX && run()) return;
            snapBack();
        }
        card.addEventListener('touchend', function () { finish(true); });
        card.addEventListener('touchcancel', function () { finish(false); });

        card.addEventListener('click', function () {
            if (swiped) { swiped = false; return; }
            if (card === topCard()) toggleExpanded();
        });
    }

    // Capture phase, only while the deck is open: the app's document-level arrow
    // navigation must not also act on these keys. Enter and Space stay with a
    // focused button (Later, Run, ×, the toast's UNDO).
    function onKeydown(e) {
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        const isToggle = e.key === 'Enter' || e.key === ' ';
        if (isToggle && e.target && e.target.closest && e.target.closest('button')) return;
        if (e.key === 'ArrowLeft') later();
        else if (e.key === 'ArrowRight') run();
        else if (isToggle) toggleExpanded();
        else return;
        e.preventDefault();
        e.stopPropagation();
    }

    function onRunChange(e) {
        const project = e && e.detail ? e.detail.project : null;
        if (project && project !== projectName) return;
        paintChrome();
    }

    function onResize() {
        stack.querySelectorAll('.runDeckCard').forEach(clampBody);
    }

    laterBtn.addEventListener('click', later);
    runBtn.addEventListener('click', run);
    document.addEventListener('keydown', onKeydown, true);
    document.addEventListener(ACTIVE_RUN_CHANGE_EVENT, onRunChange);
    window.addEventListener('resize', onResize);
    // A run started on another device shows up, and lands, in the queue store.
    const stopQueueListening = onQueueChange(paintChrome);

    wireModalDismiss({
        backdrop: backdrop,
        closeButtons: [closeBtn],
        onClose: function () {
            closed = true;
            repaintOpenDeck = null;
            cancelPending();
            document.removeEventListener('keydown', onKeydown, true);
            document.removeEventListener(ACTIVE_RUN_CHANGE_EVENT, onRunChange);
            window.removeEventListener('resize', onResize);
            stopQueueListening();
            if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
        },
    });

    repaintOpenDeck = paintChrome;
    paint();
    (topCard() || closeBtn).focus();

    // The rows' markers can be up to a minute old: re-read them and drop any
    // entry that has shipped (or started running) somewhere else since. That
    // includes the one counting down — it must not be run a second time.
    Promise.resolve(refreshShippedMarkersForProject(projectName, true)).then(function () {
        if (closed) return;
        const isDraft = function (item) { return derivePhase(item) === PHASE.DRAFT; };
        if (pending && !isDraft(pending.item)) cancelPending();
        const kept = deck.filter(isDraft);
        if (kept.length !== deck.length) {
            deck = kept;
            paintStack();
        }
        paintChrome();
    }, function () { /* a failed read leaves the deck as it was opened */ });
}
