# CLAUDE.md

Guidance for Claude when writing or reviewing code in this repo. Rules here are enforced by automated review — keep them concrete and verifiable.

## Project overview

A single-page todo list web app. Users create projects in a left sidebar, add todo items to the selected project, and manage them (edit, delete, check off, reorder). Runs in the browser with no backend — all state is client-side, persisted via `localStorage`. Bundled with webpack.

## Stack and constraints

- Vanilla JavaScript (no framework). Do not introduce React, Vue, Svelte, or any other framework.
- Plain CSS. Do not introduce Tailwind, CSS-in-JS, or preprocessors.
- Webpack handles bundling; Babel handles transpilation. Do not change the build toolchain.
- No new dependencies without an explicit task instruction to add one. This includes drag-and-drop libraries, date libraries, UI component libraries, and icon packages.
- Use native browser APIs wherever possible (HTML5 drag-and-drop, `localStorage`, `addEventListener`, etc.).

## Repo layout

- `toDoList_main/` — project root. Contains `package.json`, `webpack.config.js`, `.babelrc`, and the `src/` and `dist/` folders.
- `toDoList_main/src/` — all source code, assets, fonts, and icons.
- `toDoList_main/dist/` — webpack build output. **Never edit files here directly; they are regenerated on build.** Do not commit changes to `dist/` as part of a feature or bug task.
- `toDoList_main/node_modules/` — dependencies. Never edit.
- `TODO.md`, `CLAUDE.md`, `claude-config.md`, `README.md` — all at the repo root, one level above `toDoList_main/`.

## Source file organization

All source lives in `toDoList_main/src/`. Each JS file has a defined responsibility — stay within it:

- `toDoList_main/src/index.js` — DOM structure and markup rendering. Owns what the page looks like.
- `toDoList_main/src/main.js` — App bootstrap and event wiring. Owns how user actions connect to logic.
- `toDoList_main/src/toDo.js` — Rendering and interaction for todo items within the selected project.
- `toDoList_main/src/listLogic.js` — Data model for projects and todo items. All mutations to the data model go through here.
- `toDoList_main/src/style.css` — All styling. No inline styles in JS or HTML unless computed dynamically (e.g., drag position).

Do not mutate the data model from UI files (`index.js`, `toDo.js`, `main.js`). Go through `listLogic.js`.

