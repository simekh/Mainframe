# First start: install git, and set up the project folder — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A friend with no git and a plain folder gets through Mainframe's first start without leaving it.

**Architecture:** `checkGit` learns Windows' off-PATH install folders and stops running the Mac's `/usr/bin/git` stub. A new `gitInstall.ts` says what the platform offers and runs it. `SetupFlow` gains an install action, a 3 s git poll and the name/email question. A new `projectFolder.ts` checks and sets up the picked folder behind the folder picker, for both Choose a folder… and Open Project….

**Tech Stack:** Electron main (Node `child_process`), Solid renderer, vitest, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-18-mainframe-first-start-git-design.md`

## Global Constraints

- Project-agnostic (repo `CLAUDE.md`): no owner path, branch name, name or email anywhere in `src/` or `e2e/`. `git init` gets no `-b`.
- Multi-project: the folder check takes the folder it's handed. No global "the project".
- Commit subjects carry no card number (there is no card).
- Mac: never run `/usr/bin/git` while `xcode-select -p` fails or names a folder without `usr/bin/git`.
- Windows install command: `winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements --disable-interactivity`, run with `windowsHide: true`.
- Linux commands, in this order of lookup: `sudo apt-get install git`, `sudo dnf install git`, `sudo pacman -S git`, `sudo zypper install git`, `sudo apk add git`.
- Windows off-PATH places: `%ProgramFiles%\Git\cmd\git.exe`, `%LOCALAPPDATA%\Programs\Git\cmd\git.exe`.
- Poll every 3000 ms while git isn't found. Git only.
- First commit: `git add -A`, then `git commit -m "First commit"`, adding `--allow-empty` when there are no files.
- Tests: one behaviour each, through the public entry point. Variants go in `it.each`. Copy wording gets no test of its own.
- New UI uses the existing theme variables and `.btn` / `.setup-*` styles, so it shows in Ember (already the default). Use `frontend-design` for the renderer task.
- No e2e run while the owner's Mainframe is running: ask the owner to quit it first.

## Review Focus

- A Mac without Apple's tools must not get Apple's dialog from the 3 s poll. Pinned in Task 1 (the stub never runs) and Task 4 (the poll uses `checkGit`).
- Windows: winget succeeds, but git is only in `C:\Program Files\Git\cmd`, which isn't on Mainframe's PATH. The poll must find it, and sessions and `git.ts` must then run it. Task 1 finds it; Task 4's `gitFound` puts it on PATH.
- The picker is cancelled after the name and email were filled in: the screen stays, and nothing has started. Task 4.
- **Set it up** on a folder git can't commit in (a stale `index.lock`): git's message is shown, nothing opens, and the setup screen stays. Task 5.
- A folder with a `.gitignore` that ignores `node_modules`: the box's count and the commit both leave it out. Task 5.

---

### Task 1: Find git off PATH on Windows; never run the Mac's stub

**Files:**
- Modify: `src/main/setup/programChecks.ts` (`checkGit`)
- Modify: `src/main/pty/spawnEnv.ts` (add `putOnPath`)
- Test: `src/main/setup/programChecks.test.ts`, `src/main/pty/spawnEnv.test.ts`

**Interfaces:**
- Produces: `checkGit(lookup: ExecutableLookup, run: VersionRunner): Promise<ProgramCheck>` (same signature).
- Produces: `putOnPath(env: Record<string, string>, dir: string, platform: NodeJS.Platform): void`. It puts `dir` first in the env's PATH key (via `pathKey`, adding `PATH` when there is none), and does nothing when `dir` is already an entry (compared case-insensitively on win32).

- [ ] **Step 1: Write the failing tests** in `programChecks.test.ts` `describe('checkGit')`:
  - `it.each` over Windows places: with `Path: 'C:\\bin'`, `ProgramFiles: 'C:\\Program Files'`, `LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local'` and only `C:\Program Files\Git\cmd\git.exe` existing, the result is `{ state: 'found', path: 'C:\\Program Files\\Git\\cmd\\git.exe', version }`. Same for `C:\Users\x\AppData\Local\Programs\Git\cmd\git.exe`.
  - `'on a Mac without Apple's tools, the stub is broken and never runs'`: `mac(mapPath, '/usr/bin/git')` with a run where `xcode-select -p` gives `null`. Expect `{ state: 'broken', path: '/usr/bin/git' }`, and the run's calls must not include `/usr/bin/git`.
  - `'on a Mac whose tools are installed, git runs'`: `xcode-select -p` gives `/Library/Developer/CommandLineTools\n`, the lookup's files include `/Library/Developer/CommandLineTools/usr/bin/git` and `/usr/bin/git`. Expect found.
  - The existing macOS row of `'is found with its path and version'` needs the `xcode-select` answer added to its run. These tests need a run that answers by `file` + args, so write a small local `runner(answers: Record<string, string | null>)`, keyed `"file arg…"`. Leave `fakeRun` as it is for the agents.
