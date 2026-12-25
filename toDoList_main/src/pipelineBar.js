// The desktop top bar's pipeline chips: entries ready to run, the assistant's Runs list, and the linked repos, each one click away from any view.
//
// createPipelineBar() builds #pipelineBar and keeps its three chips painted for
// the selected project. Whatever it needs from the app arrives as deps (main.js
// wires them), so this module imports neither main.js nor toDoRow.js. The counting
// and the three open actions are exported apart from the chips, so another
// pipeline surface can reuse them. style.css keeps the bar off screen below 1024px.
import { ACTIVE_RUN_CHANGE_EVENT } from './runState.js';

// U+FE0E keeps the triangle a text glyph, as on the filter bar's own "▶ N".
const READY_GLYPH = '▶︎';

// A repository (a bound book). Shown only where the word "Repos" is dropped for width.
const REPOS_ICON =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M5 19.5V5a2 2 0 0 1 2-2h12v18H6.5a1.5 1.5 0 0 1 0-3H19"/>' +
    '</svg>';

// deps:
//   onReadyCount(fn)          — register for the filter bar's count of unrun entries
//   openRunDeck()             — open the run deck over those entries
//   readActiveRun(project)    — runState's record of the project's run in flight
//   getSelectedProjectName()
//   openAssistantOnRuns()
//   isAssistantUnavailable()  — true on a project with no routed repo
//   showAssistantUnavailable(anchorEl)
//   getTargets()              — the cached inject targets
//   reloadTargets()           — read them again; resolves once the cache is fresh
//   openInjectSettings()


// ── COUNTS ──

// Rows from before the `enabled` column carry no value and count as enabled.
export function enabledTargets(deps) {
    return deps.getTargets().filter(function(t) { return t && t.enabled !== false; });
}

export function countEnabledRepos(deps) {
    return enabledTargets(deps).length;
}

export function hasActiveRun(deps) {
    return !!deps.readActiveRun(deps.getSelectedProjectName());
}


// ── OPEN ACTIONS ──

export function openReady(deps) {
    deps.openRunDeck();
}

// With no routed repo there is no Runs list: explain why, at `anchorEl`, instead.
export function openRuns(deps, anchorEl) {
    if (deps.isAssistantUnavailable()) deps.showAssistantUnavailable(anchorEl);
    else deps.openAssistantOnRuns();
}

export function openRepos(deps) {
    deps.openInjectSettings();
}


// ── THE BAR ──

function buildChip(id, title, parts) {
    const btn = document.createElement('button');
    btn.id = id;
    btn.type = 'button';
    btn.className = 'pipelineChip';
    btn.title = title;
    btn.append(...parts);
    return btn;
}

function buildPart(className, text) {
    const part = document.createElement('span');
    part.className = className;
    part.textContent = text;
    return part;
}

export function createPipelineBar(deps) {
    const el = document.createElement('div');
    el.id = 'pipelineBar';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Pipeline');

    const readyCount = buildPart('pipelineChipCount', '0');
    const readyChip = buildChip('pipelineReadyChip', 'Entries ready to run', [
        buildPart('pipelineChipGlyph', READY_GLYPH),
        readyCount,
        buildPart('pipelineChipWord', 'Ready'),
    ]);

    const runsLabel = buildPart('pipelineChipLabel', 'Runs');
    const runsChip = buildChip('pipelineRunsChip', 'Open Runs', [
        runsLabel,
        // The same breathing dot the Stream tab shows while a run is going.
        buildPart('agentWorkingMarker', ''),
    ]);

    const reposIcon = buildPart('pipelineChipIcon', '');
    reposIcon.innerHTML = REPOS_ICON;
    const reposCount = buildPart('pipelineChipCount', '0');
    const reposChip = buildChip('pipelineReposChip', 'Inject settings', [
        reposIcon,
        buildPart('pipelineChipWord', 'Repos'),
        reposCount,
    ]);

    el.append(readyChip, runsChip, reposChip);

    let ready = 0;

    function refresh() {
        readyCount.textContent = String(ready);
        readyChip.disabled = ready === 0;
        readyChip.setAttribute('aria-label', ready + (ready === 1 ? ' entry' : ' entries') + ' ready to run');

        const running = hasActiveRun(deps);
        runsLabel.textContent = running ? 'Running' : 'Runs';
        runsChip.classList.toggle('pipelineChip--running', running);
        runsChip.setAttribute('aria-label', running ? 'Runs, one running' : 'Runs, none running');

        const repos = countEnabledRepos(deps);
        reposCount.textContent = String(repos);
        reposChip.setAttribute('aria-label', repos + (repos === 1 ? ' repo' : ' repos') + ', open Inject settings');
    }

    readyChip.addEventListener('click', function() { openReady(deps); });
    runsChip.addEventListener('click', function() { openRuns(deps, runsChip); });
    reposChip.addEventListener('click', function() { openRepos(deps); });

    deps.onReadyCount(function(count) {
        ready = count;
        refresh();
    });
    document.addEventListener(ACTIVE_RUN_CHANGE_EVENT, refresh);
    document.addEventListener('injectTargetsLoaded', refresh);
    // Fired as soon as a target is saved or deleted, before the cache is read again,
    // so counting straight away would repaint the old number.
    document.addEventListener('injectTargetsChanged', function() {
        deps.reloadTargets().then(refresh);
    });
    refresh();

    return { el, refresh };
}
