// The checks only a person can try in a merged change: which changes have some, and the marks set on them.
//
// A check comes from its entry's text, or from a `test_checks` row without an entry id when
// it was added from outside the app. That table also holds the marks. The device keeps the last
// rows read, and the marks Supabase hasn't taken yet, which are laid over the row they change.

import { supabase } from './supabaseClient.js';
import { hasAccount } from './accessMode.js';
import { parseHandChecks } from './entryParse.js';
import { getTestChecks, setTestChecks } from './prefs.js';

const CHECKS_TABLE = 'test_checks';
const BUILDS_TABLE = 'app_builds';
const CALL_LIMIT_MS = 8000;

const listeners = new Set();

// Told after every change of the marks, the builds or what still waits. Returns an unsubscribe thunk.
export function onTestChecksChange(listener) {
    listeners.add(listener);
    return function () { listeners.delete(listener); };
}

// Put `patch` over what the device holds, and tell the listeners if that changed anything.
function update(patch) {
    const before = getTestChecks();
    const after = Object.assign({}, before, patch);
    if (JSON.stringify(after) === JSON.stringify(before)) return;
    setTestChecks(after);
    listeners.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
}

function stamp(t) {
    return Date.parse(t || '') || 0;
}

function oldestFirst(field) {
    return function (a, b) { return stamp(a[field]) - stamp(b[field]); };
}

function sameRepo(a, b) {
    return String(a.repo).trim().toLowerCase() === String(b.repo).trim().toLowerCase();
}

// What makes a row or a waiting mark this one check's.
function keyOf(row) {
    return row.entry_id ? row.entry_id + '\n' + row.body : 'id\n' + row.id;
}

// Every row by its key, with the marks sent since the last read and the waiting ones laid over.
function currentRows() {
    const store = getTestChecks();
    const rows = new Map();
    store.rows.concat(Object.values(store.waiting)).forEach(function (row) {
        rows.set(keyOf(row), Object.assign({}, rows.get(keyOf(row)), row));
    });
    return rows;
}

// ── changes and history ──
function toCheck(row) {
    return {
        key: keyOf(row), id: row.id || null, body: row.body, result: row.result || null,
        note: row.note || '', build: row.build || null, testedOn: row.tested_on || null, handledAt: row.handled_at || null, markedAt: row.marked_at || null,
    };
}

function changeFromTask(task, rows) {
    const { tit, desc, entryId, shippedAt } = task.item;
    const checks = parseHandChecks(desc).checks.map(function (body) {
        const own = { entry_id: entryId, body: body };
        return toCheck(rows.get(keyOf(own)) || own);
    });
    return { title: tit, project: task.project, repo: task.repo, entryId: entryId, mergedAt: shippedAt || null, checks: checks, replaces: [] };
}

// The rows without an entry as changes, one per repo and title. Such a change is as
// recent as its newest row, and sits in the first project that shares its repo.
function changesFromRows(rows, tasks) {
    const changes = [];
    Array.from(rows.values()).sort(oldestFirst('created_at')).forEach(function (row) {
        if (row.entry_id) return;
        let change = changes.find(function (c) { return sameRepo(c, row) && c.title === row.title; });
        if (!change) {
            const neighbor = tasks.find(function (task) { return sameRepo(task, row); });
            change = { title: row.title, project: neighbor ? neighbor.project : null, repo: row.repo, entryId: null, checks: [], replaces: [] };
            changes.push(change);
        }
        change.mergedAt = row.created_at || null;
        change.checks.push(toCheck(row));
    });
    return changes;
}

// Whether a build holds the change: it names its entry, or was made from a later commit.
export function isInBuild(build, entryId, mergedAt) {
    return (build.entry_ids || []).includes(entryId) || stamp(build.committed_at) > (stamp(mergedAt) || Infinity);
}

// The newest build that holds the change, whether it waits for one, and since when it can be tried.
function readBuild(change, builds) {
    const ofRepo = builds.filter(function (b) { return sameRepo(b, change); });
    if (!ofRepo.length) return { build: null, waitsForBuild: false, testableSince: change.mergedAt };
    const holding = ofRepo.filter(function (b) { return isInBuild(b, change.entryId, change.mergedAt); }).sort(oldestFirst('uploaded_at'));
    if (!holding.length) return { build: null, waitsForBuild: true, testableSince: null };
    const newest = holding.slice().sort(oldestFirst('committed_at')).pop();
    return { build: newest.build, waitsForBuild: false, testableSince: holding[0].uploaded_at };
}

