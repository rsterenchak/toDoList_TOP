// The "Auto on" / "Auto off" tag on each Inject settings target: shows whether the repo's hourly timer may start runs, and switches it.
//
// `createUnattendedTags` is made once per opening of the modal. It keeps one state
// per repo, so two targets of one repo always agree, and draws each row's tag and
// note in place. inject.js owns the rows, and hands over the Worker calls and the
// toast as deps.

// What each state looks like. A state with a `checked` is a switch; one with a
// `note` opens that note instead; `loading` does neither.
const LOOKS = {
    on:      { word: 'Auto on',      checked: true },
    off:     { word: 'Auto off',     checked: false },
    paused:  { word: 'Auto paused',  label: 'paused by GitHub', note: 'GitHub paused this timer after 60 quiet days.' },
    blocked: { word: 'Auto blocked', label: 'blocked', note: "Nothing can start: UNATTENDED_RUNS isn't on in GitHub. Once it is, this reads right after the next hourly check." },
    unread:  { word: 'Auto ?',       label: 'not read', note: "Couldn't read this repo's timer." },
    loading: { word: 'Auto …',       label: 'checking' },
};

// The Worker's answer as `{ state, reason }`. A failed read and a state this app
// doesn't know are both `unread`, so a tag never claims a timer is off by guessing.
function readAnswer(answer) {
    if (!answer || !answer.ok) return { state: 'unread', reason: failureReason(answer) };
    if (answer.state === 'off') return { state: answer.off_by === 'github' ? 'paused' : 'off', reason: '' };
    if (['on', 'blocked', 'missing'].includes(answer.state)) return { state: answer.state, reason: '' };
    return { state: 'unread', reason: '' };
}

function failureReason(answer) {
    return String((answer && (answer.reason || answer.error)) || '');
}

function repoKey(target) {
    return String(target.repo || '').trim().toLowerCase();
}

