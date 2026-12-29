// .github/scripts/merge-gate.cjs — the script claude-run.yml's gate job runs to
// decide whether a run's pull request may merge without a person. The rules are
// tested directly against the repo's own rules file; the job itself (`run`)
// takes its network, clock and file reads as deps, so it is driven here against
// a fake GitHub and never touches the real one.
import fs from 'fs';
import path from 'path';
import gate from '../../.github/scripts/merge-gate.cjs';

const {
    globToRegExp,
    matchesAny,
    normalizeRules,
    entryFiles,
    hasVerifyLine,
    backlogChangeProblem,
    judgeChange,
    checksState,
    decide,
    buildComment,
    run,
} = gate;

// The rules this repo ships, so a change to the file that loosens a rule the
// tests below rely on shows up here.
const RULES_TEXT = fs.readFileSync(path.resolve(__dirname, '../../.github/merge-gate.json'), 'utf8');
const RULES = normalizeRules(JSON.parse(RULES_TEXT));

const ID = 'bbbbbbbb-0000-4000-8000-000000000002';
const REPO = 'someone/some_repo';
const TITLE = '- [ ] **[MEDIUM]** Fix the drawer count';
const ENTRY = [
    TITLE,
    '  - Type: bug',
    '  - Description: The count is off by one.',
    '  - File: `toDoList_main/src/drawerRows.js`, `toDoList_main/src/footerCounts.js`',
    '  <!-- id: ' + ID + ' -->',
].join('\n');
const STYLE = 'toDoList_main/src/style.css';
const VERIFY_ENTRY = ENTRY + '\n  - Verify: 390x844 → /';
const STYLE_ENTRY = ENTRY.replace('`toDoList_main/src/footerCounts.js`', '`' + STYLE + '`');
// The same entry with more files on its File line.
const naming = (...paths) => ENTRY.replace(/(- File: .*)/, '$1' + paths.map((p) => ', `' + p + '`').join(''));
const BACKLOG = ['# TODO LIST', '', ENTRY, ''].join('\n');

const TICK_PATCH = [
    '@@ -3,1 +3,1 @@',
    '-' + TITLE,
    '+- [x] **[MEDIUM]** Fix the drawer count — Completed: 2026-12-26',
].join('\n');

function file(name, extra) {
    return Object.assign({ filename: name, status: 'modified', additions: 10, deletions: 2 }, extra || {});
}
const TICK = file('TODO.md', { additions: 1, deletions: 1, patch: TICK_PATCH });
const SRC = file('toDoList_main/src/drawerRows.js');
const TEST = file('toDoList_main/tests/drawerRows.test.js', { status: 'added', additions: 400, deletions: 0 });

describe('globs', () => {
    it('lets ** cross folders and * stay inside one', () => {
        expect(globToRegExp('.github/**').test('.github/workflows/claude-run.yml')).toBe(true);
        expect(globToRegExp('toDoList_main/tests/**').test('toDoList_main/tests/a/b.test.js')).toBe(true);
        expect(globToRegExp('src/*.js').test('src/a/b.js')).toBe(false);
        expect(globToRegExp('src/*.js').test('src/a.js')).toBe(true);
    });
    it('matches a leading **/ at the repo root too', () => {
        expect(matchesAny('package.json', ['**/package.json'])).toBe(true);
        expect(matchesAny('toDoList_main/package.json', ['**/package.json'])).toBe(true);
        expect(matchesAny('toDoList_main/src/package.json.js', ['**/package.json'])).toBe(false);
    });
    it('treats a dot as a dot', () => {
        expect(matchesAny('CLAUDExmd', ['CLAUDE.md'])).toBe(false);
    });
});

describe('the entry', () => {
    it('reads the backticked paths of the File line', () => {
        expect(entryFiles(ENTRY)).toEqual(['toDoList_main/src/drawerRows.js', 'toDoList_main/src/footerCounts.js']);
    });
    it('reads a File line with no backticks by its commas', () => {
        expect(entryFiles('- [ ] x\n  - File: a/b.js, ./c/d.js')).toEqual(['a/b.js', 'c/d.js']);
    });
    it('names no files when there is no File line', () => {
        expect(entryFiles('- [ ] x\n  - Type: bug')).toEqual([]);
    });
    it('sees a Verify line', () => {
        expect(hasVerifyLine(ENTRY)).toBe(false);
        expect(hasVerifyLine(ENTRY + '\n  - Verify: 390x844 → /')).toBe(true);
    });
});

