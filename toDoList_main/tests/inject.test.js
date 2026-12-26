import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Direct unit tests for chatWithWorker's payload assembly (inject.js). The
// Worker call goes through fetch, so we configure the per-device Worker URL +
// secret in localStorage, init the module's config cache, and capture the
// fetch body. The focus here is the trailing `deep` flag: when truthy it must
// set `deep_think: true` on the payload (the Worker routes that turn to its
// heavier model); when omitted the field must not appear at all, preserving
// today's fast-default behavior for every other chat turn.
import { dispatchRun, withRunSlot, resetRunSlotsForTests, chatWithWorker, rewriteTodoMd, dispatchTriage, dispatchDerive, extractTasksFromWorker, generateMockupsFromWorker, fetchActiveRuns, onboardRepo, readAssignmentFromWorker, readRepoFile, writeAssignmentToWorker, initInjectConfig, classifyTargetError, hasMarkersForRepo, markEntryPresentLocally, refreshShippedMarkers, resolveEntryByMarker, resolveEntryRunState, TODO_RUN_STATUS_EVENT } from '../src/inject.js';

let fetchSpy;
let realFetch;

function lastChatBody() {
    const call = fetchSpy.mock.calls.find((c) => {
        try { return JSON.parse(c[1].body).chat; } catch (e) { return false; }
    });
    return call ? JSON.parse(call[1].body) : null;
}

function lastRewriteBody() {
    const call = fetchSpy.mock.calls.find((c) => {
        try { return JSON.parse(c[1].body).rewrite; } catch (e) { return false; }
    });
    return call ? JSON.parse(call[1].body) : null;
}

function lastTriageBody() {
    const call = fetchSpy.mock.calls.find((c) => {
        try { return JSON.parse(c[1].body).dispatch_triage; } catch (e) { return false; }
    });
    return call ? JSON.parse(call[1].body) : null;
}

function lastDeriveBody() {
    const call = fetchSpy.mock.calls.find((c) => {
        try { return JSON.parse(c[1].body).dispatch_derive; } catch (e) { return false; }
    });
    return call ? JSON.parse(call[1].body) : null;
}

beforeEach(() => {
    localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
    localStorage.setItem('todoapp_injectSharedSecret', 'secret');
    initInjectConfig();

    realFetch = globalThis.fetch;
    fetchSpy = vi.fn(() => Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ reply: 'ok', suggested_files: [] }),
    }));
    globalThis.fetch = fetchSpy;
});

afterEach(() => {
    globalThis.fetch = realFetch;
    localStorage.clear();
    initInjectConfig();
});

describe('chatWithWorker — deep flag', () => {
    it('sets deep_think: true on the payload when the deep flag is true', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, null, undefined, true,
        );
        const body = lastChatBody();
        expect(body).toBeTruthy();
        expect(body.deep_think).toBe(true);
    });

    it('omits deep_think entirely when the deep flag is falsy', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, null, undefined,
        );
        const body = lastChatBody();
        expect(body).toBeTruthy();
        expect('deep_think' in body).toBe(false);
    });
});

// The task-scope attachment rides on every turn as `attach_task` (title +
// description only). It must be present when a task is scoped and absent
// otherwise, and it must never leak the todo id — only the text the model reads.
describe('chatWithWorker — attach_task (task scope)', () => {
    it('sends attach_task { title, description } when a task is attached', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, 'owner/repo', undefined, undefined,
            { title: 'Add a widget', description: 'Under the header' },
        );
        const body = lastChatBody();
        expect(body).toBeTruthy();
        expect(body.attach_task).toEqual({ title: 'Add a widget', description: 'Under the header' });
    });

    it('omits attach_task entirely when no task is attached', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, 'owner/repo', undefined, undefined,
            null,
        );
        const body = lastChatBody();
        expect(body).toBeTruthy();
        expect('attach_task' in body).toBe(false);
    });

    it('omits attach_task when the task carries neither title nor description', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, 'owner/repo', undefined, undefined,
            { title: '', description: '' },
        );
        const body = lastChatBody();
        expect('attach_task' in body).toBe(false);
    });

    it('sends only the title/description text, never a todo id', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, 'owner/repo', undefined, undefined,
            { id: 'todo-42', title: 'T', description: 'D' },
        );
        const body = lastChatBody();
        expect(body.attach_task).toEqual({ title: 'T', description: 'D' });
        expect('id' in body.attach_task).toBe(false);
    });
});

// The Understanding chapter scope rides as `book_scope`, lifted off the trailing
// opts so it never reaches postToWorker's transport options.
describe('chatWithWorker — book_scope (chapter scope)', () => {
    const SCOPE = {
        chapter: { id: 'life', title: 'The life of a task', index: 3, total: 9 },
        prose: ['It starts in bootApp.'],
        refs: [{ file: 'index.js', symbol: 'bootApp', line: 40, end: 72, label: 'bootApp' }],
    };

    it('sends book_scope verbatim when opts carries a bookScope', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, 'owner/repo', undefined, undefined, null,
            { bookScope: SCOPE },
        );
        const body = lastChatBody();
        expect(body.book_scope).toEqual(SCOPE);
        expect(body.repo).toBe('owner/repo');
        expect('bookScope' in body).toBe(false);
    });

    it('omits book_scope when no scope is passed', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, 'owner/repo', undefined, undefined, null,
            { bookScope: null },
        );
        expect('book_scope' in lastChatBody()).toBe(false);
        await chatWithWorker([{ role: 'user', content: 'hi' }], undefined, undefined, 'owner/repo');
        expect('book_scope' in lastChatBody()).toBe(false);
    });

    it('rides alongside a task scope and keeps the other transport opts', async () => {
        await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            undefined, undefined, 'owner/repo', undefined, undefined,
            { title: 'T', description: 'D' },
            { bookScope: SCOPE, timeoutMs: 60000 },
        );
        const body = lastChatBody();
        expect(body.book_scope).toEqual(SCOPE);
        expect(body.attach_task).toEqual({ title: 'T', description: 'D' });
    });
});