// The merged changes that have checks, by project in the order given, then oldest first.
// `tasks` are the merged tasks waiting for Accept, as `{ item, project, repo }`. A change's
// `replaces` holds the tasks whose changes it hides, and what those had replaced themselves.
export function listChanges(tasks) {
    const rows = currentRows();
    const builds = getTestChecks().builds;
    const taskOf = new Map(tasks.map(function (task) { return [changeFromTask(task, rows), task]; }));
    const all = Array.from(taskOf.keys()).concat(changesFromRows(rows, tasks)).sort(oldestFirst('mergedAt'));
    const hidden = new Set(all.filter(function (change) { return !change.checks.length; }));
    // Oldest first, so what a change replaces is complete before a later one takes it over.
    all.forEach(function (later) {
        const titles = taskOf.has(later) ? parseHandChecks(taskOf.get(later).item.desc).replaces : [];
        all.forEach(function (change) {
            const isEarlier = stamp(change.mergedAt) < stamp(later.mergedAt);
            if (!isEarlier || !change.checks.length || !titles.includes(String(change.title).trim()) || !sameRepo(change, later)) return;
            hidden.add(change);
            later.replaces = Array.from(new Set(later.replaces.concat(taskOf.get(change) || [], change.replaces)));
        });
    });
    // The null is for rows whose repo has no project here.
    const order = tasks.map(function (task) { return task.project; }).concat(null);
    return all.filter(function (change) { return !hidden.has(change); })
        .sort(function (a, b) { return order.indexOf(a.project) - order.indexOf(b.project); })
        .map(function (change) { return Object.assign(change, readBuild(change, builds)); });
}

// The checks the Testing view lists for a repo, from the same tasks as listChanges. Like
// that view, it leaves out a change without an entry once all its checks have passed.
export function listRepoChecks(tasks, repo) {
    return listChanges(tasks).filter(function (change) {
        const isOpen = change.entryId || change.checks.some(function (check) { return !check.result || check.result === 'fails'; });
        return isOpen && sameRepo(change, { repo: repo });
    }).flatMap(function (change) { return change.checks; });
}

// The builds known of a repo.
export function listRepoBuilds(repo) {
    return getTestChecks().builds.filter(function (build) { return sameRepo(build, { repo: repo }); });
}

// Every mark that belongs to none of `changes` (what listChanges gave), newest first.
export function listHistory(changes) {
    const rows = currentRows();
    changes.forEach(function (change) { change.checks.forEach(function (check) { rows.delete(check.key); }); });
    return Array.from(rows.values()).filter(function (row) { return row.result; })
        .sort(oldestFirst('marked_at')).reverse()
        .map(function (row) { return Object.assign(toCheck(row), { title: row.title, repo: row.repo }); });
}

// Whether a mark on this device still has to reach Supabase.
export function hasWaitingMarks() {
    return Object.keys(getTestChecks().waiting).length > 0;
}

// ── sending ──
// One Supabase call. Resolves to its answer, or to null when it failed or took too long.
async function call(request) {
    const limit = new Promise(function (resolve) { setTimeout(resolve, CALL_LIMIT_MS, null); });
    try {
        const answer = await Promise.race([request(), limit]);
        return answer && !answer.error ? answer : null;
    } catch (e) {
        return null;
    }
}

async function sessionUserId() {
    const answer = hasAccount() && await call(function () { return supabase.auth.getSession(); });
    return answer && answer.data.session ? answer.data.session.user.id : null;
}

async function send(key) {
    const userId = await sessionUserId();
    const mark = getTestChecks().waiting[key];
    if (!userId || !mark) return;
    const { id, repo, title, body, ...values } = mark;
    const answer = await call(function () {
        const table = supabase.from(CHECKS_TABLE);
        if (id) return table.update(values).eq('id', id);
        return table.upsert(Object.assign({ user_id: userId }, mark), { onConflict: 'user_id,entry_id,body' });
    });
    const { rows, waiting: { [key]: latest, ...others } } = getTestChecks();
    // A mark changed while this one was out stays waiting; its own send is next in line.
    if (!answer || JSON.stringify(latest) !== JSON.stringify(mark)) return;
    // A read that is out now may have missed this mark.
    readAgain = true;
    update({ rows: rows.concat(mark), waiting: others });
}

