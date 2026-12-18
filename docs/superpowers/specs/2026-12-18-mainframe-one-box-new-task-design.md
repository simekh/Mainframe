# New Task with one box: the task names itself

## Why

The owner finds the Title field in New Task unneeded: one box that says what to do is enough to start a task
(owner, 2026-12-18). Today the box has a required Title and an optional Description. A task still needs a short name
for its board card, its branch and the manager's reports, so Mainframe makes one from the text.

## Goals

- New Task has one text box, required. Start, Cmd/Ctrl+Enter, paste and drop of files all work as today.
- The session starts at once with the whole text as its brief. Nothing waits for the name.
- The card first shows the start of the text, then a short name that Mainframe has a cheap model write from the text,
  within seconds.

## Non-goals

- Renaming a task by hand, or renaming tasks started by the manager (`start_task`) or from a Todo card: those keep the
  title they come with.
- Renaming the branch or worktree once the name arrives. The branch is made from the text's first words at start and
  stays.
- A setting to turn naming off.

## Anti-goals

- A start that waits on the naming run, or fails because of it. A naming run that fails leaves the card as it was.
- A naming run that can act: it gets no tools, no connectors, no project folder to work in.
- Anything specific to the owner's projects or tooling (this repo's CLAUDE.md, "Mainframe is project-agnostic").

## Approaches

1. A Mainframe MCP tool the session calls to name its task. Every task would get Mainframe's MCP server (today only
   Trello-card tasks do); OpenCode only with its own config. Costs a few tokens in the session.
2. **Picked by the owner:** Mainframe asks a small model itself, at start, through a one-off headless run of an
   agent's CLI, as the Todo sync already does (`runSync`, the `SyncAdapter`s). The session is untouched; each task pays
   for one short extra run, and each agent's headless mode has to keep working.
3. Read the terminal title Claude Code sets. Free, but only Claude Code sets one, and it isn't written for a card.

The owner picked 2 (2026-12-18).

## Design

### The dialog

- One `textarea`, focused when the box opens, with a label such as "What should this task do?" and no "(optional)".
  The old title input and its label go. Start is disabled while the text is blank.
- The request to main carries the text as `description` and a `title` derived in the dialog (below), so main's
  `StartRequest` keeps its shape. A flag on the request (`nameIt: true`, the builder names it) says the task came from
  the box and is to be named.

### The interim title and the branch

- Interim title: the first non-blank line, cut at a word boundary to about 80 characters (builder's call on the exact
  cap). It is short enough for the card (which clamps to two lines) and for the Windows command line, which carries
  the title inline while a long description can move to a file (`fitsWindowsCommandLine`).
- The slug and branch come from the interim title through `slugify`, as today.
- The opening prompt carries the whole text once. Builder's call how: drop the `Task:` line for a box task, or keep it
  and accept that it repeats the start of the text.

### The naming run

- Started by `TaskService` right after the task is recorded, in the background, only for a box task.
- Runs on the task's own agent (the one picked in the box), as its headless mode: no tools, no MCP, no session saved,
  in a folder of Mainframe's data folder rather than the project, so it loads no project instructions. The prompt
  (on stdin) gives the task's text, quoted as data, and asks for a short name: about 3 to 7 words, in the text's
  language, sentence case, no quotes or trailing full stop.
- Model: the cheapest that does the job. Claude Code: `haiku`, as the sync uses. OpenCode: the sync's model
  (`syncModel`) when one is set, else no naming run. Codex: its cheapest model or lowest effort that its CLI offers.
  Check each CLI's current docs for the flags (a bare or no-settings mode for Claude Code, Codex's model and schema
  flags), as the user's instructions require. Claude Code's `--bare` may work only with an API key; if so, a
  subscription login can't use it, and the run takes the sync's way instead (`-p`, `--tools ''`, its own `--settings`).
- OpenCode's `syncModel` is an agent setting `TaskService` can't reach today: the builder adds that link.
- Every box task gets a naming run, even one whose text is already short (simpler; my call).
- A time limit of about a minute, through `runSync`'s timeout and stop. A run still going at Quit or at the project's
  close is stopped, and the interim title stays: no retry at the next open, nothing new in `state.json` (my call).
- The answer: one line, trimmed, quotes stripped, cut to about 80 characters. A blank or unreadable answer counts as a
  failure.
- On success `TaskService` sets the task's `title`, saves `state.json` and sends the usual tasks-changed event, so the
  card, the panel and the manager's `list_sessions` see the new name. If the task is gone (discarded) by then, nothing
  happens. On failure: a `warn` line in the log, no banner, the interim title stays.

### Where the code goes

- A naming method on each agent adapter beside its sync, or a small `NameAdapter` per agent; builder's call. It reuses
  `runSync` and each agent's answer reader where they fit, and adds no second copy of the spawn and kill logic.
- The renderer derives the interim title with a small pure function beside `modelPick.ts`.

## Tests

- e2e (through the dialog): a task started from the box with two lines of text gets the slug of its first line, its
  prompt holds the whole text, and its card shows the name the fake agent's naming run answered. A naming run that
  fails leaves the interim title.
- Unit: the interim title's cut (table of cases), and each agent's naming answer reader (table of outputs).
- The e2e assertions that use `new-task-title` to mean "the dialog closed" (`tasks.e2e.ts`, `codex.e2e.ts`,
  `projects.e2e.ts`) are repointed, not left passing on a missing element. The helpers in `e2e/tasks.ts` and
  `opencode.e2e.ts`, and the focus checks in `shortcuts.e2e.ts` and `projects.e2e.ts`, move to the box.
- The fake agents in `e2e` learn to answer a naming run.

## Release note

`CHANGELOG.md`, under `## Unreleased`: "New: New Task has a single box for what the task should do; Mainframe gives the
task a short name from it."

## Left to the builder

The exact title cap, the flag's name, the adapter shape, how the prompt avoids repeating the text, the naming prompt's
wording, and each CLI's flags after checking its current docs.