// rewriteTodoMd POSTs the Worker's `{ rewrite: true, op, id, repo, filePath }`
// branch through the same transport every other helper uses, and routes the
// project's resolved inject target so the correct repo's TODO.md is mutated.
describe('rewriteTodoMd — worker rewrite payload', () => {
    const target = { repo: 'owner/repo', file_path: 'TODO.md' };

    it('POSTs { rewrite, op, id, repo, filePath } for a per-entry delete', async () => {
        const res = await rewriteTodoMd(target, 'delete_entry', 'abc-123');
        const body = lastRewriteBody();
        expect(body).toBeTruthy();
        expect(body.rewrite).toBe(true);
        expect(body.op).toBe('delete_entry');
        expect(body.id).toBe('abc-123');
        expect(body.repo).toBe('owner/repo');
        expect(body.filePath).toBe('TODO.md');
        expect(res.ok).toBe(true);
    });

    it('sends the op with no id for whole-file clears', async () => {
        await rewriteTodoMd(target, 'clear_completed');
        const body = lastRewriteBody();
        expect(body.op).toBe('clear_completed');
        expect(body.id).toBeUndefined();
    });

    it('spreads the Worker payload onto the result so a `skipped` flag surfaces', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ skipped: true }),
        }));
        const res = await rewriteTodoMd(target, 'delete_entry', 'missing');
        expect(res.ok).toBe(true);
        expect(res.skipped).toBe(true);
    });

    it('returns { ok: false, reason } when the target is missing', async () => {
        const res = await rewriteTodoMd(null, 'clear_all');
        expect(res.ok).toBe(false);
        expect(res.reason).toBe('No target');
        expect(lastRewriteBody()).toBeNull();
    });

    it('funnels a transport failure through describeError', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 403 }));
        const res = await rewriteTodoMd(target, 'clear_all');
        expect(res.ok).toBe(false);
        expect(res.reason).toBe('403 Forbidden');
    });

    it('reads the Worker\'s sign-in refusal as "Sign in to use this"', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false, status: 401, json: () => Promise.resolve({ error: 'Sign-in required' }),
        }));
        const res = await rewriteTodoMd(target, 'clear_all');
        expect(res.reason).toBe('Sign in to use this');
    });

    it('reads the Worker\'s admin refusal as "Your account isn\'t an admin"', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false, status: 403, json: () => Promise.resolve({ error: 'Admin only' }),
        }));
        const res = await rewriteTodoMd(target, 'clear_all');
        expect(res.reason).toBe("Your account isn't an admin");
    });

    it('keeps the Worker\'s own text for any other 403', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false, status: 403, json: () => Promise.resolve({ error: 'Target not in allowlist' }),
        }));
        const res = await rewriteTodoMd(target, 'clear_all');
        expect(res.reason).toBe('Target not in allowlist (403)');
    });
});

// dispatchTriage POSTs the Worker's `{ dispatch_triage: true, project_id,
// correlation_id, repo, filePath }` branch through the same transport every
// other helper uses, so the triage sweep fires for the named project against its
// linked repo (or the Worker default when no target is passed). Fire-and-forget:
// the caller polls nothing, so the result is just the spread Worker payload on
// success.
// onboardRepo fires the Worker's `{ onboard: true, target_repo, shape }` branch
// through the same Bearer-secret transport dispatchRun uses, spreading the
// Worker payload onto `{ ok: true }` on success and funneling failures through
// describeError. `shape` defaults to 'auto' when omitted.
describe('onboardRepo — worker onboard payload', () => {
    function lastOnboardBody() {
        const call = fetchSpy.mock.calls.find((c) => {
            try { return JSON.parse(c[1].body).onboard; } catch (e) { return false; }
        });
        return call ? JSON.parse(call[1].body) : null;
    }

    it('POSTs { onboard, target_repo, shape } and spreads the payload', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ dispatched: true }),
        }));
        const res = await onboardRepo('rsterenchak/new-repo', 'build');
        const body = lastOnboardBody();
        expect(body).toBeTruthy();
        expect(body.onboard).toBe(true);
        expect(body.target_repo).toBe('rsterenchak/new-repo');
        expect(body.shape).toBe('build');
        expect(res.ok).toBe(true);
        expect(res.dispatched).toBe(true);
    });

    it('defaults shape to "auto" when omitted or falsy', async () => {
        await onboardRepo('rsterenchak/new-repo');
        expect(lastOnboardBody().shape).toBe('auto');
    });

    it('forwards purpose "assignment" when selected', async () => {
        await onboardRepo('rsterenchak/new-repo', 'build', 'assignment');
        expect(lastOnboardBody().purpose).toBe('assignment');
    });

    it('defaults purpose to "personal" when omitted', async () => {
        await onboardRepo('rsterenchak/new-repo', 'build');
        expect(lastOnboardBody().purpose).toBe('personal');
    });

    it('normalizes any non-"assignment" purpose to "personal"', async () => {
        await onboardRepo('rsterenchak/new-repo', 'build', 'bogus');
        expect(lastOnboardBody().purpose).toBe('personal');
    });

    it('returns { ok: false, reason } via describeError on a transport failure', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 500 }));
        const res = await onboardRepo('rsterenchak/new-repo', 'auto');
        expect(res.ok).toBe(false);
        expect(res.reason).toBe('Server error 500');
    });

    it('returns { ok: false } without POSTing when inject is not configured', async () => {
        localStorage.clear();
        initInjectConfig();
        const res = await onboardRepo('rsterenchak/new-repo', 'auto');
        expect(res.ok).toBe(false);
        expect(lastOnboardBody()).toBeNull();
    });
});

