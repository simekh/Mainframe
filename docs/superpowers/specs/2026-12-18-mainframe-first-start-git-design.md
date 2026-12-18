# First start: install git, and make the folder a git repository

## Intent

The owner showed Mainframe to a friend who had no git. Today the setup screen offers only a "How to install git ↗" link and Look again, and nothing checks that the folder picked is a git repository with a commit, which `git worktree add` and Claude's `-w` both need. Task #37 makes Mainframe an installed app, so its users won't have cloned anything: the setup screen is where they meet git first.

Goal: a friend with no git and a plain folder gets through first start without leaving Mainframe, on a Mac, Windows or Linux. Approved by the owner 2026-12-18 ("looks good").

## Goals

- An **Install git** button that starts the platform's installer, where one can be started without a terminal.
- Mainframe **checks again by itself** while git isn't found, and moves on once it works.
- At a first start, git's **name and email** are asked for when git has none, since every commit needs them.
- **Choose a folder…** and **Open Project…** check the folder: one that isn't a repository, or has no commit, is explained and offered **Set it up**.

## Non-goals

- A folder inside a repository but not its top opens as today. (Claude's `-w` then puts its worktrees at the repository's top. Pointed out, not changed.)
- Installing anything other than git. Updating git.
- A Linux button that runs an installer: every route there needs root and a terminal.

## Anti-goals

- **Raising Apple's install dialog by itself.** Running `/usr/bin/git` on a Mac without Apple's command line tools may open Apple's installer; polling must never do that.
- **A first commit that silently takes more or less than the user expects.** Tasks are cut from that commit, so files left out are invisible to every task; files put in (secrets, build output) are in history. The box says what goes in before anything happens.
- **Any default that is the owner's**: no name, email or branch name of Mainframe's own. `git init` names no branch, so the user's git picks it.
- A one-project assumption: the folder check takes the folder it is handed and works the same from the setup screen and from Open Project… with other projects open.

## Approaches

1. **Native installer per platform, a poll, and a native box for the folder (chosen).** `xcode-select --install` on the Mac and `winget` on Windows need no terminal; Linux gets the command. The folder check is one main-side helper behind the folder picker, so both entry points share it.
2. **Keep the link, add only the folder check.** Least work, but the friend still leaves Mainframe to find and run an installer: misses the goal.
3. **Download and run Git for Windows' installer ourselves.** Works without winget, but means fetching, verifying and running an .exe from Mainframe: much more code and risk than winget, which ships with Windows 11 (the only Windows Mainframe targets).

## Design

### Finding git

`checkGit` (src/main/setup/programChecks.ts) changes in two ways:

- **Windows: places off PATH.** Mainframe's PATH is fixed when it starts, and a fresh install changes it only for new processes. When `git` isn't on PATH, it also looks at `%ProgramFiles%\Git\cmd\git.exe` and `%LOCALAPPDATA%\Programs\Git\cmd\git.exe` (Git for Windows' machine and per-user installs). When git is found in a folder that isn't on PATH, main adds that folder to the front of the PATH sessions get (`programs.env`) and of Mainframe's own (`process.env`, which `src/main/git.ts` uses).
- **Mac: no stub runs.** When the git found is `/usr/bin/git`, it first runs `xcode-select -p`; if that fails, or the folder it names has no `usr/bin/git`, the check is `broken` without running git. Only otherwise does it run `git --version`.

### Installing git (setup screen, git block)

The `SetupView` gains `gitInstall`: what this computer offers.

- **Mac:** `{ kind: 'run' }`. **Install git** (primary) spawns `xcode-select --install` and returns at once (Apple's dialog does the rest). The block then says Apple's installer is open, that it can take a few minutes, and that Mainframe carries on by itself once it's done. The button stays, in case the dialog was closed.
- **Windows:** `{ kind: 'run' }`. **Install git** runs `winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements --disable-interactivity`, without a console window. While it runs the block says "Installing git… Windows may ask for permission." and the button is gone. When it ends git is checked at once. When winget is missing (ENOENT) or exits non-zero, the block says the install didn't finish (and, when winget is missing, that winget is part of Windows' App Installer), and offers the download page.
- **Linux:** `{ kind: 'command', command }` from the first package manager found on PATH: `sudo apt-get install git`, `sudo dnf install git`, `sudo pacman -S git`, `sudo zypper install git` or `sudo apk add git`, with a **Copy** button. None found: `{ kind: 'link' }`.
- Every platform keeps **How to install git ↗** (git-scm.com/downloads) as a second button, and Look again.

The view also carries `gitInstalling: 'mac' | 'windows' | { failed: string } | null`, so the screen can say what is happening.

### Checking again by itself

While a published view has git not found, `SetupFlow` checks git every 3 seconds (git only; agents still wait for Look again or Find). A check is skipped while another action is pending. When git is found the flow proceeds as Look again would, and the poll stops. It stops too once the projects start. Polling is safe on the Mac because of the stub rule above.

### Name and email (first start only)

Once git works at a first start, the flow reads `git config --get user.name` and `user.email`. When either is empty, the view's `identity` is `{ name, email }` (what there is), and the project step shows two fields, "Which name and email should your commits carry?", above **Choose a folder…**, which stays disabled until both are filled in (the email needs an `@`). Choosing a folder first saves them with `git config --global`. Nothing is asked at a later start, and nothing is asked when both are set.

### The project folder

One helper, `ensureRepository`, sits behind the folder picker for both Choose a folder… and Open Project…, so it runs before anything is saved or started:

1. `git rev-parse --is-inside-work-tree` in the folder. Not a repository → `no-repo`. Inside a work tree, `git rev-parse --verify --quiet HEAD`: none → `no-commit`; otherwise ready, and the folder opens as today. Any other failure shows git's message and returns no folder.
2. For `no-repo` and `no-commit`, it lists what a first commit would take: `git ls-files --others --exclude-standard` (for `no-repo` against a throwaway git dir in the temp folder, removed after), so git's ignore rules apply as they will for the commit.
3. A native box names the folder and says: tasks each work on their own copy made from git, so the folder needs a first commit; the number of files and up to six top-level names; and, when there is no `.gitignore`, that nothing is left out. Buttons: **Set it up**, **Choose another folder…**, **Cancel**.
4. **Set it up**: `git init` (no-repo only), `git add -A`, `git commit -m "First commit"` (`--allow-empty` when there are no files). A failure shows git's message in an error box and returns no folder. **Choose another folder…** opens the picker again. **Cancel** returns no folder: the setup screen stays as it was, and Open Project… does nothing.

### Theme

Ember is already the default theme for a first start (`THEME_DEFAULT`), and the setup screen already takes its colours from the theme variables. The new parts (fields, Copy, the installing lines) use the same variables and the existing button and setup styles, so they are Ember too.

### Docs

README: the setup paragraph names Install git, the automatic check, the name and email, and the folder set-up; "Each project you open must be a git repository" says Mainframe offers to make one. CHANGELOG: one `New:` line.

## Left to the builder

The exact wording of the lines and the box, within the tone of `setupCopy.ts`; how the poll timer is injected for tests; the e2e stubs for the message box and for winget/xcode-select.