describe('the backlog file change', () => {
    it('accepts the tick the routine makes', () => {
        expect(backlogChangeProblem(TICK_PATCH, ENTRY)).toBe('');
    });
    it('accepts a tick with no completion note', () => {
        const patch = ['@@ -3 +3 @@', '-' + TITLE, '+- [x] **[MEDIUM]** Fix the drawer count'].join('\n');
        expect(backlogChangeProblem(patch, ENTRY)).toBe('');
    });
    it('refuses a second changed line', () => {
        const patch = TICK_PATCH + '\n+  - Unattended: yes';
        expect(backlogChangeProblem(patch, ENTRY)).toContain('more than this entry');
    });
    it('refuses a tick of another entry', () => {
        const patch = ['@@ -9 +9 @@', '-- [ ] **[LOW]** Something else', '+- [x] **[LOW]** Something else'].join('\n');
        expect(backlogChangeProblem(patch, ENTRY)).toContain('not this entry');
    });
    it('refuses a reworded title', () => {
        const patch = ['@@ -3 +3 @@', '-' + TITLE, '+- [x] **[MEDIUM]** Fix the drawer count and more'].join('\n');
        expect(backlogChangeProblem(patch, ENTRY)).toContain('more than a completion date');
    });
    it('refuses a change it cannot read', () => {
        expect(backlogChangeProblem(undefined, ENTRY)).toContain('could not be read');
    });

    // Some runs write the completion date on a line of its own, as the entry
    // format in CLAUDE.md shows it, instead of at the end of the ticked title.
    describe('with the completion date on its own line', () => {
        const LINES = ENTRY.split('\n');
        const MARKER = ' ' + LINES[4];
        const FILE_LINE = ' ' + LINES[3];
        const DATE = '+  - Completed: 2026-12-29';
        const TICKED = ['@@ -3,5 +3,6 @@', '-' + TITLE, '+' + TITLE.replace('[ ]', '[x]')];
        const problem = (lines) => backlogChangeProblem(lines.join('\n'), ENTRY);

        it('accepts one date right above the entry\'s marker, with or without the pull request', () => {
            expect(problem([...TICKED, FILE_LINE, DATE, MARKER])).toBe('');
            expect(problem([...TICKED, FILE_LINE, DATE + ' (PR #67)', MARKER])).toBe('');
        });
        it('accepts it in a part of the diff of its own, as a long entry gives it', () => {
            expect(problem([...TICKED, '   - Type: bug', '@@ -20,2 +20,3 @@', FILE_LINE, DATE, MARKER])).toBe('');
        });
        it('passes a whole change that carries it', () => {
            const patch = [...TICKED, FILE_LINE, DATE, MARKER].join('\n');
            expect(judgeChange(ENTRY, [SRC, TEST, file('TODO.md', { patch })], RULES).reasons).toEqual([]);
        });
        it('refuses a second date line', () => {
            expect(problem([...TICKED, FILE_LINE, DATE, DATE, MARKER])).toContain('more than this entry');
        });
        it('refuses anything but the date on it', () => {
            [' and more', ' (PR 67)', ' '].forEach((extra) => {
                expect(problem([...TICKED, FILE_LINE, DATE + extra, MARKER])).toContain('more than this entry');
            });
            ['+  - Completed: yesterday', '+- Completed: 2026-12-29', '+  - Unattended: yes'].forEach((line) => {
                expect(problem([...TICKED, FILE_LINE, line, MARKER])).toContain('more than this entry');
            });
        });
        it('refuses it anywhere but right above this entry\'s marker', () => {
            const other = MARKER.replace(ID, 'cccccccc-0000-4000-8000-000000000003');
            expect(problem([...TICKED, DATE, FILE_LINE, MARKER])).toContain('more than this entry');
            expect(problem([...TICKED, FILE_LINE, MARKER, DATE])).toContain('more than this entry');
            expect(problem([...TICKED, FILE_LINE, DATE, other])).toContain('more than this entry');
        });
        it('refuses it without the tick', () => {
            expect(problem(['@@ -6,2 +6,3 @@', FILE_LINE, DATE, MARKER])).toContain('more than this entry');
        });
    });
});

