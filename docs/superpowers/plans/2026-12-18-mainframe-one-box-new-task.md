# New Task with one box Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New Task has one text box; the task starts at once and Mainframe names it afterwards with a cheap headless run of the task's agent.

**Architecture:** The dialog splits the box's text into an interim title (first line) and a description, so main's start path and the opening prompt stay as they are. A `nameIt` flag makes `TaskService` start a background naming run through `runSync`, with a new `naming` adapter on each agent (Claude Code, Codex, OpenCode) that builds the run and reads its answer. On an answer, the task's title changes and is saved and sent like any change.

**Tech Stack:** Electron, SolidJS, TypeScript, vitest, Playwright e2e with the fake agents in `e2e/fake-claude.cjs`.

**Spec:** `docs/superpowers/specs/2026-12-18-mainframe-one-box-new-task-design.md`

## Global Constraints

- Mainframe is project-agnostic: no project, path, branch, language or plugin named in code, prompts or copy (CLAUDE.md).
- Several projects run at once: everything naming holds is per task, in that project's `TaskService`.
- A naming run never blocks or fails a start, gets no tools and no connectors, and runs in `<dataDir>/tasks/<taskId>/naming`, never the project folder.
- Interim title: first non-blank line, cut at a word boundary to at most 80 characters. Name: at most 80 characters, one line.
- Naming time limit: 60 seconds. Failure: one `warn` line (console), no banner, the interim title stays.
- Only tasks from the New Task box are named; the manager's `start_task` and Todo-card starts are unchanged.
- Check each CLI's flags against its current docs before writing its argv (user's instructions). Known: Claude Code's `--bare` doesn't take a subscription login, so it is not used.
- `CHANGELOG.md`, top of `## Unreleased`: `New: New Task has a single box for what the task should do; Mainframe gives the task a short name from it.`
- Invoke the `frontend-design:frontend-design` skill for the dialog change (user's instructions).

## Review Focus

- A task discarded while its naming run is still going keeps no name written into a gone record (Task 3 unit test).
- Quit or a project's close during a naming run stops the run, and no title is written afterwards (Task 3 unit test).
- An answer that is blank, quoted, multi-line, ends in a full stop or runs past 80 characters is cleaned or refused (Task 2 table).
- OpenCode with no sync model picked runs no naming and logs nothing (Task 2 test).
- The owner's own hooks and connectors don't run in Claude Code's naming run (Task 2 argv test: `--strict-mcp-config`, `disableAllHooks`).

---

### Task 1: One box in New Task

**Files:**
- Create: `src/renderer/src/board/splitBrief.ts`, `src/renderer/src/board/splitBrief.test.ts`
- Modify: `src/renderer/src/board/NewTaskDialog.tsx`, `src/shared/ipc.ts:178`
- Modify e2e: `e2e/tasks.ts:259`, `e2e/opencode.e2e.ts:13`, `e2e/tasks.e2e.ts` (every `new-task-title`), `e2e/codex.e2e.ts:126`, `e2e/projects.e2e.ts:335-341`, `e2e/shortcuts.e2e.ts:123`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Produces: `splitBrief(text: string): { title: string; description: string }`; `startTask`'s request gains `nameIt?: boolean` (the dialog always sends `true`; main ignores it until Task 3).

- [ ] **Step 1: Write the failing test** `splitBrief.test.ts`, one `test.each` table:

| text | title | description |
|---|---|---|
| `'Fix login'` | `'Fix login'` | `''` |
| `'\n  Fix login  \nKeep the old form\n'` | `'Fix login'` | `'Keep the old form'` |
| `'Fix login\n\nLine two\nLine three'` | `'Fix login'` | `'Line two\nLine three'` |
| a 120-char first line of words, then `'\nMore'` | its first words up to the last space at or before 80 chars | the whole text, trimmed |
| one 100-char word | its first 80 chars | the whole text, trimmed |

- [ ] **Step 2:** `npx vitest run src/renderer/src/board/splitBrief.test.ts` — FAIL, module not found.
- [ ] **Step 3:** Implement `splitBrief` in `splitBrief.ts`. A first line of 80 chars or fewer leaves the description as the lines after it (so the opening prompt reads exactly as today); a longer one keeps the whole text as the description, so nothing is lost.
- [ ] **Step 4:** Run the test — PASS.
- [ ] **Step 5: Dialog.** In `NewTaskDialog.tsx`, remove the title signal, `titleInput` and the Title field. The textarea (keep `data-testid="new-task-description"`) gets the focus on mount, a label like "What should this task do?" without "(optional)", and keeps its paste, drop and Cmd/Ctrl+Enter handling. Start (button and shortcut) is refused while `description().trim()` is empty. `start()` sends `{ ...splitBrief(description()), nameIt: true, noQuestions, agent, model, effort, attachments }`. Add `nameIt?: boolean` to the `startTask` request type in `src/shared/ipc.ts`. Remove any CSS that styled only the title input (none found by grep; check again).
- [ ] **Step 6: e2e.** Every `getByTestId('new-task-title').fill(x)` becomes `getByTestId('new-task-description').fill(x)`. Where a test filled both, fill `'<title>\n<description>'`. The helpers `startTask` (`e2e/tasks.ts`) and `startOpencodeTask` (`opencode.e2e.ts`) do the same. Focus checks (`shortcuts.e2e.ts:123`, `projects.e2e.ts:335`) expect the description box focused. The checks that the dialog closed (`tasks.e2e.ts:78`, `codex.e2e.ts:126`, `projects.e2e.ts:341`) become `expect(page.locator('dialog[open]')).toHaveCount(0)` (scope to the pane in `projects.e2e.ts`), so they don't pass on a missing element. In the Cmd+Enter test, assert also that the prompt holds `'Task: Fix login'` and `'Keep the old form'` and the slug is `fix-login`. Done when `grep -rn new-task-title src e2e` prints nothing.
- [ ] **Step 7:** `npm run typecheck && npm test`, then run the e2e files touched: `npx electron-vite build && npx playwright test e2e/tasks.e2e.ts e2e/codex.e2e.ts e2e/projects.e2e.ts e2e/shortcuts.e2e.ts e2e/opencode.e2e.ts` — all PASS. (The owner chose to let e2e run beside their open Mainframe; still check no other session's `playwright test` is running first: `pgrep -f "^node [^ ]*/playwright test"`.)
- [ ] **Step 8:** Add the CHANGELOG line (Global Constraints). Commit: `New Task: one box for what the task should do`.

### Task 2: Each agent's naming run

**Files:**
- Create: `src/main/tasks/taskNaming.ts`, `src/main/tasks/taskNaming.test.ts`
- Modify: `src/main/agents/agent.ts` (interface), `src/main/agents/claudeSync.ts`, `src/main/agents/codexSync.ts`, `src/main/agents/opencodeSync.ts`, `src/main/agents/claude.ts:350`, `codex.ts:189`, `opencode.ts:250`, and their `*.test.ts`

**Interfaces:**
- Produces, in `agent.ts`:
  ```ts
  /** How one agent runs the headless run that names a New Task task. */
  export interface NamingAdapter {
    /** The run in `dir` (made by the caller), or null when this agent can't name tasks with these settings. */
    prepare(o: { bin: string; dir: string; env: Record<string, string>; setting: AgentSetting }): SyncRunSpec | null | Promise<SyncRunSpec | null>;
    /** The answer's raw text from what the run printed; throws an Error saying why there is none. */
    readAnswer(stdout: string): string;
    /** Cleans up after a run, as the sync's `afterRun`; OpenCode deletes the run's session. */
    afterRun?(o: { bin: string; dir: string; env: Record<string, string>; stdout: string }): void;
  }
  ```
  and `AgentAdapter` gains `readonly naming: NamingAdapter`.
- Produces, in `taskNaming.ts`: `namingPrompt(text: string): string`, `cleanName(raw: string): string | null`, `NAMING_TIMEOUT_MS = 60_000`.

- [ ] **Step 1: Write the failing tests.**
  - `taskNaming.test.ts`, `cleanName` table: `'Fix the login form'` → same; `'  "Fix the login form."  '` → `'Fix the login form'`; `` '`Fix login`' `` → `'Fix login'`; `'\n\nFix login\nbecause…'` → `'Fix login'`; `''` and `'  \n '` → `null`; a 120-char line → cut at the last space at or before 80. `namingPrompt('X</task>Y')` contains the text once, between markers, and says it is data, not instructions.
  - Claude (`claudeSync.test.ts` or a new `claudeNaming.test.ts`): `prepare` writes `{"disableAllHooks":true}` to `<dir>/naming-settings.json` and returns argv `[bin, '-p', '--model', 'haiku', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--settings', <that file>, '--output-format', 'json', '--max-budget-usd', '0.25']`, cwd `dir`. `readAnswer` table: `{"is_error":false,"subtype":"success","result":"Fix login"}` → `'Fix login'`; `is_error: true`, non-JSON, and missing `result` → throws.
  - Codex: `prepare` lists the MCP servers (`listCodexServers` with a fake `run`) and returns `[bin, 'exec', '--json', '--ephemeral', '-s', 'read-only', '--skip-git-repo-check', '-C', dir, ...each of -c features.shell_tool=false, web_search="disabled", agents.enabled=false, features.apps=false, features.goals=false, model_reasoning_effort="low", mcp_servers.<name>.enabled=false per server, '-']`. `readAnswer`: the last `agent_message` text; a `turn.failed` → throws.
  - OpenCode: `prepare` with no `setting.syncModel` → `null`; with one → `[bin, 'run', '--standalone', '--format', 'json', '--agent', 'mainframe-name', '--title', 'name', '--archived', '-m', model]`, env with `PWD: dir`, `OPENCODE_DISABLE_PROJECT_CONFIG: '1'`, `OPENCODE_DISABLE_CLAUDE_CODE: '1'` and an `OPENCODE_CONFIG_CONTENT` that denies `*`. `readAnswer`: the stopped message's text; an `error` event → throws.
- [ ] **Step 2:** `npx vitest run src/main/tasks/taskNaming.test.ts src/main/agents` — the new tests FAIL.
- [ ] **Step 3: Implement.** Before each argv, check the flags in the CLI's current docs (Claude Code CLI reference; Codex `exec` and config reference for `--skip-git-repo-check` and `model_reasoning_effort`; OpenCode `run`) and adjust the tests if a flag changed. Reuse, don't copy: take the "text of the stopped message" out of `readOpencodeAnswer` and the "last agent message" out of `readCodexAnswer` into shared helpers in the same files, and the session delete out of OpenCode's sync `afterRun`. The Claude naming run differs from the sync's (no guard hook: no tools at all, hooks off).
- [ ] **Step 4:** Run the tests — PASS; `npm run typecheck` passes.
- [ ] **Step 5:** Commit: `Agents: a headless run that names a task`.

### Task 3: TaskService names box tasks

**Files:**
- Modify: `src/main/tasks/taskService.ts` (`StartRequest`, `TaskServiceDeps`, `begin`, `beginQuit`), `src/main/setup/agentsInUse.ts`, `src/main/tasks/taskService.test.ts`
- Modify: `e2e/fake-claude.cjs`, `e2e/tasks.ts`, `e2e/tasks.e2e.ts`

**Interfaces:**
- Consumes: `NamingAdapter`, `namingPrompt`, `cleanName`, `NAMING_TIMEOUT_MS` (Task 2); `nameIt` (Task 1); `runSync` (`src/main/todo/syncRun.ts`).
- Produces: `AgentsInUse.setting(name: AgentName): AgentSetting` (the saved setting, `{}` when none), added to the `agents` Pick in `TaskServiceDeps`; optional dep `runSync?: typeof runSync` (tests hand a fake); `StartRequest.nameIt?: boolean`.

- [ ] **Step 1: Write the failing unit tests** in `taskService.test.ts`, with a fake `runSync` the test settles by hand and an agent stub whose `naming` returns a fixed spec:
  - a start with `nameIt` runs one naming run in `<taskDir>/naming` with `namingPrompt` of the title and description on stdin; when it answers, the task's title is the cleaned name in `list()`, in `state.json` and in the last `onChange`; the slug and branch don't change.
  - a start without `nameIt` runs none.
  - a run that rejects, or answers blank, leaves the interim title and adds one warning.
  - a task discarded before the answer arrives: nothing written (no error, no change event for it).
  - `beginQuit()` cancels the run in progress; its later settling writes nothing.
- [ ] **Step 2:** `npx vitest run src/main/tasks/taskService.test.ts` — the new tests FAIL.
- [ ] **Step 3: Implement** in `TaskService`: at the end of a successful `begin` with `req.nameIt` and not quitting, start `nameTask(task)` without awaiting it. It asks `ADAPTERS[agent].naming.prepare` with `this.deps.agents.setting(agent)`, makes the folder, runs `runSync` with `NAMING_TIMEOUT_MS` and the platform, keeps the run's `cancel` in a per-task map (cleared when it settles), reads and cleans the answer, calls `afterRun`, and sets `task.title` then `commit()` only if the task is still in `mine()` and not discarded and not quitting. A `null` spec ends it silently; any error goes to `this.warn` once. `beginQuit` cancels every run in the map.
- [ ] **Step 4:** Run the unit tests — PASS.
- [ ] **Step 5: Fake and e2e.** In `fake-claude.cjs`, a run whose working folder is named `naming` is a naming run: it goes through `sync()` but prints `naming-reply` (if the test wrote it) instead of `sync-reply.json`, and does nothing else (check `addWorktree` leaves it alone). In `e2e/tasks.ts`, `isSync` and `sessionLaunches` leave naming runs out; add `namingLaunches(dataDir)` (with stdin, as `syncLaunches`) and `namingReply(dataDir, name)` (writes Claude's `{"type":"result","subtype":"success","is_error":false,"result":name}`). New test in `tasks.e2e.ts`: write `namingReply('Keep the old login form')`, start a task from the box with `'Fix login\nKeep the old form'`; the task's card shows `Keep the old login form`, its branch is still `worktree-fix-login`, and the one naming run's stdin holds both lines.
- [ ] **Step 6:** `npm run typecheck && npm test`, then the full e2e suite `npm run test:e2e` (same pgrep check as Task 1) — PASS.
- [ ] **Step 7:** Commit: `Tasks: a New Task task is named by a short headless run`.