Every `src/` JS module opens with a `//` purpose comment above its imports (its first sentence is what the Structure tab's Map lens shows), and every new module is added to an area in `toDoList_main/codemap.json`. `tests/genSrcManifest.test.js` enforces both.

When a change renames or moves code that a tour step in `toDoList_main/codetour.json` anchors to (its `file`, `symbol`, `parent` or `match` text), update the step in the same PR. `tests/genSrcManifest.test.js` fails when any tour step stops resolving.

## Assets

- Icons are SVG files committed to `toDoList_main/src/` (e.g., `addProj_button.svg`, `close-svgrepo-com.svg`, `empty_state.svg`, `favicon.svg`). When adding a new icon, commit the SVG file to `src/` and reference it — do not introduce icon libraries or icon fonts.
- Fonts are `.ttf`/`.otf` files committed to `toDoList_main/src/` (e.g., `SpaceMono-Regular.ttf`, `Zector.otf`) and loaded via `@font-face` in `style.css`. Do not introduce Google Fonts, font CDNs, or font loaders.

## Persistence

All user data (projects, todo items, theme choice, queue rail width, and any other user preferences) persists in `localStorage`. Key names use the prefix `todoapp_` (e.g., `todoapp_theme`, `todoapp_queueWidth`). State must survive page reloads.

## UI conventions

- Default theme is dark mode. A light theme exists as a user-toggleable alternative. Always honor the current theme when adding new UI — use the existing CSS variables rather than hardcoded colors.
- Modals close on: clicking an explicit close button, clicking the backdrop, and pressing Escape. All three affordances are required.
- Context menus (right-click) close on: selecting an option, clicking outside, pressing Escape, or right-clicking elsewhere. All four affordances are required.
- Destructive actions (delete project, delete todo) require a confirmation step. If the action affects other data (e.g., deleting a project with todos), the confirmation must state what will be lost.
- Text inputs used on mobile must have `font-size: 16px` or larger to prevent iOS Safari auto-zoom on focus.

## Mobile and touch

The app runs on mobile. When adding interactions:

- Right-click features must have a long-press equivalent (~500ms) for touch devices.
- HTML5 drag-and-drop events don't fire reliably on touch — add `touchstart`/`touchmove`/`touchend` handlers alongside native drag events.
- Do not suppress browser default behaviors (right-click menu, text zoom) globally. Scope suppression to the specific elements that need it.

## Scope discipline

- Keep changes scoped to the task described. Do not refactor, reformat, or fix unrelated issues in the same PR — file a new entry in `TODO.md` under the appropriate section instead.
- Do not delete or rename files unless the task explicitly requires it.
- Do not add CI workflows, license headers, or new top-level config files unless the task explicitly requires it.
- Do not modify `webpack.config.js`, `.babelrc`, `package.json`, or `package-lock.json` unless the task explicitly requires a build or dependency change.

## What not to flag in review

- Linter, formatter, or type-checker concerns (handled separately by CI).
- Missing test coverage unless the task was to add tests.
- Stylistic preferences not documented in this file.
- Pre-existing issues on lines the PR did not modify.
- Files in `dist/` or `node_modules/`.

## Large files

`toDoList_main/src/main.js` is over 25k tokens and will trip the Read tool's
default limit. Do not attempt to read it in full.

- Use `grep` (or the Grep tool) to locate the relevant section first.
- Then read only that range with `offset` and `limit` parameters.
- If you need more context around a match, widen the range — don't read the
  whole file.

## System overview

The app ships with an in-app Claude assistant — a "Claude sheet" the user opens inside the PWA. The full pipeline turns a chat into shipped code through these layers:

1. **Author (Sonnet, conversational planner).** The user opens the Claude sheet's Chat tab and talks to Sonnet to draft a TODO entry. Sonnet is the conversational planner role; its turns run through the Worker and are billed to the Anthropic Console (API). The chat round-trip is implemented by `chatWithWorker` in `toDoList_main/src/inject.js`.
2. **Inject (Cloudflare Worker).** Tapping "Inject & run" (or the per-todo inject button) POSTs the finished entry to a user-configured Cloudflare Worker — `todo-injector-worker` — which appends it to the target repo's `TODO.md` over the GitHub API. The entry carries a stable `<!-- id: <uuid> -->` marker so the Worker can dedup-by-id and later trace the entry to its merged PR. See `injectEntry` / `dispatchRun` in `inject.js`.
3. **Dispatch (`claude-run.yml`).** The same Worker fires a `workflow_dispatch` against `.github/workflows/claude-run.yml`, passing `mode` (`backlog` or `entry`), an `entry_id`, and a `correlation_id` echoed into the run name so status polling can find the run.
4. **Build (Opus, agentic builder).** `claude-run.yml` runs `anthropics/claude-code-action` with Opus (`claude-opus-4-8`), authenticated via the subscription OAuth token (Max plan quota, not an API key). Opus is the agentic builder role: it reads `.claude/routine-base.md` + `.claude/routine.md` and executes exactly one task — implement the change, run tests, open a PR, auto-merge with a merge commit.
5. **Deploy (`deploy.yml`).** Merging to `main` triggers `.github/workflows/deploy.yml`, which webpack-builds `toDoList_main/`, regenerates `dist/src-manifest.json`, and publishes `dist/` to GitHub Pages. The same `dist/` is then published a second time as an assets-only Cloudflare Worker (`toDoList_main/wrangler.jsonc`) at `https://void.rsterenchak.workers.dev`, for networks that cannot reach `*.github.io`; that step is skipped when the `CLOUDFLARE_API_TOKEN` secret is absent.

In short: Sonnet plans (Console-billed), the Worker injects and dispatches, Opus builds (Max-plan-billed), and Pages deploys — all without leaving the PWA.

## Repos and the inject registry

The Worker is multi-repo aware. The set of repos the system may inject into, dispatch runs against, and read source from is the **inject registry** — the Supabase `inject_targets` table, one row per `{ repo, filePath }` target (plus per-target settings such as `models` and `auto_merge_3p`). The Worker's `resolveTarget` reads the registry live on every request that names a repo and rejects repos with no enabled row, so registering or removing a repo takes effect immediately — no Worker redeploy. In the app, `inject.js` caches the user's rows (`loadInjectTargets` / `getCachedTargets`), and the chat workspace menu in `claudeSheet.js` is a projection of that cache, so it never drifts from the targets the user manages. The Worker's `repos` route (`fetchAllowedRepos` in `inject.js`) returns the enabled targets with their `srcPrefix` and purpose.

To add a repo to the system:

- **(a)** Ensure the GitHub PAT the Worker uses has **Contents: write** and **Actions: read + write** scope on the new repo (Contents for the `TODO.md` append, Actions to dispatch and poll the run workflow).
- **(b)** Add a `scripts/gen-src-manifest.js` to the new repo plus a deploy.yml step that runs it after the build and before the Pages publish, so the repo publishes its own `src-manifest.json` (the file picker fetches `https://<owner>.github.io/<name>/src-manifest.json` by convention). Use the `.cjs` extension when the repo's `package.json` declares `"type": "module"`, since the manifest script is plain CommonJS.
- **(c)** Register it from the PWA: Inject settings → **+ Add target**, giving the repo and its `TODO.md` path. The row is written to `inject_targets` and the Worker accepts the repo on its next request.

This repo's own manifest script is `toDoList_main/scripts/gen-src-manifest.js`, wired into `deploy.yml` — copy it as the template for a new repo.

## Three context modes

The assistant layers three independent context mechanisms, each sent as a distinct field on the Worker request and each invoked from a different UI surface. They compose — a single turn can carry all three.

- **(a) Active-repo reframe** — sent as `body.repo`. Switches the conversation frame so the Worker reframes its system prompt around the named repo. Cheap (~1.7k input tokens). Invoked by the **workspace pill** in the chat tab header (`#claudeWorkspacePill` in `claudeSheet.js`); the active workspace is tracked in `activeChatRepo` and rides on every chat turn, attachments or not.
- **(b) Attached files** — sent as `body.attach_files` (an array of repo-relative source paths). Loads real source content so the model reasons over actual code rather than guesses. Bounded at **5 files / 40KB each / 80KB total** (Worker-side; see the Worker for the exact enforcement). Typical cost ~5–25k input tokens depending on file sizes. Invoked by the **attach (📎) picker** in the composer; the current chip set accumulates per-conversation and is re-sent on every turn. All chips in one conversation must come from a single repo.
- **(c) Iterate seed** — the iterate seed is sent as `body.entry_id`, on **every turn** of an active iterate session, not just the first. The Worker resolves that entry's marker to a merged PR and assembles a seed: the PR diff plus sliced post-merge source (it caches and re-serves that seed cheaply on follow-up turns). Typical cost ~12–20k input tokens. Invoked by tapping a **SHIPPED run record** in the Runs tab, which opens an iterate chat seeded from that merged change. The active entry id is held in `activeIterateEntry` and persisted per repo under `todoapp_claudeIterateEntry` (in lockstep with the per-repo chat history), so follow-ups, INSPECT measurement turns, and a reload mid-iterate all keep the diff; the seed turn establishes it on success and clears it on a 404, "+ New Chat" and a workspace swap clear/swap it, and the No-change follow-up path sends no `entry_id`. See `requestAssistantReply` / `chatWithWorker` in `claudeSheet.js` / `inject.js`.

## Key files in this repo

The in-app assistant and its supporting pipeline are concentrated in a handful of source files. When working on assistant behavior, these are the files to reach for:

- `toDoList_main/src/claudeSheet.js` — the in-app Claude assistant sheet: chat tab, author flow, Runs tab, iterate, layout-inspector wiring, file-attach picker, the workspace pill, and POSSESSION (the ghost chip flips the whole sheet into the ghost's identity — ghost thread, ghostly composer, no model picker or attachments — over the shared plumbing in `ghostTalk.js`, never Supabase).
- `toDoList_main/src/inject.js` — all Worker calls: inject, dispatch, chat, status poll, and entry-id minting.
- `toDoList_main/src/ghostTalk.js` — the ghost's shared talk plumbing (the Worker ask/history calls through `postToWorker`, the recency-gated greeting, the in-voice error lines, the pending render) plus the DESKTOP skin: the speech bubble and ask input docked to the frozen sprite. Each surface names itself (`desktop` / `mobile`) on the payload.
- `toDoList_main/src/runState.js` — per-project active-run state shared by the TODO.md viewer's header pill and the chat ship path, so a run shipped from either surface drives the same pill and a project only runs one at a time.
- `toDoList_main/src/runLock.js` — the run lock. A run that names one entry already in `TODO.md` (every start through `dispatchEntryRun` in `todoMdViewer.js`) waits its turn on GitHub, whose `claude-run` concurrency group queues it (`queue: max` in `claude-run.yml`), and is blocked only by a redeploy: its buttons ask `isEntryRunBlocked`, and `dispatchRun` in `inject.js` sends it with `mayWait`, no probe. Every other start still goes through `isProjectRunLocked`, never through `readActiveRun` alone, and `dispatchRun` refuses it on the Worker's `active_runs` probe.
- `toDoList_main/src/phase.js` — `derivePhase`, the one place a task's pipeline phase is decided, from its `agent_queue` row first and the TODO.md markers after that. A `no_change` row with a `pr_url` is `held`, any other `no_change` or `failed` row is `stuck`; `isBlockedPhase` names the phases that wait on the user, `countReadyItems` counts entries ready to run, and `listWaitingItems` (held or stuck) and `listReviewItems` (shipped, not accepted yet) pick entries from any project's items, open or not.
- `toDoList_main/src/agentQueueStore.js` — the shared cache of `agent_queue` rows, its realtime subscription, and the dispatch reconciler that settles a finished run to `shipped`, `failed` or `no_change` on any screen. When the Worker's `resolve` answer carries an `open_pr`, the `no_change` row keeps the link and reads as held. `recheckSettledRows` (at boot) and `promoteMergedRows` (on every marker change) move such rows on once their pull request is merged or closed.
- `toDoList_main/src/runDeck.js` — the run deck: the project's injected-but-unrun entries as a card stack, opened from the task filter bar's "▶ N" button. Its own five-second timer, not the undo toast, is what dispatches, through `dispatchEntryRun` in `todoMdViewer.js`. That countdown is shared: the Pipeline view's Run and Retry buttons start it with no dialog, through `runEntryAfterCountdown`, which runs the entry in the selected project unless it is given another, and only one is pending in the whole app.
- `toDoList_main/src/runBanner.js` — the phone's running banner: one line above the bottom tab bar naming the run in flight in any project, fed by `getInFlightRuns` in `agentQueueStore.js`. A tap opens the Pipeline view, switching project first when the one run is elsewhere, and the banner is hidden while Pipeline is the active view.
- `toDoList_main/src/pipelineBar.js` — which cached inject targets count as enabled, and how many there are, for the Pipeline view (its Repos section and its lists over every repo) and the Results view.
- `toDoList_main/src/pipelineView.js` — the Pipeline view, first of the five top-level views (switched from `#viewSwitcher`, centered in the footer line `#footBar`, on desktop and from the bottom tab bar on the phone), in six parts. **Running** lists every project's runs in flight, through `selectShownRuns` in `runBanner.js`, each labelled Running (on a green row) or Queued. **Needs you** (`.pipelineWaiting`) lists the held and stuck entries of every other project routed to an enabled target (`listWaitingItems` in `phase.js`), held first, each with the "Open PR ↗" link or Retry button it would have in Ready; Retry runs the entry in its own project, and a tap on the text selects that project. **Merged, not reviewed** (`.pipelineReview`) is one line that counts the shipped entries nobody has accepted, over every such project, the selected one included (`listReviewItems` in `phase.js`), and opens into a list, newest first, with Accept on each and Accept all; both go through `acceptItems` in `taskFilter.js`, the path of Stream's Accept all, so the undo toast is the same. Both sections stop at five rows behind "Show all" and are gone when they have nothing to list. **Ready** lists the selected project's unrun entries (from `getDraftItems` in `taskFilter.js`), each with a Run button that starts the entry's run after the run deck's five-second countdown; a tap on the entry's text opens the run deck on it. Above them come its stuck entries, whose last run failed or merged nothing (`getStuckItems` in `taskFilter.js`), each with the run's reason, which a tap on the text unfolds, and a Retry button that starts the run the same way. Between the two come its held entries, whose run left its pull request open (`getHeldItems` in `taskFilter.js`), each with an "Open PR ↗" link and no Retry. Stuck and held entries are counted apart from the ready ones, in the heading and in the thin bar under it (`.pipelineReadyMeter`), whose segments are as wide as each state's share. A ready entry marked `Unattended: yes` that was never started has an "Auto" chip, and the first of them in TODO.md order, over every project routed to the repo, also has a line saying when the hourly timer starts it or what it waits for (`#pipelineAutoLine`), from the timer state, which `fetchUnattended` in `inject.js` asks for once a visit and again on coming back to the app. With no entry to list, Ready says "Checking TODO.md…" with no count until the project's TODO.md has been read (`markerReadState` in `inject.js`, through the `readyState` dep). A failed read is tried again after 2, 5 and 15 seconds while the view is on screen, and then Ready says it couldn't read the file, over a Try again button. **Finished** lists the project's finished runs, built with `buildRunRow` from `claudeSheet.js` and repainted through `onRunsChange`; its heading holds the phone's Assistant button (`#pipelineAssistantBtn`), which opens the assistant sheet. At 1024px and wider Ready and Finished are panels that fill the window and scroll inside, and Finished lists every run; below that it stops at five rows behind "Show all". **Repos** has a button per enabled target in the cached inject targets, each selecting its project and showing the repo's own ready count when it is above zero (`countReadyItems` in `phase.js`, over every project routed to the repo, once `hasMarkersForRepo` in `inject.js` says its TODO.md has been read). It is a row in a third full-height panel at 1280px and wider, with Manage in the heading; from 1024px a chip in a wrapping row under the other two that ends in Manage; and below 1024px a chip on one line that scrolls sideways, which `placeRepos` moves above Ready in the DOM. Each of those repos with a routed project has its TODO.md read once a visit, and again on coming back to the app, at every width; the counts, Needs you and the merged list all rely on it. The view also drives the running dot on the Pipeline tab (the desktop pill and the phone tab), through `onRunningChange`; the ready count beside it is heard from `applyTaskFilter` in `taskFilter.js`, and `createPipelineTabStatus` in `viewSwitcher.js` paints both.
- `toDoList_main/src/runHistory.js` — how a repo's Claude runs have gone: `readRunHistory` asks the Worker's `run_history` route through `fetchRunHistory` in `inject.js` and keeps each answer for five minutes in memory, `runOutcome` sorts one run into merged, waited, stopped by a rule or failed, and `summarizeHistory` adds any number of answers up. It touches no page.
- `toDoList_main/src/resultsView.js` — the Results view, second of the five top-level views: how the runs of every enabled repo went over the last 7, 30 or 90 days, as four totals and a row per repo, from `runHistory.js`. It belongs to no project, so selecting another one changes nothing in it.
- `toDoList_main/src/layoutInspect.js` — serializes an element's live computed layout for the inspector.
- `toDoList_main/src/settingsMenu.js` — the dropdown under the desktop top bar's Menu button (`#settingsToggle`), the one control at the bar's right end. Its Tools section opens the timer, music, focus mode, API spend and the assistant; their own buttons stay in `#navBar` but are hidden at 1024px and up, except `#pomodoroToggle` while a timer session is in progress.
- `toDoList_main/src/modelsPanel.js` — the Models panel: which model each pipeline workflow (run, triage, derive, scan, chat) runs on, per repo or globally, over the Worker's `models` / `models_get` / `models_set` routes. One panel, two openers — the desktop Menu dropdown and the mobile settings modal.
- `toDoList_main/src/main.js` — DOM, UI, and event wiring; very large, so grep with `offset`/`limit` rather than reading it in full.
- `toDoList_main/src/listLogic.js` — the data model; ALL mutations to projects and todo items route through here.
- `toDoList_main/src/style.css` — all styling and responsive breakpoints.
- `toDoList_main/scripts/gen-src-manifest.js` — the manifest generator run by `deploy.yml` on each deploy.

## Hard rollback

The pipeline is built to fix forward — iterating on a shipped change through chat cures the large majority of regressions. For the rare case where a shipped change is bad in a way that fix-forward via iterate cannot quickly cure, there is a **full-auto in-app Revert**. It rolls back a shipped change through the Worker's `revert` route: the Worker resolves the entry's `<!-- id -->` marker to its merged PR, opens a revert PR via the GitHub GraphQL `revertPullRequest` mutation, and auto-merges it — `deploy.yml` then runs automatically and the rollback ships in roughly 2 minutes. The control surfaces in two places, both via the shared `revertEntry` helper in `inject.js`:

- **Runs tab** — a Revert control on each SHIPPED row (`buildRevertControl` in `claudeSheet.js`).
- **TODO.md viewer** — a Revert pill on each completed (`- [x]`) entry row, where it replaces the "Run this entry" button (`revertCompletedEntry` in `todoMdViewer.js`).

Both confirm before acting, then handle the three Worker outcomes: `merged: true` ships the rollback; `merged: false` means the revert PR opened but didn't auto-merge (conflict, or mergeability unconfirmed), and the control switches to opening that existing revert PR rather than POSTing again; `ok: false` surfaces the error (404 nothing-to-revert, 409 already-a-revert, 5xx).

**Safety properties.** A revert can never re-revert itself: reverts never become runs or TODO.md entries, so the UI has no path to revert a revert, and the Worker additionally refuses to revert any PR whose title starts with `Revert ` (reverting a revert re-applies the original change). A successful revert is guarded against re-triggering — once merged, the control disappears (Runs tab persists `rec.reverted`; the viewer tracks the entry id in a session-scoped reverted set, so it resets on a full reload).

**Manual fallback.** For the `merged: false` case — the revert PR opened but auto-merge couldn't complete — finish it in GitHub: open the linked revert PR and merge it, or open the offending PR in the GitHub mobile app or web UI and tap **Revert**. When reverting manually via GitHub, revert ONLY the original feature PR, never a revert PR: revert PRs share titles with their originals (e.g. `Revert "[Claude] feature: X"`), and reverting a revert re-applies the original change — easy to do by mistake at a glance. Read the PR carefully before tapping Revert.

## Worker location and routes

`todo-injector-worker` is a **separate repo** — it is not part of `toDoList_TOP`. It is deployed via `npm run deploy`, which runs `wrangler deploy` under the hood, so changes to Worker behavior require editing and redeploying the Worker with `wrangler`, not this app.

The Worker exposes these routes:

- `inject` — write an entry to the target repo's `TODO.md`.
- `dispatch` — start the `claude-run.yml` workflow.
- `status` — poll a workflow run by `correlation_id`.
- `read` — read the target repo's `TODO.md`.
- `chat` — the Sonnet proxy; accepts `messages`, `entry_id`, `attach_files`, `repo`, and `telemetry` fields.
- `resolve` — find a merged PR by its `<!-- id: ... -->` marker comment.

### Worker auth

Every PWA route carries two credentials, both attached by `postToWorker` in `inject.js` (the single funnel for Worker calls):

- `Authorization: Bearer <secret>` — the shared Worker secret configured in Inject settings.
- `X-Supabase-Token: <access_token>` — the signed-in user's Supabase session. The Worker verifies it with Supabase Auth and allows the request only when the user's email is in its `ADMIN_EMAILS` secret.

A request with no valid session is refused with **401 `Sign-in required`**; a signed-in user who isn't an admin gets **403 `Admin only`**. `describeError` maps these to "Sign in to use this" and "Your account isn't an admin", and the ghost answers the 403 with an in-voice line. CI routes (`scan`, `preflight_result`, `capture_result`, `complexity_scan`, `verify_result`) are called from workflows, not the PWA, and stay on the shared secret alone.

To designate admins, set the secret on the Worker as a comma-separated list of emails: `wrangler secret put ADMIN_EMAILS` (e.g. `a@example.com,b@example.com`).

Note that `SYSTEM_PROMPT` and `ITERATE_PREAMBLE` live in the Worker, NOT in this repo — so changes to chat behavior (the conversational planner's instructions, the iterate framing) require editing and redeploying the Worker, not the app.

## Entries committed outside the PWA (todo sync)

The Worker's `inject` route writes only `TODO.md`; the todo a user sees is a Supabase `todos` row the PWA creates itself, linked to the entry by `entry_id` (the uuid in the entry's `<!-- id: <uuid> -->` marker). An entry committed to `TODO.md` by anything other than the PWA therefore has no todo unless `.github/workflows/claude-todo-sync.yml` creates one. That workflow runs `.github/scripts/todo-sync.cjs` with the repo's existing `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` secrets, and only when asked:

- a push to `main` whose commit message carries the trailer `Todo-Sync: create` (optionally `Todo-Project: <project name>`). It creates a todo for each unchecked entry the push added, in the project routed to this repo through `inject_targets`. The PWA's own inject commits carry no trailer and are skipped, because the app stamps its own todo a moment after the Worker's commit.
- **Run workflow** with an `entry_id` — the retry path, with a `dry_run` option.

The row mirrors `listLogic.addEntryTodo` + `toTodoRowPayload`, except that its `status` starts `in_progress` (as a pasted entry's does) rather than `active`. An entry whose id is already on a todo is left alone, and the job fails when an entry could not be given a todo, so file-and-app drift shows in Actions. The script takes the repo from `GITHUB_REPOSITORY` and the backlog path from the registry, so the same two files work in any onboarded repo. Its pure functions are covered by `toDoList_main/tests/todoSync.test.js`.

## Runs started by a commit (run trigger)

The Run button dispatches through the Worker, which needs the signed-in admin's session. `.github/workflows/claude-run-trigger.yml` is the way to start a run without one: it runs `.github/scripts/run-trigger.cjs`, which dispatches `claude-run.yml` in entry mode with the workflow's own token. It acts only when asked:

- a push to `main` in which a person's commit message carries the trailer `Run-Entry: <entry id>` on a line of its own, starting in the first column. A second trailer, `Run-Auto-Merge: false`, starts the run with its pull request left open. The same commit may carry `Todo-Sync: create`, so one commit can add an entry and start it; an empty commit with only the trailer starts an entry already in the file.
- **Run workflow** with an `entry_id` — the retry path, with `hold`, `gate` and `dry_run` options.

A third trailer, `Run-Gate: report` or `Run-Gate: merge` (the `gate` option on a manual run), hands the run's pull request to the merge gate below. A value it does not know reads as `report`.

It refuses, with a red job and nothing started, an id that is not an open entry in the registered backlog file at that commit, a push that names more than one entry, and any request made while the repo has a Claude run queued or in progress. A run can never start another: a push made by a bot is skipped at the job `if`, and the script ignores every commit a bot wrote or committed. Keep the trailer words out of any commit message that is not a request.

After the dispatch the script writes the run's `agent_queue` row as `recordEntryRunOnQueue` in `todoMdViewer.js` does (the todo's newest row is patched, otherwise one is inserted in the shape of `listLogic.insertDispatchedRun`), so the run shows in the Pipeline view, holds the run lock and gets its screenshots like one started from the app. A failed row write is a warning, since the run is already going. The model is the registry's `run` pick for the repo, then the owner's global pick, then the workflow default; a third-party model starts with auto-merge off unless `auto_merge_3p` is set, as the Worker's dispatch does. The script's functions, and the whole job against fakes, are covered by `toDoList_main/tests/runTrigger.test.js`.

## The merge gate

A run normally merges its own pull request inside the routine. A run started with `gate: report` or `gate: merge` (an input of `claude-run.yml`, passed through by the run trigger) leaves its pull request open instead, and the workflow's `gate` job runs `.github/scripts/merge-gate.cjs` on it. The job has its own token, so the routine's token never gains the right to start workflows, and it checks out the commit the run was started on, so the rules, the entry and the script are the default branch's, never the run's branch.

The rules are data, in `.github/merge-gate.json`: the folders a run may change alone (`allowed_roots`), single files outside them it may edit too (`allowed_files`), whether it may delete a file (`allow_named_deletions`), the files that count as tests or bookkeeping and are not held to the limits, the `never` list, the `visual` files and what they mean, the two `limits` (source files and changed lines), the `checks` that must be green, and the workflows to start after a merge (`after_merge_workflows`, because a merge made with a workflow's token starts none). The gate holds a pull request when any of these is true:

- a changed file is on the `never` list, is moved, is outside `allowed_roots` and not in `allowed_files`, or is a source file the entry's `File:` line does not name;
- a file is deleted that the entry's `File:` line does not name, tests and bookkeeping included, or that is the backlog file or in `allowed_files`; without `allow_named_deletions: true` in the rules file, any deleted file holds;
- more source files or more changed lines than the limits, tests and bookkeeping not counted, unless the entry is a visual one;
- the backlog file changes by anything other than this entry's own tick and its completion date, at the end of the title or on a line of its own right above the id marker;
- a check failed, a required check never finished, or GitHub cannot merge it cleanly.

A visual change is not held for being visual, whatever its size. An entry is visual when it carries a `Verify:` line or its `File:` line names a file on the `visual` list, so a visual entry's logic is not held to the limits either. A rules file that leaves out `hold_entries_with_verify_line: false`, `hold_files: false` or `skip_limits: true` gets the stricter rule back. `template.html` (the start-up recovery script) and `manifest.webmanifest` (how the app installs) are on the `never` list because they do more than look.

It writes its verdict on the pull request every time and labels it (`label`). `report` never merges. `merge` merges only when every rule passes, the run was not started held, and the gate has already judged `hold_first` earlier pull requests (counted by the label), so the first ones all wait for a person and show what the rules would have done. A pull request left open gets a review request for `request_review_from` (`owner` is the repo's owner). The gate never fails a run: a pull request it could not judge stays open.

When changing the gate: a rule belongs in the rules file, not in the script; `.github/**` stays on the `never` list so a run cannot merge a change to its own gate; and `toDoList_main/tests/mergeGate.test.js` reads the shipped rules file, so loosening a rule shows there.

## Unattended runs (the timer)

`.github/workflows/claude-unattended.yml` runs `.github/scripts/unattended.cjs` hourly. It starts the next open entry that carries the sub-bullet `- Unattended: yes`, through the run trigger's own code (`run-trigger.cjs`), always with the merge gate. It calls no model.

It is off unless the repository variable `UNATTENDED_RUNS` is exactly `on`; unset, the job is skipped on every tick. `UNATTENDED_DAILY_CAP` (default 10) caps the Claude runs a workflow may start in a day, runs started through the run trigger included. `UNATTENDED_GATE` is `merge` or, for any other value, `report`. `UNATTENDED_TZ` (default `America/Los_Angeles`) is the zone a day is counted in.

A tick starts at most one entry, and nothing at all while a Claude run is queued or going, while a pull request carrying the gate's label (or any run's own pull request) is open, while the newest finished run was started by a workflow and did not succeed, or once the cap is reached. An entry is started once, ever: one with a run record in `agent_queue` or a pull request carrying its id is skipped, and retrying it is a person's. A reason to wait is a green job with the reason in its summary; a red job means GitHub or the registry could not be read, or the start was refused.

The mark is a person's to set. Never add `Unattended: yes` to an entry in a run: the gate holds any pull request that changes the backlog file by more than its own entry's tick.

## Instrumentation & operating lessons

The pipeline looks deceptively simple from the outside — a green "Shipped" badge and a fresh changelog bullet suggest the work landed and works. It doesn't suggest that, and treating it as proof is how regressions slip through. The governing principle: **a green Shipped status plus a changelog entry is NOT proof a fix worked — only behavior on real data is. Always instrument, never trust the surface.** Every operating habit below exists because the surface lied at least once.

A handful of concrete instrumentation techniques carry most of the weight:

- **Worker chat telemetry via `npx wrangler tail`.** Tailing the Worker prints a `chat usage { iterate_seed: true|false, input_tokens, ... }` line per chat turn. This is the fastest way to confirm a turn actually carried the context it was supposed to: a healthy iterate-seed turn (the first turn of an iterate session, which loads the PR diff plus sliced post-merge source) lands around **12–20k input tokens**, while ordinary follow-up turns sit around **1–2k**. If an iterate turn shows 1–2k tokens, the seed silently didn't attach — the surface looked fine, the telemetry told the truth.
- **Service-worker state from DevTools.** To see whether a new service worker is waiting, installing, or active, paste this into the console (kept in raw, copy-pasteable form on purpose):

  ```js
  navigator.serviceWorker.getRegistration().then(r => console.log({waiting: !!r.waiting, installing: !!r.installing, active: r.active?.scriptURL}))
  ```

- **View-source on the live HTML** to read the content-hashed bundle filenames. Because webpack hashes the bundle name on each build, a changed hash in the served HTML proves the deploy produced a new revision (and that the service worker will pick it up) rather than serving a stale cache.
- **Probe-injection into `todoapp_claudeRuns` localStorage** to exercise the Runs-tab reconcile logic directly — write a synthetic run record into that key and watch how the UI reconciles it, instead of waiting on a full real run to reproduce a state.

Two specific behaviors — **retroactive promotion** (a run record being promoted to Shipped after the fact when its PR is detected merged) and **run dedup** (collapsing duplicate run records for the same dispatch) — each carry a dedicated **regression test**. Both shipped once as a silent no-op: the code looked correct, passed review by eye, and did nothing. We don't trust ourselves to catch the no-op pattern by code review alone, so the invariant is pinned by a test rather than by vigilance.

## Cross-cutting verification discipline for structural UI changes

When a chat turn describes moving, relocating, or restructuring a UI element, the Worker's system prompt now instructs the chat agent to lead with **proactive enumeration** of the cross-cutting concerns attached to that element — its event listeners, the state it reads or writes, any paired UI elements, and its ARIA wiring — **before** drafting a TODO entry. The user's role in that flow is to verify the enumeration is complete, add anything Sonnet missed from local knowledge the model can't see, and confirm. The outcome is a defensive entry whose acceptance criteria spell out exactly which behaviors must survive the move.

This discipline exists because early structural-UI moves broke load-bearing flows. Relocating the **workspace pill** and the **file picker** silently severed flows like injection, because the entries that described those moves named only the visual relocation and never the behaviors that depended on the moved element. The element moved; the wiring didn't come with it; the surface looked correct.

Once the cross-cutting clause was in place, subsequent structural moves shipped clean — because the enumeration forced the entry to name the invariants up front, e.g. "tapping the pill must still open the workspace menu; selecting a repo must still update `activeChatRepo`; the chat → inject flow must still send `body.repo` correctly." Naming the dependencies before the move is what turns a risky relocation into a verifiable one.
