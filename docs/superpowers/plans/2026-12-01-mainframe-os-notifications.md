# OS Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A system banner (with the system's sound) each time a task's card enters Needs you, and the Needs you total on the app icon.

**Architecture:** The renderer, which owns the lanes, decides when a card has just entered Needs you and what the total is, and
sends both to main. Main shows the banner through Electron's `Notification` (macOS, Linux) or flashes the taskbar button
(Windows), and shows the total as the Dock badge (macOS) or a taskbar overlay (Windows). On macOS, `npm start` makes this
clone's Electron able to notify by giving it Mainframe's bundle id and name and ad-hoc signing it.

**Tech Stack:** Electron 44 (`Notification`, `app.setBadgeCount`, `BrowserWindow.setOverlayIcon`, `flashFrame`), Solid,
Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-mainframe-os-notifications-design.md`

## Global Constraints

- Mainframe is project-agnostic (repo `CLAUDE.md`): no project, path, branch or owner value in `src/`, `e2e/` or `scripts/`.
- Several projects open at once: the total sums every open project, a ping names its project, a click reveals that project.
- Bundle id `dev.mainframe.app`; bundle name and display name `Mainframe`. Never change `CFBundleExecutable` (Electron
  finds its helpers by it, and Playwright launches `Contents/MacOS/Electron`).
- No sound of Mainframe's own anywhere: the banner carries the system's sound.
- No e2e run calls the real `Notification`, Dock badge, overlay or flash (`MAINFRAME_E2E=1`).
- Settings key `notify` in `settings.json`; missing means on. The number always shows, whatever the switch.
- Banner: title = the task's title; body = `<project name> · <state label>` (the label `stateLabel` gives, e.g.
  `Finished its turn`).
- Windows: no `Notification` call at all (a toast needs a Start Menu shortcut; that is its own card).
- Linux: no badge (Electron 44 removed it).
- Tests: one test per behaviour through the public entry point; variants are rows of `it.each`.
- `CHANGELOG.md`: one `New:` line under `## Unreleased`.

## Review Focus

1. **Several cards entering Needs you in one update** (two sessions finish together, or the laptop wakes up): one ping
   per card, none lost, none doubled. Covered by a row in Task 4's table.
2. **A banner clicked after its task left the board or its project closed:** the window comes forward and nothing throws.
   Covered in Task 4 (`showTask` with an unknown project).
3. **A project closed while its cards wait:** the total drops at once. Covered by Task 5's e2e (close the second project).
4. **The switch turned off, then on again:** no backlog of pings arrives. Covered by Task 3's Notifier table (off sends
   nothing; nothing is queued).
5. **A minimized or hidden window when the banner is clicked:** it is restored and focused. Covered by Task 3's click
   handler (`restore()` when minimized, then `show()` and `focus()`), checked by hand at acceptance.

---

### Task 1: `npm start` prepares Electron on macOS

**Files:**
- Create: `scripts/macElectron.mjs`
- Create: `scripts/macElectron.test.mjs`
- Modify: `scripts/start.mjs` (call it before electron-vite is spawned, both `preview` and `dev`)
- Modify: `README.md` (a short "Notifications" section after "Settings")

**Interfaces:**
- Produces: `prepareMacElectron(appPath: string, run: (cmd: string, args: string[]) => { status: number | null; stdout?: string }, readBundleId: (plistPath: string) => string | null): { changed: boolean; error: string | null }`
- Produces: `MAC_BUNDLE_ID = 'dev.mainframe.app'`, `MAC_APP_NAME = 'Mainframe'`

