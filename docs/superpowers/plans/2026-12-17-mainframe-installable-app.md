# Mainframe as an installable app: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Installers for macOS (signed, notarized), Windows (unsigned NSIS) and Linux (`.deb` + AppImage) on GitHub
Releases. The installed app finds the user's tools, updates itself, and `npm run release` publishes all three.

**Architecture:**
- `scripts/dist.mjs` builds the app with electron-builder's API, from a config made by a pure, tested function.
- The installed app swaps the git-based `UpdateService` for an `InstalledUpdates` behind the same `Updates` interface,
  driving electron-updater.
- `npm run release` makes a draft release, adds the Mac files, waits for CI's Windows and Linux files, then publishes.

**Tech stack:** Electron 44, electron-vite 6, electron-builder 26.18.x (devDependency), electron-updater 6.8.x
(dependency), node-pty 1.1.0, GitHub Actions, `gh`.

**Spec:** `docs/superpowers/specs/2026-12-17-mainframe-installable-app-design.md`

## Global constraints

- Pin both new packages exactly, as the others are. Take the newest stable 26.x / 6.x on the day; no 27 alpha.
- Nothing in `src/`, `e2e/`, `scripts/`, the build config, workflows or README names the owner's repo, account,
  signing identity, team, key or keychain profile. The repo for the update feed comes from `GITHUB_REPOSITORY` (CI) or
  the `origin` remote (local) at build time.
- `package.json` `version` stays `0.0.0`; the build's version comes from the tag.
- App id `dev.mainframe.app` (`MAC_BUNDLE_ID` in `scripts/macElectron.mjs`), product name `Mainframe`, Linux executable
  `mainframe`.
- The data folder stays `<appData>/mainframe` for the clone and the installed app alike.
- Clone behaviour (`npm start`, `npm run dev`, git updates, exit code 75) is unchanged.
- Never run e2e while the owner's Mainframe runs without asking them to quit it first (owner's memory note).
- A packaged test app is always started with its own `MAINFRAME_DATA_DIR`, so it never meets the owner's running
  Mainframe or its data. From Finder-like launches use `open -n --env MAINFRAME_DATA_DIR=<tmp> <app>`.
- `CHANGELOG.md` line, under `## Unreleased`: `New: Mainframe comes as an app to install on macOS, Windows and Linux, and updates itself.`

## Review focus

1. **Login shell prints noise or hangs** (an rc file that echoes, prompts, or runs `exec`): PATH comes from between
   markers only, and a 5 s timeout falls back to the current PATH. Tests in Task 3.
2. **A release published with a system missing**: the publish step checks the expected file list first. Test in Task 9.
3. **Update clicked twice, or a check during a download**: one download at a time, and the view keeps its progress.
   Test in Task 5.
4. **HTML in release notes**: GitHub's feed gives HTML, and the dialog renders text only. Notes become plain lines with
   no tags or entities left. Test in Task 5.
5. **A build with no update feed** (a fork off GitHub, a local test build): Check for Updates says so plainly and
   never throws. Test in Task 5.

---

### Task 1: Packaging config and `npm run dist`

