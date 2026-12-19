# Code Review and Git Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Mainframe good for people who read their code: a diff window with colours, context, side by side, commits, live refresh, viewed marks, line comments sent to the session and open-in-editor; git status on cards; commit/push/merge buttons; and a Git section in Settings that turns each on or off.

**Architecture:** Settings gain a `git` object served in `SettingsView` and broadcast to every window. `DiffView` carries its project folder, task id, scope and context, and a new `diffRead` IPC re-reads without focusing the window; main always derives worktree, branch and base from `dir` + `taskId`. Pure logic (row pairing, viewed hashes, review text, command splitting, overlaps) lives in small modules with their own tests; git-level work is in `src/main/git.ts`, tested on throwaway repos.

**Tech Stack:** Electron, SolidJS, TypeScript, Vitest, Playwright, Shiki 4.6.1 (fine-grained core + JavaScript regex engine).

**Spec:** `docs/superpowers/specs/2026-12-19-mainframe-code-review-and-git-design.md`

## Global Constraints

- Project-agnostic: no project, path, branch name (`main`), language, editor or tool named in code, defaults or copy. The editor default is `''` (the system's default app). The base branch always comes from git (`origin/HEAD`, else the main checkout's branch).
- Multi-project: every new IPC names its project by `dir` (and task by `taskId`); main never takes a path, branch or worktree from the renderer. Nothing new assumes one project on screen.
- `GitSettings` defaults: `colours`, `liveDiff`, `comments`, `commits`, `cardStatus` on; `buttons` **off**; `editor` `''`.
- A feature switched off costs nothing: no poll, no git call, no Shiki load.
- Diff text never reaches a terminal as keys: the review paste strips every control character except `\n` and `\t` (C0 `\x00–\x08`, `\x0b–\x1f`, DEL `\x7f`, C1 `\x80–\x9f`).
- No git button loses work without a confirm (Push, Merge, Update from base confirm in a dialog).
- Shiki pinned exactly: `"shiki": "4.6.1"`, `"@shikijs/langs": "4.6.1"`, `"@shikijs/themes": "4.6.1"` in `devDependencies` (Vite bundles the renderer; main never loads them, so the installed app needn't carry `@shikijs/langs`' 11 MB in its `node_modules`). Imports, verified against the 4.6.1 tarball and https://shiki.style/guide/best-performance: `createHighlighterCore` from `'shiki/core'`, `createJavaScriptRegexEngine` from `'shiki/engine/javascript'`, languages as `import('@shikijs/langs/<id>')`, themes as `import('@shikijs/themes/<id>')`; `highlighter.loadLanguage(...)`, `highlighter.loadTheme(...)`, `highlighter.codeToTokensBase(code, { lang, theme, tokenizeMaxLineLength, tokenizeTimeLimit }) → ThemedToken[][]` (`{ content, color?, offset }`). No `eval`, `new Function` or WebAssembly in `@shikijs/core`, `@shikijs/engine-javascript`, `oniguruma-to-es`, `regex`, `regex-utilities`, `regex-recursion`, `oniguruma-parser` or `@shikijs/vscode-textmate` (checked), so the page's CSP stays as it is.
- Each card's last task adds one line directly under `## Unreleased` in `CHANGELOG.md` (`New: …`), plain words, no card numbers.
- Commit subjects end with the card number, e.g. `Diff window: side-by-side view (#74)`. No AI attribution anywhere.
- Every task that adds a member to `gitQueries` (`src/main/git.ts`) adds a default for it to the fake `git` object in `setup()` of `src/main/tasks/taskService.test.ts`, or the typecheck fails.
- UI tasks invoke the `frontend-design:frontend-design` skill during implementation, in the app's existing look (`src/renderer/src/app.css`, `src/renderer/src/diff/diff.css`), checked in both themes (Ember, Midnight).
- Tests: one per behaviour through the public entry point; variants as `it.each` rows; mock calls asserted only when the call is the outcome. Git tests use `makeRepo()` throwaway repos (their default branch is `stage`, never `main`).
- Verify with `npm --prefix /Users/simonekholm/Developer/Simmesolo/Mainframe/.claude/worktrees/i-want-to-start-improving-the-version test -- <file>`, `npm --prefix <same> run typecheck`, `npm --prefix <same> run test:e2e -- e2e/<file>`. Ask the owner to quit their Mainframe (Cmd+Q) before any e2e run.

## Review Focus