describe('dispatchTriage — worker dispatch_triage payload', () => {
    it('POSTs { dispatch_triage, project_id, correlation_id } and spreads the payload', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ dispatched: true }),
        }));
        const res = await dispatchTriage('proj-1', 'corr-9');
        const body = lastTriageBody();
        expect(body).toBeTruthy();
        expect(body.dispatch_triage).toBe(true);
        expect(body.project_id).toBe('proj-1');
        expect(body.correlation_id).toBe('corr-9');
        expect(res.ok).toBe(true);
        expect(res.dispatched).toBe(true);
    });

    it('routes to the passed target repo/filePath so triage runs against the project repo', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ dispatched: true }),
        }));
        await dispatchTriage('proj-1', 'corr-9', { repo: 'owner/other', file_path: 'docs/TODO.md' });
        const body = lastTriageBody();
        expect(body).toBeTruthy();
        expect(body.repo).toBe('owner/other');
        expect(body.filePath).toBe('docs/TODO.md');
    });

    it('omits repo/filePath when no target is passed so the Worker default applies', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ dispatched: true }),
        }));
        await dispatchTriage('proj-1', 'corr-9');
        const body = lastTriageBody();
        expect(body).toBeTruthy();
        expect(body.repo).toBeUndefined();
        expect(body.filePath).toBeUndefined();
    });

    it('funnels a transport failure through describeError', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 500 }));
        const res = await dispatchTriage('proj-2', 'corr-10');
        expect(res.ok).toBe(false);
        expect(res.reason).toBe('Server error 500');
    });
});

// dispatchDerive mirrors dispatchTriage exactly but flips the Worker route to
// `dispatch_derive` (assignment.md → candidate tasks + questions). Same
// fire-and-forget shape, same repo/filePath routing, same error vocabulary.
describe('dispatchDerive — worker dispatch_derive payload', () => {
    it('POSTs { dispatch_derive, project_id, correlation_id } and spreads the payload', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ dispatched: true }),
        }));
        const res = await dispatchDerive('proj-1', 'corr-9');
        const body = lastDeriveBody();
        expect(body).toBeTruthy();
        expect(body.dispatch_derive).toBe(true);
        expect(body.project_id).toBe('proj-1');
        expect(body.correlation_id).toBe('corr-9');
        expect(res.ok).toBe(true);
        expect(res.dispatched).toBe(true);
    });

    it('routes to the passed target repo/filePath so derive runs against the project repo', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ dispatched: true }),
        }));
        await dispatchDerive('proj-1', 'corr-9', { repo: 'owner/other', file_path: 'docs/TODO.md' });
        const body = lastDeriveBody();
        expect(body).toBeTruthy();
        expect(body.repo).toBe('owner/other');
        expect(body.filePath).toBe('docs/TODO.md');
    });

    it('omits repo/filePath when no target is passed so the Worker default applies', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ dispatched: true }),
        }));
        await dispatchDerive('proj-1', 'corr-9');
        const body = lastDeriveBody();
        expect(body).toBeTruthy();
        expect(body.repo).toBeUndefined();
        expect(body.filePath).toBeUndefined();
    });

    it('funnels a transport failure through describeError', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 500 }));
        const res = await dispatchDerive('proj-2', 'corr-10');
        expect(res.ok).toBe(false);
        expect(res.reason).toBe('Server error 500');
    });
});