describe('judgeChange with this repo\'s rules', () => {
    it('passes a small change to a named file with its test and the tick', () => {
        const out = judgeChange(ENTRY, [SRC, TEST, TICK], RULES);
        expect(out.reasons).toEqual([]);
        expect(out.facts).toEqual({ sourceFiles: 1, changedLines: 12, files: 3, limitsLifted: false });
    });
    it('does not count tests, the changelog or the code map', () => {
        const out = judgeChange(ENTRY, [
            SRC, TEST, TICK,
            file('toDoList_main/src/changelog.js', { additions: 500 }),
            file('toDoList_main/codemap.json', { additions: 500 }),
        ], RULES);
        expect(out.reasons).toEqual([]);
        expect(out.facts.changedLines).toBe(12);
    });
    it('holds a file the entry did not name', () => {
        const out = judgeChange(ENTRY, [SRC, file('toDoList_main/src/toDoRow.js'), TICK], RULES);
        expect(out.reasons).toEqual(['`toDoList_main/src/toDoRow.js` is not a file the entry named']);
    });
    it('holds every never-list file, named by the entry or not', () => {
        const never = [
            '.github/workflows/claude-run.yml',
            '.github/merge-gate.json',
            '.github/scripts/merge-gate.cjs',
            '.claude/routine.md',
            'CLAUDE.md',
            'toDoList_main/package.json',
            'toDoList_main/package-lock.json',
            'toDoList_main/webpack.config.js',
            'toDoList_main/.babelrc',
            'toDoList_main/wrangler.jsonc',
            'toDoList_main/src/auth.js',
            'toDoList_main/src/supabaseClient.js',
            'toDoList_main/src/appLock.js',
            'toDoList_main/src/migration.js',
            'toDoList_main/src/exportImport.js',
            'toDoList_main/src/jsonImportExport.js',
            'toDoList_main/src/sw.js',
        ];
        never.forEach((p) => {
            const entry = ENTRY.replace('`toDoList_main/src/footerCounts.js`', '`' + p + '`');
            const out = judgeChange(entry, [file(p), TICK], RULES);
            expect(out.reasons).toEqual(['`' + p + '` is on the never list']);
        });
    });
    it('holds a never-list file that was moved away', () => {
        const moved = file('toDoList_main/src/drawerRows.js', { status: 'renamed', previous_filename: 'toDoList_main/src/auth.js' });
        expect(judgeChange(ENTRY, [moved, TICK], RULES).reasons).toEqual(['`toDoList_main/src/drawerRows.js` is on the never list']);
    });
    it('holds a moved file, named by the entry or not', () => {
        const moved = file('toDoList_main/src/footerCounts.js', { status: 'renamed', previous_filename: 'toDoList_main/src/old.js' });
        expect(judgeChange(ENTRY, [moved, TICK], RULES).reasons).toEqual(['`toDoList_main/src/footerCounts.js` is moved or copied']);
        const both = naming('toDoList_main/src/old.js');
        const away = file('toDoList_main/src/drawerRows.js', { status: 'renamed', previous_filename: 'toDoList_main/src/old.js' });
        expect(judgeChange(both, [away, TICK], RULES).reasons).toEqual(['`toDoList_main/src/drawerRows.js` is moved or copied']);
    });
    it('holds a file outside the app\'s folders', () => {
        ['onboarding.md', 'docs/README.md', 'toDoList_main/README.md'].forEach((p) => {
            expect(judgeChange(naming(p), [file(p), TICK], RULES).reasons).toEqual([
                '`' + p + '` is outside the folders a run may change alone',
            ]);
        });
    });

    describe('a deleted file', () => {
        const SRC_GONE = 'toDoList_main/src/ideasView.js';
        const TEST_GONE = 'toDoList_main/tests/ideasView.test.js';
        const gone = (p, extra) => file(p, Object.assign({ status: 'removed', additions: 0, deletions: 40 }, extra || {}));

        it('passes when the entry named it, source or test', () => {
            const out = judgeChange(naming(SRC_GONE, TEST_GONE), [gone(SRC_GONE), gone(TEST_GONE), TICK], RULES);
            expect(out.reasons).toEqual([]);
            expect(out.facts).toEqual({ sourceFiles: 1, changedLines: 40, files: 3, limitsLifted: false });
        });
        it('holds when the entry did not name it, a test or a bookkeeping file too', () => {
            [SRC_GONE, TEST_GONE, 'toDoList_main/codemap.json'].forEach((p) => {
                expect(judgeChange(ENTRY, [SRC, gone(p), TICK], RULES).reasons).toEqual([
                    '`' + p + '` is deleted',
                ]);
            });
        });
        it('is not named by its folder or by a glob', () => {
            ['toDoList_main/tests/', 'toDoList_main/tests/**'].forEach((p) => {
                expect(judgeChange(naming(p), [gone(TEST_GONE), TICK], RULES).reasons).toEqual([
                    '`' + TEST_GONE + '` is deleted',
                ]);
            });
        });
        it('still holds on the never list, named or not', () => {
            const p = 'toDoList_main/src/auth.js';
            [ENTRY, naming(p)].forEach((entry) => {
                expect(judgeChange(entry, [gone(p), TICK], RULES).reasons).toEqual(['`' + p + '` is on the never list']);
            });
        });
        it('still holds outside the app\'s folders, and as the backlog file', () => {
            expect(judgeChange(naming('onboarding.md'), [gone('onboarding.md'), TICK], RULES).reasons).toEqual([
                '`onboarding.md` is outside the folders a run may change alone',
            ]);
            expect(judgeChange(naming('TODO.md'), [SRC, gone('TODO.md', { patch: TICK_PATCH })], RULES).reasons).toContain('`TODO.md` is deleted');
        });
        it('counts toward the size limits', () => {
            expect(judgeChange(naming(SRC_GONE), [gone(SRC_GONE, { deletions: 301 }), TICK], RULES).reasons).toEqual([
                '301 lines change outside tests, and the limit is 300',
            ]);
        });
        it('holds, named or not, where a rules file does not let one through', () => {
            [undefined, 'yes', false].forEach((value) => {
                const raw = JSON.parse(RULES_TEXT);
                raw.allow_named_deletions = value;
                expect(judgeChange(naming(SRC_GONE), [gone(SRC_GONE), TICK], raw).reasons).toEqual(['`' + SRC_GONE + '` is deleted']);
            });
        });
    });

    describe('the README', () => {
        it('may be edited when the entry named it', () => {
            expect(judgeChange(naming('README.md'), [SRC, file('README.md'), TICK], RULES).reasons).toEqual([]);
        });
        it('holds when the entry did not name it', () => {
            expect(judgeChange(ENTRY, [SRC, file('README.md'), TICK], RULES).reasons).toEqual([
                '`README.md` is not a file the entry named',
            ]);
        });
        it('holds when it is deleted or moved, named or not', () => {
            [ENTRY, naming('README.md')].forEach((entry) => {
                expect(judgeChange(entry, [SRC, file('README.md', { status: 'removed' }), TICK], RULES).reasons).toEqual(['`README.md` is deleted']);
            });
            const moved = file('README.md', { status: 'renamed', previous_filename: 'toDoList_main/src/old.js' });
            expect(judgeChange(naming('README.md'), [moved, TICK], RULES).reasons).toEqual(['`README.md` is moved or copied']);
        });
        it('holds, named or not, where a rules file does not list it', () => {
            const raw = JSON.parse(RULES_TEXT);
            delete raw.allowed_files;
            expect(judgeChange(naming('README.md'), [file('README.md'), TICK], raw).reasons).toEqual([
                '`README.md` is outside the folders a run may change alone',
            ]);
        });
    });
    it('lets a visual change through: a Verify line, a stylesheet the entry named', () => {
        expect(judgeChange(VERIFY_ENTRY, [SRC, TICK], RULES).reasons).toEqual([]);
        expect(judgeChange(STYLE_ENTRY, [file(STYLE), TICK], RULES).reasons).toEqual([]);
    });
    it('still holds a visual file the entry did not name', () => {
        expect(judgeChange(ENTRY, [SRC, file(STYLE), TICK], RULES).reasons).toEqual([
            '`toDoList_main/src/style.css` is not a file the entry named',
        ]);
    });
    it('still holds the two page files that do more than look: the start-up page and the install settings', () => {
        ['toDoList_main/src/template.html', 'toDoList_main/src/manifest.webmanifest'].forEach((p) => {
            const entry = VERIFY_ENTRY.replace('`toDoList_main/src/footerCounts.js`', '`' + p + '`');
            expect(judgeChange(entry, [file(p), TICK], RULES).reasons).toEqual(['`' + p + '` is on the never list']);
        });
    });
    it('holds anything visual where a rules file does not say to let it through', () => {
        const raw = JSON.parse(RULES_TEXT);
        raw.visual = { files: raw.visual.files };
        const verify = judgeChange(VERIFY_ENTRY, [SRC, TICK], raw);
        expect(verify.reasons).toEqual(['the entry has a Verify line, so it changes something you look at']);
        expect(judgeChange(STYLE_ENTRY, [file(STYLE), TICK], raw).reasons).toEqual([
            '`toDoList_main/src/style.css` is a file you look at',
        ]);
        const big = file('toDoList_main/src/drawerRows.js', { additions: 301, deletions: 0 });
        expect(judgeChange(VERIFY_ENTRY, [big, TICK], raw).reasons).toContain('301 lines change outside tests, and the limit is 300');
    });
    it('puts no size limit on a visual entry, and keeps it on any other', () => {
        const names = [1, 2, 3, 4, 5, 6, 7].map((n) => 'toDoList_main/src/f' + n + '.js');
        const files = names.map((n) => file(n, { additions: 100, deletions: 0 })).concat([TICK]);
        const plain = ENTRY.replace(/- File: .*/, '- File: ' + names.map((n) => '`' + n + '`').join(', '));
        expect(judgeChange(plain, files, RULES).reasons).toEqual([
            '7 source files change, and the limit is 6',
            '700 lines change outside tests, and the limit is 300',
        ]);
        const visual = judgeChange(plain + '\n  - Verify: 390x844 → /', files, RULES);
        expect(visual.reasons).toEqual([]);
        expect(visual.facts.limitsLifted).toBe(true);
        expect(judgeChange(VERIFY_ENTRY, [SRC, TICK], RULES).facts.limitsLifted).toBe(false);
    });
    it('does not let a run lift the limit by changing a stylesheet its entry did not name', () => {
        const big = file('toDoList_main/src/drawerRows.js', { additions: 301, deletions: 0 });
        expect(judgeChange(ENTRY, [big, file(STYLE), TICK], RULES).reasons).toEqual([
            '`toDoList_main/src/style.css` is not a file the entry named',
            '301 lines change outside tests, and the limit is 300',
        ]);
    });
    it('holds more than 6 source files', () => {
        const names = [1, 2, 3, 4, 5, 6, 7].map((n) => 'toDoList_main/src/f' + n + '.js');
        const entry = ENTRY.replace(/- File: .*/, '- File: ' + names.map((n) => '`' + n + '`').join(', '));
        const out = judgeChange(entry, names.map((n) => file(n, { additions: 1, deletions: 0 })).concat([TICK]), RULES);
        expect(out.reasons).toEqual(['7 source files change, and the limit is 6']);
        expect(judgeChange(entry, names.slice(0, 6).map((n) => file(n, { additions: 1, deletions: 0 })).concat([TICK]), RULES).reasons).toEqual([]);
    });
    it('holds more than 300 changed lines outside tests', () => {
        const big = file('toDoList_main/src/drawerRows.js', { additions: 250, deletions: 51 });
        expect(judgeChange(ENTRY, [big, TICK], RULES).reasons).toEqual(['301 lines change outside tests, and the limit is 300']);
        const edge = file('toDoList_main/src/drawerRows.js', { additions: 250, deletions: 50 });
        expect(judgeChange(ENTRY, [edge, TICK], RULES).reasons).toEqual([]);
    });
    it('holds a pull request that does not tick the entry, or changes nothing', () => {
        expect(judgeChange(ENTRY, [SRC], RULES).reasons).toEqual(['the entry is not ticked in this pull request']);
        expect(judgeChange(ENTRY, [], RULES).reasons).toEqual(['the pull request changes no files']);
    });
    it('holds a backlog change that adds an Unattended line', () => {
        const patch = TICK_PATCH + '\n+  - Unattended: yes';
        const out = judgeChange(ENTRY, [SRC, file('TODO.md', { patch })], RULES);
        expect(out.reasons).toEqual(['the backlog file changes by more than this entry\'s tick']);
    });
    it('holds everything when a rules file sets no limits', () => {
        const out = judgeChange(ENTRY, [SRC, TICK], normalizeRules({ allowed_roots: ['toDoList_main/src/'] }));
        expect(out.reasons.length).toBe(2);
    });
    it('reads a rules file handed over raw the same way', () => {
        const raw = JSON.parse(RULES_TEXT);
        const big = file('toDoList_main/src/drawerRows.js', { additions: 301, deletions: 0 });
        expect(judgeChange(ENTRY, [big, TICK], raw).reasons).toEqual(['301 lines change outside tests, and the limit is 300']);
        expect(judgeChange(ENTRY, [SRC, TICK], { never: [] }).reasons).toEqual([
            '`toDoList_main/src/drawerRows.js` is outside the folders a run may change alone',
        ]);
    });
    it('holds the first five runs when the rules file does not say how many', () => {
        expect(normalizeRules({}).holdFirst).toBe(5);
        expect(normalizeRules({ hold_first: 0 }).holdFirst).toBe(0);
        expect(RULES.holdFirst).toBe(5);
    });
});