- [ ] **Step 2: Write the failing test** in `spawnEnv.test.ts`: `putOnPath` as `it.each` rows:
  - POSIX: added first.
  - Already present: unchanged.
  - Windows: `Path` key kept, `C:\GIT\CMD` vs `C:\Git\cmd` is present.
  - No PATH key: `PATH` set to the dir.
- [ ] **Step 3: Run** `npx vitest run src/main/setup/programChecks.test.ts src/main/pty/spawnEnv.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement.**
  - `checkGit` looks at `findExecutable('git', lookup)`, then on win32 at the two places (from `env.ProgramFiles` and `env.LOCALAPPDATA` when set, joined with `win32.join`, kept only when `lookup.files.isExecutableFile`), the first that exists.
  - When `lookup.platform === 'darwin'` and the path is `/usr/bin/git`, it first runs `run('/usr/bin/xcode-select', ['-p'])`. A null result, or no executable `join(trimmed, 'usr/bin/git')`, is `{ state: 'broken', path }`.
  - Add `putOnPath` to `spawnEnv.ts`.
- [ ] **Step 5: Run** the same command. Expected: PASS. Then run `npm run typecheck`.
- [ ] **Step 6: Commit** with the message `Setup: find git in Git for Windows' folders, and never run the Mac's git stub`.

### Task 2: What each platform offers to install git, and running it

**Files:**
- Create: `src/main/setup/gitInstall.ts`
- Modify: `src/shared/types.ts` (add types)
- Test: `src/main/setup/gitInstall.test.ts`

**Interfaces:**
- Produces (in `shared/types.ts`):
  ```ts
  export type GitInstall = { kind: 'run' } | { kind: 'command'; command: string } | { kind: 'link' };
  /** The installer was started and git doesn't work yet; or why it couldn't be. */
  export type GitInstalling = 'running' | 'no-winget' | { failed: string } | null;
  ```
- Produces (in `gitInstall.ts`):
  ```ts
  /** Runs a program found by name on the env's PATH. Resolves with its exit code and output; rejects with the spawn error (code 'ENOENT' when it isn't there). */
  export type InstallExec = (file: string, args: string[]) => Promise<{ code: number; output: string }>;
  export function execInstall(env: Record<string, string>): InstallExec;
  export interface GitInstaller {
    offer: GitInstall;
    /** null once the installer has done its part (the Mac's dialog is open; winget has finished). */
    install(): Promise<Exclude<GitInstalling, 'running'>>;
  }
  export function gitInstaller(lookup: ExecutableLookup, exec: InstallExec): GitInstaller;
  ```

- [ ] **Step 1: Write the failing tests:**
  - `'offers a button on a Mac and on Windows, and the package manager's command on Linux'`: an `it.each` over `mac(...)` → `{ kind: 'run' }`; `win(...)` → `{ kind: 'run' }`; Linux lookups with `/usr/bin/dnf` existing → `{ kind: 'command', command: 'sudo dnf install git' }`, and with both `apt-get` and `dnf` existing → the apt-get one; Linux with none → `{ kind: 'link' }`. Build Linux lookups like `mac()` in `src/main/testing/lookups.ts`, with `platform: 'linux'` (add a `linux` helper there).
  - `'on a Mac it starts Apple's installer'`: a fake exec records `['xcode-select', ['--install']]` and resolves `{ code: 0 }`. Expect `install()` to be null.
  - `'on Windows it runs winget with the agreements accepted'`: records `['winget', ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity']]`. Expect null.
  - `'tells why an install could not run'`: an `it.each`. Windows exec rejecting with code `'ENOENT'` → `'no-winget'`. Exit 1 with output `"…\nNo package found\n"` → `{ failed: 'No package found' }` (the last non-empty line). A Mac exit 1 → `{ failed: <last line> }`.