// readAssignmentFromWorker reads the `assignment.md` sibling of the routed
// repo's TODO.md through the Worker's `{ read: true, repo, filePath }` handler.
// The focus here is the derived path: the directory portion of `file_path` with
// `assignment.md` appended, so a repo-root TODO.md reads `assignment.md` and a
// nested one reads `<dir>/assignment.md`.
describe('readAssignmentFromWorker — sibling path derivation', () => {
    function lastReadBody() {
        const call = fetchSpy.mock.calls.find((c) => {
            try { return JSON.parse(c[1].body).read; } catch (e) { return false; }
        });
        return call ? JSON.parse(call[1].body) : null;
    }

    it('reads assignment.md at the repo root when TODO.md is at the root', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ content: '# Assignment', sha: 'abc' }),
        }));
        const res = await readAssignmentFromWorker({
            repo: 'owner/repo', file_path: 'TODO.md', purpose: 'assignment',
        });
        const body = lastReadBody();
        expect(body).toBeTruthy();
        expect(body.repo).toBe('owner/repo');
        expect(body.filePath).toBe('assignment.md');
        expect(res).toEqual({ ok: true, content: '# Assignment', sha: 'abc' });
    });

    it('reads the assignment.md sibling in the same directory as a nested TODO.md', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ content: 'x', sha: 's' }),
        }));
        await readAssignmentFromWorker({
            repo: 'owner/repo', file_path: 'docs/plans/TODO.md', purpose: 'assignment',
        });
        const body = lastReadBody();
        expect(body.filePath).toBe('docs/plans/assignment.md');
    });

    // A personal repo has no assignment to be graded against — its context lives
    // in a `project.md` beside the same TODO.md. The basename is the only thing
    // the purpose changes; the directory derivation is shared.
    it('reads project.md instead when the target is a personal repo', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ content: '# Project brief', sha: 'p' }),
        }));
        await readAssignmentFromWorker({
            repo: 'owner/repo', file_path: 'docs/plans/TODO.md', purpose: 'personal',
        });
        expect(lastReadBody().filePath).toBe('docs/plans/project.md');
    });

    it('treats a missing or unrecognized purpose as personal', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ content: 'x', sha: 's' }),
        }));
        await readAssignmentFromWorker({ repo: 'owner/repo', file_path: 'TODO.md' });
        expect(lastReadBody().filePath).toBe('project.md');

        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ content: 'x', sha: 's' }),
        }));
        await readAssignmentFromWorker({
            repo: 'owner/repo', file_path: 'TODO.md', purpose: 'coursework',
        });
        expect(lastReadBody().filePath).toBe('project.md');
    });

    it('returns ok:false without a Worker call when no target is passed', async () => {
        const res = await readAssignmentFromWorker(null);
        expect(res.ok).toBe(false);
        expect(lastReadBody()).toBeNull();
    });

    it('returns ok:false when the Worker response carries no content', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ sha: 's' }),
        }));
        const res = await readAssignmentFromWorker({ repo: 'owner/repo', file_path: 'TODO.md' });
        expect(res.ok).toBe(false);
    });
});

// readRepoFile reads an arbitrary repo-relative file through the Worker's
// `{ read: true, repo, filePath }` handler. Unlike readAssignmentFromWorker it
// takes the path directly (no sibling derivation), so the coverage-commit
// manifest can copy any shipped file's full content for a paste-into-GitLab
// transfer.
describe('readRepoFile — direct path read', () => {
    function lastReadBody() {
        const call = fetchSpy.mock.calls.find((c) => {
            try { return JSON.parse(c[1].body).read; } catch (e) { return false; }
        });
        return call ? JSON.parse(call[1].body) : null;
    }

    it('posts the given path verbatim and returns its content and sha', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ content: 'file body', sha: 'blob1' }),
        }));
        const res = await readRepoFile(
            { repo: 'owner/repo', file_path: 'TODO.md' },
            'toDoList_main/src/main.js',
        );
        const body = lastReadBody();
        expect(body).toBeTruthy();
        expect(body.read).toBe(true);
        expect(body.repo).toBe('owner/repo');
        expect(body.filePath).toBe('toDoList_main/src/main.js');
        expect(res).toEqual({ ok: true, content: 'file body', sha: 'blob1' });
    });

    it('returns ok:false without a Worker call when no target is passed', async () => {
        const res = await readRepoFile(null, 'src/main.js');
        expect(res.ok).toBe(false);
        expect(lastReadBody()).toBeNull();
    });

    it('returns ok:false without a Worker call when the path is empty', async () => {
        const res = await readRepoFile({ repo: 'owner/repo', file_path: 'TODO.md' }, '');
        expect(res.ok).toBe(false);
        expect(lastReadBody()).toBeNull();
    });

    it('returns ok:false when the Worker response carries no content', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ sha: 's' }),
        }));
        const res = await readRepoFile({ repo: 'owner/repo', file_path: 'TODO.md' }, 'src/x.js');
        expect(res.ok).toBe(false);
    });

    it('maps a Worker failure to ok:false with a reason rather than throwing', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false,
            status: 400,
            text: () => Promise.resolve('not allowed'),
        }));
        const res = await readRepoFile({ repo: 'owner/repo', file_path: 'TODO.md' }, 'secret.txt');
        expect(res.ok).toBe(false);
        expect(typeof res.reason).toBe('string');
    });
});