describe('checksState', () => {
    const ok = { id: 1, name: 'test', status: 'completed', conclusion: 'success' };
    it('is green when the required check passed and the rest were skipped', () => {
        expect(checksState([ok, { id: 2, name: 'claude-explain', status: 'completed', conclusion: 'skipped' }], ['test']).state).toBe('green');
    });
    it('is pending while the required check is missing or running', () => {
        expect(checksState([], ['test'])).toEqual({ state: 'pending', names: ['test'] });
        expect(checksState([{ id: 1, name: 'test', status: 'in_progress', conclusion: null }], ['test']).state).toBe('pending');
    });
    it('fails on any failed check, required or not', () => {
        expect(checksState([ok, { id: 2, name: 'other', status: 'completed', conclusion: 'failure' }], ['test'])).toEqual({ state: 'failed', names: ['other'] });
        expect(checksState([{ id: 1, name: 'test', status: 'completed', conclusion: 'cancelled' }], ['test']).state).toBe('failed');
    });
    it('fails a required check that was only skipped', () => {
        expect(checksState([{ id: 1, name: 'test', status: 'completed', conclusion: 'skipped' }], ['test'])).toEqual({ state: 'failed', names: ['test'] });
    });
    it('goes by the newest run of a name', () => {
        const rerun = { id: 9, name: 'test', status: 'completed', conclusion: 'success' };
        const first = { id: 3, name: 'test', status: 'completed', conclusion: 'failure' };
        expect(checksState([first, rerun], ['test']).state).toBe('green');
    });
});