- [ ] **Step 2: Run** `npx vitest run src/main/setup/gitInstall.test.ts`. Expected: FAIL (no module).
- [ ] **Step 3: Implement.**
  - `gitInstaller` uses bare names, so `execFile` searches the env's PATH; `findExecutable` can't see winget's app execution alias.
  - Linux gets no `install` effect: it returns `{ failed: 'nothing to run' }`, since the screen never offers it.
  - `execInstall` uses `execFile(file, args, { env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 MiB })` with no timeout. It resolves with `code` from a non-zero exit (`err.code` is a number) and `output = stdout + stderr`, and rejects otherwise.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** with the message `Setup: offer git's installer for each platform`.

### Task 3: Read and save git's name and email

**Files:**
- Create: `src/main/setup/gitIdentity.ts`
- Modify: `src/shared/types.ts`
- Test: `src/main/setup/gitIdentity.test.ts`

**Interfaces:**
- Produces: `export interface GitIdentity { name: string; email: string }` in `shared/types.ts`.
- Produces:
  ```ts
  export interface IdentityStore { read(git: string): Promise<GitIdentity>; save(git: string, id: GitIdentity): Promise<void> }
  export function gitIdentityStore(env: Record<string, string>): IdentityStore;
  ```
  - `read` runs `git config --get user.name` and `git config --get user.email` with `cwd: os.tmpdir()`. A value that isn't set reads as `''`.
  - `save` runs `git config --global user.name <name>` and `git config --global user.email <email>`, trimmed.

- [ ] **Step 1: Write the failing test** `'saves the name and email globally and reads them back'`. Use real git, an env of `process.env` plus `GIT_CONFIG_GLOBAL: <temp file>` and `GIT_CONFIG_NOSYSTEM: '1'`, and the git path from `findExecutable('git', …)`. Assertions:
  - Before saving, read gives `{ name: '', email: '' }`.
  - After `save(git, { name: ' Ada ', email: 'ada@example.com' })`, read gives `{ name: 'Ada', email: 'ada@example.com' }`.
  - The temp file contains `name = Ada`.
- [ ] **Step 2: Run** `npx vitest run src/main/setup/gitIdentity.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with `execFile`, `windowsHide: true`. On `read`, a non-zero exit code of 1 means the value isn't set.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** with the message `Setup: read and save git's name and email`.

### Task 4: SetupFlow: install, poll, and ask for the name and email

**Files:**
- Modify: `src/shared/types.ts` (`SetupView`)
- Modify: `src/main/setup/setupFlow.ts`
- Test: `src/main/setup/setupFlow.test.ts`

**Interfaces:**
- Consumes: `GitInstaller` (Task 2), `IdentityStore` (Task 3), `checkGit` (Task 1).
- Produces:
  - `SetupView` gains `gitInstall: GitInstall; gitInstalling: GitInstalling; identity: GitIdentity | null`.
  - `SetupDeps` gains:
    - `installer: GitInstaller`
    - `identity: IdentityStore`
    - `pollMs: number`
    - `gitFound(path: string): void`, called each time a git check turns found, before anything starts.
  - `SetupFlow.installGit(): Promise<void>`.
  - `SetupFlow.chooseProject(choice: AgentChoice, identity?: GitIdentity): Promise<void>`.