// `deps` is `{ fetchUnattended, setUnattended, showToast, isConnected, hint }`,
// where `hint` is the line that explains the tags, shown while there is one.
export function createUnattendedTags(deps) {
    // Every mounted row by target id: `{ target, line, button, note }`.
    const rows = new Map();
    // By repo: `{ state, reason, held, ticket }`. `held` is a switch waiting for its
    // answer. `ticket` is the newest request; an answer to an older one is dropped.
    const repos = new Map();
    let openId = null;
    let closed = false;


    // ── STATE ──

    function carriesTag(target) {
        return deps.isConnected() && target.enabled !== false && !!repoKey(target) && target.repo !== '*';
    }

    function setState(key, entry, next) {
        const open = rows.get(openId);
        if (open && repoKey(open.target) === key && next.state !== entry.state) openId = null;
        entry.state = next.state;
        entry.reason = next.reason;
        draw();
    }

    // Sends one request for the repo. The answer is null when it no longer counts:
    // the modal closed, the repo left the list, or a newer request went out.
    async function ask(key, entry, request) {
        const ticket = ++entry.ticket;
        const answer = await request;
        if (closed || repos.get(key) !== entry || entry.ticket !== ticket) return null;
        return answer || { ok: false };
    }

    // A state already known stays up while it is read again, so it can still be
    // switched; that tap is the newer request.
    async function read(target) {
        const key = repoKey(target);
        let entry = repos.get(key);
        if (!entry) {
            entry = { state: 'loading', reason: '', held: false, ticket: 0 };
            repos.set(key, entry);
        }
        if (entry.state === 'unread') setState(key, entry, { state: 'loading', reason: '' });
        else draw();
        const answer = await ask(key, entry, deps.fetchUnattended(target));
        if (answer) setState(key, entry, readAnswer(answer));
    }

    async function switchRepo(target, on) {
        const key = repoKey(target);
        const entry = repos.get(key);
        const before = { state: entry.state, reason: entry.reason };
        entry.held = true;
        setState(key, entry, { state: on ? 'on' : 'off', reason: '' });
        const answer = await ask(key, entry, deps.setUnattended(target, on));
        if (!answer) return;
        entry.held = false;
        if (!answer.ok) {
            setState(key, entry, before);
            const reason = failureReason(answer);
            deps.showToast("Couldn't switch unattended runs for " + target.nickname + (reason ? ' — ' + reason : ''), 'error');
            return;
        }
        setState(key, entry, readAnswer(answer));
        if (entry.state === 'on') {
            deps.showToast('Unattended runs are on for ' + target.nickname + '.');
        } else if (entry.state === 'off') {
            deps.showToast('Unattended runs are off for ' + target.nickname + '. A run already going will finish.');
        }
    }


    // ── DRAWING ──

    function onTap(target) {
        const entry = repos.get(repoKey(target));
        if (!entry || entry.held || entry.state === 'loading') return;
        const look = LOOKS[entry.state];
        if (look.note) {
            openId = openId === target.id ? null : target.id;
            draw();
        } else {
            switchRepo(target, !look.checked);
        }
    }

    function drawButton(row, entry) {
        const button = row.button;
        const look = LOOKS[entry.state];
        const waiting = entry.held || entry.state === 'loading';
        button.className = 'unattendedTag unattendedTag--' + entry.state;
        button.textContent = look.word;
        button.setAttribute('aria-label', 'Unattended runs for ' + row.target.nickname + (look.label ? ', ' + look.label : ''));
        if (look.note) {
            button.removeAttribute('role');
            button.removeAttribute('aria-checked');
            button.setAttribute('aria-expanded', String(openId === row.target.id));
        } else {
            button.removeAttribute('aria-expanded');
            if (entry.state === 'loading') {
                button.removeAttribute('role');
                button.removeAttribute('aria-checked');
            } else {
                button.setAttribute('role', 'switch');
                button.setAttribute('aria-checked', String(look.checked));
            }
        }
        // Not `disabled`, which would drop the focus that has to stay here.
        if (waiting) button.setAttribute('aria-disabled', 'true');
        else button.removeAttribute('aria-disabled');
    }

    function buildNoteAction(target, state) {
        if (state === 'blocked') {
            const link = document.createElement('a');
            link.className = 'injectSettingsBtn unattendedNoteAction';
            link.href = 'https://github.com/' + target.repo + '/settings/variables/actions';
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = 'Open GitHub';
            return link;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'injectSettingsBtn unattendedNoteAction';
        button.textContent = state === 'paused' ? 'Turn on' : 'Try again';
        button.addEventListener('click', function() {
            if (state === 'paused') switchRepo(target, true);
            else read(target);
        });
        return button;
    }

    function drawNote(row, entry) {
        const open = !!entry && openId === row.target.id;
        const text = open ? LOOKS[entry.state].note + (entry.reason ? ' ' + entry.reason : '') : '';
        if (row.note.dataset.text === text) return;
        row.note.dataset.text = text;
        // The note's own button may hold the focus; it goes back to the tag.
        if (row.note.contains(document.activeElement)) row.button.focus();
        row.note.textContent = '';
        if (!open) return;
        const words = document.createElement('span');
        words.className = 'unattendedNoteText';
        words.textContent = text;
        row.note.append(words, buildNoteAction(row.target, entry.state));
    }

    function draw() {
        let anyTag = false;
        rows.forEach(function(row) {
            const entry = carriesTag(row.target) ? repos.get(repoKey(row.target)) : null;
            const shown = !!entry && entry.state !== 'missing';
            if (!shown && openId === row.target.id) openId = null;
            row.line.hidden = !shown;
            if (shown) drawButton(row, entry);
            drawNote(row, shown ? entry : null);
            anyTag = anyTag || shown;
        });
        deps.hint.hidden = !anyTag;
    }


    // ── THE LIST ──

    // The tag's wrapper and the note for one row, for inject.js to place.
    function mountRow(target) {
        const line = document.createElement('div');
        line.className = 'unattendedTagLine';
        line.hidden = true;
        const button = document.createElement('button');
        button.type = 'button';
        button.addEventListener('click', function() { onTap(target); });
        line.appendChild(button);
        // Always in the row, so a screen reader hears its text arrive.
        const note = document.createElement('div');
        note.className = 'unattendedNote';
        note.setAttribute('role', 'status');
        note.dataset.text = '';
        rows.set(target.id, { target: target, line: line, button: button, note: note });
        return { line: line, note: note };
    }

    // After the list was painted: asks for each repo that is new in it, forgets the
    // ones that left, and draws the rest from what is known.
    function sync() {
        if (closed) return;
        const listed = new Map();
        rows.forEach(function(row) {
            const key = repoKey(row.target);
            if (carriesTag(row.target) && !listed.has(key)) listed.set(key, row.target);
        });
        Array.from(repos.keys()).forEach(function(key) {
            if (!listed.has(key)) repos.delete(key);
        });
        listed.forEach(function(target, key) {
            if (!repos.has(key)) read(target);
        });
        draw();
    }

    // A target's own enable switch was saved. The Worker answers only for enabled
    // targets, so switching one on reads its repo again, and the last one of a repo
    // to go off leaves a timer that nothing here shows any more.
    function targetSaved(target) {
        if (closed || !deps.isConnected() || target.repo === '*') return;
        const key = repoKey(target);
        const entry = repos.get(key);
        if (target.enabled !== false) {
            if (!entry || !entry.held) read(target);
            return;
        }
        const stillListed = Array.from(rows.values()).some(function(row) {
            return row.target.id !== target.id && repoKey(row.target) === key && carriesTag(row.target);
        });
        if (stillListed || !entry) return;
        if (entry.state === 'on') {
            deps.showToast(target.nickname + ' is off as a target. Its unattended runs are still on.');
        }
        if (!entry.held) repos.delete(key);
    }

    return {
        mountRow: mountRow,
        clearRows: function() { rows.clear(); },
        sync: sync,
        // The enabled flag of a mounted target flipped, not saved yet.
        redraw: draw,
        targetSaved: targetSaved,
        // The Worker connection changed, so nothing read through the old one counts.
        reconnect: function() {
            repos.clear();
            sync();
        },
        close: function() { closed = true; },
    };
}