// writeAssignmentToWorker posts `{ write: true, repo, filePath, content, sha }`
// to the same `assignment.md` sibling path readAssignmentFromWorker derives,
// with the open-time sha as the concurrency token. Success returns
// `{ ok: true, sha }`; an HTTP 409 maps to `{ ok: false, conflict: true }`; any
// other failure to `{ ok: false, reason }`.
describe('writeAssignmentToWorker — write branch', () => {
    function lastWriteBody() {
        const call = fetchSpy.mock.calls.find((c) => {
            try { return JSON.parse(c[1].body).write; } catch (e) { return false; }
        });
        return call ? JSON.parse(call[1].body) : null;
    }

    it('posts the derived assignment.md path, content, and sha', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ sha: 'new-sha' }),
        }));
        const res = await writeAssignmentToWorker(
            { repo: 'owner/repo', file_path: 'docs/TODO.md', purpose: 'assignment' },
            '## Requirements\nDo the thing.\n',
            'old-sha',
        );
        const body = lastWriteBody();
        expect(body).toBeTruthy();
        expect(body.write).toBe(true);
        expect(body.repo).toBe('owner/repo');
        expect(body.filePath).toBe('docs/assignment.md');
        expect(body.content).toBe('## Requirements\nDo the thing.\n');
        expect(body.sha).toBe('old-sha');
        expect(res).toEqual({ ok: true, sha: 'new-sha' });
    });

    // The editor saves back through the same path the read resolved, so a
    // personal repo's Save must land on project.md rather than creating an
    // assignment.md the repo never had.
    it('posts project.md for a personal repo', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ sha: 'new-sha' }),
        }));
        await writeAssignmentToWorker(
            { repo: 'owner/repo', file_path: 'docs/TODO.md', purpose: 'personal' },
            'A pomodoro companion for studying.\n',
            'old-sha',
        );
        expect(lastWriteBody().filePath).toBe('docs/project.md');
    });

    it('returns ok:false without a Worker call when no target is passed', async () => {
        const res = await writeAssignmentToWorker(null, 'x', 's');
        expect(res.ok).toBe(false);
        expect(lastWriteBody()).toBeNull();
    });

    it('maps an HTTP 409 to a conflict result', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false,
            status: 409,
            json: () => Promise.resolve({}),
        }));
        const res = await writeAssignmentToWorker(
            { repo: 'owner/repo', file_path: 'TODO.md' }, 'x', 'stale',
        );
        expect(res.ok).toBe(false);
        expect(res.conflict).toBe(true);
    });

    it('maps a non-409 failure to a plain error result', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false,
            status: 500,
            json: () => Promise.resolve({}),
        }));
        const res = await writeAssignmentToWorker(
            { repo: 'owner/repo', file_path: 'TODO.md' }, 'x', 's',
        );
        expect(res.ok).toBe(false);
        expect(res.conflict).toBeFalsy();
        expect(typeof res.reason).toBe('string');
    });
});

describe('resolveEntryByMarker — optional target', () => {
    const sent = () => JSON.parse(fetchSpy.mock.lastCall[1].body);

    it('names the repo only when a target is given', async () => {
        await resolveEntryByMarker('e1');
        expect(sent()).toEqual({ resolve: true, entry_id: 'e1' });
        await resolveEntryByMarker('e1', null);
        expect(sent()).toEqual({ resolve: true, entry_id: 'e1' });
        await resolveEntryByMarker('e1', { id: 't1', repo: 'me/habits', file_path: 'docs/TODO.md' });
        expect(sent()).toEqual({ resolve: true, entry_id: 'e1', repo: 'me/habits', filePath: 'docs/TODO.md' });
    });
});

describe('fetchActiveRuns — optional workflow scope', () => {
    function lastActiveRunsBody() {
        const call = fetchSpy.mock.calls.find((c) => {
            try { return JSON.parse(c[1].body).active_runs; } catch (e) { return false; }
        });
        return call ? JSON.parse(call[1].body) : null;
    }

    it('omits the workflow field when no workflow is passed (existing callers unchanged)', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ active: false }),
        }));
        await fetchActiveRuns();
        const body = lastActiveRunsBody();
        expect(body).toBeTruthy();
        expect(body.active_runs).toBe(true);
        expect('workflow' in body).toBe(false);
    });

    it('includes the workflow field when passed (triage-scoped probe)', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ active: true }),
        }));
        const res = await fetchActiveRuns(null, 'triage');
        const body = lastActiveRunsBody();
        expect(body.workflow).toBe('triage');
        expect(res.ok).toBe(true);
        expect(res.active).toBe(true);
    });
});