describe('decide', () => {
    const pass = { reasons: [], mode: 'merge', autoMerge: 'true', judgedBefore: 5, holdFirst: 5 };
    it('merges only in merge mode, past the first runs, on a run not held', () => {
        expect(decide(pass)).toEqual({ action: 'merge', why: '' });
        expect(decide(Object.assign({}, pass, { mode: 'report' }))).toEqual({ action: 'would-merge', why: 'report' });
        expect(decide(Object.assign({}, pass, { judgedBefore: 4 }))).toEqual({ action: 'would-merge', why: 'first-runs' });
        expect(decide(Object.assign({}, pass, { autoMerge: 'false' }))).toEqual({ action: 'would-merge', why: 'held-run' });
    });
    it('holds whenever a rule is broken', () => {
        expect(decide(Object.assign({}, pass, { reasons: ['x'] })).action).toBe('hold');
    });
});

describe('buildComment', () => {
    it('says which of the first runs this is', () => {
        const body = buildComment({ action: 'would-merge', why: 'first-runs', judgedBefore: 2, holdFirst: 5, facts: { sourceFiles: 1, changedLines: 12, files: 3 }, checks: 'green' });
        expect(body).toContain('would merge');
        expect(body).toContain('gated run 3 of the first 5');
        expect(body).toContain('1 source file and 12 changed lines outside tests, of 3 files in all');
    });
    it('lists why a pull request is held', () => {
        const body = buildComment({ action: 'hold', reasons: ['`a.js` is on the never list'], facts: {}, checks: 'green' });
        expect(body).toContain('**Merge gate: held.**');
        expect(body).toContain('- `a.js` is on the never list.');
    });
    it('never mentions the assistant by handle, which would wake another workflow', () => {
        const body = buildComment({ action: 'merge', facts: {}, checks: 'green', started: ['deploy.yml'] });
        expect(body.indexOf('@')).toBe(-1);
        expect(body).toContain('Started after the merge: deploy.yml.');
    });
});

