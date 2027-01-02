import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// The desktop anchored project-picker dropdown replaces the slide-in drawer
// at ≥1024px while leaving the mobile (<1024px) drawer untouched. The picker
// subsystem now lives in projectPicker.js (extracted from component()); the pill
// activation + the document-level outside-click / Escape dismissers stay in
// main.js. Both files are too large / closure-bound to instantiate in jsdom (per
// CLAUDE.md), so these invariants are pinned by source inspection, mirroring
// mobileProjHeaderDesktopRow.test.js.
describe('desktop project-picker dropdown', () => {
    const main = read('main.js');
    const picker = read('projectPicker.js');
    const projectCreate = read('projectCreate.js');
    const css = read('style.css');

    // Slice a named function declaration's body from a source string.
    function fnBody(src, name) {
        const start = src.indexOf('function ' + name + '(');
        expect(start).toBeGreaterThan(-1);
        // Walk braces to find the matching close.
        let i = src.indexOf('{', start);
        let depth = 0;
        for (; i < src.length; i++) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}') {
                depth--;
                if (depth === 0) return src.slice(start, i + 1);
            }
        }
        throw new Error('unbalanced braces for ' + name);
    }

    it('creates a #projectPickerDropdown element mounted on the body', () => {
        expect(main).toMatch(/projectPickerDropdown\.id\s*=\s*['"]projectPickerDropdown['"]/);
        expect(main).toMatch(/document\.body\.appendChild\(projectPickerDropdown\)/);
    });

    it('(a/b) at desktop the pill activation opens the dropdown, NOT the drawer', () => {
        const body = fnBody(main, 'activateProjectPicker');
        // Branches on the 1024px breakpoint.
        expect(body).toMatch(/window\.innerWidth\s*>=\s*1024/);
        // Desktop branch toggles the dropdown through the picker's public API.
        expect(body).toMatch(/projectPicker\.toggle\(\)/);
    });

    it('(f) at mobile the pill activation opens the slide-in drawer', () => {
        const body = fnBody(main, 'activateProjectPicker');
        // The else branch (mobile) routes to the existing drawer opener.
        expect(body).toMatch(/openMobileDrawer\(\)/);
    });

    it('(c) clicking a dropdown row routes through the shared selection path then dismisses', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        // Reuses the same project-selection codepath the drawer rows use.
        expect(body).toMatch(/navigateToProjectByIndex\(/);
        // And closes the dropdown after selection.
        expect(body).toMatch(/closeProjectPicker\(\)/);
    });

    it('renders rows in the flat listLogic order (no routed-first hoist)', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        // Folders are contiguous in the flat order, so display order must
        // equal flat order — the old routed-first partition is gone.
        expect(body).not.toMatch(/routed\.concat\(unrouted\)/);
        expect(body).not.toMatch(/displayProjects/);
        expect(body).toMatch(/projects\.forEach\(/);
    });

    it('click handler resolves the row index against the flat listLogic array', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        // Collapsed folders skip rows, so the rendered position never matches
        // navigateToProjectByIndex's listLogic order — the handler must look
        // the name up in the original `projects` array instead.
        expect(body).toMatch(/navigateToProjectByIndex\(projects\.indexOf\(name\)\)/);
    });

    it('reuses listLogic project data + counts (no duplicated project list)', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        expect(body).toMatch(/listLogic\.listProjectsArray\(\)/);
        expect(body).toMatch(/listLogic\.getProjectIncompleteCount/);
    });

    it('highlights the active project row', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        // Active row is flagged off the live header name and gets the
        // .active class (purple accent + ✓ in CSS / markup).
        expect(body).toMatch(/mobileProjName\.textContent/);
        expect(body).toMatch(/classList\.add\(['"]active['"]\)/);
        expect(body).toMatch(/✓/);
    });

    it('does NOT introduce a new create-project path (footer omitted)', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        // The drawer's create flow (#projButton) is not invoked from the
        // dropdown — the footer is intentionally omitted.
        expect(body).not.toMatch(/projButton/);
    });

    it('header row carries a purple "+ new project" button that reveals the inline create input', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        // The header builds an add button with the create class + accessible label.
        expect(body).toMatch(/projectPickerAddBtn/);
        expect(body).toMatch(/aria-label['"]\s*,\s*['"]Add new project['"]/);
        // Clicking it toggles the inline create input (no sidebar drawer).
        expect(body).toMatch(/event\.stopPropagation\(\)[\s\S]{0,40}?toggleInlineCreate\(\)/);
        // It no longer routes the add button through the drawer-based create flow.
        expect(body).not.toMatch(/onCreateProjectNamed/);
    });

    it('mounts the inline create input row between the header and the project list', () => {
        const body = fnBody(picker, 'buildProjectPickerRows');
        // The create row is appended after the header and before the list, so
        // it sits above existing projects and below the header label.
        const headerIdx = body.indexOf("appendChild(header)");
        const createIdx = body.indexOf("appendChild(buildInlineCreateRow())");
        const listIdx   = body.indexOf("projectPickerList");
        expect(headerIdx).toBeGreaterThan(-1);
        expect(createIdx).toBeGreaterThan(headerIdx);
        expect(listIdx).toBeGreaterThan(createIdx);
    });

    it('inline create input: placeholder, Enter/confirm commit, Escape cancel, validation', () => {
        const build = fnBody(picker, 'buildInlineCreateRow');
        expect(build).toMatch(/projectPickerCreateInput/);
        expect(build).toMatch(/placeholder\s*=\s*['"]New project name…['"]/);
        expect(build).toMatch(/projectPickerCreateConfirm/);
        // Enter and the confirm + button both commit through submitInlineCreate.
        expect(build).toMatch(/e\.key === ['"]Enter['"][\s\S]{0,80}?submitInlineCreate\(\)/);
        expect(build).toMatch(/submitInlineCreate\(\)/);
        // Escape cancels the input and stops the event so the dropdown's own
        // Escape-to-close doesn't also fire.
        expect(build).toMatch(/e\.key === ['"]Escape['"][\s\S]{0,320}?cancelInlineCreate\(\)/);

        const submit = fnBody(picker, 'submitInlineCreate');
        // Empty and duplicate names are rejected (no create) and stay open.
        expect(submit).toMatch(/trimmed\.length === 0[\s\S]{0,60}?rejectInlineCreate\(\)/);
        expect(submit).toMatch(/indexOf\(trimmed\)\s*!==\s*-1[\s\S]{0,60}?rejectInlineCreate\(\)/);
        // Valid commit routes through the injected create flow, then refreshes
        // the dropdown + repaints counts so the new project shows as active.
        expect(submit).toMatch(/onCreateProjectNamed\(trimmed\)/);
        expect(submit).toMatch(/buildProjectPickerRows\(\)/);

        const reject = fnBody(picker, 'rejectInlineCreate');
        expect(reject).toMatch(/classList\.add\(['"]error['"]\)/);
    });

    it('cancelInlineCreate clears the input, hides the row, and is exposed on the public API', () => {
        const cancel = fnBody(picker, 'cancelInlineCreate');
        // No-op (returns false) when nothing is open; otherwise clears + hides.
        expect(cancel).toMatch(/if \(!inlineCreateOpen\) return false/);
        expect(cancel).toMatch(/inlineCreateInput\.value = ['"]['"]/);
        expect(cancel).toMatch(/classList\.remove\(['"]open['"]\)/);
        expect(cancel).toMatch(/return true/);
        // Exposed so main.js's Escape handler can give it priority.
        expect(picker).toMatch(/cancelInlineCreate:\s*cancelInlineCreate/);
    });

    it('closeProjectPicker cancels a half-typed inline create', () => {
        const body = fnBody(picker, 'closeProjectPicker');
        expect(body).toMatch(/cancelInlineCreate\(\)/);
    });

    it('main.js wires onCreateProjectNamed to the SAME #projButton create+select path', () => {
        // The picker is constructed with an onCreateProjectNamed callback bound
        // to createProjectByName (extracted to projectCreate.js), which drives
        // the #projButton row-build and a synthetic Enter commit (no parallel
        // create path).
        expect(main).toMatch(/onCreateProjectNamed:\s*createProjectByName/);
        const body = fnBody(projectCreate, 'createProjectByName');
        expect(body).toMatch(/projButton\.click\(\)/);
        expect(body).toMatch(/#projInput/);
        expect(body).toMatch(/KeyboardEvent\(['"]keydown['"][\s\S]{0,60}?Enter/);
        // The drawer is NOT opened — desktop names in the dropdown, not the sidebar.
        expect(body).not.toMatch(/openMobileDrawer/);
    });

    it('CSS styles the header add button with the purple accent', () => {
        expect(css).toMatch(/\.projectPickerAddBtn\s*\{[^}]*background:\s*var\(--accent-strong\)/);
    });

    it('CSS hides the inline create row by default and reveals it via .open', () => {
        expect(css).toMatch(/\.projectPickerCreateRow\s*\{[^}]*display:\s*none/);
        expect(css).toMatch(/\.projectPickerCreateRow\.open\s*\{[^}]*display:\s*flex/);
        // Confirm + button carries the purple accent; the input shows a red
        // border on validation reject; the input is 16px to avoid iOS zoom.
        expect(css).toMatch(/\.projectPickerCreateConfirm\s*\{[^}]*background:\s*var\(--accent-strong\)/);
        expect(css).toMatch(/\.projectPickerCreateInput\.error\s*\{[^}]*border-color:\s*#e5484d/);
        expect(css).toMatch(/\.projectPickerCreateInput\s*\{[^}]*font-size:\s*16px/);
    });

    it('(d) closes on outside click but ignores clicks on the pill itself', () => {
        // A document click listener closes the open dropdown when the click
        // lands outside both the dropdown and the pill (the pill toggles).
        expect(main).toMatch(/projectPickerDropdown\.contains\(e\.target\)/);
        expect(main).toMatch(/mobileProjHeader\.contains\(e\.target\)/);
    });

    it('(e) Escape cancels the inline create input first, else closes the dropdown', () => {
        // A keydown handler in main.js guarded on the open dropdown gives the
        // inline create input first claim on Escape (cancel + clear, dropdown
        // stays open), and only closes the dropdown when nothing is being typed.
        expect(main).toMatch(/e\.key !== ['"]Escape['"]/);
        expect(main).toMatch(
            /if \(projectPicker\.cancelInlineCreate\(\)\) return;[\s\S]{0,40}?projectPicker\.close\(\)/
        );
    });

    it('closes the dropdown when the viewport drops to mobile widths', () => {
        // A resize listener inside the picker factory dismisses the dropdown when
        // it would otherwise be stranded below the 1024px breakpoint.
        expect(picker).toMatch(/addEventListener\(['"]resize['"][\s\S]*?window\.innerWidth\s*<\s*1024[\s\S]*?closeProjectPicker\(\)/);
    });

    it('(g) CSS force-hides the dropdown below 1024px', () => {
        const mobile = css.slice(css.indexOf('@media (max-width: 1023px) {\n  #projectPickerDropdown'));
        expect(mobile.slice(0, 120)).toMatch(/#projectPickerDropdown\s*\{\s*display:\s*none\s*!important/);
    });

    it('(g) CSS default-hides the dropdown and reveals it via .open', () => {
        expect(css).toMatch(/#projectPickerDropdown\s*\{[^}]*display:\s*none/);
        expect(css).toMatch(/#projectPickerDropdown\.open\s*\{[^}]*display:\s*block/);
    });

    // Regression: the dropdown "only opens sometimes" race. activateProjectPicker
    // toggles at desktop (open ↔ close). The pill name (#mobileProjName) and the
    // ▾ indicator (#mobileProjChevron) carry their own click→activate handlers
    // AND are descendants of #mobileProjHeader, whose handler also activates. A
    // click on the name/chevron therefore fired the toggle twice (direct +
    // bubbled) — opening then immediately closing — while a click on the padding
    // fired once and opened. The fix: the header handler skips clicks that
    // originate on the name or the ▾ chevron so exactly one toggle runs per click.
    it('header handler skips name/chevron clicks to avoid the double-toggle', () => {
        // The name + ▾ chevron carry their own direct activate handlers, so the
        // header handler must exclude them (alongside the ‹ › carousel chevrons)
        // to keep exactly one toggle per click.
        expect(main).toMatch(
            /mobileProjHeader\.addEventListener\(['"]click['"][\s\S]{0,400}?closest\(['"]#mobileProjName, #mobileProjChevron['"]\)[\s\S]{0,80}?return/
        );
        // The per-element bindings the header handler defers to remain wired.
        expect(main).toMatch(/mobileProjName\.addEventListener\(\s*['"]click['"]\s*,\s*activateProjectPicker\s*\)/);
        expect(main).toMatch(/mobileProjChevron\.addEventListener\(\s*['"]click['"]\s*,\s*activateProjectPicker\s*\)/);
    });

    it('toggles open/closed so a second pill click dismisses the dropdown', () => {
        const body = fnBody(picker, 'toggleProjectPicker');
        expect(body).toMatch(/projectPickerIsOpen\(\)/);
        expect(body).toMatch(/closeProjectPicker\(\)/);
        expect(body).toMatch(/openProjectPicker\(\)/);
    });
});

// Bug symptom: a rename of the open project in this menu left the drawn rows
// with the old name, so a tick, a new task, a date or a delete made after it
// looked up a project that no longer exists and was dropped.
//
// The whole page is mounted here and a stand-in server records what is sent.
describe('renaming the open project in the menu', () => {
    const realInnerWidth = window.innerWidth;
    let server;
    let listLogic;

    function task(id, title, position, projectId) {
        return {
            id: id, project_id: projectId, title: title, description: null, due_date: null,
            priority: '2', position: position, completed: false, status: 'active',
            recurrence: null, entry_id: null, entry_reviewed_at: null, draft_seen_at: null,
            shipped_at: null, created_at: '2026-12-01T00:00:00Z',
        };
    }

    function project(id, name, position) {
        return {
            id: id, name: name, color: null, target_id: null, position: position,
            updated_at: '2026-12-01T00:00:00Z',
        };
    }

    async function answer(req) {
        if (req.table === 'todos') server.sent.push(req);
        if (req.table === 'projects') server.sentProjects.push(req);
        const table = server[req.table] || [];
        if (req.op === 'insert') table.push(Object.assign({ created_at: '2026-12-02T00:00:00Z' }, req.row));
        if (req.op === 'update') table.forEach((r) => { if (r.id === req.id) Object.assign(r, req.row); });
        if (req.op === 'delete') server[req.table] = table.filter((r) => r.id !== req.id);
        return { data: null, error: null };
    }

    function from(table) {
        const req = { table: table, op: 'select', row: null, id: null };
        const rows = () => JSON.parse(JSON.stringify(server[table] || []));
        const builder = {
            select: () => builder,
            in: () => builder,
            is: () => builder,
            limit: () => builder,
            order: () => builder,
            range: () => builder,
            then: (resolve, reject) => Promise.resolve({ data: rows(), error: null }).then(resolve, reject),
            insert: (r) => { req.op = 'insert'; req.row = r; return answer(req); },
            update: (r) => { req.op = 'update'; req.row = r; return builder; },
            delete: () => { req.op = 'delete'; return builder; },
            eq: (_col, value) => {
                if (req.op === 'select') return builder;
                req.id = value;
                return answer(req);
            },
        };
        return builder;
    }

    // Every row repeats the same ids. Browsers match a scoped `#id` against all of
    // them, jsdom only against the first; the attribute form does as browsers do.
    function matchRepeatedIds() {
        [Document.prototype, Element.prototype].forEach((proto) => {
            ['querySelector', 'querySelectorAll'].forEach((method) => {
                const real = proto[method];
                vi.spyOn(proto, method).mockImplementation(function(sel) {
                    return real.call(this, String(sel).replace(/#([A-Za-z][\w-]*)/g, '[id="$1"]'));
                });
            });
        });
    }

    function settle() {
        return new Promise((resolve) => { setTimeout(resolve, 20); });
    }

    function item(title, name) {
        return (listLogic.listItems(name || 'Renamed') || []).find((i) => i.tit === title);
    }

    function drawnRows() {
        return Array.from(document.querySelectorAll('#mainList #toDoChild'));
    }

    function part(title, selector) {
        return drawnRows().find((r) => r.__item.tit === title).querySelector(selector);
    }

    function newTaskField() {
        return document.querySelector('#mainList [data-original-blank="true"] #toDoInput');
    }

    function sentFor(id) {
        return server.sent.filter((req) => req.id === id);
    }

    function pressEnter(field) {
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }

    function menuIsOpen() {
        return document.getElementById('projectPickerDropdown').classList.contains('open');
    }

    async function rename(oldName, newName) {
        if (!menuIsOpen()) document.getElementById('mobileProjHeader').click();
        const row = document.querySelector('.projectPickerRow[data-project="' + oldName + '"]');
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        Array.from(document.querySelectorAll('#projRowContextMenu .projContextMenuItem'))
            .find((el) => el.textContent === 'Rename')
            .click();
        const input = row.querySelector('.projectPickerRenameInput');
        input.value = newName;
        pressEnter(input);
        await settle();
    }

    beforeAll(async () => {
        localStorage.setItem('todoapp_onboardingComplete', 'true');
        window.innerWidth = 1280;
        matchRepeatedIds();
        const client = await import('../src/supabaseClient.js');
        vi.spyOn(client.supabase.auth, 'getSession').mockImplementation(async () => (
            { data: { session: { user: { id: 'user-1' } } }, error: null }
        ));
        vi.spyOn(client.supabase, 'from').mockImplementation(from);
        ['warn', 'log', 'error'].forEach((level) => vi.spyOn(console, level).mockImplementation(() => {}));
        listLogic = (await import('../src/listLogic.js')).listLogic;
        const main = await import('../src/main.js');
        document.body.appendChild(main.component());
    });

    beforeEach(async () => {
        server = {
            projects: [project('proj-1', 'Open one', 0), project('proj-2', 'Other', 1)],
            todos: [
                task('a', 'Alpha', 1, 'proj-1'), task('b', 'Beta', 2, 'proj-1'),
                task('x', 'Xi', 1, 'proj-2'),
            ],
            sent: [],
            sentProjects: [],
        };
        await listLogic.hydrateFromSupabase();
        await settle();
        const first = document.querySelector('#projChild');
        if (!first.classList.contains('selectedProject')) first.click();
        await settle();
        expect(document.querySelector('.selectedProject #projInput').value).toBe('Open one');
        server.sent.length = 0;
        server.sentProjects.length = 0;
    });

    afterEach(() => {
        if (menuIsOpen()) document.getElementById('mobileProjHeader').click();
    });

    afterAll(() => {
        listLogic.flushPendingSave();
        vi.restoreAllMocks();
        window.innerWidth = realInnerWidth;
        document.body.innerHTML = '';
        localStorage.clear();
    });

    it('draws its tasks under the new name and keeps the menu open', async () => {
        await rename('Open one', 'Renamed');

        expect(drawnRows().map((r) => r.__item.tit)).toEqual(['', 'Alpha', 'Beta']);
        drawnRows().forEach((r) => expect(r.dataset.value).toBe('Renamed'));
        expect(menuIsOpen()).toBe(true);
        expect(document.querySelector('.projectPickerRow.active').dataset.project).toBe('Renamed');
        expect(document.getElementById('mobileProjName').textContent).toBe('Renamed');
    });

    it('saves a tick', async () => {
        await rename('Open one', 'Renamed');
        part('Alpha', '#checkToDo').click();
        await settle();

        expect(item('Alpha').completed).toBe(true);
        expect(sentFor('a').pop().row).toMatchObject({ completed: true, project_id: 'proj-1' });
    });

    it('saves a status', async () => {
        await rename('Open one', 'Renamed');
        part('Alpha', '.todoStatusLabel').click();
        document.querySelector('.todoStatusOption[data-status="in_progress"]').click();
        await settle();

        expect(item('Alpha').status).toBe('in_progress');
        expect(sentFor('a').pop().row.status).toBe('in_progress');
    });

    it('saves a new task', async () => {
        await rename('Open one', 'Renamed');
        const field = newTaskField();
        field.focus();
        field.value = 'Gamma';
        pressEnter(field);
        await settle();

        expect(item('Gamma')).toBeTruthy();
        const insert = server.sent.find((req) => req.op === 'insert');
        expect(insert.row).toMatchObject({ title: 'Gamma', project_id: 'proj-1' });
        // A task made here outlives the next test's sync.
        listLogic.removeToDoById(insert.row.id);
    });

    it('saves a due date', async () => {
        await rename('Open one', 'Renamed');
        part('Alpha', '#duePill').click();
        Array.from(document.querySelectorAll('.dueDay:not(.dueDay-neighbor)'))
            .find((cell) => cell.textContent === '20')
            .click();
        await settle();

        expect(item('Alpha').due).toBeTruthy();
        expect(sentFor('a').pop().row.due_date).toMatch(/20/);
    });

    it('saves an edited title', async () => {
        await rename('Open one', 'Renamed');
        const field = part('Alpha', '#toDoInput');
        field.focus();
        field.value = 'Alpha two';
        pressEnter(field);
        await settle();

        expect(item('Alpha two').id).toBe('a');
        expect(sentFor('a').pop().row.title).toBe('Alpha two');
    });

    it('deletes a task and leaves the others on screen', async () => {
        await rename('Open one', 'Renamed');
        part('Alpha', '#closeButtonToDo').click();
        document.getElementById('confirmModalConfirm').click();
        await settle();

        expect(item('Alpha')).toBeUndefined();
        expect(sentFor('a').map((req) => req.op)).toEqual(['delete']);
        expect(drawnRows().map((r) => r.__item.tit)).toEqual(['', 'Beta']);
    });

    it('keeps the open task, the text in the new-task field and the scroll position', async () => {
        const toDoRow = await import('../src/toDoRow.js');
        const row = drawnRows().find((r) => r.__item.id === 'b');
        toDoRow.openRowInDetailPane(row, row.querySelector('#descToggle'));
        newTaskField().value = 'Half typed';
        const list = document.getElementById('mainList');
        list.scrollTop = 300;

        await rename('Open one', 'Renamed');

        expect(toDoRow.getOpenDetailTodoId()).toBe('b');
        expect(newTaskField().value).toBe('Half typed');
        expect(list.scrollTop).toBe(300);
    });

    it('leaves the list alone when another project is renamed', async () => {
        const before = drawnRows();

        await rename('Other', 'Renamed');

        const after = drawnRows();
        expect(after.length).toBe(before.length);
        after.forEach((r, i) => expect(r).toBe(before[i]));
        expect(item('Xi')).toBeTruthy();
        expect(document.getElementById('mobileProjName').textContent).toBe('Open one');
        expect(menuIsOpen()).toBe(true);
    });

    // The side bar row used to keep the name from before the menu's rename. Its own
    // name field then put the old name back, or renamed a project that was gone.
    describe('and then using the name field in the side bar', () => {
        const sideBarFields = () => Array.from(document.querySelectorAll('#sideMa #projInput'));
        const fieldOf = (name) => sideBarFields().find((field) => field.value === name);
        const sentNames = () => server.sentProjects.map((req) => req.row.name);

        // Open the project from the side bar, then tap its name.
        async function editName(name) {
            const field = fieldOf(name);
            const row = field.closest('#projChild');
            if (!row.classList.contains('selectedProject')) row.click();
            await settle();
            row.click();
            expect(document.activeElement).toBe(field);
            return field;
        }

        async function leave(field, how) {
            if (how === 'Enter') pressEnter(field);
            else field.blur();
            await settle();
        }

        beforeEach(async () => {
            await rename('Other', 'Renamed');
            expect(sentNames()).toEqual(['Renamed']);
            server.sentProjects.length = 0;
        });

        describe.each(['Enter', 'blur'])('left with %s', (how) => {
            it.each(['Renamed', '', '  '])('keeps the new name when the field holds "%s"', async (left) => {
                const field = await editName('Renamed');
                field.value = left;
                await leave(field, how);

                expect(field.value).toBe('Renamed');
                expect(listLogic.listProjectsArray()).toEqual(['Open one', 'Renamed']);
                expect(sentNames()).toEqual([]);

                // The next tap still opens the project with its tasks.
                fieldOf('Open one').closest('#projChild').click();
                await settle();
                field.closest('#projChild').click();
                await settle();
                expect(drawnRows().map((r) => r.__item.tit)).toContain('Xi');
            });

            it('renames the project, with its tasks, and sends it once', async () => {
                const field = await editName('Renamed');
                field.value = 'Third';
                await leave(field, how);

                expect(field.value).toBe('Third');
                expect(listLogic.listProjectsArray()).toEqual(['Open one', 'Third']);
                expect(item('Xi', 'Third').id).toBe('x');
                expect(drawnRows().map((r) => r.__item.tit)).toContain('Xi');
                expect(server.sentProjects.map((req) => [req.id, req.row.name])).toEqual([['proj-2', 'Third']]);
            });

            it('leaves a new project that took the old name alone', async () => {
                document.getElementById('projButton').click();
                const made = sideBarFields().pop();
                made.value = 'Other';
                pressEnter(made);
                await settle();
                server.sentProjects.length = 0;

                const field = await editName('Renamed');
                field.value = 'Third';
                await leave(field, how);
                const names = listLogic.listProjectsArray();
                const sent = server.sentProjects.map((req) => [req.id, req.row.name]);
                // A project made here outlives the next test's sync.
                listLogic.removeProject('Other');
                await settle();

                expect(names).toEqual(['Open one', 'Third', 'Other']);
                expect(item('Xi', 'Third').id).toBe('x');
                expect(sent).toEqual([['proj-2', 'Third']]);
            });
        });

        it('keeps the new name when the Tab key passes over the field', async () => {
            const field = fieldOf('Renamed');
            field.focus();
            await settle();

            expect(field.value).toBe('Renamed');
            expect(listLogic.listProjectsArray()).toEqual(['Open one', 'Renamed']);
            expect(sentNames()).toEqual([]);
        });
    });
});
