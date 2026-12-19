# Code review and git in Mainframe: design

Design, 2026-12-19. The owner asked for Mainframe to work well for people who still read their code, not only for vibe coding. They took all seven suggestions, added a Git section in Settings to turn them on and off, and asked for no questions: "best effort". So every call below is **(designer's call)** unless marked **(owner)**. The owner tests the branch before it merges or ships **(owner)**.

Cards: #74 reading the diff, #75 refresh and viewed, #76 line comments, #77 commits, #78 open in editor, #79 card git status, #80 git buttons, #81 Settings → Git.

## 1. What exists

- The side panel's changed-files list (`ChangedFiles.tsx`) polls `changedFiles` every 5 s. A click opens the one diff window (`DiffWindow`, `DiffApp`), which shows every changed file in one scroll, read once, one column, 3 lines of context, no colours, read-only.
- `taskDiff(worktree, focus)` diffs against `diffBase` (merge-base of HEAD and origin/HEAD, else HEAD), plus untracked files, within `DIFF_LIMITS`.
- `DiffView` carries `seq`, `projectName`, `taskTitle`, `focus`, `result`; not the project folder or task id.
- Settings are in `settings.json` (`setup/settings.ts`, zod, version 2), served by `AgentsInUse.view()` as `SettingsView`, and pushed to the renderer on change.

## 2. Goals, non-goals, anti-goals

**Goals:** the seven features and the Git section, each working for any project (any language, any default branch name, any agent, no plugins), and with several projects open.

**Non-goals:** comments kept after they are sent; a review history; GitHub pull requests (push is enough; `gh` isn't assumed); rebase, stash, cherry-pick; editing code in the diff window; blame.

**Anti-goals:** anything that slows the app or the board for someone who turns the features off; a git button that loses work without a confirm; text from a diff reaching a terminal as keystrokes; a default that is the owner's editor or branch.

## 3. Settings → Git (#81)

A `git` object in `settings.json` (optional, each field optional, each dropped alone when unusable, as `terminalText` is). In `SettingsView` it is always filled:

| Field | Default | Turns on |
|---|---|---|
| `colours` | on | language colours in the diff window |
| `liveDiff` | on | refresh while open, and viewed marks |
| `comments` | on | line comments sent to the session |
| `commits` | on | the commit picker in the diff window |
| `cardStatus` | on | git status on cards and the overlap warning |
| `buttons` | **off** | commit, push, merge in the side panel |
| `editor` | `''` | the command that opens a file; empty = the system's default app |

`buttons` is off by default because it runs git outside the agent's own hooks (§9). Settings gets a "Git" section with one switch per field and a text box for the editor command, whose hint shows the `{file}` and `{line}` placeholders. A change is saved at once and sent to every window, the diff window's too (as the theme is), so it applies in every open project without a restart.

## 4. The diff view carries its task (foundation)

`DiffView` gains `dir` (project folder) and `taskId`, plus what the reader chose: `scope` and `context`. Main always derives the worktree, branch and base from `dir` + `taskId`; it never takes a path or branch from the renderer. A new IPC `diffRead(dir, taskId, { scope, context })` returns a fresh result without focusing the window or resetting its scroll; the open-from-panel path keeps its current behaviour.

## 5. Reading the diff (#74)

- **Colours:** [Shiki](https://shiki.style), pinned exactly, with its JavaScript regex engine (the page's CSP allows no WebAssembly or eval) and fine-grained imports, so only the grammars used load, lazily, by file extension. Unknown extension: no colours. Highlighting runs in the diff window's renderer after the lines show, per hunk side (old side: context + removed lines; new side: context + added lines), so a multi-line string or comment inside a hunk colours right. Two themes mapped to Ember and Midnight. Over the diff limits, or with `colours` off, nothing is highlighted.
- **More lines:** a "Context" control in the window: 3 lines (now), 25 lines, or whole file. It re-reads with `-U<n>`; whole file is `-U` with a large number, still inside `DIFF_LIMITS`. Kept for the window, not saved. Simpler than per-gap expand arrows, and right for whole-file reading.
- **Side by side:** a toggle in the window (one column / side by side), remembered in the diff window's `localStorage`. Side by side pairs each hunk's removed and added runs row by row; context sits on both sides. A narrow window (< 900 px) falls back to one column.

## 6. Refresh and viewed (#75)

- While the window shows and `liveDiff` is on, it asks main every 5 s (the side panel's rate) for the cheap listing (paths, statuses, counts) of its scope. Only when that differs from what it shows does it re-read the full diff. A refresh keeps the scroll place and selection and never takes focus. Scope "one commit" never changes, so it isn't polled.
- **Viewed:** a checkbox on each file's heading. Marking it folds the file. It is kept per task and path, in the diff window's `localStorage` (key: dir + taskId), with a hash of the file's diff text. When the hash no longer matches, the mark goes and the file shows "Changed since you viewed it". The list shows "N of M viewed".

## 7. Line comments to the session (#76)

- Click a line's number to start a comment; shift-click extends the range within one file and one side. A small box under the line takes the text; Save keeps it as a draft in the window (in memory, per task). Drafts show inline and in a "Comments (N)" bar at the bottom with Send and Discard all.
- **Send** builds one message:

  ```
  Review comments on your changes:

  src/a.ts line 12 (new):
  > the quoted line(s), at most 5, each cut at 200 characters
  Your comment.
  ```

  Removed-side lines say "(old)", and a range says "lines 12–15".
- **How it reaches the session:** main's `TaskService.sendReview(taskId, text)`. It checks the task has a running session and that its turn is over (the same test `closeWhenTurnOver` uses: not working, not waiting on a question, not starting), because Enter at a permission prompt would answer it. Then it writes the text as one bracketed paste (`ESC[200~ … ESC[201~`), then a carriage return. Before that, every control character except newline and tab is removed from the text, so diff text and comments can't type keys or end the paste early. If the session isn't running, or is busy, Send is refused with a message and the drafts stay ("The session is working; send again when it stops", or "Continue the task first"). Works for every agent: all take a bracketed paste.

## 8. Commits (#77)

- A picker in the window's top bar: **All changes** (now's view), **Uncommitted**, then each commit since the base, newest first, as "short-sha subject". `git log --format=%H%x00%s base..HEAD`.
- All: as now. Uncommitted: listing and patch against `HEAD`, plus untracked files. One commit: `git diff <sha>^ <sha>`, or for a root commit `git diff-tree --root -p <sha>` (or `git show` with the same flags), no untracked files. The listing and the patch always use the same range.
- The panel's changed-files list is unchanged: it always shows All.

## 9. Open in editor (#78)

- Each file heading has an "Open" button; each line number's context menu, or Alt+click on it, opens at that line (new side; old-side lines open at the nearest new line).
- With an `editor` command set: it is split into words (respecting quotes), `{file}` and `{line}` replaced (a command with no `{file}` gets the absolute path appended), run without a shell, its program resolved with `findExecutable` (so Windows shims work), in the worktree, detached. Without one: `shell.openPath(file)`, the system's default app, no line.
- Main checks the path is inside the task's worktree, after resolving it, before opening.

## 10. Git status on cards (#79)

- Main reads, for each task of the project with a worktree on disk, every 10 s while `cardStatus` is on and the project's pane shows: commits ahead of and behind the base (`rev-list --left-right --count base...HEAD`), whether anything is uncommitted, and the changed paths (the listing). It sends the project a map `taskId → { ahead, behind, dirty, overlaps }`, where `overlaps` lists, per other open task changing a same path, its title and those paths.
- The card shows a small line: `↑3 ↓1 ●` (● = uncommitted), and a warning mark when `overlaps` isn't empty, with a tooltip naming the other task and up to five files. The side panel shows the same in words.

## 11. Git buttons (#80)

A "Git" block in the side panel, only when `buttons` is on and the task has a worktree:

- **Commit…:** a message box; runs `git add -A` then `git commit -m <message>` in the worktree. Disabled while the session is working, as the agent may be mid-edit. Git's own hooks run; their message shows on failure.
- **Push:** `git push -u <remote> <branch>`, through `askRemote` (no prompts, 30 s cap). The remote is the branch's upstream remote, else the only remote, else `origin` if present; with none, the button says there is no remote. Confirm first.
- **Merge into base:** the base branch is the local branch `origin/HEAD` names, else the main checkout's current branch. Only a fast-forward: when the base is checked out in the main checkout, `git merge --ff-only <branch>` there (refused if that checkout has uncommitted changes); otherwise `git fetch . <branch>:<base>`, which only fast-forwards. When the branch is behind, the button offers **Update from base** instead: `git merge <base>` in the worktree, and `git merge --abort` with git's message on a conflict, leaving it to the agent. Confirm first.
- A merge is what `checkRound` already looks for: the task then goes to Done or Finished as it does today when an agent merges. That is intended.
- The project's agent hooks (such as a review gate before a push) don't run for these buttons; the card and the setting's help text say so.

## 12. What's left to the builder

Exact layout and styling (with the `frontend-design` skill, in the app's existing look), IPC names, how the polling timers are shared, test fixtures. Each card gets a CHANGELOG line under `## Unreleased`.
