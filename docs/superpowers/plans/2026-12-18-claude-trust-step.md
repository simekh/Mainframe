# Claude Code trust step Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code task whose `-w` launch fails because the folder isn't trusted yet shows Claude Code's trust question in its own pane, then launches again after a Yes.

**Architecture:** The Claude Code adapter offers a trust step (`claude --settings <file> "/exit"`, with a SessionStart hook writing a marker). TaskService follows a session that ended by itself, non-zero, before any report, with that step as a new session, then with the original launch once the marker is there. The view marks the step so the board puts the card in Needs you. The manager says when it stopped before it started.

**Tech Stack:** TypeScript, Electron main, Solid renderer, vitest, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-18-claude-trust-step-design.md`

## Global Constraints

- Nothing reads or writes `~/.claude.json`.
- Codex and OpenCode launches are unchanged: no trust step for them.
- No project-specific value, and nothing that assumes one open project.
- Problem line, verbatim: `Claude Code wasn't allowed to work in this folder, so the task didn't start. Reopen asks again.`
- Manager note, verbatim: `The manager stopped before it started. If it asked whether you trust this folder, Restart and choose yes.`
- Card label: `Asks to trust folder`.
- CHANGELOG line under `## Unreleased`.

## Review Focus

- The owner closes a task while its step shows the question: no relaunch, and no problem line.
- Mainframe quits during the step: the task stays open, and the next start asks again.
- A launch that fails again after a Yes (some other error) ends the task as before. It doesn't loop into a second step.
- A Reopen with a carry-on prompt owed, refused at the question: the next Reopen still sends the prompt.
- A spawn that failed (no exit code) gets no step.

---

### Task 1: Adapter trust step + TaskService chaining

**Files:**
- Modify: `src/main/agents/agent.ts`: `TrustStep` type and optional `AgentAdapter.trustStep`.
- Modify: `src/main/agents/claude.ts`: `trustStep` for Claude Code. Rename the `hookSettings` option `manager` to `startOnly`.
- Modify: `src/main/tasks/taskService.ts`: `onSessionExit(sessionId, exit?)`, and per-session `reported`, `trust` and `trustDone`.
- Modify: `src/shared/types.ts`: `TaskView.session.asksTrust?: true`.
- Test: `src/main/tasks/taskService.test.ts`

**Interfaces:**
- Produces: `interface TrustStep { launch: LaunchArgs; accepted(): boolean }`.
- Produces: `AgentAdapter.trustStep?(o: { bin: string; nodeBin: string | null; dir: string }): TrustStep`.
- Produces: `TaskService.onSessionExit(sessionId: string, exit?: { exitCode: number; signal: number | null }): void`.

- [ ] Test "a Claude Code task whose launch fails before reporting asks to trust the folder in its pane, then launches again":
  - Exit `{exitCode: 1, signal: null}`, with no status.
  - The view's session id changes and `asksTrust` is true.
  - The step's launchSpec argv is `['claude', '--settings', join(taskDir, 'trust', 'settings.json'), '/exit']`, with cwd the project folder.
  - Write the marker `taskDir/trust/session-start.json` and end the step with exit 0. A new session runs the original argv, `asksTrust` is gone, and the task is open.
- [ ] Test "a No at the trust question pauses the task, which says why, and Reopen asks again". After a Reopen with a carry-on prompt owed:
  - The step ends with exit 1 and no marker.
  - The task is closed with the problem line, and the next reopen's argv still ends with RESUME_PROMPT.
- [ ] `it.each` "no trust step when …". Each row ends as before: the task is closed, there is no session, and no problem line.
  - the session reported a state first;
  - it exited by a signal;
  - it exited 0;
  - the spawn failed (no exit);
  - the owner closed it;
  - the app is quitting;
  - Codex and OpenCode tasks;
  - the relaunch after a Yes failed again.
- [ ] Test "closing a task while it asks to trust the folder ends it without a relaunch or a problem".
- [ ] Implement, then run `npx vitest run src/main/tasks src/main/agents` and `npm run typecheck`, then commit.

### Task 2: Manager says it stopped before it started

**Files:**
- Modify: `src/shared/types.ts`: `ManagerView.stoppedEarly?: true`.
- Modify: `src/main/manager/managerService.ts`: set it on an exit by itself, with no signal (any code: Esc exits 0), before any report, while not quitting. Clear it at the next launch.
- Modify: `src/renderer/src/manager/ManagerColumn.tsx`: the note text when `stoppedEarly`.
- Test: `src/main/manager/managerService.test.ts`, a table of exits: by itself before a report → true; after a report, by a signal, on quit, or a spawn failure → absent.
- [ ] Test, implement, run, commit.

### Task 3: Board and panel show the question (frontend-design)

**Files:**
- Modify: `src/renderer/src/board/lanes.ts`: a `trust` standing: Needs you, glyph `ask`, label `Asks to trust folder`, tone `warn`. Activity line: `Answer Claude Code's question to start`.
- Modify: `src/renderer/src/panel/SessionPanel.tsx`, `app.css`: a one-line note above the terminal while `asksTrust`.
- Test: `src/renderer/src/board/lanes.test.ts`, one row of the lane table.
- [ ] Test, implement, run, commit.

### Task 4: e2e stand-in and flow; CHANGELOG

**Files:**
- Modify: `e2e/fake-claude.cjs`. Under `FAKE_CLAUDE_UNTRUSTED=1`, a `-w` or `--worktree` launch without `<logDir>/trusted` prints the error and exits 1. The step (`… /exit`) prints a question and reads a line. On `y`, it runs the SessionStart hook from its settings, writes `<logDir>/trusted` and exits 0; on anything else, it exits 1. Without the variable, the step runs the hook and exits 0. The step is never recorded as a launch.
- Test: `e2e/tasks.e2e.ts`, "a task in a folder Claude Code hasn't trusted asks in its pane, then starts". The card shows `Asks to trust folder`; typing `y` gives the recorded `-w` launch.
- Modify: `CHANGELOG.md`, and the README line on trust.
- [ ] Test, implement, run the e2e test, commit.