// extractTasksFromWorker — the mobile quick-capture panel's Worker call. It is
// shaped like chatWithWorker (same postToWorker wrapper, same describeError
// translation), so the assertions here are about the `extract` payload it
// assembles and the normalization it applies to the reply: the panel renders
// straight off `tasks`, so a junk or missing array must yield an empty list
// rather than a render-time crash.
describe('extractTasksFromWorker payload + reply normalization', () => {

    function lastExtractBody() {
        const call = fetchSpy.mock.calls.find((c) => {
            try { return JSON.parse(c[1].body).extract; } catch (e) { return false; }
        });
        return call ? JSON.parse(call[1].body) : null;
    }

    function replyWith(body) {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve(body),
        }));
    }

    it('posts the transcript, project name, repo and open titles', async () => {
        replyWith({ tasks: [] });
        await extractTasksFromWorker('Inbox', 'owner/repo', 'two things', ['call the vet']);
        const body = lastExtractBody();
        expect(body.extract).toBe(true);
        expect(body.project_name).toBe('Inbox');
        expect(body.repo).toBe('owner/repo');
        expect(body.transcript).toBe('two things');
        expect(body.open_titles).toEqual(['call the vet']);
    });

    it('omits repo and open_titles entirely when there are none', async () => {
        replyWith({ tasks: [] });
        await extractTasksFromWorker('Inbox', null, 'two things', []);
        const body = lastExtractBody();
        expect('repo' in body).toBe(false);
        expect('open_titles' in body).toBe(false);
    });

    it('normalizes each task and drops entries with no title', async () => {
        replyWith({ tasks: [
            { title: '  Call the vet  ', description: 'Booster.', source: 'said it', similar_to: ' Vet call ' },
            { title: '', description: 'no title' },
            null,
            { title: 'Book a flight' },
        ] });
        const res = await extractTasksFromWorker('Inbox', null, 'x', []);
        expect(res.tasks).toEqual([
            { title: 'Call the vet', description: 'Booster.', source: 'said it', similar_to: 'Vet call' },
            { title: 'Book a flight', description: '', source: '', similar_to: '' },
        ]);
    });

    it('yields an empty list when the Worker reply carries no tasks array', async () => {
        replyWith({ ok: true });
        const res = await extractTasksFromWorker('Inbox', null, 'x', []);
        expect(res.tasks).toEqual([]);
    });

    it('rejects with the Worker error message on a failure', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false,
            status: 502,
            json: () => Promise.resolve({ error: 'Upstream refused' }),
        }));
        await expect(extractTasksFromWorker('Inbox', null, 'x', []))
            .rejects.toThrow('Upstream refused (502)');
    });
});

// postToWorker takes an optional `{ timeoutMs }`: an AbortController cancels a
// stalled fetch and the call rejects with a "Timed out after <N>s" reason rather
// than never settling. Callers that pass nothing get the bare fetch as before.
describe('chatWithWorker — request timeout', () => {
    it('rejects with "Timed out after <N>s" when the fetch stalls past timeoutMs', async () => {
        vi.useFakeTimers();
        try {
            fetchSpy.mockImplementationOnce((url, init) => new Promise((resolve, reject) => {
                init.signal.addEventListener('abort', () => reject(new Error('aborted')));
            }));
            const p = chatWithWorker(
                [{ role: 'user', content: 'hi' }],
                null, null, null, undefined, undefined, undefined,
                { timeoutMs: 2000 },
            );
            const settled = p.then(() => null, (e) => e);
            await vi.advanceTimersByTimeAsync(2000);
            const err = await settled;
            expect(err).toBeTruthy();
            expect(err.reason).toBe('Timed out after 2s');
        } finally {
            vi.useRealTimers();
        }
    });

    it('still reports a plain network failure as "Network error" when a timeout is set', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.reject(new Error('offline')));
        const err = await chatWithWorker(
            [{ role: 'user', content: 'hi' }],
            null, null, null, undefined, undefined, undefined,
            { timeoutMs: 2000 },
        ).then(() => null, (e) => e);
        expect(err.reason).toBe('Network error');
    });

    it('sends no abort signal when no opts are passed', async () => {
        await chatWithWorker([{ role: 'user', content: 'hi' }]);
        const init = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1][1];
        expect(init.signal).toBeUndefined();
    });
});

// Mockup Generate goes through the Worker's dedicated `mockup` route rather than a
// chat turn, so the reply isn't cut off by the chat budget. The result is
// normalized so a sparse Worker reply never crashes the caller.
describe('generateMockupsFromWorker — mockup route', () => {
    function lastMockupBody() {
        const call = fetchSpy.mock.calls.find((c) => {
            try { return JSON.parse(c[1].body).mockup; } catch (e) { return false; }
        });
        return call ? JSON.parse(call[1].body) : null;
    }

    it('posts { mockup: true, prompt, repo } and returns the normalized result', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ reply: '===VARIANT A===\n<p>A</p>', variants: 1, truncated: true, model: 'm-1' }),
        }));
        const res = await generateMockupsFromWorker('make mockups', 'rsterenchak/toDoList_TOP');
        expect(lastMockupBody()).toEqual({ mockup: true, prompt: 'make mockups', repo: 'rsterenchak/toDoList_TOP' });
        expect(res).toEqual({ reply: '===VARIANT A===\n<p>A</p>', variants: 1, truncated: true, model: 'm-1' });
    });

    it('omits repo when none is routed and normalizes missing fields', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({}),
        }));
        const res = await generateMockupsFromWorker('p', null);
        expect(lastMockupBody()).toEqual({ mockup: true, prompt: 'p' });
        expect(res).toEqual({ reply: '', variants: 0, truncated: false, model: '' });
    });

    it('rejects with the Worker error as `reason`', async () => {
        fetchSpy.mockImplementationOnce(() => Promise.resolve({
            ok: false,
            status: 502,
            json: () => Promise.resolve({ error: 'Upstream refused' }),
        }));
        const err = await generateMockupsFromWorker('p', null).then(() => null, (e) => e);
        expect(err.reason).toBe('Upstream refused (502)');
        expect(err.status).toBe(502);
    });

    it('passes opts.timeoutMs through as an abort signal', async () => {
        await generateMockupsFromWorker('p', null, { timeoutMs: 180000 });
        const init = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1][1];
        expect(init.signal).toBeDefined();
    });
});

