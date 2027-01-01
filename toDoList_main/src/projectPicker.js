// Desktop project-picker dropdown subsystem (≥1024px), extracted from the
// ~5,900-line component() in main.js as the first component() closure-to-factory
// carve-out. createProjectPicker() receives the DOM nodes component() builds and
// the component() functions the picker calls (injected, never imported back from
// main.js — that would be circular) and returns the picker's public methods.
//
// At desktop widths the slide-in drawer is replaced by an anchored dropdown menu
// that opens directly below the project pill. It reads the SAME project list +
// counts the drawer uses (listLogic), so the two surfaces never drift, and
// routes a row click through the same project-selection path the drawer's rows
// use (navigateToProjectByIndex → #projChild.click()). The drawer stays the
// mobile (<1024px) trigger, untouched. The dropdown element is built in
// component() and passed in; it lives on document.body and is positioned off the
// pill's bounding rect each time it opens. Projects that share a folder render
// under a collapsible folder header; collapse state is a per-device pref.
import { listLogic } from './listLogic.js';
import { syncProjectRowInjectBolt, deleteProjectFlow, toggleProjectDates } from './projectRow.js';
import { buildDatesToggleRow } from './projectMenu.js';
import { isInjectConfigured, findTargetById, fetchActiveRuns } from './inject.js';
import { getCollapsedFolders, setFolderCollapsed } from './prefs.js';