**Files:**
- Create: `scripts/dist.mjs`, `scripts/dist.test.mjs`
- Modify: `package.json` (devDependency `electron-builder`, script `"dist": "node scripts/dist.mjs"`, `author` with the
  owner's GitHub noreply email: `gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"'`), `.gitignore`
  (`dist/`), `src/main/index.ts` (data folder; Windows AppUserModelID), `vitest.config.ts` if it doesn't yet pick up
  `scripts/*.test.mjs` (check how `release.test.mjs` runs first)

**Interfaces:**
- Produces: `builderConfig(o: { version: string; repo: { owner: string; repo: string } | null; feedUrl?: string; unsigned: boolean }): object`;
  `repoFrom(env, originUrl: string | null): { owner; repo } | null`; `versionFrom(args: string[], exactTag: string | null): string`.
  CLI: `node scripts/dist.mjs [--mac|--win|--linux] [--dir] [--version x.y.z] [--unsigned]`, output in `dist/`.
  Env `MAINFRAME_UPDATE_FEED=<url>` uses a generic feed in place of GitHub (test builds only).

- [ ] **Step 1: Write failing tests in `scripts/dist.test.mjs`**, as tables:
  - `versionFrom`: `--version 1.2.3` wins; else the exact tag `v0.4.0` gives `0.4.0`; else `0.0.0`. Bad `--version 1.2` throws.
  - `repoFrom`: `GITHUB_REPOSITORY=o/r` wins; else an https or ssh github origin gives `{owner, repo}` (reuse `githubRepo`
    from `release.mjs`); a non-GitHub origin or none gives null.
  - `builderConfig`:
    - with a repo: `publish` is `{ provider: 'github', owner, repo, releaseType: 'draft' }`, and `extraMetadata`
      has `version` and `homepage` `https://github.com/<owner>/<repo>`;
    - with `feedUrl`: `publish` is `{ provider: 'generic', url }`;
    - with neither: no `publish`;
    - `unsigned: true` gives `mac.identity === null` and `mac.notarize === false`;
    - always: `appId === MAC_BUNDLE_ID`, `productName === 'Mainframe'`, `npmRebuild === false`,
      `linux.executableName === 'mainframe'`.
- [ ] **Step 2:** Run `npx vitest run scripts/dist.test.mjs`. Expected: FAIL (no module).
- [ ] **Step 3: Implement `scripts/dist.mjs`.** `builderConfig` also sets:
  - `directories.output: 'dist'`, `files: ['out/**', 'resources/**', 'package.json']`, `asarUnpack: ['resources/**']`;
  - `mac`: dmg and zip for `arm64` and `x64` (one run, so `latest-mac.yml` lists both), `category:
    'public.app-category.developer-tools'`, `hardenedRuntime: true`, `notarize: true` unless unsigned;
  - `win`: `nsis` x64, `icon: 'resources/icon.ico'`; `nsis: { oneClick: true, perMachine: false }`;
  - `linux`: `deb` and `AppImage` x64, `category: 'Development'`.
  The CLI runs `electron-vite build`, then `build()` from `electron-builder`, with `publish: 'never'`. Uploading is the
  release's job (Tasks 8 and 9). Node-pty: `npmRebuild: false`, because darwin/win32 use its N-API prebuilds and Linux
  uses the `build/Release` that `npm ci` compiled.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Data folder and app id in `src/main/index.ts`.**
  - `readConfig` passes `join(app.getPath('appData'), 'mainframe')` as the default data folder, not
    `app.getPath('userData')`: the packaged app's name is `Mainframe`, and on Linux that would be another folder.
  - On Windows, call `app.setAppUserModelId(MAC_BUNDLE_ID)` before `ready`. Import the id, or copy it with a comment
    naming `scripts/macElectron.mjs`, whichever typechecks.
- [ ] **Step 6: Unsigned local build.** Run `npm run dist -- --mac --dir --unsigned`. Expected:
  - `dist/mac-arm64/Mainframe.app` exists;
  - `app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper` is executable (`test -x`). If it
    isn't, add an `afterPack` hook that chmods it, and test that.
- [ ] **Step 7: The app starts.** Run `open -n --env MAINFRAME_DATA_DIR=$(mktemp -d) dist/mac-arm64/Mainframe.app`.
  Expected: the setup screen. Then quit it.
- [ ] **Step 8:** Run `npm run typecheck && npm test`, then commit: `Packaging: npm run dist builds the installers (#37)`.

### Task 2: Signed and notarized Mac build (proves unknown 1)

**Files:**
- Create (only if the check below needs it): `resources/entitlements.mac.plist`, wired as `mac.entitlements` and
  `entitlementsInherit` in `builderConfig`, with a test row for it.

- [ ] **Step 1: Build.** In the owner's shell, with their notarization env set (`APPLE_KEYCHAIN_PROFILE`, or the API
  key's three variables), run `npm run dist -- --mac`. Ask the owner for the env if the session lacks it; never write
  it into the repo. Expected:
  - the build signs with the keychain's Developer ID identity, notarizes, and staples;
  - `dist/` has a DMG and a zip per arch, plus `latest-mac.yml` listing all four.
- [ ] **Step 2: Signature checks.** Expected: all pass.
  - `codesign --verify --deep --strict dist/mac-arm64/Mainframe.app`
  - `spctl -a -vv -t exec dist/mac-arm64/Mainframe.app`: "Notarized Developer ID"
  - `xcrun stapler validate` on the DMG
- [ ] **Step 3: Use it.** Run `open -n --env MAINFRAME_DATA_DIR=<tmp> …/Mainframe.app`, then:
  - finish setup with a throwaway git repo;
  - start a Claude Code task and see its terminal take input (node-pty and `spawn-helper` under hardened runtime);
  - see a notification show.
  If a session fails to spawn, add the entitlement it needs (start from `com.apple.security.cs.allow-jit` and
  `disable-library-validation` for the inherit file), and rebuild.
- [ ] **Step 4:** Commit any config change: `Packaging: Mac build signs and notarizes (#37)`. Report to the owner
  what was checked.

### Task 3: The user's login-shell PATH for an installed app

**Files:**
- Create: `src/main/loginShellPath.ts`, `src/main/loginShellPath.test.ts`
- Modify: `src/main/index.ts` (call it at the start of `launch`, before `findPrograms`)

**Interfaces:**
- Produces: `loginShellPath(shell: string, run: ShellRunner): Promise<string | null>`, with
  `type ShellRunner = (file: string, args: string[], timeoutMs: number) => Promise<string | null>`. It runs
  `shell -ilc 'printf "__MAINFRAME_PATH__%s__MAINFRAME_PATH__" "$PATH"'` and returns what is between the markers.
- `index.ts`: when `app.isPackaged && process.platform !== 'win32'`, it uses the shell from `os.userInfo().shell`,
  else `process.env.SHELL`, else `/bin/sh`. A non-null result replaces `process.env.PATH`.

- [ ] **Step 1: Write failing tests (`it.each`).**
  - Output with rc-file noise before and after the markers gives the PATH between them.
  - No markers gives null.
  - A runner that returns null (timeout, non-zero exit) gives null.
  - An empty PATH between the markers gives null.
  - Assert that the runner gets `-ilc` and a 5000 ms timeout.
- [ ] **Step 2:** Run `npx vitest run src/main/loginShellPath.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it, plus the real runner.** The runner uses `execFile` with `timeout`, `stdin: 'ignore'`,
  `windowsHide`, and returns null on any error. Wire it in `index.ts`. The clone and Windows skip it.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run `npm run typecheck`.
- [ ] **Step 5:** Rebuild with `npm run dist -- --mac --dir --unsigned` and start it with `open -n --env …`. Expected:
  setup finds `claude` without **Find claude…**, and a session's `echo $PATH` matches a terminal's.
- [ ] **Step 6:** Commit: `Installed app: sessions get the login shell's PATH (#37)`.

### Task 4: Chromium's sandbox in the Linux packages

**Files:**
- Create: `src/main/linuxSandbox.ts`, `src/main/linuxSandbox.test.ts`
- Modify: `src/main/index.ts` (top level, before `ready`)

**Interfaces:**
- Produces: `sandboxOff(o: { platform: NodeJS.Platform; packaged: boolean; appImage: string | undefined; restriction: string | null }): boolean`.
  It is true only for a packaged Linux AppImage (`APPIMAGE` set) where
  `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` reads `1`.
  The `.deb` keeps the sandbox: its after-install script installs an AppArmor profile on Ubuntu 24+.
- When true, `index.ts` calls `app.commandLine.appendSwitch('no-sandbox')` and logs the same sentence `start.mjs` prints.

- [ ] **Step 1: Write failing tests (`it.each`).** Cases:
  - AppImage, restricted → true;
  - AppImage, restriction `0` or unreadable → false;
  - deb (no `APPIMAGE`), restricted → false;
  - clone (not packaged) → false;
  - macOS or Windows → false.
- [ ] **Step 2:** Run it. Expected: FAIL. **Step 3:** Implement it and wire it in. **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit: `Installed app: AppImage starts without the sandbox where Ubuntu blocks it (#37)`.
  CI proves it in Task 8.

### Task 5: Updates for the installed app (main side)

**Files:**
- Create: `src/main/updates/updates.ts` (the interface), `src/main/updates/installedUpdates.ts`,
  `src/main/updates/installedUpdates.test.ts`, `src/main/updates/releaseNotes.ts`, `src/main/updates/releaseNotes.test.ts`
- Modify: `package.json` (dependency `electron-updater`), `src/shared/types.ts`, `src/main/updates/updateService.ts`
  (implements `Updates`), `src/main/ipc.ts` (`registerUpdateIpc(updates: Updates)`), `src/main/index.ts`

**Interfaces:**
- `interface Updates { view(): Promise<UpdateView>; check(): Promise<CheckResult>; install(): Promise<void>; start(): void; stop(): void; finishQuit(): void }`
  - `UpdateService.finishQuit()` calls a new dep, `exit(code: number)`, with `UPDATE_EXIT_CODE`. `index.ts` passes
    `app.exit`.
  - In `index.ts`'s `will-quit`, `if (updating) app.exit(UPDATE_EXIT_CODE)` becomes `if (updating) updates.finishQuit()`.
- `src/shared/types.ts`:
  - `UpdateHow` adds `{ kind: 'download'; url: string }`, the release page to download from by hand.
  - `{ kind: 'one-click' }` gains `asksPassword?: true` for a `.deb`.
  - `UpdateView` gains `downloading: number | null`, a whole percent while downloading, else null. The clone always
    gives null.
- `releaseNotesText(notes: string | { version: string; note: string | null }[] | null | undefined, latest: string): string`.
  It gives Markdown text: per release, `## <version>` then its note as plain lines, newest first. A note's HTML becomes
  text: `</p>`, `<br>` and `</li>` become line breaks, `<li>` becomes `- `, other tags are dropped, and entities are
  decoded. No notes gives `No notes for this release.`, the same text as `versions.ts`; export and reuse its constant.
- `class InstalledUpdates implements Updates`. Its deps:
  `{ updater: UpdaterPort; version: string; releasePage: string | null; asksPassword: boolean; onChange(view: UpdateView): void; requestQuit(): void }`.
  - `UpdaterPort` is the slice of electron-updater's `AppUpdater` it uses: `checkForUpdates`, `downloadUpdate`,
    `quitAndInstall`, `on('download-progress' | 'error', …)`, and the `autoDownload`, `autoInstallOnAppQuit` and
    `fullChangelog` fields.
  - The constructor sets `autoDownload = false`, `autoInstallOnAppQuit = false` and `fullChangelog = true`.
  - `index.ts` builds the deps:
    - `releasePage` is `https://github.com/<owner>/<repo>/releases/latest`, read from
      `process.resourcesPath/app-update.yml` when its provider is `github`, else null;
    - `asksPassword` is true when `process.resourcesPath/package-type` reads `deb`;
    - `version` is `app.getVersion()`.
  - It is constructed when `app.isPackaged && !config.e2e`, else `UpdateService` as today.

- [ ] **Step 1: Write failing `releaseNotes.test.ts` (table).**
  - A GitHub-style `<p>New: a<br>Fixed: b</p>` gives `New: a\nFixed: b`.
  - `<ul><li>New: a</li></ul>` gives `- New: a`.
  - `&amp;`, `&lt;` and `&#39;` are decoded.
  - Two releases come out newest first, each under its `## ` heading.
  - A string note (not an array) comes out under `## <latest>`.
  - null or empty gives the no-notes line.
  - The output never contains `<`-tags.
- [ ] **Step 2: Write failing `installedUpdates.test.ts`** with a fake `UpdaterPort`:
  - **Up to date:** the check finds the running version → `{ kind: 'up-to-date' }` and `available` null.
  - **Newer:** a check finds `0.5.0` over `0.4.0` → `available` is `{ latest: '0.5.0', notes: releaseNotesText(…), how: { kind: 'one-click' } }`,
    and `onChange` is called once.
  - **`.deb`:** with `asksPassword` the how is `{ kind: 'one-click', asksPassword: true }`.
  - **No feed:** `checkForUpdates` resolves null → `{ kind: 'failed', why: 'This copy of Mainframe has no update feed.' }`,
    and nothing throws.
  - **Check fails:** `checkForUpdates` rejects → `failed` with the error's message.
  - **Install:** `install()` downloads once even when called twice at once. Progress events set `downloading` (42.7 →
    42). When the download resolves, `requestQuit` is called, and `finishQuit()` then calls `quitAndInstall(true, true)`.
  - **Download fails:** `downloading` is null, `failure` is the message, how is `{ kind: 'download', url: releasePage }`,
    `install()` rejects, and `requestQuit` is not called.
  - **No release page:** as above but `releasePage` null → how stays `one-click` (nothing better to offer) and the
    failure shows.
  - **Timing:** `start()` checks after 10 s and every 6 h (fake timers), and `stop()` clears them.
- [ ] **Step 3:** Run both test files. Expected: FAIL.
- [ ] **Step 4: Implement it.**
  - Add the `exit` dep to `UpdateService` and update its test's `make()`.
  - Reuse `FIRST_CHECK_MS` and `CHECK_EVERY_MS`: export them from `updateService.ts`.
  - Electron is touched only in `index.ts`.
- [ ] **Step 5:** Run `npm test && npm run typecheck`. Expected: PASS. Run the update e2e
  (`npx playwright test e2e/updates.e2e.ts`; ask the owner to quit Mainframe first). Expected: PASS, so the clone path
  is unchanged.
- [ ] **Step 6:** Commit: `Installed app: updates from GitHub Releases (#37)`.

### Task 6: The update dialog for the installed app (renderer)

Use the `frontend-design:frontend-design` skill for this task's visual parts, within the existing dialog's style.

**Files:**
- Modify: `src/renderer/src/updates/UpdateDialog.tsx`, `src/renderer/src/app.css` if needed

- [ ] **Step 1: The Update button.**
  - While `updateView().downloading !== null`, the button reads `Downloading… <n>%`, then `Restarting…` once the main
    process quits. Both buttons are disabled.
  - Escape stays blocked while installing, as today.
- [ ] **Step 2: The `.deb` note.** With `how.asksPassword`, the hint line reads: `Updating restarts Mainframe. Your
  sessions stop and come back, as after Quit. Your system asks for your password to install it.`
- [ ] **Step 3: The download fallback.** With `how.kind === 'download'`:
  - show `Mainframe couldn't update itself. Download the new version and install it over this one.`;
  - add a primary button **Open the download page**, which opens `how.url` through `window.mainframe.openLink`, beside
    **Later**;
  - keep the failure line above it.
- [ ] **Step 4:** Run `npm run typecheck && npm test`. Expected: PASS.
  - Copy has no tests of its own (CLAUDE.md test rules).
  - Check by eye: run `npm run dev` with a temporary stub that feeds the view each state. Remove the stub before
    committing.
- [ ] **Step 5:** Commit: `Update dialog: download progress, password note and download page (#37)`.

### Task 7: The Mac app updates itself (proves unknown 2, Mac half)

Needs the owner's notarization env, as in Task 2. Nothing is published, and no code changes unless a fault turns up.

- [ ] **Step 1: Two signed builds on a local feed.**
  - Run `MAINFRAME_UPDATE_FEED=http://127.0.0.1:8123 npm run dist -- --mac --version 0.0.1`, and copy `dist/` to
    `<tmp>/v1`.
  - Run the same with `--version 0.0.2`, and copy `dist/` to `<tmp>/feed`.
- [ ] **Step 2: Serve the feed.** Run `python3 -m http.server 8123 --bind 127.0.0.1 --directory <tmp>/feed` in the
  background.
- [ ] **Step 3: Install 0.0.1.** Copy `Mainframe.app` from `<tmp>/v1`'s DMG to `<tmp>/Apps`, then start it with
  `open -n --env MAINFRAME_DATA_DIR=<tmp>/data`. Start one task.
- [ ] **Step 4: Update it.**
  - Click **Check for Updates…**. Expected: "Mainframe 0.0.2 is available", with notes (none, so the no-notes line).
  - Click **Update**. Expected: the progress shows, the app restarts, About says 0.0.2, and the task is back.
- [ ] **Step 5:** Stop the server and delete `<tmp>`. Record the result for the owner. If it fails, stop and bring it
  to the owner before Task 9.

### Task 8: CI builds Windows and Linux (proves unknown 3)

**Files:**
- Create: `.github/workflows/release.yml`

**What it does:**
- **Triggers:**
  - `push` of tags matching `v[0-9]+.[0-9]+.[0-9]+`: build, check, then upload to that tag's draft release.
  - `push` to branches `diag-release-*`: build and check only, no upload. The review gate's `diag-*` waiver covers
    pushing these branches.
- **Matrix:** `windows-latest`, `ubuntu-latest`. Steps: `npm ci`, then `node scripts/dist.mjs --win` or `--linux`.
  - The version comes from the tag. A branch build uses `--version 0.0.0`.
  - `GITHUB_REPOSITORY` gives the feed.
- **Linux checks** (on Ubuntu 24.04, `ubuntu-latest`):
  - `sudo apt-get install -y ./dist/*.deb`, then `timeout 60 xvfb-run -a mainframe`. Exit 124 passes. The log must not
    contain "without Chromium's sandbox".
  - `sudo apt-get install -y libfuse2t64`, then run the AppImage the same way. Exit 124 passes, and the log does
    contain it.
  - Set `MAINFRAME_DATA_DIR=$(mktemp -d)` for both runs.
- **Windows check:**
  - Run `Start-Process dist\*Setup*.exe -ArgumentList '/S' -Wait`.
  - Start `$env:LOCALAPPDATA\Programs\Mainframe\Mainframe.exe` with `MAINFRAME_DATA_DIR` set. After 60 s it is still
    running (`Get-Process Mainframe`); then stop it.
  - If a silent install can't run on the runner, mark this step `continue-on-error` and say so in the report. It is
    best effort (spec).
- **Upload (tags only):** `gh release upload "$TAG" <files> --clobber` with `GH_TOKEN: ${{ github.token }}` and
  `permissions: contents: write`.
  - Windows files: `*Setup*.exe`, `*.exe.blockmap`, `latest.yml`.
  - Linux files: `*.deb`, `*.AppImage`, `latest-linux.yml`.
- Workflow name `Release`; job names `windows` and `linux` (Task 9 looks them up by these names).

- [ ] **Step 1:** Write the workflow, with a header comment that says what it does and how to try it on a
  `diag-release-*` branch.
- [ ] **Step 2: Try it.** Push this branch's tip to `diag-release-37` (record the tip in both `.git/claude-*` files
  under the waiver first). Find the run (`gh run list --workflow release.yml --branch diag-release-37 -L 1`), then
  `gh run watch <id> --exit-status`. Expected: Linux green, Windows green or best effort. Fix and repeat. Then delete
  the remote branch.
- [ ] **Step 3:** Commit: `Release workflow: CI builds Windows and Linux installers (#37)`.

### Task 9: `npm run release` publishes all three

**Files:**
- Modify: `scripts/release.mjs`, `scripts/release.test.mjs`, `package.json` only if a script changes

**Interfaces:**
- Options: `--yes`, `--unsigned`, `--finish <x.y.z>`. Unknown options still throw, now listing all three.
- `parseArgs(argv: string[]): { yes: boolean; unsigned: boolean; finish: string | null; explicit: string | undefined }`
- `signingReady(env: Record<string, string | undefined>, identities: string): string | null`. Null when ready, else why:
  - `identities` is the output of `security find-identity -v -p codesigning`, which must list a
    `Developer ID Application` line;
  - env needs `APPLE_KEYCHAIN_PROFILE`, or all three of `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`.
- `missingAssets(version: string, names: string[]): string[]`, the expected release files not in `names`:
  - `latest-mac.yml`, `latest.yml`, `latest-linux.yml`;
  - one `.dmg` and one `.zip` with `arm64` in the name, and one of each without;
  - one `Setup` `.exe`, one `.deb`, one `.AppImage`;
  - each with `version` in the name.

**Flow:**
1. Run the checks as today. With `gh` and a GitHub remote, also check `signingReady` (unless `--unsigned`) before
   anything is cut, and say exactly what's missing.
   - Without `gh` or a GitHub remote it runs as today and stops after pushing; installers need GitHub.
2. Cut, commit, tag and push, as today.
3. Run `gh release create <tag> --draft --verify-tag --title <version> --notes-file -`.
4. Run `node scripts/dist.mjs --mac` (`--unsigned` passes through), then `gh release upload <tag>` with the Mac files
   and `latest-mac.yml`.
5. Wait for CI:
   - find the `Release` run for the tag's commit, polling `gh run list --workflow release.yml --commit <sha>` for up
     to 2 minutes for it to appear;
   - then `gh run watch <id> --exit-status`.
6. List the assets (`gh release view <tag> --json assets`). If `missingAssets` is empty, run
   `gh release edit <tag> --draft=false --latest`. Otherwise say what's missing and how to finish.
7. `--finish <x.y.z>` runs steps 4 to 6 for an existing tag and draft:
   - it checks out nothing, so it requires HEAD to be at that tag;
   - it skips step 4 when the Mac files are already on the draft.
   - Any failure in steps 3 to 6 prints `npm run release -- --finish <version>`.

- [ ] **Step 1: Write failing tests (tables)** for:
  - `parseArgs`: each option, combined, unknown, and `--finish` without a version;
  - `signingReady`: identity present or absent, profile or API key, a partial API key;
  - `missingAssets`: the full set gives `[]`, and each missing file is named.
- [ ] **Step 2:** Run `npx vitest run scripts/release.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement the functions and the flow.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Dry check.** Run `node scripts/release.mjs --finish 9.9.9` on this branch. Expected: refuses, since
  HEAD isn't at that tag. The real run is the owner's next release, which is the end-to-end check.
- [ ] **Step 6:** Commit: `npm run release builds and publishes the installers (#37)`.

### Task 10: README, CHANGELOG and the card

**Files:**
- Modify: `README.md`, `CHANGELOG.md`

- [ ] **Step 1: README**, following the spec's "README and CHANGELOG" section:
  - "Install" comes first: macOS DMG, Windows Setup with **More info → Run anyway** and why, Smart App Control, Linux
    `.deb` or AppImage with `libfuse2`.
  - "What you need" splits into installed and from-source: Node.js stays for Claude Code's hooks, and the compiler
    row is from-source only.
  - "Run it" becomes "Run from source", unchanged otherwise.
  - "Updating" covers both the installed app and the clone, including the `.deb` password prompt and the download
    fallback.
  - "Releasing" names `gh`, the signing env variables generically (as electron-builder names them), `--unsigned` for
    forks, and `--finish`.
  - "Switching from a clone": quit the clone, install the app; it opens the same data folder.
- [ ] **Step 2:** Add the CHANGELOG line (Global constraints) directly under `## Unreleased`, above any lines there.
- [ ] **Step 3:** Commit: `README: install Mainframe as an app (#37)`.
- [ ] **Step 4: The card.** Comment on the card (card_comment) with what was proven and what waits for the friend: the
  Start menu, the launcher, SmartScreen, and a real Windows update. Note the overlap with #45 (the AppUserModelID).
  Then follow CLAUDE.md's `/simplify` → final review → `/code-review high` order.