describe('classifyTargetError — inject_targets unique constraints', () => {
    it('maps the case-insensitive repo index (named in message) to duplicate-repo', () => {
        const err = {
            code: '23505',
            message: 'duplicate key value violates unique constraint "inject_targets_user_repo_ci"',
        };
        expect(classifyTargetError(err)).toEqual({ ok: false, reason: 'duplicate-repo' });
    });

    it('maps the repo index named only in details to duplicate-repo', () => {
        const err = {
            code: '23505',
            message: 'duplicate key value violates unique constraint',
            details: 'Key (user_id, lower(repo)) conflicts via inject_targets_user_repo_ci.',
        };
        expect(classifyTargetError(err)).toEqual({ ok: false, reason: 'duplicate-repo' });
    });

    it('keeps the nickname constraint mapped to duplicate-nickname', () => {
        const err = {
            code: '23505',
            message: 'duplicate key value violates unique constraint "inject_targets_user_id_nickname_key"',
            details: 'Key (user_id, nickname)=(abc, Main) already exists.',
        };
        expect(classifyTargetError(err)).toEqual({ ok: false, reason: 'duplicate-nickname' });
    });

    it('falls back to a generic save failure for other errors', () => {
        expect(classifyTargetError({ code: '42501', message: 'permission denied' }))
            .toEqual({ ok: false, reason: 'Save failed' });
        expect(classifyTargetError(null)).toEqual({ ok: false, reason: 'Save failed' });
    });
});


describe('dispatchRun — one run per repo', () => {
    const TARGET = { repo: 'owner/one', file_path: 'TODO.md' };
    const OTHER = { repo: 'owner/two', file_path: 'TODO.md' };
    const ACTIVE = { ok: false, locked: true, reason: 'A run is already in progress for this repo' };
    const UNKNOWN = { ok: false, locked: true, reason: 'Could not check for a run in progress. Try again.' };
    let probe;
    let dispatchReply;

    const start = (target, over) => dispatchRun({
        mode: 'entry', entryId: 'e1', correlationId: 'c1', target: target || TARGET, ...over,
    });
    const bodies = (key) => fetchSpy.mock.calls.map((c) => JSON.parse(c[1].body)).filter((b) => b[key]);

    beforeEach(() => {
        resetRunSlotsForTests();
        probe = () => Promise.resolve({ ok: true, json: async () => ({ active: false, count: 0 }) });
        dispatchReply = () => Promise.resolve({ ok: true, json: async () => ({ dispatched: true }) });
        fetchSpy.mockImplementation((url, opts) => (
            JSON.parse(opts.body).active_runs ? probe() : dispatchReply()
        ));
    });

    afterEach(() => { vi.useRealTimers(); });

    it('dispatches after one idle probe of the default workflow', async () => {
        expect(await start()).toEqual({ ok: true, dispatched: true });
        expect(bodies('active_runs')).toEqual([{ active_runs: true, repo: 'owner/one', filePath: 'TODO.md' }]);
        expect(bodies('dispatch')).toHaveLength(1);
    });

    it('refuses while a run is active, and posts no dispatch', async () => {
        probe = () => Promise.resolve({ ok: true, json: async () => ({ active: true, count: 1 }) });
        expect(await start()).toEqual(ACTIVE);
        expect(bodies('dispatch')).toEqual([]);
    });

    it('fails closed when the probe fails, and can be tried again at once', async () => {
        const idle = probe;
        probe = () => Promise.resolve({ ok: false, status: 502, json: async () => ({}) });
        expect(await start()).toEqual(UNKNOWN);
        probe = () => Promise.reject(new Error('offline'));
        expect(await start()).toEqual(UNKNOWN);
        expect(bodies('dispatch')).toEqual([]);
        probe = idle;
        expect((await start()).ok).toBe(true);
    });

    it('sends one dispatch for two quick calls, without asking about the second', async () => {
        const results = await Promise.all([start(), start()]);
        expect(results).toEqual([{ ok: true, dispatched: true }, ACTIVE]);
        expect(bodies('active_runs')).toHaveLength(1);
        expect(bodies('dispatch')).toHaveLength(1);
    });

    it('refuses for 30 seconds after a success, but not after a failure', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const accept = dispatchReply;
        dispatchReply = () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
        expect((await start()).locked).toBeUndefined();
        dispatchReply = accept;
        expect((await start()).ok).toBe(true);

        vi.setSystemTime(Date.now() + 29 * 1000);
        expect(await start()).toEqual(ACTIVE);
        expect(bodies('active_runs')).toHaveLength(2);
        vi.setSystemTime(Date.now() + 1000);
        expect((await start()).ok).toBe(true);
    });

    it('does not hold up another repo', async () => {
        const results = await Promise.all([start(), start(OTHER)]);
        expect(results.map((r) => r.ok)).toEqual([true, true]);
    });

    it('holds the slot for everything a caller writes before its dispatch', async () => {
        const first = withRunSlot(TARGET, async () => {
            const work = vi.fn();
            expect(await withRunSlot(TARGET, work)).toEqual(ACTIVE);
            expect(work).not.toHaveBeenCalled();
            return start(TARGET, { holdsRunSlot: true });
        });
        expect((await first).ok).toBe(true);
        expect(bodies('dispatch')).toHaveLength(1);
    });

    it('asks again at the dispatch, for a run that started while the caller was writing', async () => {
        const res = await withRunSlot(TARGET, () => {
            probe = () => Promise.resolve({ ok: true, json: async () => ({ active: true }) });
            return start(TARGET, { holdsRunSlot: true });
        });
        expect(res).toEqual(ACTIVE);
        expect(bodies('dispatch')).toEqual([]);
    });

    describe('a run that may wait', () => {
        const isRunActive = () => Promise.resolve({ ok: true, json: async () => ({ active: true, count: 1 }) });
        const wait = (entryId, target) => start(target, { entryId, mayWait: true });

        it('is sent while a run is active, without asking', async () => {
            probe = isRunActive;
            expect(await wait('e1')).toEqual({ ok: true, dispatched: true });
            expect(await wait('e2')).toEqual({ ok: true, dispatched: true });
            expect(bodies('active_runs')).toEqual([]);
            expect(bodies('dispatch').map((b) => b.entry_id)).toEqual(['e1', 'e2']);
            // One that may not wait is refused as before.
            expect(await start()).toEqual(ACTIVE);
        });

        it('goes out after the one before it has been answered', async () => {
            const replies = [];
            dispatchReply = () => new Promise((resolve) => {
                replies.push(() => resolve({ ok: true, json: async () => ({ dispatched: true }) }));
            });
            const sent = () => bodies('dispatch').map((b) => b.entry_id);
            const all = [wait('e1'), wait('e2'), wait('e3'), wait('x1', OTHER)];
            await vi.waitFor(() => expect(sent()).toEqual(['e1', 'x1']));
            replies[0]();
            await vi.waitFor(() => expect(sent()).toEqual(['e1', 'x1', 'e2']));
            expect(await start()).toEqual(ACTIVE);
            replies[2]();
            await vi.waitFor(() => expect(sent()).toEqual(['e1', 'x1', 'e2', 'e3']));
            replies[1]();
            replies[3]();
            expect((await Promise.all(all)).map((r) => r.ok)).toEqual([true, true, true, true]);
        });

        it('waits for a caller that holds the slot, and goes out when that one fails', async () => {
            let fail;
            const held = withRunSlot(TARGET, () => new Promise((_, reject) => { fail = reject; }));
            await vi.waitFor(() => expect(fail).toBeTypeOf('function'));
            const waiting = wait('e2');
            await Promise.resolve();
            expect(bodies('dispatch')).toEqual([]);
            fail(new Error('boom'));
            await expect(held).rejects.toThrow('boom');
            expect((await waiting).ok).toBe(true);
        });
    });

    it('frees the slot when the work throws', async () => {
        await expect(withRunSlot(TARGET, () => { throw new Error('boom'); })).rejects.toThrow('boom');
        expect((await start()).ok).toBe(true);
    });
});

