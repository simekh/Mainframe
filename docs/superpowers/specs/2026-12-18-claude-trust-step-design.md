# A Claude Code task in a folder Claude Code hasn't trusted yet

## Why

A friend's first Claude Code task failed on a fresh machine: `claude -w` refuses a folder Claude Code hasn't trusted
("Workspace trust not yet accepted. Run `claude` once in this directory…"), and they had to answer the trust question
in a terminal outside Mainframe. Installing and using Mainframe should need no step outside it.

## What Claude Code does (2.1.352, checked in throwaway repos)

- `claude -w <name> …` in an untrusted folder prints the error above and exits with code 1 at once, before any OSC 7501
  query or report. The docs (code.claude.com/docs/en/worktrees) say the same: run `claude` there once.
- Plain `claude` there shows the trust question in its own screen; the highlighted answer is "No, exit".
  - Yes: the answer is saved and the session goes on. Its SessionStart hooks run.
  - No: exit code 1. Esc: exit code 0. Neither runs SessionStart.
- `claude --settings <file> "/exit"` asks the question, then quits by itself after a Yes (about 1.4 s in a trusted
  folder). It leaves no transcript.
- The answer is kept per git repository root. A trusted parent folder doesn't count for a repo inside it.
- Mainframe's early OSC 7501 answers don't disturb the question, and status reports work after a Yes.
- While the question is up, plain `claude` reports `blocked`, kind `permission`, msg "trust this folder". So the
  manager's pane already shows Needs input, and a step's card notifies.
- No flag, setting or command accepts or checks trust (code.claude.com/docs/en/security, /permissions). Only the
  question itself does.

## Goals

- A project's first Claude Code task, and a Reopen, Continue or Put back, work in an untrusted folder. The trust
  question shows in the task's own pane, and the task goes on after a Yes.
- The card says the task waits for the owner while the question is up, and so does the manager's state.
- A No leaves a paused task that says why, and Reopen asks again.

**Non-goals:** answering the question for the user, or writing `~/.claude.json` (the answer is theirs, and the file
is Claude Code's). Codex and OpenCode launches don't change: Codex asks its own trust question in its task pane.

## Approaches

1. **After the failure (chosen).** Launch `-w` as today. A Claude Code task session that ends by itself, non-zero,
   before it has reported anything, with "trust" in the end of its output (the session host keeps its last 2,000
   characters), gets a trust step in its pane: `claude --settings <step settings> "/exit"` in the
   project folder. Its SessionStart hook writes a marker. If the marker is there when the step ends, the task's own
   launch runs again, once. Trusted folders cost nothing, and nothing reads `~/.claude.json`.
2. **Read `~/.claude.json` first.** It is undocumented and keyed by git root, and Windows' key format is untested.
   A wrong read adds a second `claude` start, with the user's own SessionStart hooks, to every launch.
3. **Chain the steps in SessionHost, under one session id.** That puts trust logic in the generic pty layer, which
   would also have to tell TaskService about "asking" and "refused". TaskService already swaps sessions on Reopen.

## Design

- **Adapter:** an optional `trust: { refused(output), step({ bin, nodeBin, dir }) }`; `step` returns the step's
  launch and `accepted()`. Only Claude
  Code's adapter has one. The step has its own folder (`<task>/trust/`) with its own settings and marker, never the
  task's `session-start.json`, which says whether the conversation began. The marker is cleared before each step.
- **TaskService:** each session notes whether it reported a state. In `onSessionExit`, a qualifying session is followed
  by the step as a new session of the same task. A qualifying session is one that:
  - ended by itself with a non-zero exit code and no signal, never reported, and its output's end says the folder
    isn't trusted (so a resume of a chat Claude Code has deleted, or a bad flag, ends as before);
  - wasn't closed by the owner, while Mainframe isn't quitting;
  - belongs to an agent that has a trust step, and isn't itself a step or a launch already retried after one.

  The step carries the original launch, its turn state and any Put back wait.
  - Step ends with the marker: the original launch runs again as a new session, and is never followed by another step.
  - Step ends without it (No, Esc, or it ended on its own): the task pauses with the problem line "Claude Code wasn't
    allowed to work in this folder, so the task didn't start. Reopen asks again." A carry-on prompt still owed stays
    owed, and Put back gives up.
  - Closed by the owner, or ended by a quit: it ends as any session does.
  - Statuses from a step session don't count as the task's turn.
- **TaskView:** `session.asksTrust` is set while the step runs. The board puts the card in Needs you, labelled
  "Asks to trust folder", which also notifies. The side panel shows a one-line note above the terminal: choose "Yes,
  I trust this folder" to start, No pauses the task.
- **Manager:** it runs plain `claude` in the project folder, so the question already shows in its pane. A manager that
  ends by itself before it began (no report other than blocked) now says so: "The manager stopped before it started. If it asked
  whether you trust this folder, Restart and choose yes." That replaces "Restart continues its chat".
- **Several tasks at once:** each failed launch gets its own step and question. It is rare (a Claude Code manager has
  already been trusted), and answering one Yes and then the others is harmless.

## Left to the builder

The exact wording of the card's activity line and the panel note, and the e2e stand-in's way of playing the refused
`-w` and the step.