- [ ] **Step 1: Write the failing tests.** Extend `harness()` with:
  - `installer`: a fake whose `install` is a `vi.fn` you can resolve by hand.
  - `identity`: an in-memory store, by default `{ name: 'Ada', email: 'ada@example.com' }`.
  - `pollMs: 10`, and `gitFound: vi.fn()`.
  - Update `expectedView` for the three new fields (defaults `{ kind: 'run' }`, `null`, `null`).

  Then add the tests:
  - `'finds git by itself once it is installed, and goes on'`. Start with no git. The view shows git missing. Add git to `programs`, wait (`vi.waitFor`) for the view's `ask` to be set (first start) or for `start` to be called (later start). `gitFound` was called with the git path.
  - `'stops looking for git once the projects have started'`. After `start`, the `run` calls don't grow over 50 ms.
  - `'Install git shows the installer running, then why it failed'`. Call `installGit()` and leave `install` pending: the view's `gitInstalling` is `'running'`. Resolve with `{ failed: 'x' }`: the view has `{ failed: 'x' }`. Resolve null instead: it stays `'running'` until git is found. A second `installGit()` while one runs doesn't call `install` again.
  - `'asks for a name and email at a first start when git has none'`. With the store at `{ name: 'Ada', email: '' }`, the view's `identity` is `{ name: 'Ada', email: '' }`. Then:
    - `chooseProject(CLAUDE_ONLY)` without an identity rejects, and `pickFolder` isn't called.
    - With `{ name: 'Ada', email: 'ada@example.com' }`, the store holds it before `pickFolder` is called.
    - With `{ name: 'Ada', email: 'nope' }`, it rejects.
  - `'never asks for a name and email at a later start'`. Write projects so it's a later start with git found and the store empty: `start` is called, and no view had a non-null `identity`.
  - `'a cancelled folder after the name and email leaves the screen as it was'`. `pickFolder` gives undefined: `start` isn't called, and the view is still published with `ask` set.
- [ ] **Step 2: Run** `npx vitest run src/main/setup/setupFlow.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - The poll is a `setTimeout` chain (`unref()` it when available). It is started from `show()` whenever the published view has git not found, if it isn't already running. Each tick calls `this.once(async () => { … })`, which checks git only. When git is found, the tick calls `gitFound`, `recheck()` and `proceed()`. While git still isn't found, it schedules the next tick. Nothing is scheduled once `started` is set.
  - `recheck()` calls `gitFound` when git turns found.
  - `installGit` runs outside `once`, guarded by its own `installing` flag. It sets `gitInstalling = 'running'` and republishes, awaits `installer.install()`, then:
    - on null, it keeps `'running'` and runs one immediate poll tick;
    - otherwise it stores the failure and republishes.
  - `identity` is read in `proceed()` at a first start once ready (`deps.identity.read(this.git.path)`). It is null when both values are non-empty.
  - `chooseProject` validates before `pickFolder`: both values trimmed and non-empty, and the email contains `@`. Otherwise it throws `Error("Git needs a name and an email for your commits")`. It saves via `deps.identity.save`.
- [ ] **Step 4: Run** the setupFlow tests and `npm run typecheck`. Expected: PASS. (The typecheck fails in `index.ts` until Task 6. Add the new deps in `index.ts` now, wired as in Task 6 Step 3, so the typecheck passes.)
- [ ] **Step 5: Commit** with the message `Setup: Install git, look for git by itself, and ask for git's name and email`.

### Task 5: Check the picked folder, and offer to set it up