export function createProjectPicker(deps) {
    const {
        projectPickerDropdown,
        mobileProjName,
        mobileProjHeader,
        mobileProjChevron,
        sideMain,
        navigateToProjectByIndex,
        updateFooterCounts,
        applyProjectInitial,
        onCreateProjectNamed,
        rebuildFromMemory,
    } = deps;

    function projectPickerIsOpen() {
        return projectPickerDropdown.classList.contains('open');
    }

    // The single in-progress inline rename editor inside the dropdown (or
    // null). Tracked at picker scope so dismissing the dropdown can cancel a
    // half-finished edit cleanly — no orphan input, no stale commit.
    let activeRowEditor = null;
    function cancelActiveRowEditor() {
        if (activeRowEditor) activeRowEditor.cancel();
    }

    // The single inline "create project" input mounted at the top of the
    // dropdown list (or hidden when closed). Desktop-only: the dropdown's
    // header + button reveals it in place instead of opening the sidebar
    // drawer; the user names the project there and Enter / the confirm +
    // button commits through the injected create flow. Tracked at picker
    // scope so dropdown dismissal (outside click, Escape, resize) can cancel a
    // half-typed name cleanly — no orphan input, no stale value.
    let inlineCreateOpen = false;
    let inlineCreateRow = null;
    let inlineCreateInput = null;

    // Rebuild the dropdown rows from the authoritative project list. Active
    // project gets the purple accent + ✓; zero-count projects get a quieter
    // count color. The header row carries a "+ new project" button on its
    // right that reveals the inline create input mounted just below the header;
    // committing that input routes through the injected onCreateProjectNamed
    // callback, which drives the SAME create-project handler the mobile +
    // button (#projButton) uses — no parallel create path is invented here.
    function buildProjectPickerRows() {
        projectPickerDropdown.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'projectPickerHeader';

        const headerLabel = document.createElement('span');
        headerLabel.className = 'projectPickerHeaderLabel';
        headerLabel.textContent = 'PROJECTS';
        header.appendChild(headerLabel);

        // "+ new project" affordance on the right of the header row. On
        // desktop it reveals the inline create input mounted just below the
        // header (instead of opening the sidebar drawer) so the user names the
        // project in place. The click is stopped from bubbling so it isn't
        // read as an outside-click dismissal.
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'projectPickerAddBtn';
        addBtn.setAttribute('aria-label', 'Add new project');
        addBtn.textContent = '+';
        addBtn.addEventListener('click', function(event) {
            event.stopPropagation();
            toggleInlineCreate();
        });
        header.appendChild(addBtn);

        projectPickerDropdown.appendChild(header);

        // Inline "create project" input row, mounted directly beneath the
        // header and above the project list (hidden until the + button reveals
        // it). Desktop naming happens here so the create flow never has to
        // open the sidebar drawer.
        projectPickerDropdown.appendChild(buildInlineCreateRow());

        const list = document.createElement('div');
        list.className = 'projectPickerList';
        projectPickerDropdown.appendChild(list);

        const projects = (listLogic.listProjectsArray && listLogic.listProjectsArray()) || [];
        const activeName = mobileProjName.textContent || '';

        // Rows render in the flat listLogic order, grouped by folder. Folder
        // members are contiguous in that order (listLogic packs them), so a
        // folder's header is emitted at its first member and its members
        // follow it — display order equals flat order, and each row click
        // resolves through projects.indexOf(name), the same unsorted order
        // navigateToProjectByIndex indexes into. A collapsed folder (per-device
        // pref) emits only its header; its members get no rows.
        pruneCollapsedFolders();
        const collapsedFolders = getCollapsedFolders();
        const folderOf = function(name) {
            return (listLogic.getProjectFolder && listLogic.getProjectFolder(name)) || null;
        };

        projects.forEach(function(name, idx) {
            const folder = folderOf(name);
            if (!folder) {
                appendProjectRow(name, false);
                return;
            }
            const collapsed = collapsedFolders.indexOf(folder) !== -1;
            if (idx === 0 || folderOf(projects[idx - 1]) !== folder) {
                const members = [];
                for (let j = idx; j < projects.length && folderOf(projects[j]) === folder; j++) {
                    members.push(projects[j]);
                }
                list.appendChild(buildFolderHeader(folder, members, collapsed, activeName));
            }
            if (!collapsed) appendProjectRow(name, true);
        });

        function appendProjectRow(name, inFolder) {
            const row = document.createElement('div');
            row.className = 'projectPickerRow';
            if (inFolder) row.classList.add('projectPickerRow--inFolder');
            row.setAttribute('role', 'menuitem');
            const isActive = name === activeName;
            if (isActive) row.classList.add('active');

            const label = document.createElement('span');
            label.className = 'projectPickerName';
            label.textContent = name;

            const count = listLogic.getProjectIncompleteCount
                ? listLogic.getProjectIncompleteCount(name)
                : 0;
            const countEl = document.createElement('span');
            countEl.className = 'projectPickerCount';
            if (count === 0) countEl.classList.add('zero');
            countEl.textContent = (isActive ? '✓ ' : '') + count;

            // Per-project "running" spinner, mounted left of the count badge
            // (placement A). Hidden until the open-gated poll marks the row's
            // routed repo active. Decorative + non-interactive so it never
            // disturbs the row's click-to-select. The project name is stamped on
            // the row so the poll can resolve its repo without re-deriving it.
            row.dataset.project = name;
            const spinner = document.createElement('span');
            spinner.className = 'projectPickerRunSpinner';
            spinner.setAttribute('aria-hidden', 'true');

            // ⋯ button before the count: a visible way into the same row menu
            // right-click / long-press open, anchored under the button. Shown
            // on hover / keyboard focus (always on touch, via CSS). The click
            // is stopped so it never selects the project.
            const more = buildMoreButton('Project actions', function(btn) {
                const r = btn.getBoundingClientRect();
                showProjectRowContextMenu(r.left, r.bottom + 2, name, row);
            });

            row.appendChild(label);
            row.appendChild(spinner);
            row.appendChild(more);
            row.appendChild(countEl);

            // Leading ⚡ when this project has a routed inject target — same
            // per-project gate as the sidebar rows, mounted here so the bolt
            // surfaces inside the dropdown too (rows are rebuilt on each open,
            // so a one-shot sync is enough — no persistent listeners).
            syncProjectRowInjectBolt(row, name);

            row.addEventListener('click', function() {
                // Active row: just dismiss (no project change). Otherwise
                // route through the shared selection path, then dismiss.
                // Resolve the row's index against the flat listLogic array
                // (projects.indexOf) — the same order navigateToProjectByIndex
                // indexes into — never a position in the rendered list, which
                // skips the members of collapsed folders.
                if (!isActive) navigateToProjectByIndex(projects.indexOf(name));
                closeProjectPicker();
            });

            // Right-click / long-press → "Delete project…" context menu.
            attachProjectPickerRowContextMenu(row, name);

            list.appendChild(row);
        }
    }

    // Build a folder header row: chevron (▸ collapsed / ▾ expanded), the folder
    // name, a rolled-up run spinner and "N · T" (member count · total open
    // todos across members). Clicking (or Enter / Space) toggles the folder's
    // per-device collapse state and rebuilds the list in place; the click is
    // stopped so the dropdown's outside-click dismisser never sees it. A
    // collapsed folder holding the active project carries the active stripe
    // and a ✓ before its total, since the active row itself isn't rendered.
    function buildFolderHeader(folder, members, collapsed, activeName) {
        const header = document.createElement('div');
        header.className = 'projectPickerFolder';
        header.setAttribute('role', 'menuitem');
        header.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        header.tabIndex = 0;
        header.dataset.folder = folder;
        header.dataset.members = JSON.stringify(members);
        if (collapsed) header.classList.add('collapsed');
        const holdsActive = collapsed && members.indexOf(activeName) !== -1;
        if (holdsActive) header.classList.add('active');

        const chevron = document.createElement('span');
        chevron.className = 'projectPickerFolderChevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = collapsed ? '▸' : '▾';

        const label = document.createElement('span');
        label.className = 'projectPickerFolderName';
        label.textContent = folder;

        // Rolled-up run spinner: lit by the poll only while the folder is
        // collapsed and any member's routed repo has a run in flight.
        const spinner = document.createElement('span');
        spinner.className = 'projectPickerRunSpinner';
        spinner.setAttribute('aria-hidden', 'true');

        const total = members.reduce(function(sum, name) {
            const n = listLogic.getProjectIncompleteCount
                ? listLogic.getProjectIncompleteCount(name)
                : 0;
            return sum + (n || 0);
        }, 0);
        const countEl = document.createElement('span');
        countEl.className = 'projectPickerFolderCount';
        countEl.textContent = members.length + ' · ' + (holdsActive ? '✓ ' : '') + total;

        // Always-visible ⋯ after the count opens the folder menu (Rename /
        // Delete) under the button; right-click and long-press on the header
        // open the same menu at the pointer. The button's click is stopped
        // so it never toggles collapse.
        const more = buildMoreButton('Folder actions', function(btn) {
            const r = btn.getBoundingClientRect();
            showFolderContextMenu(r.left, r.bottom + 2, folder, header);
        });

        header.appendChild(chevron);
        header.appendChild(label);
        header.appendChild(spinner);
        header.appendChild(countEl);
        header.appendChild(more);

        attachFolderHeaderContextMenu(header, folder);

        function toggle(event) {
            event.stopPropagation();
            // Mid-rename the header hosts the inline input; clicks there edit,
            // they don't collapse.
            if (header.classList.contains('editing')) return;
            toggleFolderCollapsed(folder, !collapsed);
        }
        header.addEventListener('click', toggle);
        header.addEventListener('keydown', function(e) {
            // Only keys on the header itself toggle — Enter / Space on the ⋯
            // button or the rename input belong to those controls.
            if (e.target !== header) return;
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                toggle(e);
            }
        });
        return header;
    }

    // Drop collapse entries for folders that no longer exist (every member
    // reassigned, renamed away or deleted), so todoapp_collapsedFolders never
    // accumulates stale names and a re-created folder of the same name starts
    // expanded.
    function pruneCollapsedFolders() {
        if (!listLogic.listFolders) return;
        const live = listLogic.listFolders().map(function(f) { return f.name; });
        getCollapsedFolders().forEach(function(name) {
            if (live.indexOf(name) === -1) setFolderCollapsed(name, false);
        });
    }

    // Persist a folder's collapse state and rebuild the rows without closing
    // the dropdown. A half-typed inline create name survives the rebuild; the
    // run spinners are repainted against the new set of rows and headers.
    function toggleFolderCollapsed(folder, collapsed) {
        setFolderCollapsed(folder, collapsed);
        const pendingName = inlineCreateInput ? inlineCreateInput.value : '';
        buildProjectPickerRows();
        if (inlineCreateOpen && inlineCreateInput) inlineCreateInput.value = pendingName;
        const header = Array.prototype.find.call(
            projectPickerDropdown.querySelectorAll('.projectPickerFolder'),
            function(el) { return el.dataset.folder === folder; }
        );
        if (header) header.focus();
        if (projectPickerIsOpen()) refreshPickerRunSpinners();
        // The mobile header's stepping order skips collapsed folders, so
        // refresh it (the #sideMa observer's writer) right away.
        if (typeof updateFooterCounts === 'function') updateFooterCounts();
    }

    // Build the inline "create project" row that sits between the header and
    // the project list. Hidden by default (no `.open`); the header + button
    // toggles it. Contains a text input (placeholder "New project name…") and
    // a confirm + button. Enter or the confirm button commit; Escape cancels
    // and clears without closing the dropdown; empty / duplicate names show
    // inline red validation and keep the input open. Commit routes through the
    // injected onCreateProjectNamed — the SAME create+select path the mobile +
    // button drives — so no parallel create path is invented here.
    function buildInlineCreateRow() {
        const row = document.createElement('div');
        row.className = 'projectPickerCreateRow';
        if (inlineCreateOpen) row.classList.add('open');

        // Soft "create card" wrapping the leading + adornment, the borderless
        // input, and the labeled Create button. Purple signals focus via the
        // card's :focus-within (matching the rename input / inject sub-modal)
        // rather than the input wearing an always-on purple border.
        const card = document.createElement('div');
        card.className = 'projectPickerCreateCard';

        const adorn = document.createElement('span');
        adorn.className = 'projectPickerCreateAdorn';
        adorn.setAttribute('aria-hidden', 'true');
        adorn.textContent = '+';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'projectPickerCreateInput';
        input.placeholder = 'New project name…';
        input.setAttribute('aria-label', 'New project name');

        const confirm = document.createElement('button');
        confirm.type = 'button';
        confirm.className = 'projectPickerCreateConfirm';
        confirm.setAttribute('aria-label', 'Create project');
        confirm.textContent = 'Create';

        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                submitInlineCreate();
            } else if (e.key === 'Escape') {
                // Cancel only the inline create; keep the dropdown open. The
                // document-level Escape handler in main.js defers to this via
                // the picker's cancelInlineCreate(), so the dropdown's own
                // Escape-to-close never fires while a name is being typed.
                e.preventDefault();
                e.stopPropagation();
                cancelInlineCreate();
            } else {
                input.classList.remove('error');
            }
        });

        confirm.addEventListener('click', function(e) {
            // The row lives inside the dropdown, so this is already an "inside"
            // click; stopPropagation keeps it from racing any outside-click
            // handler and matches the header button's guard.
            e.stopPropagation();
            submitInlineCreate();
        });

        card.appendChild(adorn);
        card.appendChild(input);
        card.appendChild(confirm);
        row.appendChild(card);

        inlineCreateRow = row;
        inlineCreateInput = input;
        return row;
    }

    function toggleInlineCreate() {
        if (inlineCreateOpen) {
            cancelInlineCreate();
        } else {
            openInlineCreate();
        }
    }

    function openInlineCreate() {
        inlineCreateOpen = true;
        if (inlineCreateRow) inlineCreateRow.classList.add('open');
        if (inlineCreateInput) {
            inlineCreateInput.classList.remove('error');
            inlineCreateInput.focus();
        }
    }

    // Cancel + clear the inline create input without closing the dropdown.
    // Returns true when an inline create input was actually open (so the
    // shared Escape handler in main.js can give it priority over the
    // dropdown's Escape-to-close), false when there was nothing to cancel.
    function cancelInlineCreate() {
        if (!inlineCreateOpen) return false;
        inlineCreateOpen = false;
        if (inlineCreateInput) {
            inlineCreateInput.value = '';
            inlineCreateInput.classList.remove('error');
        }
        if (inlineCreateRow) inlineCreateRow.classList.remove('open');
        return true;
    }

    // Inline error treatment (empty / duplicate name) — red border, keep the
    // input open and re-selected so the user can correct it. Mirrors the
    // rename editor's rejectAndStayOpen.
    function rejectInlineCreate() {
        if (!inlineCreateInput) return;
        inlineCreateInput.classList.add('error');
        inlineCreateInput.focus();
        if (typeof inlineCreateInput.select === 'function') inlineCreateInput.select();
    }

    function submitInlineCreate() {
        if (!inlineCreateInput) return;
        const trimmed = inlineCreateInput.value.trim();
        // Reject empty / whitespace-only — keep the input open + red.
        if (trimmed.length === 0) { rejectInlineCreate(); return; }
        // Reject duplicates (mirror the rename collision guard).
        const names = (listLogic.listProjectsArray && listLogic.listProjectsArray()) || [];
        if (names.indexOf(trimmed) !== -1) { rejectInlineCreate(); return; }

        // Commit through the injected create flow (mobile + button parity):
        // it builds the backing #projChild row, makes the new project the
        // active selection, and renders its todos. Mark the inline input
        // closed first so the rebuild below renders it hidden + cleared, then
        // repaint the badges + active pill name and rebuild the dropdown rows
        // so the freshly-created project shows as the active row.
        inlineCreateOpen = false;
        if (typeof onCreateProjectNamed === 'function') onCreateProjectNamed(trimmed);
        updateFooterCounts();
        buildProjectPickerRows();
    }

    // Swap a dropdown row in place into a focused text input pre-populated
    // with the project's current name (select-all'd so a single keypress
    // replaces). Mirrors the sidebar's #projInput edit behavior, scoped to the
    // dropdown's own row geometry. Enter / blur commit through the same
    // listLogic rename mutation the sidebar's #projInput commit uses; Escape
    // (and dropdown dismissal) cancels and restores the row.
    function enterRowEditMode(row, projectName) {
        if (row.classList.contains('editing')) return;
        // Only one inline editor at a time — settle any other first.
        cancelActiveRowEditor();

        const nameEl  = row.querySelector('.projectPickerName');
        const countEl = row.querySelector('.projectPickerCount');

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'projectPickerRenameInput';
        input.value = projectName;
        input.setAttribute('aria-label', 'Rename project');

        row.classList.add('editing');
        if (nameEl)  nameEl.style.display  = 'none';
        if (countEl) countEl.style.display = 'none';
        row.appendChild(input);

        input.focus();
        if (typeof input.select === 'function') input.select();

        let settled = false;

        const api = { cancel: cancel };
        activeRowEditor = api;

        function teardown() {
            if (input.parentNode) input.parentNode.removeChild(input);
            if (nameEl)  nameEl.style.display  = '';
            if (countEl) countEl.style.display = '';
            row.classList.remove('editing');
            if (activeRowEditor === api) activeRowEditor = null;
        }

        function cancel() {
            if (settled) return;
            settled = true;
            teardown();
        }

        // Inline error treatment matching the sidebar's #projInput reject
        // path (red) — keep the editor open so the user can correct it.
        function rejectAndStayOpen() {
            input.classList.add('error');
            input.focus();
            if (typeof input.select === 'function') input.select();
        }

        function commit() {
            if (settled) return;
            const trimmed = input.value.trim();
            // Unchanged value (incl. a no-edit blur): revert cleanly, no write.
            if (trimmed === projectName) { cancel(); return; }
            // Reject empty / whitespace-only.
            if (trimmed.length === 0) { rejectAndStayOpen(); return; }
            // Reject duplicates (mirror the sidebar's name-collision guard).
            const names = (listLogic.listProjectsArray && listLogic.listProjectsArray()) || [];
            if (names.indexOf(trimmed) !== -1) { rejectAndStayOpen(); return; }

            // Commit through the SAME listLogic mutation the sidebar's
            // #projInput commit uses — one rename mutation site, no parallel
            // writer.
            const originalIdx = names.indexOf(projectName);
            listLogic.editProject(projectName, trimmed);
            // editProject appends the renamed key to the end of the project
            // order; restore its original slot so the row keeps its sort
            // position and every row's index closure stays valid.
            const movedIdx = listLogic.listProjectsArray().indexOf(trimmed);
            if (originalIdx !== -1 && movedIdx !== -1 && movedIdx !== originalIdx) {
                listLogic.reorderProject(movedIdx, originalIdx);
            }
            // Keep the backing drawer row (#projChild) in sync so the sidebar
            // surface and every name-keyed lookup agree with the new name.
            const projChild = findProjChildByName(projectName);
            if (projChild) {
                const backingInput = projChild.querySelector('#projInput');
                if (backingInput) backingInput.value = trimmed;
                applyProjectInitial(projChild, trimmed);
            }
            settled = true;
            teardown();
            // The drawn task rows look their project up by the name they were
            // drawn with, so the open project's list is drawn again.
            if (projChild && projChild.classList.contains('selectedProject')) rebuildFromMemory();
            // Repaint: badges + the active pill name (when the renamed project
            // is active), then rebuild the dropdown rows. The dropdown stays
            // open and the row sits at its restored sort position, now with the
            // new name and a fresh, correct index closure.
            updateFooterCounts();
            buildProjectPickerRows();
        }

        input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                commit();
            } else if (e.key === 'Escape') {
                // Cancel only the edit; keep the dropdown open (don't let the
                // dropdown's own Escape handler also fire).
                e.preventDefault();
                e.stopPropagation();
                cancel();
            } else {
                input.classList.remove('error');
            }
        });

        input.addEventListener('blur', function() {
            // Defer so a dropdown dismissal (outside click → closeProjectPicker
            // → cancelActiveRowEditor) settles as a cancel before this would
            // commit. A blur that stays inside the still-open dropdown commits.
            setTimeout(function() {
                if (settled) return;
                commit();
            }, 0);
        });
    }

    // ── Per-project run spinners (open-gated poll) ──
    // While the dropdown is open, probe every routed project's repo and spin the
    // row whose repo has an in-flight run. Same routed-repo gate as the ⚡ bolt:
    // inject configured AND a resolvable target id → repo. The probe set is
    // deduped by repo (several projects can share one repo), so fetchActiveRuns
    // runs once per distinct repo and maps each result back to every matching
    // row. The poll runs ONLY between openProjectPicker and closeProjectPicker.
    let pickerSpinnerInterval = null;
    let pickerSpinnerReqToken = 0;
    const PICKER_SPINNER_INTERVAL_MS = 10000;

    function resolveRowTarget(name) {
        if (!name || !isInjectConfigured()) return null;
        const targetId = listLogic.getProjectTargetId(name);
        if (!targetId) return null;
        const target = findTargetById(targetId);
        return (target && target.repo) ? target : null;
    }

    function refreshPickerRunSpinners() {
        const rows = Array.prototype.slice.call(
            projectPickerDropdown.querySelectorAll('.projectPickerRow')
        );
        // Group rows by their resolved repo; unrouted rows clear immediately and
        // never contribute a probe.
        const rowsByRepo = new Map();
        rows.forEach(function(row) {
            const spinner = row.querySelector('.projectPickerRunSpinner');
            if (!spinner) return;
            const name = row.dataset.project || '';
            const target = resolveRowTarget(name);
            if (!target) {
                spinner.classList.remove('projectPickerRunSpinner--active');
                return;
            }
            let bucket = rowsByRepo.get(target.repo);
            if (!bucket) {
                bucket = { target: target, spinners: [], headers: [] };
                rowsByRepo.set(target.repo, bucket);
            }
            bucket.spinners.push(spinner);
        });
        // Collapsed folder headers join the same per-repo buckets.
        collectFolderHeaderProbes(rowsByRepo);
        if (rowsByRepo.size === 0) return;

        const token = ++pickerSpinnerReqToken;
        const activeRepos = new Set();
        const answeredRepos = new Set();
        rowsByRepo.forEach(function(bucket, repo) {
            fetchActiveRuns({ repo: bucket.target.repo, file_path: bucket.target.file_path })
                .then(function(res) {
                    if (token !== pickerSpinnerReqToken) return; // superseded
                    const active = !!(res && res.ok && res.active === true);
                    bucket.spinners.forEach(function(spinner) {
                        spinner.classList.toggle('projectPickerRunSpinner--active', active);
                    });
                    answeredRepos.add(repo);
                    if (active) activeRepos.add(repo);
                    bucket.headers.forEach(function(state) {
                        paintFolderHeaderSpinner(state, activeRepos, answeredRepos);
                    });
                });
        });
    }

    // Folder headers roll up their members' runs, but only while collapsed —
    // an expanded folder's member rows carry their own spinners, so its header
    // spinner stays off. A collapsed folder's members have no rows in the DOM,
    // so their repos are resolved off the member list stamped on the header and
    // added to the shared per-repo buckets (one probe per distinct repo).
    function collectFolderHeaderProbes(rowsByRepo) {
        const headers = projectPickerDropdown.querySelectorAll('.projectPickerFolder');
        Array.prototype.forEach.call(headers, function(header) {
            const spinner = header.querySelector('.projectPickerRunSpinner');
            if (!spinner) return;
            if (header.getAttribute('aria-expanded') !== 'false') {
                spinner.classList.remove('projectPickerRunSpinner--active');
                return;
            }
            let members = [];
            try { members = JSON.parse(header.dataset.members || '[]'); } catch (e) { members = []; }
            const state = { spinner: spinner, repos: new Set() };
            members.forEach(function(name) {
                const target = resolveRowTarget(name);
                if (!target || state.repos.has(target.repo)) return;
                state.repos.add(target.repo);
                let bucket = rowsByRepo.get(target.repo);
                if (!bucket) {
                    bucket = { target: target, spinners: [], headers: [] };
                    rowsByRepo.set(target.repo, bucket);
                }
                bucket.headers.push(state);
            });
            if (state.repos.size === 0) spinner.classList.remove('projectPickerRunSpinner--active');
        });
    }

    // A header lights on the first active member repo and only goes dark once
    // every member repo has answered inactive, so a slow probe never flickers it.
    function paintFolderHeaderSpinner(state, activeRepos, answeredRepos) {
        let any = false;
        let allAnswered = true;
        state.repos.forEach(function(r) {
            if (activeRepos.has(r)) any = true;
            if (!answeredRepos.has(r)) allAnswered = false;
        });
        if (any || allAnswered) {
            state.spinner.classList.toggle('projectPickerRunSpinner--active', any);
        }
    }

    function startPickerSpinnerPoll() {
        refreshPickerRunSpinners();
        if (pickerSpinnerInterval === null) {
            pickerSpinnerInterval = setInterval(refreshPickerRunSpinners, PICKER_SPINNER_INTERVAL_MS);
        }
    }

    function stopPickerSpinnerPoll() {
        if (pickerSpinnerInterval !== null) {
            clearInterval(pickerSpinnerInterval);
            pickerSpinnerInterval = null;
        }
        // Bump the token so a late probe never paints a row after close.
        pickerSpinnerReqToken++;
    }

    function positionProjectPicker() {
        const rect = mobileProjHeader.getBoundingClientRect();
        const top = rect.bottom + window.scrollY + 4;
        const left = rect.left + window.scrollX;
        projectPickerDropdown.style.top = top + 'px';
        projectPickerDropdown.style.left = left + 'px';
    }

    function openProjectPicker() {
        buildProjectPickerRows();
        positionProjectPicker();
        projectPickerDropdown.classList.add('open');
        projectPickerDropdown.setAttribute('aria-hidden', 'false');
        mobileProjHeader.classList.add('picker-open');
        mobileProjChevron.textContent = '▴';
        // Start the open-gated per-project run-spinner poll (rows were just
        // rebuilt, so their spinner elements are fresh).
        startPickerSpinnerPoll();
    }

    function closeProjectPicker() {
        // Dismissing the dropdown cancels any in-progress inline rename or
        // inline create so a half-finished edit never strands an orphan input
        // or commits a stale value.
        cancelActiveRowEditor();
        cancelInlineCreate();
        stopPickerSpinnerPoll();
        projectPickerDropdown.classList.remove('open');
        projectPickerDropdown.setAttribute('aria-hidden', 'true');
        mobileProjHeader.classList.remove('picker-open');
        mobileProjChevron.textContent = '▾';
        // The delete context menu is portaled onto document.body, so it can
        // outlive the dropdown that spawned it. Tear it down whenever the
        // dropdown closes (outside click, Escape, resize to mobile) so a
        // portaled child never strands without its conceptual parent.
        hideProjectRowContextMenu();
    }

    function toggleProjectPicker() {
        projectPickerIsOpen() ? closeProjectPicker() : openProjectPicker();
    }

    // ── desktop project-row context menu (Rename / Due dates / Folder / Delete project…) ──
    // The desktop dropdown rows mirror the drawer's right-click / long-press
    // menu for the project actions — Rename and Delete (the inline color
    // picker stays on the drawer's #projContextMenu, reserved for a follow-up
    // here). The delete flow reuses the drawer's tested deleteProjectFlow — same
    // confirmation copy (project name + exact todo count, count clause dropped
    // when zero), the same cascade delete through listLogic.removeProject, and
    // the same active-project fallback to the first remaining project or the
    // empty state — by resolving the dropdown row back to its backing
    // #projChild row.
    let projRowContextMenu = null;

    function onProjRowCtxOutsideClick(e) {
        if (projRowContextMenu && projRowContextMenu.contains(e.target)) return;
        hideProjectRowContextMenu();
    }
    function onProjRowCtxOutsideCtx(e) {
        if (projRowContextMenu && projRowContextMenu.contains(e.target)) return;
        hideProjectRowContextMenu();
    }
    // Capture-phase scroll also sees the scroll a text input fires when its
    // own content scrolls horizontally (a long "New folder…" name), so only
    // scrolls from outside the menu dismiss it.
    function onProjRowCtxScroll(e) {
        if (projRowContextMenu && e.target instanceof Element && projRowContextMenu.contains(e.target)) return;
        hideProjectRowContextMenu();
    }
    function onProjRowCtxKeydown(e) {
        if (e.key !== 'Escape') return;
        // The "New folder…" input owns Escape while it is mounted: it restores
        // the item in place and the menu stays open.
        if (folderInputActive) return;
        e.preventDefault();
        e.stopPropagation();
        hideProjectRowContextMenu();
    }

    function hideProjectRowContextMenu() {
        setFolderInputEscapeOwner(null);
        if (projRowContextMenu && projRowContextMenu.parentNode) {
            projRowContextMenu.parentNode.removeChild(projRowContextMenu);
        }
        projRowContextMenu = null;
        document.removeEventListener('click', onProjRowCtxOutsideClick, true);
        document.removeEventListener('contextmenu', onProjRowCtxOutsideCtx, true);
        document.removeEventListener('keydown', onProjRowCtxKeydown, true);
        window.removeEventListener('resize', hideProjectRowContextMenu);
        window.removeEventListener('scroll', onProjRowCtxScroll, true);
    }

    // Resolve a project name to its backing drawer row (#projChild). The
    // desktop dropdown is a thin view over the same listLogic order the drawer
    // renders, so every dropdown row has a 1:1 #projChild behind it;
    // deleteProjectFlow operates on that row for its DOM teardown + fallback.
    function findProjChildByName(name) {
        const rows = sideMain.querySelectorAll('#projChild');
        for (let i = 0; i < rows.length; i++) {
            const inp = rows[i].querySelector('#projInput');
            if (inp && inp.value.trim() === name) return rows[i];
        }
        return null;
    }

    function showProjectRowContextMenu(x, y, projectName, row) {
        hideProjectRowContextMenu();

        const menu = document.createElement('div');
        menu.id = 'projRowContextMenu';
        menu.setAttribute('role', 'menu');

        // Rename sits above Delete (no separator — the color picker that would
        // normally sit between them stays gated for a follow-up). It edits the
        // dropdown's own row in place: the row swaps into a focused text input,
        // and commits through the same listLogic rename mutation the sidebar's
        // #projInput commit uses, so the two surfaces produce identical results.
        // The dropdown stays open while editing.
        const rename = document.createElement('div');
        rename.className = 'projContextMenuItem';
        rename.setAttribute('role', 'menuitem');
        rename.tabIndex = 0;
        rename.textContent = 'Rename';
        rename.addEventListener('click', function(event) {
            // The menu is portaled to document.body, so this item is NOT a DOM
            // descendant of #projectPickerDropdown. Without stopping propagation,
            // the click bubbles to the dropdown's document-level outside-click
            // handler, which reads it as "outside," closes the picker, and tears
            // down the inline editor enterRowEditMode just mounted.
            event.stopPropagation();
            hideProjectRowContextMenu();
            if (row) enterRowEditMode(row, projectName);
        });
        menu.appendChild(rename);

        // "Due dates" switch between Rename and Delete — the same control the
        // sidebar drawer menu uses, reading the project's current hideDates flag.
        // stopPropagation keeps the click from reaching the dropdown's outside-
        // click handler (which would close the picker); the context menu is torn
        // down but the picker stays open, mirroring Rename's in-place behavior.
        menu.appendChild(buildDatesToggleRow(
            listLogic.getProjectHideDates(projectName),
            function(event) {
                if (event) event.stopPropagation();
                hideProjectRowContextMenu();
                toggleProjectDates(projectName);
            }
        ));

        appendFolderSection(menu, projectName);

        const del = document.createElement('div');
        del.className = 'projContextMenuItem danger';
        del.setAttribute('role', 'menuitem');
        del.tabIndex = 0;
        del.textContent = 'Delete project…';
        del.addEventListener('click', function(event) {
            // Symmetric with Rename: clicks on a context-menu item belong to the
            // menu, not to "outside the dropdown." stopPropagation keeps the
            // dropdown's outside-click handler from also firing on this click.
            event.stopPropagation();
            hideProjectRowContextMenu();
            closeProjectPicker();
            const projChild = findProjChildByName(projectName);
            if (projChild) deleteProjectFlow(projChild, projectName);
        });
        menu.appendChild(del);

        menu.style.position = 'fixed';
        menu.style.left = x + 'px';
        menu.style.top  = y + 'px';
        document.body.appendChild(menu);
        projRowContextMenu = menu;

        // Clamp into the viewport (mirrors #projContextMenu's edge handling).
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = Math.max(0, window.innerWidth - rect.width - 4) + 'px';
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = Math.max(0, window.innerHeight - rect.height - 4) + 'px';
        }

        // Close vocabulary (4 ways): selecting the item (above), clicking
        // outside, pressing Escape, or right-clicking elsewhere. Capture phase
        // so the dismissers always see the event first; resize / scroll also
        // dismiss so the menu can't strand off its anchor.
        document.addEventListener('click', onProjRowCtxOutsideClick, true);
        document.addEventListener('contextmenu', onProjRowCtxOutsideCtx, true);
        document.addEventListener('keydown', onProjRowCtxKeydown, true);
        window.addEventListener('resize', hideProjectRowContextMenu);
        window.addEventListener('scroll', onProjRowCtxScroll, true);
    }

    // ── folder section of the row context menu ──
    // A "FOLDER" label, one item per existing folder (✓ on the project's
    // current one), "No folder" when the project is in one, and "New folder…",
    // which swaps in place to a text input. Assignments route through
    // listLogic.setProjectFolder, then the dropdown rows are rebuilt in place so
    // the tree redraws with the dropdown still open. The menu is portaled
    // outside the dropdown, so every click here stops propagation — otherwise
    // the dropdown's document-level outside-click handler would close it.
    let folderInputActive = false;
    let folderInputEscapeHandler = null;

    // The dropdown's own Escape dismisser is a document capture listener, so
    // the folder input cannot intercept Escape from the input itself. While the
    // input is mounted, a window capture listener (which runs before any
    // document listener) claims Escape so neither the menu nor the dropdown
    // closes. Passing null removes it.
    function setFolderInputEscapeOwner(handler) {
        if (folderInputEscapeHandler) {
            window.removeEventListener('keydown', folderInputEscapeHandler, true);
        }
        folderInputEscapeHandler = handler;
        folderInputActive = !!handler;
        if (handler) window.addEventListener('keydown', handler, true);
    }

    // Rebuild the dropdown rows in place after a folder assignment, keeping a
    // half-typed inline create name and repainting the run spinners.
    function rebuildPickerRowsInPlace() {
        const pendingName = inlineCreateInput ? inlineCreateInput.value : '';
        buildProjectPickerRows();
        if (inlineCreateOpen && inlineCreateInput) inlineCreateInput.value = pendingName;
        if (projectPickerIsOpen()) refreshPickerRunSpinners();
    }

    function assignProjectFolder(projectName, folder) {
        hideProjectRowContextMenu();
        listLogic.setProjectFolder(projectName, folder);
        rebuildPickerRowsInPlace();
    }

    function appendFolderSection(menu, projectName) {
        const current = (listLogic.getProjectFolder && listLogic.getProjectFolder(projectName)) || null;
        const folders = (listLogic.listFolders && listLogic.listFolders()) || [];

        const label = document.createElement('div');
        label.className = 'projContextMenuLabel';
        label.setAttribute('aria-hidden', 'true');
        label.textContent = 'FOLDER';
        label.addEventListener('click', function(event) { event.stopPropagation(); });
        menu.appendChild(label);

        folders.forEach(function(folder) {
            const isCurrent = folder.name === current;
            const item = document.createElement('div');
            item.className = 'projContextMenuItem projContextFolderItem';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
            item.tabIndex = 0;
            item.dataset.folder = folder.name;

            const name = document.createElement('span');
            name.className = 'projContextFolderName';
            name.textContent = folder.name;
            item.appendChild(name);

            if (isCurrent) {
                const check = document.createElement('span');
                check.className = 'projContextFolderCheck';
                check.setAttribute('aria-hidden', 'true');
                check.textContent = '✓';
                item.appendChild(check);
            }

            item.addEventListener('click', function(event) {
                event.stopPropagation();
                if (isCurrent) { hideProjectRowContextMenu(); return; }
                assignProjectFolder(projectName, folder.name);
            });
            menu.appendChild(item);
        });

        if (current) {
            const none = document.createElement('div');
            none.className = 'projContextMenuItem projContextFolderNone';
            none.setAttribute('role', 'menuitem');
            none.tabIndex = 0;
            none.textContent = 'No folder';
            none.addEventListener('click', function(event) {
                event.stopPropagation();
                assignProjectFolder(projectName, null);
            });
            menu.appendChild(none);
        }

        const newItem = document.createElement('div');
        newItem.className = 'projContextMenuItem projContextFolderNew';
        newItem.setAttribute('role', 'menuitem');
        newItem.tabIndex = 0;
        newItem.textContent = 'New folder…';
        newItem.addEventListener('click', function(event) {
            event.stopPropagation();
            openNewFolderInput(newItem, projectName);
        });
        menu.appendChild(newItem);
    }

    // Swap "New folder…" for a focused text input. Enter with a non-blank name
    // assigns it (and makes sure that folder renders expanded); Enter on a
    // blank value does nothing; Escape swaps the item back, menu still open.
    function openNewFolderInput(newItem, projectName) {
        const wrap = document.createElement('div');
        wrap.className = 'projContextFolderInputRow';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'projectPickerRenameInput projContextFolderInput';
        input.maxLength = 40;
        input.placeholder = 'Folder name';
        input.setAttribute('aria-label', 'New folder name');
        wrap.appendChild(input);

        wrap.addEventListener('click', function(event) { event.stopPropagation(); });

        function restore() {
            setFolderInputEscapeOwner(null);
            if (wrap.parentNode) wrap.parentNode.replaceChild(newItem, wrap);
            newItem.focus();
        }

        input.addEventListener('keydown', function(event) {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            const name = input.value.trim();
            if (!name) return;
            setFolderCollapsed(name, false);
            assignProjectFolder(projectName, name);
        });

        newItem.parentNode.replaceChild(wrap, newItem);
        setFolderInputEscapeOwner(function(event) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            restore();
        });
        input.focus();
    }

    // ── folder header menu (Rename folder / Delete folder) ──
    // Built like the row menu and mounted through the same portal, clamp and
    // four dismissers. Delete only clears the folder label from its members —
    // no project or task is removed — so it needs no confirmation.
    function showFolderContextMenu(x, y, folder, header) {
        hideProjectRowContextMenu();

        const menu = document.createElement('div');
        menu.id = 'projRowContextMenu';
        menu.className = 'projFolderContextMenu';
        menu.setAttribute('role', 'menu');

        const rename = document.createElement('div');
        rename.className = 'projContextMenuItem projFolderRenameItem';
        rename.setAttribute('role', 'menuitem');
        rename.tabIndex = 0;
        rename.textContent = 'Rename folder';
        rename.addEventListener('click', function(event) {
            // Portaled outside the dropdown: stop the click reaching the
            // dropdown's outside-click dismisser.
            event.stopPropagation();
            hideProjectRowContextMenu();
            enterFolderRenameMode(header, folder);
        });
        menu.appendChild(rename);

        const del = document.createElement('div');
        del.className = 'projContextMenuItem projFolderDeleteItem';
        del.setAttribute('role', 'menuitem');
        del.tabIndex = 0;
        del.textContent = 'Delete folder (keeps projects)';
        del.addEventListener('click', function(event) {
            event.stopPropagation();
            hideProjectRowContextMenu();
            listLogic.clearProjectFolder(folder);
            setFolderCollapsed(folder, false);
            rebuildPickerRowsInPlace();
        });
        menu.appendChild(del);

        menu.style.position = 'fixed';
        menu.style.left = x + 'px';
        menu.style.top  = y + 'px';
        document.body.appendChild(menu);
        projRowContextMenu = menu;

        // Clamp into the viewport (mirrors #projContextMenu's edge handling).
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = Math.max(0, window.innerWidth - rect.width - 4) + 'px';
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = Math.max(0, window.innerHeight - rect.height - 4) + 'px';
        }

        // Same close vocabulary as the row menu: selecting an item, clicking
        // outside, pressing Escape, or right-clicking elsewhere. Capture phase
        // so the dismissers always see the event first; resize / scroll also
        // dismiss so the menu can't strand off its anchor.
        document.addEventListener('click', onProjRowCtxOutsideClick, true);
        document.addEventListener('contextmenu', onProjRowCtxOutsideCtx, true);
        document.addEventListener('keydown', onProjRowCtxKeydown, true);
        window.addEventListener('resize', hideProjectRowContextMenu);
        window.addEventListener('scroll', onProjRowCtxScroll, true);
    }

    // Swap a folder header's name into a focused inline input (prefilled and
    // selected, like enterRowEditMode). Enter or blur commits through
    // listLogic.renameProjectFolder, carrying the folder's collapse state to
    // the new name; Escape cancels and keeps the dropdown open.
    function enterFolderRenameMode(header, folder) {
        if (!header || header.classList.contains('editing')) return;
        cancelActiveRowEditor();

        const hidden = Array.prototype.filter.call(header.children, function(el) {
            return el.classList.contains('projectPickerFolderName')
                || el.classList.contains('projectPickerFolderCount')
                || el.classList.contains('projectPickerRowMore');
        });

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'projectPickerRenameInput projectPickerFolderRenameInput';
        input.value = folder;
        input.maxLength = 40;
        input.setAttribute('aria-label', 'Rename folder');
        input.addEventListener('click', function(event) { event.stopPropagation(); });

        header.classList.add('editing');
        hidden.forEach(function(el) { el.style.display = 'none'; });
        header.appendChild(input);
        input.focus();
        if (typeof input.select === 'function') input.select();

        let settled = false;
        const api = { cancel: cancel };
        activeRowEditor = api;

        // The dropdown's Escape dismisser is a document capture listener, so
        // the input claims Escape from a window capture listener, which runs
        // first — Escape cancels the rename and the dropdown stays open.
        function onEscape(event) {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
        }
        window.addEventListener('keydown', onEscape, true);

        function teardown() {
            window.removeEventListener('keydown', onEscape, true);
            if (input.parentNode) input.parentNode.removeChild(input);
            hidden.forEach(function(el) { el.style.display = ''; });
            header.classList.remove('editing');
            if (activeRowEditor === api) activeRowEditor = null;
        }

        function cancel() {
            if (settled) return;
            settled = true;
            teardown();
        }

        function commit() {
            if (settled) return;
            const next = input.value.trim();
            if (!next || next === folder) { cancel(); return; }
            const wasCollapsed = getCollapsedFolders().indexOf(folder) !== -1;
            let members = [];
            try { members = JSON.parse(header.dataset.members || '[]'); } catch (e) { members = []; }
            settled = true;
            teardown();
            listLogic.renameProjectFolder(folder, next);
            const renamed = (members.length && listLogic.getProjectFolder(members[0])) || next;
            setFolderCollapsed(folder, false);
            if (wasCollapsed) setFolderCollapsed(renamed, true);
            rebuildPickerRowsInPlace();
            const newHeader = Array.prototype.find.call(
                projectPickerDropdown.querySelectorAll('.projectPickerFolder'),
                function(el) { return el.dataset.folder === renamed; }
            );
            if (newHeader) newHeader.focus();
        }

        input.addEventListener('keydown', function(event) {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            commit();
        });
        input.addEventListener('blur', function() {
            // Deferred like the row editor, so a dropdown dismissal settles as
            // a cancel before this would commit.
            setTimeout(function() {
                if (settled) return;
                commit();
            }, 0);
        });
    }

    // A ⋯ menu button for a dropdown row or folder header. Its click (and
    // Enter / Space, via the native button) is stopped so it neither selects
    // the project nor toggles the folder; onOpen gets the button to anchor to.
    function buildMoreButton(ariaLabel, onOpen) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'projectPickerRowMore';
        btn.setAttribute('aria-label', ariaLabel);
        btn.setAttribute('aria-haspopup', 'menu');
        btn.textContent = '⋯';
        btn.addEventListener('click', function(event) {
            event.stopPropagation();
            onOpen(btn);
        });
        btn.addEventListener('contextmenu', function(event) {
            // Right-clicking the button opens the same menu under it.
            event.preventDefault();
            event.stopPropagation();
            onOpen(btn);
        });
        return btn;
    }

    // Right-click plus a ~500ms touch long-press on a folder header open the
    // folder menu — the same gesture pair (and 10px movement cancel) the
    // project rows use below.
    function attachFolderHeaderContextMenu(header, folder) {
        header.addEventListener('contextmenu', function(event) {
            event.preventDefault();
            showFolderContextMenu(event.clientX, event.clientY, folder, header);
        });

        let lpTimer  = null;
        let lpStartX = 0;
        let lpStartY = 0;
        let lpFired  = false;

        header.addEventListener('touchstart', function(event) {
            if (event.touches.length !== 1) return;
            const t = event.touches[0];
            lpStartX = t.clientX;
            lpStartY = t.clientY;
            lpFired  = false;
            lpTimer  = setTimeout(function() {
                lpFired = true;
                showFolderContextMenu(lpStartX, lpStartY, folder, header);
            }, 500);
        }, { passive: true });

        header.addEventListener('touchmove', function(event) {
            if (!lpTimer) return;
            const t = event.touches[0];
            if (Math.abs(t.clientX - lpStartX) > 10 || Math.abs(t.clientY - lpStartY) > 10) {
                clearTimeout(lpTimer);
                lpTimer = null;
            }
        }, { passive: true });

        header.addEventListener('touchend', function(event) {
            if (lpTimer) {
                clearTimeout(lpTimer);
                lpTimer = null;
            }
            if (lpFired) {
                // long-press already opened the menu — suppress the tap
                // (collapse toggle) that would otherwise follow.
                event.preventDefault();
                lpFired = false;
            }
        });

        header.addEventListener('touchcancel', function() {
            if (lpTimer) {
                clearTimeout(lpTimer);
                lpTimer = null;
            }
        });
    }

    // Wire the delete context menu onto a dropdown row: desktop right-click
    // plus a ~500ms touch long-press with a 10px movement-cancel threshold (so
    // a scroll never fires the menu), mirroring projectRow.js's pattern.
    function attachProjectPickerRowContextMenu(row, projectName) {
        row.addEventListener('contextmenu', function(event) {
            event.preventDefault();
            showProjectRowContextMenu(event.clientX, event.clientY, projectName, row);
        });

        let lpTimer  = null;
        let lpStartX = 0;
        let lpStartY = 0;
        let lpFired  = false;

        row.addEventListener('touchstart', function(event) {
            if (event.touches.length !== 1) return;
            const t = event.touches[0];
            lpStartX = t.clientX;
            lpStartY = t.clientY;
            lpFired  = false;
            lpTimer  = setTimeout(function() {
                lpFired = true;
                showProjectRowContextMenu(lpStartX, lpStartY, projectName, row);
            }, 500);
        }, { passive: true });

        row.addEventListener('touchmove', function(event) {
            if (!lpTimer) return;
            const t = event.touches[0];
            if (Math.abs(t.clientX - lpStartX) > 10 || Math.abs(t.clientY - lpStartY) > 10) {
                clearTimeout(lpTimer);
                lpTimer = null;
            }
        }, { passive: true });

        row.addEventListener('touchend', function(event) {
            if (lpTimer) {
                clearTimeout(lpTimer);
                lpTimer = null;
            }
            if (lpFired) {
                // long-press already opened the menu — suppress the tap
                // (project navigation) that would otherwise follow.
                event.preventDefault();
                lpFired = false;
            }
        });

        row.addEventListener('touchcancel', function() {
            if (lpTimer) {
                clearTimeout(lpTimer);
                lpTimer = null;
            }
        });
    }

    // Dismiss the dropdown when the viewport crosses down to mobile widths where
    // the drawer takes over; while it stays at desktop, re-anchor it to the pill.
    window.addEventListener('resize', function() {
        if (!projectPickerIsOpen()) return;
        if (window.innerWidth < 1024) { closeProjectPicker(); return; }
        positionProjectPicker();
    });

    return {
        open: openProjectPicker,
        close: closeProjectPicker,
        toggle: toggleProjectPicker,
        isOpen: projectPickerIsOpen,
        cancelInlineCreate: cancelInlineCreate,
    };
}