// The sends of one check go out one after another, so the last mark wins.
const chains = new Map();

function queueSend(key) {
    chains.set(key, (chains.get(key) || Promise.resolve()).then(function () { return send(key); }));
    return chains.get(key);
}

// Write what is set on `check` of `change`, as `values`, on the device and then to Supabase.
function writeMark(change, check, values) {
    const mark = Object.assign(change.entryId ? { entry_id: change.entryId } : { id: check.id }, {
        repo: change.repo, title: change.title, body: check.body,
    }, values);
    update({ waiting: Object.assign({}, getTestChecks().waiting, { [check.key]: mark }) });
    return queueSend(check.key);
}

// Mark `check` of `change`, both from listChanges. `fields` is `{ result, note }`: one left
// out stays as it is, and a null result takes the mark back. Works on a pass from the
// simulator counts as a new result, the phone's. Written on the device at once; resolves
// once Supabase has been tried, and never rejects.
export function saveMark(change, check, fields) {
    const now = currentRows().get(check.key) || {};
    const { waiting } = getTestChecks();
    const { result, note } = Object.assign({ result: now.result || null, note: now.note || '' }, fields);
    const isPhonePass = fields.result === 'works' && now.tested_on === 'simulator';
    const isNewResult = isPhonePass || result !== (now.result || null);
    const made = isNewResult
        ? { build: result && change.build, marked_at: result && new Date().toISOString(), tested_on: result && 'phone' }
        : now;
    const values = {
        result: result, note: note, build: made.build || null, marked_at: made.marked_at || null, tested_on: made.tested_on || null,
    };
    // Also when the new result before this note was not sent yet.
    if (isNewResult || 'handled_at' in (waiting[check.key] || {})) values.handled_at = null;
    return writeMark(change, check, values);
}

// Set everything on a check back to what it was in `check`, as listChanges gave it before a mark.
export function restoreMark(change, check) {
    return writeMark(change, check, {
        result: check.result, note: check.note, build: check.build, tested_on: check.testedOn,
        marked_at: check.markedAt, handled_at: check.handledAt,
    });
}

// ── reading ──
let reading = null;
let readAgain = false;
let readFailed = false;
let isStarted = false;

function readTable(table, newestBy) {
    return call(function () { return supabase.from(table).select('*').order(newestBy, { ascending: false }); });
}

async function readTables() {
    const isSignedIn = !!await sessionUserId();
    let checks = null;
    let builds = null;
    do {
        readAgain = false;
        if (isSignedIn) [checks, builds] = await Promise.all([readTable(CHECKS_TABLE, 'created_at'), readTable(BUILDS_TABLE, 'uploaded_at')]);
    } while (readAgain);
    readFailed = !checks || !builds;
    update(Object.assign({}, checks && { rows: checks.data }, builds && { builds: builds.data }));
}

// Read both tables, then send what still waits. A failed read keeps what is known.
export async function loadTestChecks() {
    readAgain = true;
    reading = reading || readTables().finally(function () { reading = null; });
    await reading;
    await Promise.all(Object.keys(getTestChecks().waiting).map(queueSend));
}

function retryFailed() {
    if (document.visibilityState === 'visible' && (readFailed || hasWaitingMarks())) loadTestChecks();
}

// Load, and stay current from then on: over a realtime channel, and by trying again what
// failed on coming back to the app or online. Does nothing without an account.
export function startTestChecks() {
    if (isStarted || !hasAccount()) return;
    isStarted = true;
    document.addEventListener('visibilitychange', retryFailed);
    window.addEventListener('online', retryFailed);
    loadTestChecks();
    let isDropped = false;
    supabase.channel('public:test_checks')
        .on('postgres_changes', { event: '*', schema: 'public', table: CHECKS_TABLE }, loadTestChecks)
        .on('postgres_changes', { event: '*', schema: 'public', table: BUILDS_TABLE }, loadTestChecks)
        .subscribe(function (status) {
            // Nothing is replayed after a dropped connection, so it is read again.
            if (status === 'SUBSCRIBED' && isDropped) loadTestChecks();
            isDropped = status !== 'SUBSCRIBED';
        });
}
