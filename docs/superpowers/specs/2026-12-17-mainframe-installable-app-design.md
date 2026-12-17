# Mainframe as an installable app (design)

Brainstormed with the owner on 2026-12-17 (card #37), first with the manager, then in this task.

## Intent

Today a friend runs Mainframe from a git clone: `git clone`, `npm start` in a terminal, Node.js and on Linux a C++
compiler. The owner wants Mainframe to be a real app that friends download from a GitHub Release, install, start from
the Dock, Start menu or app launcher, and that updates itself. That is the "packaged, signed builds" project the app
updates design (`2026-11-17-mainframe-app-updates-design.md`) left out as a non-goal.

What the owner said:

- It's for friends too: they download an installer and install it. No git clone, no Node.js and no terminal is needed
  to install or start Mainframe.
- All three systems: macOS, Windows, and Linux "hopefully".
- **Mac signed and notarized, and updating itself; Windows unsigned (friends click "More info → Run anyway" once), with
  updates still working; Linux unsigned.** The owner has an Apple developer account. Paying for Windows signing only
  removes the SmartScreen warning, so it is left out.
- **Where builds run: approach A** (below): the Mac app is built, signed and notarized on the owner's Mac; GitHub's CI
  builds Windows and Linux.
- **Linux: a `.deb` plus an AppImage** (the recommendation, taken by the owner).

## Goals

1. A friend on each system downloads an installer from the project's GitHub Release page, installs it, and starts
   Mainframe from the system's usual place (Dock/Launchpad, Start menu, app launcher).
2. The installed app finds `git`, `claude`, `opencode` and `codex` as well as one started from a terminal does, and its
   sessions get the same PATH a terminal gives them.
3. The installed app tells the user about the next release, as the clone does today (the pill, the dialog with notes,
   Check for Updates…), and one click downloads it, restarts, and brings the sessions back.
4. The Mac app is signed with a Developer ID and notarized, so it opens with no Gatekeeper warning.
5. The owner makes a release with one command, as today, and the release page ends up with all three systems' files.
6. People working on Mainframe keep the clone, `npm start`, `npm run dev`, and the git-based updates.

## Non-goals

- Windows code signing, and Linux package signing.
- A Mac App Store, Microsoft Store, Snap, Flatpak, rpm, or apt/yum repository.
- Windows on ARM, Linux on ARM (Windows on ARM runs the x64 build under emulation).
- Dropping the Node.js requirement for Claude Code's hooks (see "Known limits").
- Moving a clone user to the installed app automatically. The README says how; both can be installed.
- Silent updates. An update installs only when the user clicks Update.

## Anti-goals (a failure even if it works)

- The owner's signing certificate, Apple API key, team, keychain profile or repo is named in product code, the build
  config, or user-facing docs. Build config reads signing from the environment or the keychain; a fork with no
  credentials still builds, unsigned.
- An installed Mac app whose sessions can't find `node`, Homebrew's tools or the user's own PATH, because it was started
  from Finder.
- A release that installed apps see as "latest" before all three systems' files are on it, so some friends' updates fail.
- An update that loses sessions, the data folder, or the user's settings, or a clone user who loses their projects by
  switching to the installed app.
- A Windows update that never works because unsigned builds fail an update signature check.

## Approaches considered

**Packaging tool (designer's call, not a choice put to the owner):** electron-builder (26.x, the stable line) with
electron-updater. It makes a Mac DMG and zip, a Windows NSIS installer, and a Linux `.deb` and AppImage, and its updater
covers all of them from GitHub Releases. Electron Forge has no NSIS or AppImage maker, its update service
(update.electronjs.org) has no Linux, and adopting it would replace the electron-vite build. Building everything on the
Mac doesn't work: node-pty has no Linux prebuild and must be compiled on Linux.

Where the installers are built:

- **A. Mac on the owner's Mac, Windows and Linux on CI (picked).** `npm run release` builds, signs and notarizes the Mac
  app locally, and a tag push makes CI build Windows and Linux into the same release. The signing key never leaves the
  Mac's keychain, which matches the shared rule that app builds run on the owner's Mac.
- **B. All three on CI.** One command and nothing built locally, but the Developer ID certificate and the Apple key go
  into GitHub's secrets, against the shared rule.

The owner picked A.

## Design

### Packaging

- electron-builder config lives in the repo (a config file, or the `build` key in `package.json`; builder's call). It
  packs what `electron-vite build` writes to `out/`, and node-pty with its native files outside the asar archive
  (including macOS's `spawn-helper`, which must stay executable).
- **App id `dev.mainframe.app`, product name `Mainframe`**: the id `scripts/macElectron.mjs` already gives the clone's
  Electron, so notifications and the Mac's permission prompt carry over. On Windows the same id is the AppUserModelID,
  set both in the installer's Start Menu shortcut and by `app.setAppUserModelId` at start. That is what Windows
  notifications need (card #45 overlaps: note on that card what this design delivers).
- The version comes from the release tag at build time (electron-builder's `extraMetadata.version`, or the same thing by
  another route). `package.json` stays `0.0.0`, so a release commit stays Markdown-only. A build not made from a tag
  (a local test build) gets a version that can never look newer than a release (builder's call, e.g. `0.0.0-dev`).
- The update feed is the GitHub repo the build was made from, read from the build's git remote at build time, never
  written into product code or config. A fork's build updates from the fork.

Per system:

| | Files on the release | Install | Arch |
|---|---|---|---|
| macOS | DMG (to install), zip (for updates) | drag to Applications | arm64 and x64, one file each (designer's call: a universal build would have to merge node-pty's two prebuild folders) |
| Windows | NSIS `Setup.exe` | per-user, no admin prompt, Start Menu shortcut | x64 |
| Linux | `.deb`, AppImage | `.deb` through the system's installer; AppImage: run the file | x64 |

### Signing

- **Mac:** hardened runtime, Developer ID signing from the keychain, notarized through whichever of electron-builder's
  credential routes is set in the environment (a notarytool keychain profile, or an API key's path, id and issuer). The
  owner's values live in their own shell or a git-ignored file, never in the repo. With no credentials a local build
  still completes, unsigned and not notarized, and says so. `npm run release` refuses to upload an unsigned Mac build
  unless it is told unsigned is meant (a flag, for forks), since a signed install can't update to it (designer's call).
- Entitlements: whatever node-pty needs under hardened runtime, found by the first test build (below); none beyond
  Electron's defaults unless the test shows a need.
- **Windows:** unsigned. electron-updater 6.x skips the update signature check when the build has no publisher
  (an unsigned build has none; checked in its source, 2026-12-17), so no option is needed. The GitHub Release over
  HTTPS plus electron-updater's sha512 check is then what an update is trusted on. The README says this plainly.
- **Linux:** unsigned.

### Starting from Finder, the Start menu or a launcher

- **PATH (macOS and Linux):** an app started from Finder, the Dock or a desktop launcher gets the system's minimal PATH,
  not the one the user's shell sets up. At start, before the setup checks and before `buildSpawnEnv`, the installed app
  asks the user's login shell for its PATH once (run `$SHELL` as a login, interactive shell with a short timeout, read
  only PATH) and uses it for the app and every session. On a timeout or failure it keeps what it has, and the existing
  setup screen and **Find claude…** handle what's still missing. Not on Windows, where GUI apps get the user's PATH.
  Use an existing small package (`shell-env`) or a few lines of our own: builder's call. The clone started by
  `npm start` keeps its terminal's PATH and skips this.
- **Linux sandbox:** the `.deb`'s install script (electron-builder's default) installs an AppArmor profile on
  Ubuntu 24+, or makes `chrome-sandbox` setuid where user namespaces are off, so the sandbox stays on. The AppImage can't have a setuid helper; where Ubuntu blocks the
  sandbox it starts without it and says so, as `npm start` does today (`scripts/sandboxFlags.mjs`'s logic, applied in
  the app before Chromium starts). The README names `libfuse2` for AppImage on Ubuntu 24.04.
- **Data folder:** the installed app uses the same data folder as the clone, so `projects.json`, `settings.json` and
  `state.json` carry over. The product name change (`mainframe` to `Mainframe`) must not move it; this matters on Linux,
  where folder names are case-sensitive. Running a clone and the installed app at once is not supported; the
  single-instance lock should keep the second one from starting (check that it does across the two).

### Updates in the installed app

The pill, the dialog and **Check for Updates…** stay as they are. Only where releases come from and how one is
installed change, picked by `app.isPackaged`:

- **Clone (`npm start`):** unchanged: git tags and `CHANGELOG.md`, exit code 75, `start.mjs` fast-forwards.
- **Installed:** electron-updater, from GitHub Releases. It sees only published releases, never drafts.
  - **Checking:** same timing as the clone (about 10 s after start, then every 6 hours, and on Check for Updates…).
    Never in e2e unless a test asks for it.
  - **Notes:** the GitHub Release notes for every release missed, newest first (they are the same lines as
    `CHANGELOG.md`, since `npm run release` writes the release from them). Render them with the app's existing Markdown
    rendering and sanitising; if electron-updater hands them over as HTML, sanitise that the same way.
  - **Update:** the click downloads (the dialog shows progress), then quits the normal way so sessions are recorded,
    installs, and starts again with every session back, as after Quit. Nothing downloads or installs before the click
    (`autoDownload` and `autoInstallOnAppQuit` off).
  - **By hand instead of one click:** when the running app can't update itself (an unsigned Mac build from a fork,
    a `.deb` whose password prompt was declined, an install folder the user can't write to), the dialog says why and
    links to the release page to download it. A `.deb` update asks for the user's password through the system: the
    dialog says so before the click.
  - **Failures:** a check that fails says nothing unless the user asked; a download or install that fails says so in
    the dialog and keeps the running version.

### Releases (the owner's side)

`npm run release` keeps its checks and its version and notes logic. Its end changes:

1. As today: cut `CHANGELOG.md`, commit, tag `v<version>`, push the branch and the tag.
2. Create the GitHub Release for the tag as a **draft**, with the notes.
3. Build, sign and notarize the Mac app locally from the tag (a clean checkout of it, or the folder as it stands at the
   tag: builder's call) and upload the Mac files to the draft.
4. The tag push starts a release workflow on CI that builds the Windows and Linux files on their own runners and uploads
   them to the same draft. It runs only on release tags, separate from `test.yml`.
5. When all three systems' files are on the draft, publish it. Builder's call where this lives (the script waiting on
   the CI run, or a last CI job that waits for the Mac files), as long as no release is published with a system missing.
6. Any step that fails leaves a draft and says how to finish: the script can be re-run for an existing tag to finish
   the Mac files or the publish, without cutting a new version.

Clone users see the tag as soon as it's pushed, as today. Installed users see the release only once it is published.

Without `gh` or GitHub, the script does what it does today (tag and push) and says it skipped the release.

The shared rule's app builds (`scripts/app-build.sh`, EAS, TestFlight) are for the owner's Expo apps and don't apply
here; this script is Mainframe's own.

### README and CHANGELOG

- **"Install"** replaces "Run it" as the first way in: the release page; on macOS open the DMG and drag Mainframe to
  Applications; on Windows run the Setup and click **More info → Run anyway** once (and why); on Linux the `.deb` for
  Debian and Ubuntu, or the AppImage elsewhere (with `libfuse2`). "What you need" drops the compiler row for installed
  users and keeps git, one agent, and Node.js for Claude Code's hooks.
- **"Run from source"** keeps today's clone, `npm start`, the Linux sandbox lines and `npm run dev`, for people working
  on Mainframe.
- **"Updating"** covers both: installed apps update from the pill; clones as today.
- **"Releasing"** says what the release needs: `gh`, and for a signed Mac build, the signing environment variables
  (named generically, as electron-builder names them).
- **Switching from a clone:** quit the clone, install the app; projects and sessions carry over.
- `CHANGELOG.md`: `New: Mainframe comes as an app to install on macOS, Windows and Linux, and updates itself.`

## Plan order: prove the unknowns first

Three things the design rests on couldn't be confirmed from the docs. The plan's first tasks prove what this Mac and CI
can prove, with throwaway builds, before the rest is built, and the design changes if one fails. The owner can't run
Windows or Linux: **a friend tries those later, by hand. Windows and Linux are built best effort until then** (owner,
2026-12-17), so the parts below that need a PC or a Linux desktop wait for that friend and don't block the merge:

1. A signed, notarized Mac build with Electron 44: a session starts and its terminal works (node-pty and `spawn-helper`
   under hardened runtime), notifications show, and a Finder launch finds `claude`.
2. An unsigned Windows NSIS build updates itself to a second test version, and a signed Mac build does the same
   (designer's call to add the Mac: Squirrel.Mac would otherwise first be tried on a real release). On this Mac the
   test feed is a local HTTP server with two test versions (electron-updater's generic feed, for the test only), so
   nothing is published. The Windows update is the friend's check, on the first real release that has installers.
   A failure there is fixed in the next release; until then a friend can always download the new Setup by hand.
3. The `.deb` and the AppImage start on Ubuntu 24.04 on CI's runner (under xvfb, as `test.yml`'s start checks do), the
   `.deb` with its sandbox, the AppImage without. The Windows Setup installs and the app starts on CI's Windows runner,
   if a silent install can run there (builder's call). The friend's later check covers the Start menu, the launcher,
   SmartScreen and updates.

The Linux package's maintainer is the owner's GitHub noreply address, in `package.json`'s `author` (designer's call; the
owner can change it).

## Known limits

- **Claude Code still needs Node.js:** Mainframe's hooks for Claude Code run `node`. Running them on the app's own
  Electron instead would need Electron's "run as Node" switch left on in the signed app, which lets any program use it
  as a signed Node. Left for its own card.
- **Windows:** SmartScreen warns once per download until the app builds a reputation, and PCs with Smart App Control on
  block unsigned apps outright; those friends can't install it.
- **Linux `.deb` updates** ask for the user's password each time.
- **Electron 45** is out; Mainframe stays on 44 for this project. Updating is the owner's separate decision.

## Left to the builder

- Where the electron-builder config lives, file names, and the release workflow's name and layout.
- How the version reaches the build, and the dev-build version.
- The shell-PATH lookup's details (package or own code, timeout).
- Where publishing the draft lives (script or CI), within "never publish with a system missing".
- The download progress's look, within the existing dialog.
- Wording, in the README's plain style.