- [ ] **Step 1: Write the failing tests** in `scripts/macElectron.test.mjs`:
  - `leaves an app that is already Mainframe's alone`: `readBundleId` returns `'dev.mainframe.app'` → `run` never called,
    result `{ changed: false, error: null }`.
  - `renames and signs an app that is not`: `readBundleId` returns `'com.github.Electron'` → `run` calls, in order:
    `plutil -replace CFBundleIdentifier -string dev.mainframe.app <app>/Contents/Info.plist`, the same for
    `CFBundleName` and `CFBundleDisplayName` with `Mainframe`, then `codesign --force --deep --sign - <app>`; result
    `{ changed: true, error: null }`.
  - `says what failed and stops` (`it.each` over the four commands): the nth command exits 1 → no later command runs,
    `error` names the command (`plutil` or `codesign`), `changed: false`.
  - `does nothing for an app that isn't there`: `readBundleId` returns null → no command, `{ changed: false, error: null }`.
- [ ] **Step 2: Run** `npx vitest run scripts/macElectron.test.mjs` → FAIL (module not found).
- [ ] **Step 3: Implement `prepareMacElectron`** as specified. `readBundleId` in `start.mjs` is `plutil -extract CFBundleIdentifier raw <plist>` (null on failure).
- [ ] **Step 4: Run** the test → PASS.
- [ ] **Step 5: Wire it into `start.mjs`**: only when `process.platform === 'darwin'`; the app is
  `join(dirname(require.resolve('electron/package.json')), 'dist', 'Electron.app')`; runs after the `require('electron')`
  check, before the spawn. On `changed`, print `Mainframe set up this copy of Electron to show notifications. macOS asks once to allow them.`;
  on `error`, print `Mainframe could not set up notifications (<error>); it starts without them.` and go on.
- [ ] **Step 6: README** "Notifications" section, plain words: a banner and its sound each time a card needs you, and
  the number on the Dock or taskbar icon; sound and style are set in the system's notification settings; Settings has an
  on/off switch. macOS: `npm start` sets up Electron once (after each Electron update too); macOS then asks to allow
  notifications, a question that can land quietly in Notification Center (no banner shows until you click Allow there,
  or turn Mainframe on in System Settings › Notifications), and may ask once to let Mainframe read its stored Trello sign-in. Windows: the taskbar button flashes
  and shows the number; banners come later. Linux: banners; no number.