1. A re-read of task A (a poll, a Context change) that lands after the window was loaded with task B by a panel click must be dropped, and must never outrank that click. Test in Task 2 (`takesRead` rows: another open's seq, an older rev).
2. A commit sha from the renderer that is not on the task's branch, or is not plain hex (`--output=x`, `HEAD~1`), is refused before it reaches git's argv. Test in Task 3.
3. A comment or quoted diff line holding `ESC[201~`, `\r`, `\x9b` or Ctrl-C reaches the session as text, never as keys or an early paste end. Test in Task 7.
4. Open on a path that leaves the worktree (`../x`, an absolute path, a symlink pointing out) is refused before anything runs. Test in Task 8.
5. Merge into a base branch checked out in a main checkout with uncommitted changes, or one the branch can't fast-forward, is refused and moves nothing. Test in Task 10.

---

### Task 1: Settings → Git (#81)

**Files:**
- Modify: `src/shared/types.ts` (near `SettingsView`), `src/main/setup/settings.ts`, `src/main/setup/agentsInUse.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/main/ipc.ts` (next to `IPC.setNotify`), `src/main/index.ts:720-728` (`agentsFrom`'s `onChange`), `src/renderer/src/settings/SettingsDialog.tsx`, `CHANGELOG.md`
- Create: `src/renderer/src/diff/diffSettings.ts`
- Test: `src/main/setup/settings.test.ts`, `src/main/setup/agentsInUse.test.ts`

**Interfaces:**
- Produces:
  - `interface GitSettings { colours: boolean; liveDiff: boolean; comments: boolean; commits: boolean; cardStatus: boolean; buttons: boolean; editor: string }` and `GIT_SETTINGS_DEFAULT: GitSettings` in `src/shared/types.ts`; `SettingsView.git: GitSettings` (always filled).
  - `AppSettings.git?: Partial<GitSettings>`.
  - `AgentsInUse.gitSettings(): GitSettings` (saved values over the defaults); `AgentsInUse.setGit(patch: Partial<GitSettings>): void`.
  - `IPC.setGit = 'settings:set-git'`; `MainframeApi.setGit(patch: Partial<GitSettings>): Promise<void>`.
  - `IPC.settingsChanged` now goes to every window (the diff window's too).
  - `src/renderer/src/diff/diffSettings.ts`: `export const gitSettings: Accessor<GitSettings>` — the diff window's own copy: `GIT_SETTINGS_DEFAULT` until `window.mainframe.getSettings()` answers, then kept by `onSettings`. The diff page must not import `settings/settingsStore.ts` (it subscribes the setup store; see `main.tsx`).

- [ ] **Step 1: Write the failing tests**

In `settings.test.ts`, one table for reading the `git` object:

```ts
it.each([
  ['each field kept', { colours: false, buttons: true, editor: 'ed {file}' }, { colours: false, buttons: true, editor: 'ed {file}' }],
  ['a bad field dropped alone', { colours: 'no', liveDiff: false }, { liveDiff: false }],
  ['a bad object dropped alone', 'on', undefined],
])('the git settings: %s, the rest of the file kept', (_name, git, expected) => {
  writeFileSync(file, JSON.stringify({ version: 2, notify: false, git }));
  expect(readSettings(dir, warn)).toEqual({ notify: false, ...(expected && { git: expected }) });
});
```

In `agentsInUse.test.ts`:

```ts
it('Settings shows the git defaults until one is saved, and a saved change is kept and sent', () => {
  const { a, sent, saved } = onDisk({}, both);
  expect(a.view().git).toEqual(GIT_SETTINGS_DEFAULT);
  a.setGit({ buttons: true, editor: 'ed {file}' });
  expect(saved()?.git).toEqual({ buttons: true, editor: 'ed {file}' });
  expect(sent.at(-1)!.git).toEqual({ ...GIT_SETTINGS_DEFAULT, buttons: true, editor: 'ed {file}' });
});

it.each([['a line break', 'ed\n{file}'], ['a tab', 'ed\t{file}']])('setGit refuses an editor command with %s', (_n, editor) => {
  const { a, saved } = onDisk({}, both);
  expect(() => a.setGit({ editor })).toThrow('The editor command must be one line');
  expect(saved()).toBeNull();
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npm --prefix <worktree> test -- src/main/setup/settings.test.ts src/main/setup/agentsInUse.test.ts`
Expected: FAIL (`git` missing from the view; `setGit` not a function).

- [ ] **Step 3: Implement**

- `settings.ts`: `git: z.object({ colours: z.boolean().optional().catch(undefined), …same for each boolean…, editor: z.string().optional().catch(undefined) }).optional().catch(undefined)`. Strip keys whose value came out `undefined` so the round-trip equals what was saved.
- `agentsInUse.ts`: `gitSettings()` spreads saved over `GIT_SETTINGS_DEFAULT`; `setGit` refuses an `editor` with any control character (`/[\x00-\x1f\x7f]/`) with `The editor command must be one line`, trims it, merges the patch onto the saved `git` and `save`s. `view()` adds `git: this.gitSettings()`.
- `ipc.ts` `setGit` handler: keep only the seven known keys, each of its type (booleans, string editor), as `setTerminalText` does.
- `index.ts`: in `agentsFrom`'s `onChange`, send `IPC.settingsChanged` to every `BrowserWindow.getAllWindows()` (via `sendTo`), as the theme loop does.
- `SettingsDialog.tsx`: a `GitSection` after `NotificationsSection`, one checkbox per boolean in the order of the table (labels: "Colours in the diff window", "Refresh the diff window, and viewed marks", "Line comments sent to the session", "Commit picker in the diff window", "Git status on cards", "Commit, push and merge buttons"), each like the notify box (the view sets `checked`; a refusal shows in the section). `data-testid`s: `settings-git-<field>`. Under the buttons box a hint: "These run git yourself, outside the agent: hooks the agent's project set up for it (such as a review before a push) don't run." The editor is a text box (`settings-git-editor`) saved on change, with the hint "Empty: your system's default app opens the file. Otherwise the command to run, with {file} and {line} where they go, e.g. my-editor --line {line} {file}" (no real editor named).
- Invoke `frontend-design:frontend-design` for the section.

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npm --prefix <worktree> test -- src/main/setup` and `npm --prefix <worktree> run typecheck`
Expected: PASS.

- [ ] **Step 5: CHANGELOG and commit**

Line: `New: Settings has a Git section to turn each code-review and git feature on or off, and to choose the editor files open in.`

```bash
git -C <worktree> add -A src CHANGELOG.md
git -C <worktree> commit -m "Settings: a Git section (#81)"
```

---

### Task 2: The diff view carries its task (foundation, #74)

**Files:**
- Modify: `src/shared/types.ts` (`DiffView`), `src/shared/ipc.ts`, `src/preload/index.ts`, `src/main/ipc.ts:280-286` (`openDiff`, `getDiff`, `DiffWindowControl`), `src/main/diff/diffWindow.ts`, `src/main/git.ts` (`taskDiff`), `src/main/tasks/taskService.ts` (`diff`), `src/renderer/src/diff/DiffApp.tsx`
- Create: `src/renderer/src/diff/applyView.ts`
- Test: `src/main/git.test.ts`, `src/main/tasks/taskService.test.ts` (the `diff` tests), `src/renderer/src/diff/applyView.test.ts`

**Interfaces:**
- Consumes: `gitSettings` (Task 1) — not yet used here.
- Produces:
  - `type DiffScope = { kind: 'all' }` (Task 3 widens it).
  - `const DIFF_CONTEXTS = [3, 25, 'file'] as const; type DiffContext = (typeof DIFF_CONTEXTS)[number]`; `isDiffContext(v: unknown): v is DiffContext`.
  - `interface DiffRequest { scope: DiffScope; context: DiffContext }`.
  - `DiffView` gains `dir: string; taskId: string; scope: DiffScope; context: DiffContext; rev: number`. `seq` numbers the opens (a panel click, `openDiff`); `rev` numbers the re-reads of one open, `0` for the open itself. A re-read keeps its open's `seq`, so a slow click is never outranked by a later poll.
  - `git.taskDiff(worktreePath: string, focus: string, req: DiffRequest): Promise<FileDiff[] | null>` — `-U3`, `-U25`, or `-U${FILE_CONTEXT}` with `FILE_CONTEXT = 100_000` for `'file'` (still inside `DIFF_LIMITS`).
  - `TaskService.diff(taskId: string, focus: string, req: DiffRequest): Promise<{ taskTitle: string; result: DiffResult }>`.
  - `IPC.diffRead = 'diff:read'`; `MainframeApi.diffRead(dir: string, taskId: string, req: DiffRequest, focus: string, seq: number): Promise<DiffView>` — a fresh view with the given open's `seq` and the next `rev`; never focuses or reloads the window.
  - `DiffWindowControl.nextRev(): number` (one counter for the window).
  - `DiffWindowControl.keep(view: DiffView): void` — holds the view as `current()` and sets the title, only when the window exists, `view.seq === latestSeq` and `view.rev` is later than the held view's; sends nothing, focuses nothing.
  - `diffRequestOf(raw: unknown): DiffRequest` in `src/main/ipc.ts` — throws `That diff can't be read` for anything else.
  - `applyView.ts`: `takesRead(shown: DiffView | null, next: DiffView): boolean` — true only for the same `seq` (the same open) and a later `rev`.
  - `openDiff` keeps its behaviour, with scope All and the context the window already shows (`diff.current()?.context ?? 3`).

- [ ] **Step 1: Write the failing tests**

`git.test.ts`:

```ts
it.each([
  [3, 3],
  [25, 25],
  ['file', 200],
] as const)('taskDiff with context %s shows that many unchanged lines around a change', async (context, around) => {
  // A worktree whose a.txt (401 lines) changed only line 201.
  const files = await taskDiff(worktree, 'a.txt', { scope: { kind: 'all' }, context });
  const lines = files![0].hunks.flat();
  expect(lines.filter((l) => l.kind === 'context')).toHaveLength(2 * around);
});
```

`applyView.test.ts`:

```ts
const v = (seq: number, rev: number) => ({ seq, rev }) as DiffView;
it.each([
  ['a later re-read of the open shown', v(1, 0), v(1, 1), true],
  ['an older re-read', v(1, 2), v(1, 1), false],
  ['a re-read of an earlier open', v(2, 0), v(1, 3), false],
  ['nothing shown yet', null, v(1, 1), false],
])('takesRead: %s', (_n, shown, next, takes) => expect(takesRead(shown, next)).toBe(takes));
```

`taskService.test.ts`: change `diff asks git for the task's worktree and the clicked file` to pass and assert the request: `expect(asked).toEqual([[view.worktreePath, 'src/a.ts', { scope: { kind: 'all' }, context: 25 }]])`.

- [ ] **Step 2: Run them to see them fail**

Run: `npm --prefix <worktree> test -- src/main/git.test.ts src/renderer/src/diff/applyView.test.ts src/main/tasks/taskService.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `taskDiff` takes `req` and replaces `-U3` with the mapped `-U<n>`; the listing is unchanged.
- `diffRead` handler: `const rev = diff.nextRev(); const req = diffRequestOf(raw); const { taskTitle, result } = await tasksOf(dir).diff(taskId, focus, req); const view = { seq, rev, dir, taskId, projectName: basename(dir), taskTitle, focus, ...req, result }; diff.keep(view); return view;` (`seq` must be a number, else refused). `openDiff` builds its view with `rev: 0`.
- `DiffApp.tsx`: views from `onDiff`/`getDiff` keep today's path (select the focus, scroll to it). Answers of `diffRead` go through `takesRead`; applying one keeps the scroll position and selection, and never scrolls.

- [ ] **Step 4: Run the tests, the typecheck and `e2e/diff.e2e.ts`**

Expected: PASS (the e2e file unchanged).

- [ ] **Step 5: Commit** — `Diff window: carries its task, and re-reads without taking the focus (#74)`

---

### Task 3: Commits in the diff window (#77)

**Files:**
- Modify: `src/shared/types.ts`, `src/main/git.ts` (`listChanges`, `changedFiles`, `taskDiff`, new `taskCommits`), `src/main/tasks/taskService.ts` (`diff`, `changedFiles`), `src/main/ipc.ts` (`diffRequestOf`, `changedFiles` handler), `src/shared/ipc.ts`, `src/preload/index.ts`, `src/renderer/src/diff/DiffApp.tsx`, `src/main/tasks/taskService.test.ts` (fake), `CHANGELOG.md`
- Test: `src/main/git.test.ts`

**Interfaces:**
- Consumes: `DiffRequest`, `diffRead`, `takesRead` (Task 2); `gitSettings().commits` (Task 1).
- Produces:
  - `type DiffScope = { kind: 'all' } | { kind: 'uncommitted' } | { kind: 'commit'; sha: string }`.
  - `interface TaskCommit { sha: string; subject: string }`; `DiffView.commits: TaskCommit[]` (newest first).
  - `git.taskCommits(worktreePath: string): Promise<TaskCommit[]>` — `git log --format=%H%x00%s <diffBase>..HEAD`; `[]` without a worktree.
  - `git.changedFiles(worktreePath: string, scope?: DiffScope)` (default All) and `taskDiff` honour the scope; listing and patch always use the same range.
  - `TaskService.diff` returns `{ taskTitle, result, commits }`; `TaskService.changedFiles(taskId, scope?)`.
  - `MainframeApi.changedFiles(dir, taskId, scope?: DiffScope)` (Task 6 polls it).

Ranges (private `rangeOf(worktreePath, scope)` in `git.ts`):
- All: `git diff <diffBase> --`, plus untracked files (today's).
- Uncommitted: `git diff HEAD --`, plus untracked files.
- Commit: refuse unless `sha` matches `/^([0-9a-f]{40}|[0-9a-f]{64})$/` **and** is in `taskCommits(worktreePath)`, with `That commit is not on this task's branch`; then `git diff <sha>^ <sha>` (a merge commit: against its first parent). No untracked files.
- No root-commit path: a root commit can't be in `diffBase..HEAD` (with an unrelated `origin/HEAD`, `merge-base` fails and `diffBase` falls back to `HEAD`, `git.ts:83-85`), so the membership check already refuses one. Don't add `diff-tree --root`.

- [ ] **Step 1: Write the failing tests** (`git.test.ts`, on a worktree with two commits on its branch, one uncommitted change and one untracked file)

```ts
it('taskCommits lists the branch\'s commits since the base, newest first', async () => {
  expect((await taskCommits(worktree)).map((c) => c.subject)).toEqual(['second', 'first']);
});

it.each([
  ['all', { kind: 'all' }, ['first.txt', 'second.txt', 'dirty.txt', 'new.txt']],
  ['uncommitted', { kind: 'uncommitted' }, ['dirty.txt', 'new.txt']],
  ['one commit', 'second', ['second.txt']],
])('taskDiff and changedFiles show the same files for scope %s', async (_n, scope, paths) => {
  const s = typeof scope === 'string' ? { kind: 'commit', sha: shaOf(scope) } : scope;
  const listed = await changedFiles(worktree, s);
  const diffed = await taskDiff(worktree, '', { scope: s, context: 3 });
  expect(listed!.map((f) => f.path).sort()).toEqual([...paths].sort());
  expect(diffed!.map((f) => f.path)).toEqual(listed!.map((f) => f.path));
});

it.each([['a commit of the base', () => baseSha], ['an option', () => '--output=x'], ['a revision', () => 'HEAD~1']])(
  'taskDiff refuses %s as a commit, before git runs it', async (_n, sha) => {
    await expect(taskDiff(worktree, '', { scope: { kind: 'commit', sha: sha() }, context: 3 })).rejects.toThrow(
      "That commit is not on this task's branch",
    );
  });
```

- [ ] **Step 2: Run them to see them fail** — Expected: FAIL (`taskCommits` not exported).

- [ ] **Step 3: Implement** the ranges above, `taskCommits`, `commits` in the view built by both the `openDiff` and `diffRead` handlers, the fake's defaults (`taskCommits: async () => []`), `diffRequestOf` accepting the three scopes (a commit's `sha` must be a string), and the picker: a `<select>` (`data-testid="diff-scope"`) in a new top bar of the diff window: "All changes", "Uncommitted", then `<short sha> <subject>` per commit (`sha.slice(0, 7)`). Shown only while `gitSettings().commits` is on; with it off, scope is All. A pick re-reads through `diffRead` and scrolls to the top. A panel click (`openDiff`) loads All. Invoke `frontend-design:frontend-design` for the top bar, which Tasks 4–7 add to.

- [ ] **Step 4: Run** `src/main/git.test.ts`, `src/main/tasks/taskService.test.ts`, the typecheck, `e2e/diff.e2e.ts` — Expected: PASS.

- [ ] **Step 5: CHANGELOG and commit** — Line: `New: The diff window can show all changes, only uncommitted ones, or one commit at a time.` Commit: `Diff window: pick all changes, uncommitted, or one commit (#77)`

---

### Task 4: Colours in the diff window (#74)

**Files:**
- Modify: `package.json`, `package-lock.json` (`npm --prefix <worktree> install --save-dev --save-exact shiki@4.6.1 @shikijs/langs@4.6.1 @shikijs/themes@4.6.1`), `src/renderer/src/diff/DiffFile.tsx`, `src/renderer/src/diff/diff.css`
- Create: `src/renderer/src/diff/highlight.ts`
- Test: `src/renderer/src/diff/highlight.test.ts`, `e2e/diff.e2e.ts`

**Interfaces:**
- Consumes: `gitSettings().colours` (Task 1); the page's theme (`src/renderer/src/theme/currentTheme`).
- Produces (`highlight.ts`):
  - `type LangId` (the ids below); `languageOf(path: string): LangId | null`.
  - `interface Token { text: string; color?: string }`.
  - `highlightHunk(hunk: DiffLine[], lang: LangId, theme: ThemeName): Promise<Token[][]>` — one token list per line, in hunk order.
  - `SHIKI_THEME: Record<ThemeName, string> = { ember: 'vitesse-black', midnight: 'github-dark-default' }` (designer's pick; swap for another bundled dark theme after a look, one import each).

`languageOf` by lower-cased extension, then by file name: `ts mts cts→typescript`, `tsx`, `js mjs cjs→javascript`, `jsx`, `json`, `jsonc`, `md→markdown`, `css`, `scss`, `less`, `html htm→html`, `vue`, `svelte`, `py→python`, `rb→ruby`, `go`, `rs→rust`, `java`, `kt kts→kotlin`, `swift`, `c h→c`, `cc cpp cxx hpp hh→cpp`, `cs→csharp`, `php`, `sh bash zsh→shellscript`, `ps1→powershell`, `yaml yml→yaml`, `toml`, `xml`, `sql`, `dart`, `lua`, `r`, `scala`, `ex exs→elixir`, `erl→erlang`, `hs→haskell`, `clj→clojure`, `groovy gradle→groovy`, `tf→terraform`, `graphql gql→graphql`, `proto`; names `Dockerfile→docker`, `Makefile→make`. One `() => import('@shikijs/langs/<id>')` per id in a literal map (Vite can't bundle a computed path).

Highlighter: one `createHighlighterCore({ themes: [], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) })` promise per page; each theme and language loaded once, on first use. `codeToTokensBase(code, { lang, theme: SHIKI_THEME[theme], tokenizeMaxLineLength: 1000, tokenizeTimeLimit: 500 })`.

Per hunk side, so a string or comment spanning lines colours right:

```ts
const oldSide = hunk.flatMap((l, i) => (l.kind === 'add' ? [] : [i]));
const newSide = hunk.flatMap((l, i) => (l.kind === 'remove' ? [] : [i]));
// Tokenize each side's lines joined by '\n'; a remove line takes its old-side tokens,
// an add or context line its new-side tokens.
```

- [ ] **Step 1: Write the failing tests** (Vitest runs Shiki in Node)

```ts
it.each([
  ['src/a.ts', 'typescript'], ['A.TSX', 'tsx'], ['build/Dockerfile', 'docker'], ['notes.unknownext', null], ['LICENSE', null],
])('languageOf(%s) is %s', (path, lang) => expect(languageOf(path)).toBe(lang));

it('a line inside a comment opened in an earlier context line takes the comment colour', async () => {
  const hunk: DiffLine[] = [ctx('/* start', 1, 1), add('const x = 1', 2), ctx('*/', 2, 3)];
  const [opener, inside] = await highlightHunk(hunk, 'typescript', 'ember');
  expect(new Set(inside.map((t) => t.color))).toEqual(new Set([opener[0].color]));
});

it('a minified line past the length cap comes back as its text, uncoloured', async () => {
  const long = 'a'.repeat(5000);
  const [line] = await highlightHunk([add(long, 1)], 'javascript', 'midnight');
  expect(line.map((t) => t.text).join('')).toBe(long);
});
```

e2e (`diff.e2e.ts`), across windows:

```ts
test('code shows in colour, and turning Colours off in Settings takes it away in the open window', async () => {
  // withTask() plus an untracked `c.ts` holding `const x = 1;`
  const diff = await openFrom(app, rows.first());
  const coloured = diff.locator('[data-path="c.ts"] .code span[style*="color"]');
  await expect(coloured.first()).toBeVisible();
  // Settings in Mainframe's window: settings-git-colours unticked.
  await expect(coloured).toHaveCount(0);
});
```

- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement** `highlight.ts` and its use in `DiffFile.tsx`: lines render plain at once; tokens replace them per hunk once `highlightHunk` resolves, only while `gitSettings().colours` is on, the file has no `note`, and `languageOf` knows it. Theme or setting changes re-run it. Invoke `frontend-design:frontend-design` so the add/remove tints still read under coloured text in both themes.
- [ ] **Step 4: Run** `src/renderer/src/diff/highlight.test.ts`, the typecheck, `e2e/diff.e2e.ts` — PASS.
- [ ] **Step 5: Commit** — `Diff window: colours by language (#74)` (the CHANGELOG line comes with Task 5).

---

### Task 5: Context control and side by side (#74)

**Files:**
- Modify: `src/renderer/src/diff/DiffApp.tsx`, `src/renderer/src/diff/DiffFile.tsx`, `src/renderer/src/diff/diff.css`, `CHANGELOG.md`
- Create: `src/renderer/src/diff/sideBySide.ts`
- Test: `src/renderer/src/diff/sideBySide.test.ts`

**Interfaces:**
- Consumes: `diffRead`, `DiffContext` (Task 2); the top bar (Task 3); tokens (Task 4).
- Produces: `interface SideRow { left: DiffLine | null; right: DiffLine | null }`; `pairRows(hunk: DiffLine[]): SideRow[]`; layout pref in the diff window's `localStorage` under `mainframe.diffLayout` (`'one'` | `'split'`, default `'one'`).

```ts
export function pairRows(hunk: DiffLine[]): SideRow[] {
  const rows: SideRow[] = [];
  for (let i = 0; i < hunk.length; ) {
    if (hunk[i].kind === 'context') { rows.push({ left: hunk[i], right: hunk[i] }); i++; continue; }
    const removed: DiffLine[] = []; const added: DiffLine[] = [];
    while (i < hunk.length && hunk[i].kind === 'remove') removed.push(hunk[i++]);
    while (i < hunk.length && hunk[i].kind === 'add') added.push(hunk[i++]);
    for (let k = 0; k < Math.max(removed.length, added.length); k++)
      rows.push({ left: removed[k] ?? null, right: added[k] ?? null });
  }
  return rows;
}
```

- [ ] **Step 1: Write the failing test**

```ts
it.each([
  ['context on both sides', [ctx('a', 1, 1)], [['a', 'a']]],
  ['a change pairs row by row', [rem('a', 1), rem('b', 2), add('A', 1)], [['a', 'A'], ['b', null]]],
  ['more added than removed', [rem('a', 1), add('A', 1), add('B', 2)], [['a', 'A'], [null, 'B']]],
  ['an add after context stands alone', [ctx('x', 1, 1), add('y', 2)], [['x', 'x'], [null, 'y']]],
])('pairRows: %s', (_n, hunk, texts) =>
  expect(pairRows(hunk).map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual(texts));
```

- [ ] **Step 2: Run it to see it fail.**
- [ ] **Step 3: Implement** in the top bar: a Context control (`data-testid="diff-context"`, segmented: "3 lines", "25 lines", "Whole file"), re-reading through `diffRead` with the scroll kept, held for the window (not saved); and a layout toggle (`data-testid="diff-layout"`, "One column" / "Side by side") saved to `localStorage`. Side by side renders `pairRows` with old numbers and text left, new right, each side its own tokens; under 900 px of window width it shows one column whatever the pref. Invoke `frontend-design:frontend-design`.
- [ ] **Step 4: Run** the test, the typecheck, `e2e/diff.e2e.ts` — PASS.
- [ ] **Step 5: CHANGELOG and commit** — Line: `New: The diff window colours code by language, shows 3 or 25 lines around each change or the whole file, and can show old and new side by side.` Commit: `Diff window: context control and side-by-side view (#74)`

---

### Task 6: Refresh and viewed marks (#75)

**Files:**
- Modify: `src/renderer/src/diff/DiffApp.tsx`, `src/renderer/src/diff/DiffFile.tsx`, `src/renderer/src/diff/diff.css`, `CHANGELOG.md`
- Create: `src/renderer/src/diff/viewed.ts`
- Test: `src/renderer/src/diff/viewed.test.ts`, `e2e/diff.e2e.ts`

**Interfaces:**
- Consumes: `changedFiles(dir, taskId, scope)` (Task 3), `diffRead` + `takesRead` (Task 2), `gitSettings().liveDiff` (Task 1).
- Produces (`viewed.ts`):
  - `sameListing(a: ChangedFile[], b: ChangedFile[]): boolean` — same paths, statuses and counts, in order. The window compares poll to poll (the first poll right after a view is applied), never a listing to the shown `FileDiff`s: an untracked text file has counts there and `null` in the listing.
  - `diffHash(file: FileDiff): string` — FNV-1a (32-bit, hex) over `note`, and each add/remove line's kind and text; context lines and line numbers left out, so a Context change keeps the marks.
  - `type Marks = Record<string, string>` (path → hash); `readMarks(storage: Pick<Storage, 'getItem'>, dir: string, taskId: string): Marks`; `writeMarks(storage: Pick<Storage, 'getItem' | 'setItem'>, dir: string, taskId: string, marks: Marks, now: number): void` — all tasks in one key, `mainframe.viewed`, as `{ [JSON.stringify([dir, taskId])]: { at, marks } }`, keeping the 100 most recently written tasks.
  - `markState(marks: Marks, file: FileDiff): 'viewed' | 'changed' | 'none'`.

Settled: viewed marks show in scope All only (the branch's whole review); a commit or Uncommitted view has no boxes.

- [ ] **Step 1: Write the failing tests** (`file(lines)` builds `a.ts`'s `FileDiff` from `+`/`-`/` `-prefixed lines; `memoryStorage` as in `panelPrefs.test.ts`)

```ts
it.each([
  ['the same changes', file(['+a']), 'viewed'],
  ['more context around them', file([' x', '+a', ' y']), 'viewed'],
  ['a changed line', file(['+b']), 'changed'],
])('a file marked viewed, then read with %s, is %s', (_n, later, state) => {
  const marks = { 'a.ts': diffHash(file(['+a'])) };
  expect(markState(marks, later)).toBe(state);
});

it.each([
  ['the same listing', [cf('a', 'M', 1, 1), cf('n', '?', null, null)], true],
  ['other counts', [cf('a', 'M', 2, 1), cf('n', '?', null, null)], false],
  ['a new file', [cf('a', 'M', 1, 1), cf('n', '?', null, null), cf('z', '?', null, null)], false],
])('sameListing against the last poll: %s', (_n, now, same) =>
  expect(sameListing([cf('a', 'M', 1, 1), cf('n', '?', null, null)], now)).toBe(same));

it('marks are kept per task, and only the 100 tasks written last', () => {
  const storage = memoryStorage();
  for (let i = 0; i <= 100; i++) writeMarks(storage, '/p', `t${i}`, { a: 'h' }, i);
  expect(readMarks(storage, '/p', 't0')).toEqual({});
  expect(readMarks(storage, '/p', 't100')).toEqual({ a: 'h' });
  expect(readMarks(storage, '/q', 't100')).toEqual({});
});
```

e2e:

```ts
test('a file written while the diff window shows appears in it without a click', async () => {
  const diff = await openFrom(app, rows.first());
  writeFileSync(join(worktree, 'late.txt'), 'late\n');
  await expect(diff.locator('[data-testid=diff-file][data-path="late.txt"]')).toHaveCount(1, { timeout: 12_000 });
});
```

- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement** in `DiffApp.tsx`: while `gitSettings().liveDiff` is on, the document is visible and the scope isn't a commit, every 5 s ask `changedFiles(view.dir, view.taskId, view.scope)`; when `!sameListing(last poll, this poll)`, `diffRead` with the shown open's `seq`, scope, context and selected file, applied as Task 2's re-read (scroll and selection kept, no focus). One read in flight at a time. Viewed: a checkbox on each file heading (`data-testid="diff-viewed"`), ticking folds the file and writes its hash; on each view, a `'changed'` mark is removed from storage and the heading says "Changed since you viewed it" until ticked again; the file list's top says "N of M viewed". Invoke `frontend-design:frontend-design`.
- [ ] **Step 4: Run** the unit test, the typecheck, `e2e/diff.e2e.ts` — PASS.
- [ ] **Step 5: CHANGELOG and commit** — Line: `New: The diff window refreshes as the task changes files, and you can mark files viewed; a file that changes again says so.` Commit: `Diff window: live refresh and viewed marks (#75)`

---

### Task 7: Line comments sent to the session (#76)

**Files:**
- Modify: `src/main/tasks/taskService.ts` (deps, new `sendReview`), `src/main/tasks/taskService.test.ts` (`setup`'s `make` gains `write`, `fakeAgents` gains `gitSettings`), `src/main/index.ts:488-510` (`write: (id, data) => host.write(id, data)`), `src/main/ipc.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/renderer/src/diff/DiffApp.tsx`, `src/renderer/src/diff/DiffFile.tsx`, `src/renderer/src/diff/diff.css`, `e2e/raw-reader.cjs` (also shows CR as `^M`), `CHANGELOG.md`
- Create: `src/main/tasks/reviewPaste.ts`, `src/renderer/src/diff/review.ts`
- Test: `src/main/tasks/taskService.test.ts`, `src/main/tasks/reviewPaste.test.ts`, `src/renderer/src/diff/review.test.ts`, `e2e/diff.e2e.ts`

**Interfaces:**
- Consumes: `DiffView.dir/taskId` (Task 2); `gitSettings().comments` (Task 1).
- Produces:
  - `TaskServiceDeps.write(sessionId: string, data: string): void`; `TaskServiceDeps.agents` Pick gains `'gitSettings'`. In the test file, `setup()` returns `written: [string, string][]` (what `write` got) and `fakeAgents()` gains `git: { ...GIT_SETTINGS_DEFAULT }` with `gitSettings() { return this.git; }`.
  - `reviewPaste(text: string): string` — strips `/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g`, then turns each `\n` into `\r` (as xterm's own paste does), wrapped in `\x1b[200~` … `\x1b[201~`.
  - `TaskService.sendReview(taskId: string, text: string): void` — writes `reviewPaste(text)`, then `\r` after `REVIEW_ENTER_MS = 100` (Claude Code can take a CR in the same read as part of the paste). Throws, writing nothing:
    - `comments` off: `Line comments are off in Settings`
    - no session, task paused on the board: `Reopen the task first`; put back, finished or discarded: `Continue the task first`
    - session ending, in a turn or starting (`!turn.over(startedWithPrompt)`, as `closeWhenTurnOver`): `The session is <IN_TURN word or "still starting">; send again when it stops`
  - `IPC.sendReview = 'diff:send-review'`; `MainframeApi.sendReview(dir: string, taskId: string, text: string): Promise<void>`.
  - `review.ts`: `interface DraftComment { id: string; path: string; side: 'old' | 'new'; from: number; to: number; quote: string[]; text: string }` (`quote` taken at Save); `reviewMessage(drafts: DraftComment[]): string`.

- [ ] **Step 1: Write the failing tests**

`review.test.ts`:

```ts
it('reviewMessage lists each comment under its place and quote, in file and line order', () => {
  expect(reviewMessage([
    draft({ path: 'src/b.ts', side: 'old', from: 4, to: 4, quote: ['gone'], text: 'Why remove it?' }),
    draft({ path: 'src/a.ts', side: 'new', from: 12, to: 18, quote: ['1', '2', '3', '4', '5', '6', '7'], text: 'Split this.' }),
  ])).toBe(
    'Review comments on your changes:\n\n' +
    'src/a.ts lines 12–18 (new):\n> 1\n> 2\n> 3\n> 4\n> 5\nSplit this.\n\n' +
    'src/b.ts line 4 (old):\n> gone\nWhy remove it?',
  );
});

it('a quoted line is cut at 200 characters', () => {
  expect(reviewMessage([draft({ quote: ['x'.repeat(300)] })])).toContain(`> ${'x'.repeat(200)}\n`);
});
```

`reviewPaste.test.ts`:

```ts
it.each([
  ['an early paste end', 'a\x1b[201~b', 'a[201~b'],
  ['Ctrl-C and DEL', 'a\x03b\x7f', 'ab'],
  ['a C1 CSI', 'a\x9b2Jb', 'a2Jb'],
  ['a carriage return', 'a\r\nb', 'a\rb'],
  ['tabs kept', 'a\tb', 'a\tb'],
])('reviewPaste removes %s', (_n, text, inside) => expect(reviewPaste(text)).toBe(`\x1b[200~${inside}\x1b[201~`));
```

`taskService.test.ts` (with `roundSetup`, `runningTask`, `say`, `pausedTask`, fake timers):

```ts
it('sendReview pastes the text into a session whose turn is over, then presses Enter', async () => {
  const { view, sid } = await runningTask(t);
  say(t, sid, 'working'); say(t, sid, 'done');
  t.service.sendReview(view.id, 'Fix it');
  vi.advanceTimersByTime(100);
  expect(t.written).toEqual([[sid, '\x1b[200~Fix it\x1b[201~'], [sid, '\r']]);
});

// Rows: last report 'working' → "The session is working; send again when it stops";
// 'blocked' → "The session is waiting for the owner's answer; send again when it stops";
// no report yet → "The session is still starting; send again when it stops". Each: t.written stays [].
it.each([...])('sendReview refuses a session that is %s, and writes nothing', …);

// Rows: a paused task → 'Reopen the task first'; a put-back one → 'Continue the task first';
// a running one with agents.gitSettings().comments false → 'Line comments are off in Settings'.
it.each([...])('sendReview refuses %s, and writes nothing', …);
```

e2e (`diff.e2e.ts`) — a comment reaches the agent's terminal as one paste:

```ts
test('a line comment sent from the diff window reaches the session as one paste and an Enter', async () => {
  // withTask(); then in the task's shell: report('working'), report('done'), then run raw-reader.cjs (see terminal.e2e.ts:309)
  // In the diff window: click a.txt's new line number 3, type "Looks wrong", Save, Send.
  // Rows wrap, and a row's end may lose a space: compare with all whitespace removed on both sides.
  const bare = (s: string) => s.replace(/\s/g, '');
  expect(bare(await screen(page, id))).toContain(bare('^[[200~Review comments on your changes:^M^Ma.txt line 3 (new):^M> line 3^MLooks wrong^[[201~^M'));
});
```

- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement** the main side as above, and the window: clicking a line number (`.ln`) opens a box under the line (`data-testid="diff-comment-box"`); shift-click extends the range within the same file and side (a remove line is old; add and context lines new); Save keeps a draft in memory per `dir`+`taskId`, its `quote` the range's lines on that side; drafts show inline and in a bottom bar "Comments (N)" with Send (`diff-comments-send`) and Discard all. Esc in a box closes only the box (stop it reaching the window's close key). Send shows main's refusal in the bar and keeps the drafts; success clears them. Everything hidden while `gitSettings().comments` is off. Invoke `frontend-design:frontend-design`.
- [ ] **Step 4: Run** the three unit files, the typecheck, `e2e/diff.e2e.ts`, `e2e/terminal.e2e.ts` (raw-reader change) — PASS.
- [ ] **Step 5: CHANGELOG and commit** — Line: `New: Comment on lines in the diff window and send all your comments to the task's session in one message.` Commit: `Diff window: line comments sent to the session (#76)`

---

### Task 8: Open in editor (#78)

**Files:**
- Create: `src/main/editor.ts`, `src/renderer/src/diff/lineTarget.ts`
- Modify: `src/main/tasks/taskService.ts` (deps `openFile`, method `openFile`), `src/main/tasks/taskService.test.ts` (fake), `src/main/index.ts` (wire `openFile` to `openInEditor` with `lookupIn(programs.env)`, `agents.gitSettings().editor`, `shell.openPath`, and `const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore' }); child.on('error', (err) => console.warn('[editor] could not start the editor', err)); child.unref();` — an exec failure without an `'error'` listener would throw in main), `src/main/ipc.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/renderer/src/diff/DiffFile.tsx`, `CHANGELOG.md`
- Test: `src/main/editor.test.ts`, `src/renderer/src/diff/lineTarget.test.ts`

**Interfaces:**
- Consumes: `gitSettings().editor` (Task 1); `DiffView.dir/taskId` (Task 2).
- Produces:
  - `splitCommand(command: string): string[]` — words split on whitespace; `"…"` and `'…'` group (quotes removed); backslashes are literal (Windows paths).
  - `editorArgv(command: string, file: string, line: number): string[]` — `{file}` and `{line}` replaced inside any word; no `{file}` anywhere → `file` appended.
  - `fileInWorktree(worktree: string, path: string): Promise<string>` — `realpath` of both; throws `That file is not in the task's worktree` unless the file's real path is inside the worktree's (`relative` neither empty, `..`-led nor absolute); `That file is gone` for a missing one.
  - `openInEditor(o: { worktree: string; path: string; line: number | null; editor: string; lookup: ExecutableLookup; launch(file: string, args: string[], cwd: string): void; openPath(path: string): Promise<string> }): Promise<void>` — no editor: `openPath(file)`, rejecting with its non-empty answer. With one: `resolveExecutable(argv[0], lookup)`, then `launch` in the worktree, line `?? 1`. On Windows a not-found program adds: ` (on Windows, give the full path to the editor's .exe)`, since `findExecutable` takes only .exe/.com, not a .cmd shim.
  - `TaskServiceDeps.openFile(worktree: string, path: string, line: number | null): Promise<void>`; `TaskService.openFile(taskId: string, path: string, line: number | null): Promise<void>` (unknown task throws).
  - `IPC.openFile = 'diff:open-file'`; `MainframeApi.openFile(dir, taskId, path, line: number | null): Promise<void>`.
  - `newLineFor(hunk: DiffLine[], index: number): number` — a line's new number; a removed line's is the next line's in the hunk with one, else the previous one's + 1, else 1.

- [ ] **Step 1: Write the failing tests** (`editor.test.ts`, on a temp folder)

```ts
it.each([
  ['code --goto {file}:{line}', ['code', '--goto', '/w/a.ts:7']],
  ['"/Apps/My Editor/bin/ed" -l {line} {file}', ['/Apps/My Editor/bin/ed', '-l', '7', '/w/a.ts']],
  ["ed '{file}'", ['ed', '/w/a.ts']],
  ['C:\\Tools\\ed.exe', ['C:\\Tools\\ed.exe', '/w/a.ts']],
])('editorArgv(%s)', (command, argv) => expect(editorArgv(command, '/w/a.ts', 7)).toEqual(argv));

it.each([
  ['a parent path', '../outside.txt'],
  ['an absolute path', () => outsideFile],
  ['a link out of the worktree', 'link-out'],
])('fileInWorktree refuses %s', async (_n, path) => {
  await expect(fileInWorktree(worktree, typeof path === 'function' ? path() : path)).rejects.toThrow("That file is not in the task's worktree");
});

it('with no editor set, the system opens the file', async () => {
  const opened: string[] = [];
  await openInEditor({ ...o, editor: '', openPath: async (p) => (opened.push(p), '') });
  expect(opened).toEqual([realpathSync(join(worktree, 'a.ts'))]);
});

it('an editor that is not on PATH is refused, with a hint on Windows', async () => {
  await expect(openInEditor({ ...o, editor: 'code {file}', lookup: winLookup({ 'C:\\bin\\code.cmd': true }) })).rejects.toThrow(
    /code was not found.*give the full path to the editor's \.exe/,
  );
});
```

`lineTarget.test.ts`: rows for add, context, remove-before-add, remove at the hunk's end.

- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement**, plus the window: an "Open" button on each file heading (`data-testid="diff-open"`, disabled for a deleted file), and on a line number Alt+click or the context menu's "Open at this line" (`newLineFor`). A refusal shows briefly on the heading. Invoke `frontend-design:frontend-design`.
- [ ] **Step 4: Run** the two test files, `taskService.test.ts`, the typecheck — PASS.
- [ ] **Step 5: CHANGELOG and commit** — Line: `New: Open a changed file in your editor from the diff window, at the line you clicked; choose the editor in Settings › Git.` Commit: `Diff window: open a file in your editor (#78)`

---

### Task 9: Git status on cards (#79)

**Files:**
- Modify: `src/shared/types.ts`, `src/main/git.ts`, `src/main/tasks/taskService.ts`, `src/main/tasks/taskService.test.ts` (fake), `src/main/ipc.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/renderer/src/board/Board.tsx`, `src/renderer/src/board/TaskCard.tsx`, `src/renderer/src/panel/SessionPanel.tsx`, `src/renderer/src/app.css`, `CHANGELOG.md`
- Create: `src/renderer/src/board/cardGit.ts`
- Test: `src/main/git.test.ts`, `src/main/tasks/taskService.test.ts`, `src/renderer/src/board/cardGit.test.ts`, `e2e/board.e2e.ts`

**Interfaces:**
- Consumes: `settingsView()?.git.cardStatus` (Task 1, main window's store); `useProject().shown`.
- Produces:
  - `interface CardGitStatus { ahead: number; behind: number; dirty: boolean; overlaps: { taskId: string; title: string; paths: string[] }[] }`.
  - `git.cardGitFacts(projectDir: string, worktreePath: string): Promise<{ ahead: number; behind: number; dirty: boolean; paths: string[] } | null>` — null without a worktree top. Ahead/behind: `rev-list --left-right --count <base sha>...HEAD` in the worktree, the base resolved to a sha in `projectDir` first (`base()`: `origin/HEAD`, else the main checkout's `HEAD`; a bare `HEAD` in the worktree would be its own). Dirty: `status --porcelain` (index refresh off) not empty. Paths: the All listing.
  - `TaskService.cardGitStatus(): Promise<Record<string, CardGitStatus>>` — this project's tasks on the board (no place, not starting); a task whose read fails is left out. `overlaps`: per other such task changing a same path, its id, title and those paths.
  - `IPC.cardGitStatus = 'tasks:card-git-status'`; `MainframeApi.cardGitStatus(dir: string): Promise<Record<string, CardGitStatus>>`.
  - `cardGit.ts`: `cardGitLine(s: CardGitStatus): string` (`↑3 ↓1 ●`, parts left out at 0 / clean; `''` when all are); `overlapNote(s: CardGitStatus): string | null` — `Also changed by <title>: <up to 5 paths>` per task, `and N more` past five.
  - The renderer polls every 10 s while `cardStatus` is on, the pane shows and the document is visible (as `ChangedFiles.tsx` does), holding the map per project.

- [ ] **Step 1: Write the failing tests**

```ts
it('cardGitFacts counts commits ahead and behind the base, and whether anything is uncommitted', async () => {
  // Worktree with 2 commits; the base moves on by 1 in another clone, fetched; one file edited.
  expect(await cardGitFacts(main, worktree)).toEqual({ ahead: 2, behind: 1, dirty: true, paths: ['a.txt', 'b.txt'] });
});

it("cardGitStatus says which other tasks change the same files, and only this project's", async () => {
  // fake cardGitFacts by worktree: A changes x, y; B changes y; C (another project's service) changes x.
  expect((await service.cardGitStatus())[a.id].overlaps).toEqual([{ taskId: b.id, title: 'B', paths: ['y'] }]);
});

it.each([
  [{ ahead: 3, behind: 1, dirty: true }, '↑3 ↓1 ●'],
  [{ ahead: 0, behind: 2, dirty: false }, '↓2'],
  [{ ahead: 0, behind: 0, dirty: false }, ''],
])('cardGitLine(%o) is %s', (s, line) => expect(cardGitLine({ ...s, overlaps: [] })).toBe(line));

it('overlapNote names at most five files', () => {
  expect(overlapNote(status(['1', '2', '3', '4', '5', '6', '7']))).toBe('Also changed by B: 1, 2, 3, 4, 5 and 2 more');
});
```

e2e (`board.e2e.ts`):

```ts
test("a commit in a task's worktree shows on its card, and Git status off in Settings hides it", async () => {
  // startTask; commit a file in its worktree; expect card's [data-testid=card-git] toHaveText('↑1') (timeout 15 s);
  // untick settings-git-cardStatus; expect card-git toHaveCount(0).
});
```

- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement**; the fake's default `cardGitFacts: async () => null`. The card shows the line in `card-meta` (`data-testid="card-git"`) and a warning mark (`data-testid="card-overlap"`, `title` = `overlapNote`); the side panel's branch bar says the same in words ("3 commits ahead, 1 behind, uncommitted changes"; the overlap note). Invoke `frontend-design:frontend-design`.
- [ ] **Step 4: Run** the unit files, the typecheck, `e2e/board.e2e.ts` — PASS.
- [ ] **Step 5: CHANGELOG and commit** — Line: `New: Cards show commits ahead and behind, uncommitted changes, and a warning when two tasks change the same files.` Commit: `Board: git status on cards (#79)`

---

### Task 10: Git buttons in the side panel (#80)

**Files:**
- Modify: `src/shared/types.ts`, `src/main/git.ts`, `src/main/tasks/taskService.ts`, `src/main/tasks/taskService.test.ts` (fake), `src/main/ipc.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/renderer/src/panel/SessionPanel.tsx`, `src/renderer/src/app.css`, `CHANGELOG.md`
- Create: `src/renderer/src/panel/GitActions.tsx`
- Test: `src/main/git.test.ts`, `src/main/tasks/taskService.test.ts`, `e2e/panel.e2e.ts`

**Interfaces:**
- Consumes: `gitSettings().buttons` via `agents.gitSettings()` in main (Task 7 added it to the Pick) and `settingsView()` in the renderer; `NO_PROMPTS`/`askRemote` (existing).
- Produces:
  - `interface GitActions { remote: string | null; base: string | null; behind: number }`.
  - `git.commitAll(worktreePath: string, message: string): Promise<void>` — `Write a commit message` for a blank one, `Nothing to commit` for a clean worktree; else `add -A`, `commit -m <message>`, rejecting with git's (hooks') words.
  - `git.pushRemote(projectDir: string, branch: string): Promise<string | null>` — `branch.<b>.remote`, else the only remote, else `origin` if listed, else null.
  - `git.pushBranch(worktreePath: string, remote: string, branch: string): Promise<void>` — `askRemote(…, ['push', '-u', remote, branch])`.
  - `git.baseBranch(projectDir: string): Promise<string | null>` — the local branch `refs/remotes/origin/HEAD` names (`origin/<x>` → `<x>`), else the main checkout's branch; null when detached.
  - `git.behindBase(projectDir: string, branch: string, base: string): Promise<number>` — `rev-list --count refs/heads/<branch>..refs/heads/<base>`.
  - `git.mergeIntoBase(projectDir: string, branch: string, base: string): Promise<void>` — fast-forward only. Base checked out in the main checkout: refused with `The main checkout has uncommitted changes` when `status --porcelain --untracked-files=no` isn't empty, else `merge --ff-only <branch>` there. Otherwise `fetch . refs/heads/<branch>:refs/heads/<base>` (fast-forward only; git refuses a base checked out in another worktree). No local base branch: `There is no local branch <base>`.
  - `git.updateFromBase(worktreePath: string, base: string): Promise<void>` — `merge --no-edit <base>`; on failure `merge --abort` (its own failure ignored) and reject with git's stdout and stderr (a conflict's words are on stdout).
  - `TaskService.gitActions(taskId)`, `commitTask(taskId, message)`, `pushTask(taskId)`, `mergeTask(taskId)` (then `void this.checkRound()`), `updateTask(taskId)`. Each refuses with `Git buttons are off in Settings` when `buttons` is off, and `This task has no worktree` when its folder is gone; `commitTask` and `updateTask` refuse while a session runs and its turn isn't over: `The session is working; commit when it stops` / `…; update when it stops`; `pushTask` with no remote: `This repository has no remote to push to`.
  - IPC: `gitActions 'git:actions'`, `gitCommit 'git:commit'`, `gitPush 'git:push'`, `gitMerge 'git:merge'`, `gitUpdate 'git:update'`, each `(dir, taskId[, message])`.

Note for the implementer: `checkRound` judges against `origin/HEAD` when there is one (`git.ts:245-249`), so a local merge moves the task to Done only once the base is pushed; without a remote it does at once. That is accepted (see the spec report), not something to work around.

- [ ] **Step 1: Write the failing tests** (`git.test.ts`, real repos)

```ts
it('commitAll commits everything in the worktree, untracked files too', …);              // log shows the message; status clean
it("commitAll rejects with a hook's words when the commit hook refuses", …);               // .git/hooks/pre-commit: echo no >&2; exit 1
it.each([
  ['the base checked out in the main checkout', 'checkedOut'],
  ['the base not checked out anywhere', 'free'],
])('mergeIntoBase fast-forwards the base to the branch with %s', …);                       // rev-parse base == branch tip
it.each([
  ['the branch is behind the base', 'diverged', /fast-forward|non-fast-forward|rejected/],
  ['the main checkout has uncommitted changes', 'dirtyMain', /The main checkout has uncommitted changes/],
])('mergeIntoBase refuses when %s, and the base stays where it was', …);
it('updateFromBase merges the base into the worktree, and on a conflict aborts with git\'s words', …); // /CONFLICT/; no MERGE_HEAD left
it.each([
  ['an upstream remote', 'up', 'up'], ['one remote', 'only', 'only'], ['several with origin', 'origin', 'origin'], ['several without origin', null, null],
])('pushRemote with %s', …);
it('pushBranch pushes the branch to the remote and sets its upstream', …);                 // bare origin has the branch; branch.<b>.remote set
```

`taskService.test.ts`:

```ts
it.each(['commitTask', 'pushTask', 'mergeTask', 'updateTask'] as const)(
  '%s is refused while Git buttons are off, and runs no git', async (method) => { … });
it('commitTask is refused while the session works, and runs once its turn is over', …);
it('mergeTask starts a check round', …);                                                  // checked branches grow after the merge
```

e2e (`panel.e2e.ts`):

```ts
test("with Git buttons on, Commit… commits the worktree's changes; without, the panel has no Git block", async () => {
  // launchApp({}, repo(), { settings: { welcomeSeen: true, git: { buttons: true } } }); startTask; in its shell report('working') then report('done') (Commit… waits for a turn that is over); write a file in the worktree;
  // panel-git-commit → type "Add file" → confirm; expect git log -1 --format=%s in the worktree to be "Add file".
  // A second launch without the setting: expect getByTestId('panel-git') toHaveCount(0).
});
```

- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement**; the fake's defaults for every new git function. `GitActions.tsx` in the side panel under the changed files, only with `buttons` on and a worktree (the changed-files list isn't null): "Commit…" (message box; disabled while the session works), "Push" (confirm: `Push <branch> to <remote>?`; "No remote" when none), and "Merge into <base>" or, when `behind > 0`, "Update from <base>" (confirm each: `Fast-forward <base> to <branch>?` / `Merge <base> into <branch>?`). Git's message shows in the block on failure. A note under the block: "Runs git directly: the agent's own hooks don't run." `data-testid`s `panel-git`, `panel-git-commit`, `panel-git-push`, `panel-git-merge`. `gitActions` is read on selection and after each action. Invoke `frontend-design:frontend-design`.
- [ ] **Step 4: Run** `src/main/git.test.ts`, `src/main/tasks/taskService.test.ts`, the typecheck, `e2e/panel.e2e.ts` — PASS.
- [ ] **Step 5: CHANGELOG and commit** — Line: `New: Commit, push and merge a task's branch from the side panel; turn the buttons on in Settings › Git.` Commit: `Side panel: commit, push and merge buttons (#80)`

---

## After the last task

Per this repo's `CLAUDE.md`: `/simplify main...HEAD`, `/test-cleanup`, the three suites, record the tip in `.git/claude-simplified`; then the final whole-branch review; then `/code-review high main...HEAD` before the owner tries the branch. Check each CHANGELOG line sits under `## Unreleased`.
