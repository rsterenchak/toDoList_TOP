import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Source-inspection tests for the inject targets management feature —
// the new collapsible Connection section, the Inject targets list, the
// add/edit sub-modal, and the Supabase CRUD wiring. Follows the pattern
// in injectToTodoMd.test.js since instantiating the full modal flow
// against jsdom + Supabase stub is out of scope for these tests.

describe('inject targets — inject.js Supabase wiring', () => {

    const inject = read('inject.js');

    it('imports the shared Supabase client', () => {
        expect(inject).toMatch(
            /import\s*\{[^}]*\bsupabase\b[^}]*\}\s*from\s*['"]\.\/supabaseClient\.js['"]/
        );
    });

    it('loads targets via from(\'inject_targets\').select().order(\'created_at\')', () => {
        expect(inject).toMatch(
            /\.from\(\s*['"]inject_targets['"]\s*\)[\s\S]{0,80}\.select\(\s*\)[\s\S]{0,80}\.order\(\s*['"]created_at['"]\s*\)/
        );
    });

    it('insert sets nickname, repo, file_path, and user_id from the current session', () => {
        expect(inject).toMatch(
            /\.from\(\s*['"]inject_targets['"]\s*\)\s*\.insert\s*\(/
        );
        expect(inject).toMatch(/nickname:\s*values\.nickname/);
        expect(inject).toMatch(/repo:\s*values\.repo/);
        expect(inject).toMatch(/file_path:\s*values\.file_path/);
        expect(inject).toMatch(/user_id:\s*session\.user\.id/);
    });

    it('update writes by id via .update().eq(\'id\', id)', () => {
        expect(inject).toMatch(
            /\.from\(\s*['"]inject_targets['"]\s*\)[\s\S]{0,200}\.update\(\s*\{[\s\S]{0,200}\}\s*\)\s*\.eq\(\s*['"]id['"]\s*,\s*id\s*\)/
        );
    });

    it('delete removes by id via .delete().eq(\'id\', id)', () => {
        expect(inject).toMatch(
            /\.from\(\s*['"]inject_targets['"]\s*\)[\s\S]{0,80}\.delete\(\s*\)\s*\.eq\(\s*['"]id['"]\s*,\s*id\s*\)/
        );
    });

    it('detects a duplicate-nickname error from the DB unique constraint', () => {
        // Either Postgres unique_violation code 23505 or a message that
        // contains "duplicate" / "unique" — the unique constraint on
        // (user_id, nickname) is the source of truth.
        expect(inject).toMatch(/['"]23505['"]/);
        expect(inject).toMatch(/duplicate-nickname/);
    });
});

describe('inject targets — validation rules', () => {

    const inject = read('inject.js');

    it('validates that repo matches owner/name shape (no whitespace, exactly one slash)', () => {
        // The regex must require a non-whitespace non-slash owner, a
        // single slash, then a non-whitespace non-slash name.
        expect(inject).toMatch(/\/\^\[\^\\s\/\]\+\\\/\[\^\\s\/\]\+\$\//);
    });

    it('flags nickname and file_path as required', () => {
        expect(inject).toMatch(/errors\.nickname\s*=\s*['"]Nickname is required['"]/);
        expect(inject).toMatch(/errors\.file_path\s*=\s*['"]File path is required['"]/);
    });
});

describe('inject targets — settings modal sections', () => {

    const inject = read('inject.js');

    it('renders a Connection section with collapse / edit affordance', () => {
        expect(inject).toMatch(/['"]injectConnectionSection['"]/);
        expect(inject).toMatch(/['"]Connection \(this device\)['"]/);
        expect(inject).toMatch(/['"]injectConnectionEditBtn['"]/);
        expect(inject).toMatch(/injectSettingsSection--collapsed/);
    });

    it('auto-collapses Connection when configured and last test was OK', () => {
        // shouldAutoCollapse must require both isInjectConfigured() AND
        // the last test result being 'ok'.
        expect(inject).toMatch(/function\s+shouldAutoCollapse\s*\(/);
        expect(inject).toMatch(/isInjectConfigured\(\)[\s\S]{0,200}lt\.result\s*===\s*['"]ok['"]/);
    });

    it('edit icon re-expands the Connection section', () => {
        expect(inject).toMatch(/editBtn\.addEventListener\(\s*['"]click['"][\s\S]{0,200}setConnectionCollapsed\(\s*false\s*\)/);
    });

    it('renders an Inject targets section with empty-state copy', () => {
        expect(inject).toMatch(/['"]injectTargetsSection['"]/);
        expect(inject).toMatch(/['"]Inject targets['"]/);
        expect(inject).toMatch(/No targets defined yet — add one to start routing/);
    });

    it('renders an "+ Add target" button that opens the sub-modal', () => {
        expect(inject).toMatch(/['"]injectAddTargetBtn['"]/);
        expect(inject).toMatch(/\+ Add target/);
        expect(inject).toMatch(/showInjectTargetSubModal\s*\(\s*\{[\s\S]{0,200}target:\s*null/);
    });
});

describe('inject targets — sub-modal shell', () => {

    const inject = read('inject.js');

    it('mounts under #injectTargetSubBackdrop / #injectTargetSubModal', () => {
        expect(inject).toMatch(/['"]injectTargetSubBackdrop['"]/);
        expect(inject).toMatch(/['"]injectTargetSubModal['"]/);
    });

    it('renders three text inputs — nickname, repo, file path', () => {
        expect(inject).toMatch(/['"]injectTargetNicknameInput['"]/);
        expect(inject).toMatch(/['"]injectTargetRepoInput['"]/);
        expect(inject).toMatch(/['"]injectTargetFilePathInput['"]/);
    });

    it('repo input shows the owner/repository placeholder', () => {
        expect(inject).toMatch(/['"]owner\/repository['"]/);
    });

    it('file path defaults to TODO.md on the add flow and shows the existing value on edit', () => {
        // The makeField call for filePath passes 'TODO.md' as the
        // initial-when-no-existing default; edit existing.file_path
        // takes precedence.
        expect(inject).toMatch(/existing\s*\?\s*existing\.file_path\s*:\s*['"]TODO\.md['"]/);
    });

    it('Save validates client-side before writing to Supabase', () => {
        expect(inject).toMatch(/validateTargetForm\s*\(/);
    });

    it('closes 3 ways — X, backdrop, Escape — with Escape only closing the sub-modal', () => {
        expect(inject).toMatch(/closeX\.addEventListener\(\s*['"]click['"]\s*,\s*close\s*\)/);
        // The sub-modal close function is named `close` inside the
        // sub-modal scope; the backdrop handler must invoke it on a
        // backdrop-target click.
        expect(inject).toMatch(/backdrop\.addEventListener\(\s*['"]click['"]\s*,\s*function\s*\(\s*event\s*\)\s*\{\s*if\s*\(\s*event\.target\s*===\s*backdrop\s*\)\s*close\(\)/);
        // stopPropagation on Escape so the parent's Escape handler
        // doesn't also fire and close the settings modal underneath.
        expect(inject).toMatch(/event\.key\s*===\s*['"]Escape['"][\s\S]{0,200}event\.stopPropagation\s*\(\s*\)/);
    });

    it('all sub-modal text inputs use 16px font-size to avoid iOS Safari auto-zoom', () => {
        const css = read('style.css');
        expect(css).toMatch(/\.injectTargetSubInput[\s\S]{0,200}font-size:\s*16px/);
    });
});

// The old save-time allowlist gate predated the registry: the `repos`
// route now returns the enabled targets, so the gate rejected every new repo
// and hid the dedupe error on case variants. The Worker's resolveTarget is
// the real guard, so onSave must go straight from validation to dedupe.
describe('inject targets — no save-time allowlist gate', () => {

    const inject = read('inject.js');
    const onSave = inject.slice(
        inject.indexOf('async function onSave()'),
        inject.indexOf("saveBtn.addEventListener('click', onSave)")
    );

    it('onSave does not call fetchAllowedRepos', () => {
        expect(onSave).toMatch(/validateTargetForm\s*\(/);
        expect(onSave).not.toMatch(/fetchAllowedRepos/);
    });

    it('drops the "Not in the Worker allowlist" repo error', () => {
        expect(inject).not.toMatch(/Not in the Worker allowlist/);
    });

    it('the dedupe guard is the first check after validation', () => {
        expect(onSave).toMatch(
            /saveBtn\.disabled\s*=\s*true;[\s\S]{0,300}findDuplicateTarget\(/
        );
        expect(onSave).not.toMatch(/\.repos\.some\(/);
    });

    it('keeps fetchAllowedRepos exported for the purpose-stamping path', () => {
        expect(inject).toMatch(/export\s+async\s+function\s+fetchAllowedRepos\s*\(/);
        expect(inject).toMatch(/repoPurposesInFlight\s*=\s*fetchAllowedRepos\(\)/);
    });
});

describe('inject targets — destructive delete confirmation', () => {

    const inject = read('inject.js');

    it('trash icon routes through showConfirmModal with the nickname-mentioning copy', () => {
        expect(inject).toMatch(/showConfirmModal\s*\(\s*\{[\s\S]{0,400}Delete target[\s\S]{0,200}Projects routing to it will become unrouted/);
    });

    it('confirmed delete calls deleteInjectTarget on the target id', () => {
        expect(inject).toMatch(/deleteInjectTarget\s*\(\s*target\.id\s*\)/);
    });
});

describe('inject targets — sub-modal registered in global modal-open guard', () => {

    const modals = read('modals.js');

    it('isAnyModalOrPopoverOpen lists injectTargetSubBackdrop', () => {
        expect(modals).toMatch(
            /isAnyModalOrPopoverOpen[\s\S]*injectTargetSubBackdrop/
        );
    });
});

// The chat workspace menu projects its repo list from the inject-targets cache,
// so inject.js must expose that cache and announce mutations to it. These pin
// the accessor exports and the change-event wiring the menu depends on.
describe('inject targets — workspace-source exports and change event', () => {

    const inject = read('inject.js');

    it('exports getCachedTargets so the chat menu can read the targets cache', () => {
        expect(inject).toMatch(/export\s+function\s+getCachedTargets\s*\(/);
    });

    it('exports loadInjectTargets so the chat menu can refresh the cache', () => {
        expect(inject).toMatch(/export\s+async\s+function\s+loadInjectTargets\s*\(/);
    });

    it('defines a coalesced injectTargetsChanged dispatcher', () => {
        // A single in-flight flag coalesces a burst of mutations into one event,
        // dispatched on the document.
        expect(inject).toMatch(/function\s+notifyInjectTargetsChanged\s*\(/);
        expect(inject).toMatch(/injectTargetsChangedPending/);
        expect(inject).toMatch(/dispatchEvent\s*\(\s*new\s+CustomEvent\(\s*['"]injectTargetsChanged['"]/);
    });

    it('insert, update, and delete each notify on a successful write', () => {
        // Insert and update fire the notifier right before returning ok.
        expect(inject).toMatch(
            /\.insert\(\s*row\s*\)[\s\S]{0,200}notifyInjectTargetsChanged\s*\(\s*\)[\s\S]{0,40}return\s*\{\s*ok:\s*true/
        );
        expect(inject).toMatch(
            /\.update\([\s\S]{0,400}notifyInjectTargetsChanged\s*\(\s*\)[\s\S]{0,40}return\s*\{\s*ok:\s*true/
        );
        // Five call sites total: the four target mutations (insert, update,
        // delete, and the enable/disable toggle) plus the per-project
        // routing-assignment handler, which notifies so the sidebar inject
        // bolts re-evaluate live. All are distinct from the single
        // `function notifyInjectTargetsChanged()` def.
        const calls = inject.match(/notifyInjectTargetsChanged\(\);/g) || [];
        expect(calls.length).toBe(5);
    });
});

// Inject settings against a Supabase whose answer to the read the test steers.
describe('inject targets — when the read fails', () => {
    const REFUSED = { data: null, error: { code: 'PGRST003' } };
    const ROWS = [
        { id: 't1', nickname: 'one', repo: 'me/one', file_path: 'TODO.md' },
        { id: 't2', nickname: 'two', repo: 'me/two', file_path: 'TODO.md' },
    ];
    let inject;
    let listLogic;
    let respond;
    let held;
    let listeners;

    const $ = (id) => document.getElementById(id);
    const line = () => document.querySelector('#injectTargetsSection .targetsReadLine').textContent;
    const tryAgain = () => document.querySelector('#injectTargetsSection .targetsReadNote button');
    const rows = () => Array.from(document.querySelectorAll('.injectTargetRow .injectTargetNickname'), (n) => n.textContent);
    const settle = () => new Promise((r) => setTimeout(r, 0));

    // How the next reads end. With no answer given they stay out until `held` is called.
    function answerWith(answer) {
        respond = () => (answer ? Promise.resolve(answer) : new Promise((r) => { held = r; }));
    }

    beforeEach(async () => {
        localStorage.clear();
        document.body.replaceChildren();
        listeners = vi.spyOn(document, 'addEventListener');
        vi.resetModules();
        vi.doMock('../src/supabaseClient.js', () => ({
            supabase: {
                auth: {
                    getSession: async () => ({ data: { session: { user: { id: 'u1' } } }, error: null }),
                },
                from: () => ({
                    select: () => ({ order: () => respond() }),
                    insert: async () => ({ data: null, error: null }),
                    update: () => ({ eq: async () => ({ data: null, error: null }) }),
                    delete: () => ({ eq: async () => ({ data: null, error: null }) }),
                }),
                channel: () => ({ on() { return this; }, subscribe() { return this; } }),
                removeChannel: () => {},
            },
        }));
        inject = await import('../src/inject.js');
        ({ listLogic } = await import('../src/listLogic.js'));
        listLogic.addProject('Alpha');
    });

    afterEach(() => {
        const close = $('injectSettingsClose');
        if (close) close.click();
        listeners.mock.calls.forEach(([type, fn, opts]) => document.removeEventListener(type, fn, opts));
        listeners.mockRestore();
        vi.doUnmock('../src/supabaseClient.js');
        localStorage.clear();
    });

    it('loads, then lists the repos, with nothing to add or onboard until then', async () => {
        answerWith(null);
        inject.showInjectSettingsModal();
        expect(line()).toBe('Loading your repos…');
        expect($('injectTargetsEmpty')).toBeNull();
        expect($('injectProjectRoutingBody').children).toHaveLength(0);
        expect($('injectAddTargetBtn').disabled).toBe(true);
        expect($('injectOnboardCard').disabled).toBe(true);
        $('injectOnboardCard').click();
        expect($('injectOnboardModal')).toBeNull();

        held({ data: ROWS, error: null });
        await settle();
        expect(line()).toBe('');
        expect(rows()).toEqual(['one', 'two']);
        expect($('injectProjectRoutingTable')).toBeTruthy();
        expect($('injectAddTargetBtn').disabled).toBe(false);
        expect($('injectOnboardCard').disabled).toBe(false);
    });

    it('says there are none only after a good read that found none', async () => {
        answerWith(REFUSED);
        inject.showInjectSettingsModal();
        await settle();
        expect(line()).toBe('Couldn\'t reach your account, so your repos can\'t be shown yet.');
        expect($('injectSettingsModal').textContent).not.toMatch(/No targets defined yet|Define a target first/);
        expect($('injectAddTargetBtn').disabled).toBe(true);

        answerWith({ data: [], error: null });
        tryAgain().click();
        await settle();
        expect(line()).toBe('');
        expect($('injectTargetsEmpty').textContent).toContain('No targets defined yet');
        expect($('injectProjectRoutingEmpty').textContent).toContain('Define a target first');
        expect($('injectAddTargetBtn').disabled).toBe(false);
    });

    it('lists the saved repos with their routing under the line, above which nothing stands', async () => {
        localStorage.setItem('todoapp_injectTargets', JSON.stringify({ userId: 'u1', rows: ROWS }));
        answerWith(REFUSED);
        inject.showInjectSettingsModal();
        await settle();
        expect(line()).toBe('Couldn\'t reach your account. These are the last repos saved on this device.');
        expect(rows()).toEqual(['one', 'two']);
        expect(document.querySelectorAll('.injectProjectRoutingSelect option')).toHaveLength(3);
        const note = document.querySelector('#injectTargetsSection .targetsReadNote');
        expect(note.previousElementSibling.textContent).toBe('Inject targets');
        expect($('injectAddTargetBtn').disabled).toBe(false);
    });

    it('fills in while it is open, and leaves the rows alone when only the line changes', async () => {
        answerWith(REFUSED);
        inject.showInjectSettingsModal();
        await settle();
        answerWith({ data: ROWS, error: null });
        await inject.loadInjectTargets();
        expect(rows()).toEqual(['one', 'two']);

        const row = document.querySelector('.injectTargetRow');
        answerWith(REFUSED);
        await inject.loadInjectTargets();
        expect(line()).toContain('These are the last repos saved on this device.');
        expect(document.querySelector('.injectTargetRow')).toBe(row);
    });

    it('stops following the reads once it is closed', async () => {
        answerWith(REFUSED);
        inject.showInjectSettingsModal();
        await settle();
        const body = $('injectTargetsBody');
        $('injectSettingsClose').click();
        answerWith({ data: ROWS, error: null });
        await inject.loadInjectTargets();
        expect(body.querySelector('.injectTargetRow')).toBeNull();
    });
});
