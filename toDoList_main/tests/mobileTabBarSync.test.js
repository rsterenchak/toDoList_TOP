import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the sync between #mainBar's data-view attribute (the CSS routing
// hook that hides #mobileProjHeader on the Structure view) and
// the active mobile tab. Two guarantees:
//   1. #mainBar is created with data-view="projects" at the DOM build
//      site — never sits in the DOM without an attribute value, so no
//      boot-time window where the value is unset.
//   2. applyActiveView is the single function that writes data-view,
//      and it does so in lockstep with toggling the mobileTab .active
//      class — so the visual active-tab state and the CSS routing
//      attribute can never drift apart.
// Verified through source inspection because main.js is too large to
// instantiate end-to-end in jsdom (per CLAUDE.md guidance).
describe('mobile tab bar / #mainBar[data-view] sync', () => {
    const main = read('main.js');
    // The mobile tab bar (buildMobileTab + the tab elements) was extracted
    // into mobileUtilitySheet.js; applyActiveView and the #mainBar creation
    // seed stay in main.js. Assertions about the builder read the module.
    const sheet = read('mobileUtilitySheet.js');

    describe('element creation site', () => {
        it('seeds #mainBar.dataset.view = "projects" at the DOM build site', () => {
            // The seed lives near `main2.id = 'mainBar'` so the attribute
            // is set the moment the element exists. Without this, a
            // window between component() returning and applyActiveView()
            // running leaves the attribute unset.
            const mainBarIdIdx = main.indexOf(`main2.id = 'mainBar'`);
            expect(mainBarIdIdx).toBeGreaterThan(-1);
            const window = main.slice(mainBarIdIdx, mainBarIdIdx + 1200);
            expect(window).toMatch(
                /main2\.dataset\.view\s*=\s*['"]projects['"]/
            );
        });
    });

    describe('applyActiveView is the canonical writer', () => {
        function extractApplyActiveView() {
            const idx = main.indexOf('function applyActiveView');
            expect(idx).toBeGreaterThan(-1);
            const braceStart = main.indexOf('{', idx);
            let depth = 0;
            for (let i = braceStart; i < main.length; i++) {
                if (main[i] === '{') depth++;
                else if (main[i] === '}') {
                    depth--;
                    if (depth === 0) return main.slice(braceStart, i + 1);
                }
            }
            throw new Error('unterminated applyActiveView body');
        }
        const body = extractApplyActiveView();

        it('writes #mainBar data-view inside the function body', () => {
            // The CSS routing attribute write must live inside
            // applyActiveView so every view flip goes through it.
            expect(body).toMatch(
                /getElementById\(\s*['"]mainBar['"]\s*\)[\s\S]{0,200}setAttribute\(\s*['"]data-view['"]/
            );
        });

        it('toggles .active on both mobile tabs in the same function', () => {
            // Mobile tab .active class is owned by applyActiveView so it
            // cannot be toggled out of band from the data-view write. The
            // AGENT tab was retired, so the bar is STREAM + STRUCTURE.
            expect(body).toMatch(
                /mobileTabProjects[\s\S]{0,400}classList\.toggle\(\s*['"]active['"]/
            );
            expect(body).toMatch(
                /mobileTabStructure[\s\S]{0,400}classList\.toggle\(\s*['"]active['"]/
            );
            expect(body).toMatch(
                /mobileTabPipeline[\s\S]{0,400}classList\.toggle\(\s*['"]active['"]/
            );
            expect(body).not.toMatch(/mobileTabAgent/);
        });

        it('writes data-view BEFORE toggling the mobile tab .active classes', () => {
            // Order matters: data-view must be the first paint hook
            // flipped so the CSS swap happens in the same frame as the
            // tab class toggle. Pinning the order so a future refactor
            // can't re-shuffle them apart.
            const dataViewWriteIdx = body.search(
                /setAttribute\(\s*['"]data-view['"]/
            );
            const tabToggleIdx = body.search(
                /mobileTabProjects[\s\S]{0,400}classList\.toggle\(\s*['"]active['"]/
            );
            expect(dataViewWriteIdx).toBeGreaterThan(-1);
            expect(tabToggleIdx).toBeGreaterThan(-1);
            expect(dataViewWriteIdx).toBeLessThan(tabToggleIdx);
        });
    });

    describe('mobile tab click handlers route through applyActiveView', () => {
        it('each mobile tab click handler calls applyActiveView(viewKey)', () => {
            // buildMobileTab wires every button to applyActiveView so
            // taps cannot bypass the canonical writer.
            const builderIdx = sheet.indexOf('function buildMobileTab');
            expect(builderIdx).toBeGreaterThan(-1);
            const builderBody = sheet.slice(builderIdx, builderIdx + 1500);
            // The click handler routes unconditionally to applyActiveView(viewKey).
            expect(builderBody).toMatch(
                /addEventListener\(\s*['"]click['"][\s\S]{0,600}applyActiveView\(\s*viewKey\s*\)/
            );
        });
    });

    describe('tab order', () => {
        it('puts Pipeline first, and only with an account', () => {
            const order = ['Pipeline', 'Projects', 'Understanding', 'Structure', 'Runs']
                .map((name) => sheet.indexOf('mobileTabBar.appendChild(mobileTab' + name + ')'));
            expect(order.every((i) => i > -1)).toBe(true);
            expect(order).toEqual([...order].sort((a, b) => a - b));
            expect(sheet).toMatch(/if \(hasAccount\(\)\) mobileTabBar\.appendChild\(mobileTabPipeline\)/);
        });
    });

    describe('the Runs item stays out of the view sync', () => {
        it('applyActiveView never touches #mobileTabRuns', () => {
            // It opens the assistant sheet over the current view, so it must
            // never take the .active class the three view tabs share.
            const start = main.indexOf('function applyActiveView');
            const end = main.indexOf('\n    }\n', start);
            expect(main.slice(start, end)).not.toMatch(/mobileTabRuns/);
        });
    });

    describe('no out-of-band data-view writes on #mainBar', () => {
        it('every data-view write on #mainBar lives in applyActiveView', () => {
            // Sanity guard: any other site that writes data-view to
            // #mainBar would defeat the sync. The only references to
            // `mainBar` paired with a data-view write should be the one
            // inside applyActiveView and the dataset.view seed at the
            // creation site (which uses dataset.view, not the string
            // selector). The mobile-tab buttons each carry their own
            // btn.dataset.view = viewKey — that's per-button metadata,
            // not the #mainBar attribute, so it's unrelated.
            const sites = main.match(
                /mainBar[\s\S]{0,80}setAttribute\(\s*['"]data-view['"]/g
            ) || [];
            // Exactly one write site: the one inside applyActiveView.
            expect(sites.length).toBe(1);
        });
    });

    describe('data-view write is symmetric across both views', () => {
        // The bug pattern this guards against: a future refactor that
        // hardcodes the second argument to setAttribute (e.g. always
        // writes a non-projects value), or moves the write inside an
        // `if (viewKey !== 'projects')` guard so the projects case never
        // re-asserts the attribute. The header CSS rules key off
        // `data-view="structure"` — if 'projects' is never written back on
        // the return trip, the attribute stays stuck on the last
        // non-Projects value and #mobileProjHeader stays hidden by the
        // [data-view="structure"] rule even when the Projects tab is active.
        function extractApplyActiveView() {
            const idx = main.indexOf('function applyActiveView');
            expect(idx).toBeGreaterThan(-1);
            const braceStart = main.indexOf('{', idx);
            let depth = 0;
            for (let i = braceStart; i < main.length; i++) {
                if (main[i] === '{') depth++;
                else if (main[i] === '}') {
                    depth--;
                    if (depth === 0) return main.slice(braceStart, i + 1);
                }
            }
            throw new Error('unterminated applyActiveView body');
        }
        const body = extractApplyActiveView();

        it('writes data-view using a variable, not a hardcoded string literal', () => {
            // The setAttribute call must pass an identifier as the
            // second argument, never a string literal. A regression that
            // replaces the variable with e.g. 'today' would still
            // technically be "an unconditional write" but would defeat
            // the symmetry — that's the exact bug pattern the user
            // diagnosis in TODO.md called out.
            const m = body.match(
                /setAttribute\(\s*['"]data-view['"]\s*,\s*([^)]+)\)/
            );
            expect(m).not.toBeNull();
            const secondArg = m[1].trim();
            // Identifier-only (no quotes) — rules out the 'projects' /
            // 'today' / 'calendar' literal regressions.
            expect(secondArg).not.toMatch(/^['"`]/);
            expect(secondArg).toMatch(/^[A-Za-z_$][A-Za-z0-9_$]*$/);
        });

        it('no longer normalizes an agent value — it falls back to projects', () => {
            // The Agent view was severed: 'agent' is not a live view, so
            // applyActiveView must not special-case it. Any non-structure
            // token (including a restored 'agent') lands on the projects
            // default via `let safe = 'projects'`.
            expect(body).not.toMatch(/safe\s*=\s*['"]agent['"]/);
            expect(body).not.toMatch(/===\s*['"]agent['"]/);
        });

        it('preserves the projects default for unknown view values', () => {
            // Defensive default keeps `safe` a known value when called
            // before getActiveView has resolved (e.g. boot before
            // localStorage reads). PROJECTS is the natural default, so
            // any unrecognized token (including a legacy 'today') lands
            // on the project list rather than a blank view.
            expect(body).toMatch(/let\s+safe\s*=\s*['"]projects['"]/);
        });

        it('writes data-view before the view-specific render branches', () => {
            // The attribute must be set before any branch that depends
            // on view-specific work (the Structure render, etc.) so a
            // thrown exception in those branches still leaves the CSS
            // routing attribute in a consistent state.
            const dataViewWriteIdx = body.search(
                /setAttribute\(\s*['"]data-view['"]/
            );
            const structureBranchIdx = body.search(
                /(else\s+if|if)\s*\(\s*safe\s*===\s*['"]structure['"]\s*\)/
            );
            expect(dataViewWriteIdx).toBeGreaterThan(-1);
            expect(structureBranchIdx).toBeGreaterThan(-1);
            expect(dataViewWriteIdx).toBeLessThan(structureBranchIdx);
        });

        it('produces the correct data-view attribute for every view on round-trip (runtime)', () => {
            // Source patterns above pin the shape; this test pins the
            // BEHAVIOR by lifting the normalization-and-write slice from
            // applyActiveView and executing it against a real DOM. The
            // round-trip — initial → structure → projects, with legacy
            // 'agent' / 'inbox' values falling back to projects — must each
            // leave data-view correctly synced. Extracting just the data-view
            // slice avoids depending on the rest of main.js (pill/tab
            // toggles, renderers, etc.), which can't load standalone.
            const sliceStart = body.search(/let\s+safe\s*=/);
            const writeMatch = body.match(
                /mainBar\.setAttribute\(\s*['"]data-view['"]\s*,\s*[^)]+\)\s*;?/
            );
            expect(sliceStart).toBeGreaterThan(-1);
            expect(writeMatch).not.toBeNull();
            const sliceEnd = body.indexOf(writeMatch[0]) + writeMatch[0].length;
            const slice = body.slice(sliceStart, sliceEnd);

            document.body.innerHTML =
                '<div id="mainBar" data-view="projects"></div>';
            let stored = 'projects';
            const factory = new Function(
                'document',
                'getActiveView',
                'setActiveView',
                'view',
                `${slice}`
            );
            const applyActiveView = function (view) {
                factory(
                    document,
                    function () { return stored; },
                    function (v) { stored = v; },
                    view
                );
            };

            const mainBar = document.getElementById('mainBar');
            expect(mainBar.getAttribute('data-view')).toBe('projects');
            applyActiveView('structure');
            expect(mainBar.getAttribute('data-view')).toBe('structure');
            applyActiveView('pipeline');
            expect(mainBar.getAttribute('data-view')).toBe('pipeline');
            applyActiveView('projects');
            expect(mainBar.getAttribute('data-view')).toBe('projects');
            // A legacy 'agent' value is no longer a live view — it falls
            // back to the projects default.
            applyActiveView('agent');
            expect(mainBar.getAttribute('data-view')).toBe('projects');
            // Any other unknown token (e.g. a legacy 'inbox') does too.
            applyActiveView('inbox');
            expect(mainBar.getAttribute('data-view')).toBe('projects');
        });
    });

    describe('mobile Projects tab visible label vs accessible name', () => {
        // The Projects tab's on-screen text reads "Stream" while its
        // accessible name (aria-label) — and the 'projects' viewKey that
        // every selector and applyActiveView call keys off — stay put.
        // Decoupling the visible string from the aria-label is what keeps
        // the rename purely cosmetic.
        it('builds the projects tab with a "Stream" visible label', () => {
            expect(sheet).toMatch(
                /buildMobileTab\(\s*['"]projects['"]\s*,\s*['"]Projects['"]\s*,\s*ICON_LIST\s*,\s*['"]Stream['"]\s*\)/
            );
        });

        it('keeps the projects tab aria-label as "Projects" (viewKey + accessible name unchanged)', () => {
            // The third call argument supplies the accessible name; the
            // fourth (displayLabel) supplies only the visible text. The
            // 'projects' first argument is the viewKey used everywhere.
            const m = sheet.match(
                /buildMobileTab\(\s*['"]projects['"]\s*,\s*['"]([^'"]+)['"]/
            );
            expect(m).not.toBeNull();
            expect(m[1]).toBe('Projects');
        });

        it('buildMobileTab sets aria-label from `label`, visible text from `displayLabel`', () => {
            const builderIdx = sheet.indexOf('function buildMobileTab');
            expect(builderIdx).toBeGreaterThan(-1);
            const builderBody = sheet.slice(builderIdx, builderIdx + 1500);
            // aria-label is wired to `label`, the accessible name.
            expect(builderBody).toMatch(
                /setAttribute\(\s*['"]aria-label['"]\s*,\s*label\s*\)/
            );
            // Visible text falls back to `label` but prefers `displayLabel`.
            expect(builderBody).toMatch(
                /textContent\s*=\s*displayLabel\s*\|\|\s*label/
            );
        });

        it('renders "Stream" text and "Projects" aria-label at runtime', () => {
            // Lift the buildMobileTab body and run it against a real DOM to
            // pin the BEHAVIOR, not just the source shape.
            const builderIdx = sheet.indexOf('function buildMobileTab');
            const braceStart = sheet.indexOf('{', builderIdx);
            let depth = 0;
            let body = '';
            for (let i = braceStart; i < sheet.length; i++) {
                if (sheet[i] === '{') depth++;
                else if (sheet[i] === '}') {
                    depth--;
                    if (depth === 0) { body = sheet.slice(braceStart, i + 1); break; }
                }
            }
            expect(body).not.toBe('');
            // Strip the click handler — applyActiveView isn't in scope here.
            const safeBody = body.replace(
                /btn\.addEventListener\([\s\S]*?\}\);/,
                ''
            );
            const buildMobileTab = new Function(
                'document', 'viewKey', 'label', 'iconSvg', 'displayLabel',
                safeBody
            ).bind(null, document);

            const btn = buildMobileTab('projects', 'Projects', '<svg></svg>', 'Stream');
            expect(btn.getAttribute('aria-label')).toBe('Projects');
            expect(btn.dataset.view).toBe('projects');
            expect(btn.querySelector('.mobileTabLabel').textContent).toBe('Stream');

            // Without a displayLabel the visible text falls back to label.
            const fallback = buildMobileTab('structure', 'Structure', '<svg></svg>');
            expect(fallback.querySelector('.mobileTabLabel').textContent).toBe('Structure');
            expect(fallback.getAttribute('aria-label')).toBe('Structure');
        });
    });
});
