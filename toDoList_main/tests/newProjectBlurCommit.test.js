import { vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const sent = vi.hoisted(() => []);

vi.mock('../src/supabaseClient.js', () => {
    const ok = () => Promise.resolve({ data: [], error: null });
    // Any call on a query returns the query; awaiting it gives an empty answer.
    const query = (table) => new Proxy({}, {
        get(_, method) {
            if (method === 'then') return (done, fail) => ok().then(done, fail);
            return (payload) => {
                if (['insert', 'upsert', 'update', 'delete'].includes(method)) sent.push({ table, method, payload });
                return query(table);
            };
        },
    });
    const channel = { on: () => channel, subscribe: () => channel };
    return {
        supabase: {
            auth: {
                getSession: () => Promise.resolve({ data: { session: { user: { id: 'user-1' } } } }),
                onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
            },
            from: query,
            channel: () => channel,
            removeChannel: () => {},
        },
    };
});

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Locks in the fix for the half-created new-project bug. When the user clicks
// the "+" button to add a project, types a name into the inline input, and
// then clicks away (instead of pressing Enter), the project should commit as
// if Enter were pressed. If the field is empty on blur the in-progress row
// should be discarded silently. The pre-existing bug left the row stranded:
// visible but never wired up via listLogic.addProject(), so clicking it back
// did nothing and the user could not recover without refreshing.
describe('new project commits or discards on blur', () => {
    const js = read('main.js');

    // Isolate the projButton click handler that creates the new-project row.
    // All assertions below run against this slice so they cannot false-match
    // against unrelated blur listeners elsewhere in main.js.
    function extractAddProjectClickHandler() {
        const marker = '// Click Listener: That adds new project element';
        const markerIdx = js.indexOf(marker);
        expect(markerIdx).toBeGreaterThan(-1);
        const handlerStart = js.indexOf('addEventListener("click"', markerIdx);
        expect(handlerStart).toBeGreaterThan(-1);
        const bodyStart = js.indexOf('{', handlerStart);
        let depth = 0;
        for (let i = bodyStart; i < js.length; i++) {
            const c = js[i];
            if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) return js.slice(bodyStart, i + 1);
            }
        }
        throw new Error('unterminated projButton click handler');
    }

    const rawBody = extractAddProjectClickHandler();
    const body = rawBody
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '');

    // Pull out the body of the blur listener registered on titleInput within
    // this click handler. Returns the text between the listener's outer
    // braces so individual assertions can scan only that block.
    function extractTitleInputBlurBody() {
        const re = /titleInput\.addEventListener\(\s*["']blur["']\s*,\s*function\s*\([^)]*\)\s*\{/g;
        const match = re.exec(body);
        if (!match) return null;
        const bodyStart = match.index + match[0].length - 1;
        let depth = 0;
        for (let i = bodyStart; i < body.length; i++) {
            const c = body[i];
            if (c === '{') depth++;
            else if (c === '}') {
                depth--;
                if (depth === 0) return body.slice(bodyStart + 1, i);
            }
        }
        throw new Error('unterminated titleInput blur listener');
    }

    it('registers a blur listener on the new-project titleInput', () => {
        const blurBody = extractTitleInputBlurBody();
        expect(blurBody).not.toBeNull();
    });

    it('removes the in-progress projChild from the DOM when blurred with an empty value', () => {
        const blurBody = extractTitleInputBlurBody();
        expect(blurBody).not.toBeNull();
        // Blur handler must reference both the empty-value check and the
        // DOM removal of the abandoned projChild row.
        expect(blurBody).toMatch(/projChild/);
        expect(blurBody).toMatch(/removeChild\(\s*projChild\s*\)|projChild\.remove\(\s*\)/);
    });

    it('restores the add-project button so the user can try again after a discard', () => {
        const blurBody = extractTitleInputBlurBody();
        expect(blurBody).not.toBeNull();
        // pointer-events must be re-enabled on projButton, otherwise the
        // sidebar "+" stays dead after an empty-name blur.
        expect(blurBody).toMatch(/projButton\.style\.pointerEvents\s*=\s*["']auto["']/);
    });

    it('commits the project on blur when the input has a non-empty value', () => {
        const blurBody = extractTitleInputBlurBody();
        expect(blurBody).not.toBeNull();
        // Commit path can either call listLogic.addProject directly or
        // re-dispatch the Enter keydown so the existing handler runs.
        const dispatchesEnter = /dispatchEvent\(\s*new KeyboardEvent\(\s*['"]keydown['"]\s*,\s*\{[^}]*key:\s*['"]Enter['"]/.test(blurBody);
        const callsAddProject = /listLogic\.addProject\(/.test(blurBody);
        expect(dispatchesEnter || callsAddProject).toBe(true);
    });

    it('guards against double-commit when Enter was the trigger for the blur', () => {
        const blurBody = extractTitleInputBlurBody();
        expect(blurBody).not.toBeNull();
        // The Enter keydown handler calls titleInput.blur() to lock the row,
        // which would re-enter the new commit path without a guard. The
        // handler must therefore consult some flag (e.g. committingViaEnter)
        // before attempting to commit again.
        const earlyReturn = /if\s*\([^)]*(committ|enter|skip|handled)[^)]*\)\s*\{[^}]*return/i.test(blurBody);
        expect(earlyReturn).toBe(true);
    });
});

// A new project refused for its taken name keeps its row, with the other project's
// name in red. Delete on that row used to ask for, and delete, the real project.
// The real page is mounted; rows are made with the real "+" button.
describe('Delete on a new project refused for its taken name', () => {
    // Every project row has its own #projInput. jsdom answers a scoped '#id' lookup
    // with the document's first match, where a browser stays in scope, so send those
    // through the attribute form.
    const scopedQuery = Element.prototype.querySelector;

    const $ = (id) => document.getElementById(id);
    const settle = () => new Promise((done) => setTimeout(done, 20));
    const rows = () => Array.from(document.querySelectorAll('#projChild'));
    const titlesIn = (name) => (listLogic.listItems(name) || []).map((item) => item.tit);
    const titlesOnScreen = () => Array.from(document.querySelectorAll('#toDoChild'), (row) => row.__item.tit);

    let listLogic;
    let refused;
    let id;

    // Make a project with the "+" button, leaving the field with Enter or by blur.
    function create(name, leave) {
        $('projButton').click();
        const field = rows().pop().querySelector('#projInput');
        field.value = name;
        if (leave === 'blur') field.blur();
        else field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return field;
    }

    function pickInMenu(row, label) {
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const items = Array.from(document.querySelectorAll('#projContextMenu [role="menuitem"]'));
        items.find((item) => item.textContent === label).click();
    }

    function pressDelete(row) {
        row.focus();
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    }

    const deleteBy = {
        'its menu': (row) => pickInMenu(row, 'Delete'),
        'the Delete key': pressDelete,
    };

    beforeAll(async () => {
        localStorage.setItem('todoapp_onboardingComplete', 'true');
        Element.prototype.querySelector = function(selector) {
            return scopedQuery.call(this, selector.replace(/^#([\w-]+)$/, '[id="$1"]'));
        };
        ({ listLogic } = await import('../src/listLogic.js'));
        const main = await import('../src/main.js');
        document.body.appendChild(main.component());
    });

    afterAll(() => {
        Element.prototype.querySelector = scopedQuery;
    });

    beforeEach(async () => {
        listLogic._reset();
        $('sideMa').replaceChildren();
        $('mainList').replaceChildren();
        $('projButton').style.pointerEvents = 'auto';
        create('Groceries');
        listLogic.addToDo('Groceries', 'Milk');
        create('Other');
        listLogic.addToDo('Other', 'theirs');
        rows()[0].click();
        await settle();
        id = listLogic.getProjectId('Groceries');
        sent.length = 0;
    });

    afterEach(() => {
        const dialog = $('confirmModalCancel');
        if (dialog) dialog.click();
    });

    async function expectOnlyTheRowGone() {
        await settle();
        expect($('confirmModal')).toBeNull();
        expect(refused.isConnected).toBe(false);
        expect(rows().map((row) => row.querySelector('#projInput').value)).toEqual(['Groceries', 'Other']);
        expect(listLogic.listProjectsArray()).toEqual(['Groceries', 'Other']);
        expect(listLogic.getProjectId('Groceries')).toBe(id);
        expect(titlesIn('Groceries')).toContain('Milk');
        expect(sent).toEqual([]);
        // The open project is still the open one.
        expect(rows()[0].classList.contains('selectedProject')).toBe(true);
        expect(titlesOnScreen()).toContain('Milk');
        // "+" is awake and makes a project again.
        expect($('projButton').style.pointerEvents).toBe('auto');
        create('Chores');
        expect(listLogic.listProjectsArray()).toEqual(['Groceries', 'Other', 'Chores']);
    }

    describe.each(Object.keys(deleteBy))('by %s', (way) => {
        it.each([
            ['Groceries', 'Enter'], ['Groceries', 'blur'], [' Groceries ', 'Enter'],
        ])('takes only its row away when "%s" was left with %s', async (name, leave) => {
            refused = create(name, leave).closest('#projChild');
            expect(refused.querySelector('#projInput').style.color).toBe('red');
            expect($('projButton').style.pointerEvents).toBe('none');
            deleteBy[way](refused);
            await expectOnlyTheRowGone();
        });

        it('asks for the new project once it got a free name', async () => {
            const field = create('Groceries');
            refused = field.closest('#projChild');
            field.focus();
            field.value = 'Chores';
            field.blur();
            deleteBy[way](refused);
            expect($('confirmModal').textContent).toContain('Delete project "Chores"?');
            $('confirmModalConfirm').click();
            await settle();
            expect(refused.isConnected).toBe(false);
            expect(listLogic.listProjectsArray()).toEqual(['Groceries', 'Other']);
            expect(titlesIn('Groceries')).toContain('Milk');
        });
    });

    it('takes only its row away after Edit was picked in its menu', async () => {
        refused = create('Groceries').closest('#projChild');
        pickInMenu(refused, 'Edit');
        expect(document.activeElement).toBe(refused.querySelector('#projInput'));
        deleteBy['its menu'](refused);
        await expectOnlyTheRowGone();
    });
});