describe('the per-repo marker cache', () => {
    const target = (repo) => ({ repo, file_path: 'TODO.md' });
    const answerWith = (content) => {
        fetchSpy.mockImplementation(async () => ({ ok: true, json: async () => ({ content }) }));
    };
    const reads = () => fetchSpy.mock.calls.map((c) => JSON.parse(c[1].body)).filter((b) => b.read).map((b) => b.repo);

    it('hasMarkersForRepo is true after a good read, and stays true when a later one fails', async () => {
        expect(hasMarkersForRepo('me/good')).toBe(false);
        answerWith('- [ ] waiting\n  <!-- id: good-id -->');
        await refreshShippedMarkers(target('me/good'));
        expect(hasMarkersForRepo('me/good')).toBe(true);

        fetchSpy.mockRejectedValue(new Error('offline'));
        await refreshShippedMarkers(target('me/good'), true);
        expect(hasMarkersForRepo('me/good')).toBe(true);
        expect(resolveEntryRunState('good-id')).toBe('pending');
    });

    it('hasMarkersForRepo is false after a failed first read or an optimistic mark, until a read works', async () => {
        fetchSpy.mockRejectedValue(new Error('offline'));
        await refreshShippedMarkers(target('me/failed'));
        expect(hasMarkersForRepo('me/failed')).toBe(false);
        markEntryPresentLocally('me/marked', 'marked-id');
        expect(hasMarkersForRepo('me/marked')).toBe(false);

        answerWith('');
        await refreshShippedMarkers(target('me/failed'), true);
        expect(hasMarkersForRepo('me/failed')).toBe(true);
    });

    // The task rows force a read of the open project's repo on every status event.
    it('a landed read does not cost another repo a forced read inside its minute', async () => {
        answerWith('');
        await refreshShippedMarkers(target('me/open'));
        const force = () => { refreshShippedMarkers(target('me/open'), true); };
        document.addEventListener(TODO_RUN_STATUS_EVENT, force);
        await refreshShippedMarkers(target('me/other-1'));
        await refreshShippedMarkers(target('me/other-2'));
        expect(reads()).toEqual(['me/open', 'me/other-1', 'me/other-2']);

        // An event with any other cause still gets its forced read.
        markEntryPresentLocally('me/open', 'fresh-id');
        document.removeEventListener(TODO_RUN_STATUS_EVENT, force);
        await refreshShippedMarkers(target('me/open'), true);
        expect(reads()).toEqual(['me/open', 'me/other-1', 'me/other-2', 'me/open']);
    });
});