// ── The job, against a fake GitHub ───────────────────────────────────

function fakeGitHub(over) {
    const o = over || {};
    const calls = [];
    const pr = Object.assign({
        number: 77,
        state: 'open',
        draft: false,
        mergeable: true,
        created_at: '2026-12-26T12:10:00Z',
        body: 'Does the thing.\n\n<!-- id: ' + ID + ' -->',
        head: { ref: 'claude/fix-drawer-count', sha: 'abc123', repo: { full_name: REPO } },
    }, o.pr || {});
    const files = o.files || [SRC, TEST, TICK];
    const checkRuns = o.checkRuns || [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }];
    const labelled = o.labelled || [];
    function answer(status, data) {
        return { status: status, text: async () => (data === undefined ? '' : JSON.stringify(data)) };
    }
    async function fetch(url, init) {
        const u = url.replace('https://api.github.com', '');
        const method = init.method;
        calls.push({ method: method, path: u, body: init.body ? JSON.parse(init.body) : null });
        if (method === 'GET' && u.indexOf('/actions/runs/555') !== -1) return answer(200, { created_at: '2026-12-26T12:00:00Z' });
        if (method === 'GET' && u.indexOf('/pulls?state=open') !== -1) return answer(200, o.open || [pr]);
        if (method === 'GET' && u.indexOf('/pulls/77/files') !== -1) return answer(200, files);
        if (method === 'GET' && u.indexOf('/check-runs') !== -1) return answer(200, { check_runs: checkRuns });
        if (method === 'GET' && u.indexOf('/pulls/77') !== -1) return answer(200, pr);
        if (method === 'GET' && u.indexOf('/issues?state=all') !== -1) return answer(200, labelled);
        if (method === 'PUT' && u.indexOf('/pulls/77/merge') !== -1) return answer(o.mergeStatus || 200, { merged: true });
        if (method === 'DELETE') return answer(204);
        if (method === 'POST' && u.indexOf('/dispatches') !== -1) return answer(204);
        if (method === 'POST' && u.indexOf('/comments') !== -1) return answer(201, {});
        if (method === 'POST' && u.indexOf('/labels') !== -1) return answer(200, []);
        if (method === 'POST' && u.indexOf('/requested_reviewers') !== -1) return answer(201, {});
        return answer(404, { message: 'not faked' });
    }
    return { fetch: fetch, calls: calls };
}