- [ ] **Step 7: Check by hand on this Mac** (with the owner's Mainframe quit, see memory note): `npm start` in this
  worktree prints the set-up line once; a second `npm start` prints nothing about it; `codesign -dv` on the app shows
  `Identifier=dev.mainframe.app`. Quit it.
- [ ] **Step 8: Commit** `Notifications: npm start sets up Electron on macOS to show them (#36)`

### Task 2: The Settings switch

**Files:**
- Modify: `src/main/setup/settings.ts` (`notify?: boolean` in `AppSettings` and `settingsV2`, `.optional().catch(undefined)`)
- Modify: `src/main/setup/agentsInUse.ts` (`setNotify(on: boolean): void`; `view()` adds `notify`)
- Modify: `src/shared/types.ts` (`SettingsView.notify: boolean`)
- Modify: `src/shared/ipc.ts`, `src/preload/index.ts`, `src/main/ipc.ts` (`registerSettingsIpc`)
- Modify: `src/renderer/src/settings/SettingsDialog.tsx` (a `NotificationsSection` above `TerminalTextSection`)
- Test: `src/main/setup/agentsInUse.test.ts`

**Interfaces:**
- Produces: `IPC.setNotify = 'settings:set-notify'`; `MainframeApi.setNotify(on: boolean): Promise<void>`
- Produces: `AgentsInUse.notifyOn(): boolean` (`settings.notify !== false`), used by Task 3.

- [ ] **Step 1: Write the failing test** in `agentsInUse.test.ts`: `it.each` rows `[{}, true]`, `[{ notify: false }, false]`,
  `[{ notify: true }, true]` → `view().notify` and `notifyOn()` equal the expected value; and `setNotify(false)` saves
  `notify: false` and sends a view with `notify: false`.
- [ ] **Step 2: Run** `npx vitest run src/main/setup/agentsInUse.test.ts` → FAIL.
- [ ] **Step 3: Implement** the setting, `setNotify`, `notifyOn`, the IPC (`on === true`), and the preload line.
- [ ] **Step 4: Run** the test → PASS; `npm run typecheck` → clean (fix the `SettingsView` fixtures that need `notify`).
- [ ] **Step 5: The Settings row** (invoke `frontend-design:frontend-design`): section title `Notifications`; a switch
  row `Ping when a card needs you`, `data-testid="settings-notify"`, `role="switch"`, `aria-checked`; hint
  `Your system's notification settings choose the sound, the banner style and the number on the icon.`, and on macOS
  only a second line, `No banner? macOS may be waiting for you to allow Mainframe: see Notification Center, or System Settings › Notifications.`
  (an unanswered permission prompt reports the banner as shown, so the problem line of Task 4 can't catch it). Use the
  existing settings classes and tokens; errors as `TerminalTextSection` shows them.
- [ ] **Step 6: Commit** `Notifications: a switch in Settings (#36)`

### Task 3: Main shows the ping and the number

**Files:**
- Create: `src/main/notify/notifier.ts`
- Create: `src/main/notify/notifier.test.ts`
- Modify: `src/shared/types.ts` (`Ping`)
- Modify: `src/shared/ipc.ts`, `src/preload/index.ts`
- Modify: `src/main/ipc.ts` (`registerNotifyIpc`)
- Modify: `src/main/index.ts` (make the Notifier in `start`, system or e2e deps; `win.on('focus', () => win.flashFrame(false))`)

**Interfaces:**
- Produces in `types.ts`: `interface Ping { dir: string; taskId: string; title: string; body: string }`
- Produces in `ipc.ts`: `IPC.ping = 'notify:ping'` (send), `IPC.setAttention = 'notify:attention'` (send),
  `IPC.showTask = 'notify:show-task'` (main → page, `{ dir, taskId }`), `IPC.notifyProblem = 'notify:problem'`
  (main → page, `string | null`).
- Produces in `MainframeApi`: `ping(p: Ping): void`; `setAttention(count: number, overlay: string | null): void`;
  `onShowTask(cb: (e: { dir: string; taskId: string }) => void): () => void`;
  `onNotifyProblem(cb: (why: string | null) => void): () => void`.
- Produces in `notifier.ts`:
  ```ts
  export interface NotificationLike {
    on(event: 'show' | 'click' | 'close', cb: () => void): void;
    on(event: 'failed', cb: (e: unknown, error: string) => void): void;
    show(): void;
  }
  export interface NotifierDeps {
    platform: NodeJS.Platform;
    enabled(): boolean;
    makeNotification(o: { title: string; body: string }): NotificationLike;
    flash(): void;
    onClick(dir: string, taskId: string): void;
    onProblem(why: string | null): void;
  }
  export class Notifier { constructor(deps: NotifierDeps); ping(p: Ping): void }
  ```

- [ ] **Step 1: Write the failing tests** in `notifier.test.ts`, with a fake `makeNotification` that records options and
  keeps the handlers:
  - `it.each` over platform × switch: `darwin`/`linux` on → one notification shown with `{ title, body }`, no flash;
    `win32` on → flash once, no notification; any platform off → nothing at all.
  - `a click reveals the card`: firing `click` calls `onClick(dir, taskId)`.
  - `a failed banner says why, and a shown one clears it`: `failed` with `'Notifications are not allowed for this application'` on
    `darwin` → `onProblem` with
    `macOS didn't show Mainframe's notification (Notifications are not allowed for this application). Allow Mainframe in System Settings › Notifications, or start Mainframe with npm start if it isn't listed there.`;
    on `linux` → `The notification couldn't be shown (<error>).`; then `show` → `onProblem(null)`.
- [ ] **Step 2: Run** `npx vitest run src/main/notify/notifier.test.ts` → FAIL.
- [ ] **Step 3: Implement `Notifier`.** It holds each notification in a `Set` until `click`, `close` or `failed`, so a
  banner clicked later still reaches `onClick` (Electron drops the handlers of a collected object).
- [ ] **Step 4: Run** the test → PASS.
- [ ] **Step 5: Wire main.** `registerNotifyIpc(notifier, showCount)` handles `IPC.ping` (accept only an object with four
  strings) and `IPC.setAttention` (a non-negative integer count; overlay a `data:image/png;base64,` string or null).
  In `index.ts`, inside `start`:
  - system deps: `makeNotification = (o) => new Notification(o)`, `flash = () => win.flashFrame(true)`,
    `enabled = () => agents.notifyOn()`, `onClick` → `if (win.isMinimized()) win.restore(); win.show(); win.focus();`
    then `toWindow(IPC.showTask, { dir, taskId })`, `onProblem` → `toWindow(IPC.notifyProblem, why)`;
  - `showCount(count, overlay)`: `darwin` → `app.setBadgeCount(count)`; `win32` →
    `win.setOverlayIcon(count > 0 && overlay ? nativeImage.createFromDataURL(overlay) : null, count > 0 ? `${count} waiting for you` : '')`;
    other platforms nothing;
  - with `config.e2e`: `makeNotification` returns a recorder and `showCount` records instead, both in
    `globalThis.__mainframeNotify = { pings: { title, body, click(): void }[], counts: number[] }`, where `click`
    fires the recorded notification's click handler. `flash` is a no-op there and the platform is the real one.
- [ ] **Step 6: Run** `npm test` and `npm run typecheck` → pass.
- [ ] **Step 7: Commit** `Notifications: main shows the banner and the number (#36)`

### Task 4: The renderer decides when to ping

**Files:**
- Create: `src/renderer/src/notify/pings.ts`
- Create: `src/renderer/src/notify/pings.test.ts`
- Create: `src/renderer/src/notify/notifyStore.ts`
- Create: `src/renderer/src/notify/overlay.ts`
- Modify: `src/renderer/src/tasksStore.ts` (`showTask`, and `jumpToNeedsYou` ends with it)
- Modify: `src/renderer/src/App.tsx` (call `installNotifications()` once the setup is over)
- Modify: `src/renderer/src/settings/SettingsDialog.tsx` (the problem line under the switch)
- Test: `src/renderer/src/tasksStore.test.ts`

**Interfaces:**
- Consumes: `MainframeApi.ping`, `setAttention`, `onShowTask`, `onNotifyProblem` (Task 3); `laneOf`, `stateLabel`
  (`board/lanes.ts`); `sessionOf`, `tasksOf`, `needsYouCount` (`tasksStore.ts`); `projectsStore`, `isShown`,
  `revealProject` (`projectsStore.ts`).
- Produces:
  ```ts
  // pings.ts
  export interface LaneRow { id: string; lane: Lane; started: boolean; lookedAt: boolean }
  /** The tasks to ping for: in Needs you now, Working before, started, and not looked at. */
  export function pingsFor(before: ReadonlyMap<string, Lane>, rows: readonly LaneRow[]): string[];
  // tasksStore.ts
  export function showTask(dir: string, id: string, reveal: (dir: string) => void): void;
  // overlay.ts
  export function drawOverlay(count: number): string; // PNG data URL, 32×32
  // notifyStore.ts
  export function installNotifications(): void;
  export const notifyProblem: () => string | null;
  ```

- [ ] **Step 1: Write the failing table** in `pings.test.ts` (`it.each`, each row a `before` lane, a row, and whether it pings):
  working → needs-you, started → ping; working → needs-you, not started (a restored or reopened session) → none;
  needs-you → needs-you → none; paused → needs-you → none; working → done (merged) → none; no `before` entry (first
  seen) → none; working → needs-you but `lookedAt` → none; two tasks working → needs-you in one call → both ids, in row order.
- [ ] **Step 2: Write the failing test** in `tasksStore.test.ts`: `showTask` on a project with no tasks loaded calls
  `reveal` and throws nothing; on a loaded project it selects the task (`tasksOf(dir).selectedId === id`).
- [ ] **Step 3: Run** `npx vitest run src/renderer/src/notify src/renderer/src/tasksStore.test.ts` → FAIL.
- [ ] **Step 4: Implement `pingsFor` and `showTask`** (`reveal(dir)`, `select(dir, id)`, then focus its terminal in a
  microtask, as `jumpToNeedsYou` did; `jumpToNeedsYou` now calls it).
- [ ] **Step 5: Run** those tests → PASS.
- [ ] **Step 6: Implement `notifyStore.ts`** in a `createRoot`:
  - one effect builds the rows for every task on the board of every open project: `lane = laneOf(task, sessionOf(task))`,
    `started = sessionOf(task)?.started ?? false`, `lookedAt = document.hasFocus() && isShown(dir) && tasksOf(dir).selectedId === task.id && tasksOf(dir).panelOpen !== false`;
    keeps the previous lanes in a `Map` across runs; for each id from `pingsFor` sends `window.mainframe.ping` with the
    task's title and `<project name> · <stateLabel(task, session).text>`;
  - one effect sends `setAttention(total, platform === 'win32' && total > 0 ? drawOverlay(total) : null)` when
    `total = Σ needsYouCount(dir)` over `projectsStore.projects` changes;
  - `onShowTask(({ dir, taskId }) => showTask(dir, taskId, revealProject))`;
  - `onNotifyProblem` sets the `notifyProblem` signal.
- [ ] **Step 7: `drawOverlay`** (invoke `frontend-design:frontend-design`): a filled circle in the app's attention colour
  (read the token from `app.css`, e.g. the Needs you badge's), the number in white, bold, centred; `9+` above nine.
- [ ] **Step 8: The problem line** in the Notifications section: `<p class="settings-hint" data-testid="settings-notify-problem">` with
  `notifyProblem()` when it is set.
- [ ] **Step 9: Run** `npm test` and `npm run typecheck` → pass.
- [ ] **Step 10: Commit** `Notifications: a ping when a card enters Needs you, and the total on the icon (#36)`

### Task 5: End to end, and the release line

**Files:**
- Create: `e2e/notify.e2e.ts`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Consumes: `globalThis.__mainframeNotify` (Task 3); `launchApp`, `cleanUp` (`e2e/launch.ts`); `startTask`, `sendLine`,
  `cardIn`, `card`, `repo` (`e2e/tasks.ts`).

- [ ] **Step 1: Write the e2e test** `a card entering Needs you pings once, the icon counts it, and a click shows it`:
  launch on two repos; start task A, then task B (B is selected); make A working, then blocked
  (`printf '\033]7501;state=working\033\\'`, then `state=blocked:kind=question`); expect exactly one recorded ping with
  A's title and a body ending `· Needs input`; expect the last recorded count `1`; send `blocked` again to A → still one
  ping; select B, fire the ping's `click()` → A's card has `data-selected="true"`. Start task C in the second project and make
  it working, then blocked → last count `2`; close the second project → last count `1`. Turn the switch off in
  Settings, make A working and blocked again → still two pings in all, and the count is still sent.
- [ ] **Step 2: Run** `npm run test:e2e -- e2e/notify.e2e.ts` (only with the owner's Mainframe quit) → PASS.
- [ ] **Step 3: CHANGELOG** under `## Unreleased`, above any line there:
  `New: A notification with the system's sound when a card needs you, and the number waiting on the app's icon (on Windows the taskbar button flashes; banners there come later).`
- [ ] **Step 4: Commit** `Notifications: e2e and the release line (#36)`