**Files:**
- Create: `src/main/projectFolder.ts`
- Modify: `src/main/index.ts` (`pickProjectFolder` callers: the `SetupFlow`'s `pickFolder` and `openPicked`)
- Test: `src/main/projectFolder.test.ts`

**Interfaces:**
- Consumes: `runGit` from `src/main/git.ts`.
- Produces:
  ```ts
  export type FolderState = { kind: 'ready' } | { kind: 'no-repo' | 'no-commit'; files: string[]; gitignore: boolean };
  /** Throws with git's own message when git can't tell. */
  export function folderState(dir: string): Promise<FolderState>;
  export type SetUpAnswer = 'set-up' | 'other' | 'cancel';
  export interface EnsureDeps {
    pick(): Promise<string | undefined>;
    ask(dir: string, state: Exclude<FolderState, { kind: 'ready' }>): Promise<SetUpAnswer>;
    failed(dir: string, err: unknown): void;
  }
  /** The folder to open, a repository with a commit by then; undefined when the user gave up or set-up failed. */
  export function ensureRepository(deps: EnsureDeps): Promise<string | undefined>;
  /** The box's words: message names the folder; detail gives the count, up to six top-level names, and the .gitignore line. */
  export function setUpQuestion(dir: string, state: Exclude<FolderState, { kind: 'ready' }>): { message: string; detail: string };
  ```

- [ ] **Step 1: Write the failing tests** (real git, temp folders; commits need an identity, so set `GIT_AUTHOR_NAME/EMAIL` and `GIT_COMMITTER_NAME/EMAIL` in `process.env` in `beforeAll`, and restore them in `afterAll`):
  - `'tells a plain folder, a repository without a commit and a ready one apart'`, as `it.each`:
    - A plain folder with `a.txt`, `src/b.txt` and a `.gitignore` of `node_modules/`, plus `node_modules/x.js` → `{ kind: 'no-repo', files: ['.gitignore', 'a.txt', 'src/b.txt'], gitignore: true }` (sorted).
    - After `git init` there → `no-commit` with the same files.
    - `makeRepo().main` → `ready`.
    - A subfolder of it → `ready`.
  - `'Set it up makes a repository with a first commit of the folder's files'`. With `ask` answering `'set-up'`, a plain folder:
    - `ensureRepository` returns the folder;
    - `git log --format=%s` is `First commit`;
    - `git ls-files` lists the not-ignored files;
    - `node_modules/x.js` is untracked and ignored.
  - `'an empty folder gets an empty first commit'`: returns the folder, and `git rev-parse HEAD` succeeds.
  - `'Choose another folder… asks again, and Cancel gives up and changes nothing'`:
    - `pick` gives a plain folder and then a ready repo, and `ask` answers `'other'`: the repo is returned, and `pick` was called twice.
    - With `'cancel'`: undefined is returned, and the plain folder has no `.git`.
  - `'a set-up git refuses shows git's message and opens nothing'`: on a no-commit folder with `.git/index.lock` created, `'set-up'` gives undefined, and `failed` was called once with an error whose message mentions `index.lock`.
- [ ] **Step 2: Run** `npx vitest run src/main/projectFolder.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **`folderState`:**
    - `rev-parse --is-inside-work-tree`. A git error whose stderr includes `not a git repository` means `no-repo`. Output `false` (a bare repository) throws `Error('<dir> is a bare git repository')`.
    - `rev-parse --verify --quiet HEAD` failing with exit code 1 means `no-commit`.
    - For `no-repo`, list the files with a throwaway `git init --quiet <mkdtemp>`, then `git --git-dir=<tmp>/.git --work-tree=<dir> ls-files --others --exclude-standard`, and remove the temp folder in `finally`. For `no-commit`, run `ls-files --others --exclude-standard --cached` in the folder.
    - `gitignore` is `existsSync(join(dir, '.gitignore'))`.
    - `runGit` takes `-C <dir>`; for the throwaway listing use `execFile` directly, or extend `runGit`'s use with `-C dir`, since `--git-dir` and `--work-tree` go before the command.
  - **`ensureRepository`** loops: pick (undefined → undefined), then the state.
    - `ready` → return the folder.
    - Otherwise ask:
      - **set-up:** `git init` (no-repo only, no `-b`), `git add -A`, `git commit -m "First commit"`, plus `--allow-empty` when `files` is empty, then return the folder;
      - **other:** loop;
      - **cancel:** undefined.
    - Any throw from the state or the set-up → `failed(dir, err)`, then undefined.
  - **`setUpQuestion`:** the copy the spec gives, in `setupCopy.ts`'s plain tone. No test.
  - **Wire `index.ts`:** add `const pickProject = (win) => ensureRepository({ pick: () => pickProjectFolder(win), ask: …, failed: … })`.
    - `ask` uses `dialog.showMessageBox(win, { type: 'question', buttons: ['Set it up', 'Choose another folder…', 'Cancel'], defaultId: 0, cancelId: 2, ...setUpQuestion(dir, state) })`, with `response` 0/1/2 → set-up/other/cancel.
    - `failed` uses `dialog.showErrorBox(\`Mainframe could not set up ${basename(dir)}\`, messageOf(err))`.
    - Use `pickProject` for `SetupFlow`'s `pickFolder` and in `openPicked`.
- [ ] **Step 4: Run** the projectFolder tests and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** with the message `Projects: offer to make a plain folder a git repository with a first commit`.

### Task 6: The setup screen: Install git, the command, the name and email

**Files:**
- Modify: `src/shared/ipc.ts`, `src/preload/index.ts` (add `setupInstallGit`, and `setupChooseProject(choice, identity?)`; move the `copyText` handler from `registerIpc` to `registerSetupIpc` so it works before the board)
- Modify: `src/main/ipc.ts` (`registerSetupIpc`: the `setupInstallGit` handler via `action(() => flow.installGit())`; validate `identity` as two strings or undefined)
- Modify: `src/main/index.ts`:
  - `installer: gitInstaller(lookup, execInstall(programs.env))`
  - `identity: gitIdentityStore(programs.env)`
  - `pollMs: 3000`
  - `gitFound: (path) => { const dir = dirname(path); putOnPath(programs.env, dir, process.platform); putOnPath(process.env as Record<string, string>, dir, process.platform); }`
- Modify: `src/renderer/src/setup/setupCopy.ts`, `setupStore.ts`, `SetupScreen.tsx`, `src/renderer/src/app.css`
- Test: `src/renderer/src/setup/setupCopy.test.ts`

**Interfaces:**
- Consumes: `SetupView.gitInstall`, `gitInstalling`, `identity` (Task 4).
- Produces:
  - `SetupButton` adds `'git-download'` (the link, labelled `How to install git ↗`) and `'copy-git-command'` (labelled `Copy`). `'install-git'` becomes the run button, labelled `Install git`.
  - `Explanation` gains an optional `command?: string`, shown as its own line with the Copy button after it.

- [ ] **Step 1: Write the failing tests** in `setupCopy.test.ts`, on which buttons git's block offers (no wording assertions):
  - `it.each` over the cases below (each row is a view, a platform, and the expected `buttons`):
    - `run`, not installing → `['install-git', 'git-download', …look-again when last]`;
    - darwin `'running'` → `['install-git', 'git-download', …]`;
    - win32 `'running'` → `['git-download', …]`;
    - `'no-winget'` → `['git-download', …]`;
    - `{ failed }` → `['install-git', 'git-download', …]`;
    - `command` → `['copy-git-command', 'git-download', …]` with `command` set;
    - `link` → `['git-download', …]`.
  - Update existing expectations that used the old `'install-git'` link.
- [ ] **Step 2: Run** `npx vitest run src/renderer/src/setup/setupCopy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, with the `frontend-design` skill for the screen parts.
  - **`gitBlock` copy**, per the spec's states:
    - On darwin, when missing or broken at `/usr/bin/git`, say Apple's command line tools bring git and Install git opens Apple's installer.
    - Every not-installing state ends with "Once git works I'll carry on by myself."
  - **`press`:**
    - `install-git` → `installGit()` in the store (`window.mainframe.setupInstallGit()`);
    - `git-download` → `openLinkLogged('https://git-scm.com/downloads', 'setup')`;
    - `copy-git-command` → `window.mainframe.copyText(command)` from the current view.
  - **The name and email** are a new `Unit` kind `'identity'`, placed in the project block before its buttons. It has two labelled inputs, `data-testid="setup-git-name"` and `"setup-git-email"`, held in `setupStore` and seeded from `view.identity` at each new view. `choose-project` is disabled while `view.identity` is set and the values aren't valid (the same rule as Task 4). `chooseProject` sends the identity when `view.identity` is set.
  - **Style:** inputs in `var(--bg-input)` with `var(--border)` and a `var(--accent)` focus, in `var(--font-mono)` to match the terminal page. The command line in `var(--fg)`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Check it by eye.** Run `npm run dev` with `MAINFRAME_DATA_DIR` set to a fresh temp folder and a PATH without git, and screenshot the setup screen (Ember). Also screenshot the identity step, using a `HOME` with no `.gitconfig`. This is a dev instance on its own data folder: it doesn't touch the owner's running Mainframe.
- [ ] **Step 6: Commit** with the message `Setup screen: Install git, the package manager's command, and git's name and email`.

### Task 7: End-to-end, README and CHANGELOG

**Files:**
- Modify: `e2e/tasks.ts`:
  - `computer()` gains `identity?: boolean`, default true. That sets `GIT_CONFIG_COUNT=2`, `GIT_CONFIG_KEY_0=user.name`, `GIT_CONFIG_VALUE_0=Test`, `GIT_CONFIG_KEY_1=user.email` and `GIT_CONFIG_VALUE_1=test@example.com`, so the existing first-start tests aren't asked.
  - Add `answerMessageBoxes(app, responses: number[])`, which stubs `dialog.showMessageBox` to return them in order.
- Modify: `e2e/setup.e2e.ts`; `README.md` (lines 25 and 72); `CHANGELOG.md`.

- [ ] **Step 1: Write the e2e tests:**
  - `'a first start asks for git's name and email and sets up a plain folder'`, with `computer({ identity: false })` and a plain temp folder holding `notes.txt`:
    - fill in `setup-git-name` and `setup-git-email`;
    - `answerDialogs(app, folder)`, then `answerMessageBoxes(app, [0])`, then click `choose-project`;
    - the board shows the folder;
    - `<home>/.gitconfig` has the name;
    - `git -C folder log --format=%an` is the name;
    - `notes.txt` is tracked.
  - `'Install git starts the installer and carries on by itself once git works'`, Mac only (`test.skip(process.platform !== 'darwin')`):
    - `computer({ git: false })`, plus a fake `xcode-select` shell script in the bin folder that, on `--install`, symlinks the system git into that folder;
    - click `setup-install-git`;
    - `setup-git` reaches `data-state="found"` with no other click.
- [ ] **Step 2: Ask the owner to quit their Mainframe**, then run `npm run test:e2e -- e2e/setup.e2e.ts`. Expected: PASS. Then run the whole e2e suite.
- [ ] **Step 3: Docs.**
  - README line 72: name Install git (Apple's installer on a Mac, winget on Windows, the package manager's command on Linux), the automatic check, the name and email, and the folder set-up.
  - README line 25: say Mainframe offers to make a plain folder a repository with a first commit.
  - CHANGELOG, directly under `## Unreleased`: `New: The first start can install git for you, and turns a plain project folder into a git repository with a first commit.`
- [ ] **Step 4: Commit** with the message `Setup: end-to-end tests and docs for installing git and setting up the folder`.