function makeDeps(gh, env, filesOnDisk) {
    let clock = 0;
    const disk = Object.assign({ '.github/merge-gate.json': RULES_TEXT, 'TODO.md': BACKLOG }, filesOnDisk || {});
    return {
        env: Object.assign({
            GITHUB_REPOSITORY: REPO,
            GH_TOKEN: 't',
            ENTRY_ID: ID,
            GATE: 'merge',
            AUTO_MERGE: 'true',
            RUN_ID: '555',
            DEFAULT_BRANCH: 'main',
        }, env || {}),
        fetch: gh.fetch,
        sleep: async (ms) => { clock += ms; },
        now: () => clock,
        readFile: (p) => {
            if (disk[p] === undefined || disk[p] === null) throw new Error('no such file ' + p);
            return disk[p];
        },
    };
}

function did(gh, method, part) {
    return gh.calls.filter((c) => c.method === method && c.path.indexOf(part) !== -1);
}
const FIVE = [1, 2, 3, 4, 5].map((n) => ({ number: n, pull_request: {} }));

describe('run', () => {
    it('merges a passing pull request past the first five, then starts Deploy', async () => {
        const gh = fakeGitHub({ labelled: FIVE });
        expect(await run(makeDeps(gh))).toBe(0);
        const merge = did(gh, 'PUT', '/pulls/77/merge');
        expect(merge.length).toBe(1);
        expect(merge[0].body).toEqual({ merge_method: 'merge', sha: 'abc123' });
        expect(did(gh, 'DELETE', '/git/refs/heads/claude/fix-drawer-count').length).toBe(1);
        expect(did(gh, 'POST', '/actions/workflows/deploy.yml/dispatches')[0].body).toEqual({ ref: 'main' });
        expect(did(gh, 'POST', '/issues/77/comments')[0].body.body).toContain('Merge gate: merged');
        expect(did(gh, 'POST', '/requested_reviewers').length).toBe(0);
    });
    it('holds the first five gated runs, saying what it would have done, and asks for a review', async () => {
        const gh = fakeGitHub({ labelled: FIVE.slice(0, 2) });
        await run(makeDeps(gh));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        const body = did(gh, 'POST', '/issues/77/comments')[0].body.body;
        expect(body).toContain('would merge');
        expect(body).toContain('gated run 3 of the first 5');
        expect(did(gh, 'POST', '/issues/77/labels')[0].body).toEqual({ labels: ['merge-gate'] });
        expect(did(gh, 'POST', '/requested_reviewers')[0].body).toEqual({ reviewers: ['someone'] });
    });
    it('does not count this pull request, or an issue, toward the five', async () => {
        const gh = fakeGitHub({ labelled: FIVE.slice(0, 4).concat([{ number: 77, pull_request: {} }, { number: 90 }]) });
        await run(makeDeps(gh));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
    });
    it('never merges in report mode', async () => {
        const gh = fakeGitHub({ labelled: FIVE });
        await run(makeDeps(gh, { GATE: 'report' }));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        expect(did(gh, 'POST', '/issues/77/comments')[0].body.body).toContain('report mode');
    });
    it('never merges a run that was started held', async () => {
        const gh = fakeGitHub({ labelled: FIVE });
        await run(makeDeps(gh, { AUTO_MERGE: 'false' }));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
    });
    it('holds a change that breaks a rule and says which', async () => {
        const gh = fakeGitHub({ labelled: FIVE, files: [SRC, file('toDoList_main/src/auth.js'), TICK] });
        await run(makeDeps(gh));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        const body = did(gh, 'POST', '/issues/77/comments')[0].body.body;
        expect(body).toContain('Merge gate: held');
        expect(body).toContain('`toDoList_main/src/auth.js` is on the never list');
    });
    it('holds on a failed check', async () => {
        const gh = fakeGitHub({ labelled: FIVE, checkRuns: [{ id: 1, name: 'test', status: 'completed', conclusion: 'failure' }] });
        await run(makeDeps(gh));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        expect(did(gh, 'POST', '/issues/77/comments')[0].body.body).toContain('A check failed: test');
    });
    it('holds when the Tests check never shows up, after the wait', async () => {
        const gh = fakeGitHub({ labelled: FIVE, checkRuns: [] });
        await run(makeDeps(gh));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        expect(did(gh, 'POST', '/issues/77/comments')[0].body.body).toContain('had not finished after 20 minutes: test');
    });
    it('holds a pull request GitHub cannot merge cleanly, a draft, and a foreign branch', async () => {
        const gh = fakeGitHub({ labelled: FIVE, pr: { mergeable: false, draft: true, head: { ref: 'feature/x', sha: 'abc123', repo: { full_name: 'else/where' } } } });
        await run(makeDeps(gh));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        const body = did(gh, 'POST', '/issues/77/comments')[0].body.body;
        expect(body).toContain('Its branch is in another repository');
        expect(body).toContain('Its branch is not one a run makes');
        expect(body).toContain('It is a draft');
        expect(body).toContain('GitHub says it cannot merge cleanly');
    });
    it('leaves alone a pull request older than the run, or without the marker', async () => {
        const old = fakeGitHub({ pr: { created_at: '2026-12-26T11:00:00Z' } });
        await run(makeDeps(old));
        expect(did(old, 'POST', '/comments').length).toBe(0);
        const other = fakeGitHub({ pr: { body: 'no marker here' } });
        await run(makeDeps(other));
        expect(did(other, 'GET', '/pulls/77/files').length).toBe(0);
    });
    it('merges nothing when two open pull requests carry the id', async () => {
        const base = { created_at: '2026-12-26T12:10:00Z', body: '<!-- id: ' + ID + ' -->', head: { ref: 'claude/a', sha: 'x', repo: { full_name: REPO } } };
        const two = fakeGitHub({ open: [Object.assign({ number: 77 }, base), Object.assign({ number: 78 }, base)] });
        await run(makeDeps(two));
        expect(did(two, 'PUT', '/merge').length).toBe(0);
        expect(did(two, 'POST', '/comments').length).toBe(0);
    });
    it('merges nothing when the run\'s start cannot be read', async () => {
        const gh = fakeGitHub({ labelled: FIVE });
        await run(makeDeps(gh, { RUN_ID: '' }));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        expect(did(gh, 'GET', '/pulls').length).toBe(0);
    });
    it('holds when the rules file names no check that must pass', async () => {
        const loose = JSON.parse(RULES_TEXT);
        loose.checks = { required: [] };
        const gh = fakeGitHub({ labelled: FIVE });
        await run(makeDeps(gh, {}, { '.github/merge-gate.json': JSON.stringify(loose) }));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        expect(did(gh, 'POST', '/issues/77/comments')[0].body.body).toContain('names no check that must pass');
    });
    it('reports a refused merge as held', async () => {
        const gh = fakeGitHub({ labelled: FIVE, mergeStatus: 405 });
        await run(makeDeps(gh));
        expect(did(gh, 'POST', '/dispatches').length).toBe(0);
        expect(did(gh, 'POST', '/issues/77/comments')[0].body.body).toContain('GitHub refused the merge (405)');
        expect(did(gh, 'POST', '/requested_reviewers').length).toBe(1);
    });
    it('does nothing without the gate, without an entry id, or without a rules file', async () => {
        const off = fakeGitHub({});
        await run(makeDeps(off, { GATE: 'off' }));
        expect(off.calls.length).toBe(0);
        const noId = fakeGitHub({});
        await run(makeDeps(noId, { ENTRY_ID: '' }));
        expect(noId.calls.length).toBe(0);
        const noRules = fakeGitHub({});
        await run(makeDeps(noRules, {}, { '.github/merge-gate.json': null }));
        expect(noRules.calls.length).toBe(0);
    });
    it('reads the entry from the commit the run started on, not from the pull request', async () => {
        // The checkout's entry names only drawerRows.js; a pull request that
        // rewrote the entry's File line cannot widen that.
        const narrow = BACKLOG.replace(', `toDoList_main/src/footerCounts.js`', '');
        const gh = fakeGitHub({ labelled: FIVE, files: [SRC, file('toDoList_main/src/footerCounts.js'), TICK] });
        await run(makeDeps(gh, {}, { 'TODO.md': narrow }));
        expect(did(gh, 'PUT', '/merge').length).toBe(0);
        expect(did(gh, 'POST', '/issues/77/comments')[0].body.body).toContain('`toDoList_main/src/footerCounts.js` is not a file the entry named');
    });
});
