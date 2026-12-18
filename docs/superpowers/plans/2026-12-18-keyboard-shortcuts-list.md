# Keyboard Shortcuts List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Keyboard Shortcuts dialog that lists every key for the user's system, built from one shared table that the key-handling code also reads.

**Architecture:** `src/shared/shortcuts.ts` holds the table, the matcher helpers and the label functions; main (window keys, Mac menu) and the renderer (board, terminal, dialogs, panels) take their keys from it, keeping their own layout rules. A new dialog renders the table for `window.mainframe.platform`, opened from the Mac's app menu and from a link in Settings.

**Tech Stack:** Electron, SolidJS, TypeScript, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-keyboard-shortcuts-list-design.md`

## Global Constraints

- No key changes what it does, on any layout: AltGr (Ctrl+Alt on Windows) never matches, Caps Lock and Dvorak/AZERTY/Russian rules stay where they are. Existing tests in `board/shortcuts.test.ts`, `terminal/keybindings.test.ts`, `main/windowKeys.test.ts` and `e2e/shortcuts.e2e.ts` pass with their expectations unchanged.
- Where a handler today ignores a modifier (zoom ignores Shift; the image viewer and a ticket's Esc ignore all), pass it in `ignore` so it still does.
- Project-agnostic: no project, path or tooling named in code or copy. One dialog for the whole window, whatever projects are open.
- The dialog shows only the running system's keys: `mac` on darwin, else `windows`/`linux` override, else `other`.
- Mac labels use symbols in Apple's order ⌃⌥⇧⌘ with no separator (`⌘W`, `⌃⇧Tab`); Windows/Linux labels use words joined by `+` (`Ctrl+Shift+W`).
- Remove code the change makes dead (`commandHeld`, `commandName`, `CMD_SENDS`-style literal maps) once nothing calls it.
- e2e runs need the owner's Mainframe quit first (ask for Cmd+Q).
- Commit subjects end with `(#65)`.

## Review Focus

1. Windows AltGr (Ctrl+Alt+key) on any table key: nothing matches; it types its character. Test in Task 1 (`pressed` rejects `altKey` extra).
2. Mac Ctrl+Enter in a multi-line ticket field still saves, as it does today. Test in Task 3.
3. Linux Ctrl+Backspace sends ESC DEL; Windows Ctrl+Backspace is left to xterm. Test in Task 1 (`pressed` per system) and existing `keybindings.test.ts`.
4. A key shown as text only (Home/End and Shift+PgUp on Windows/Linux, Cmd+V on the Mac) is never caught by Mainframe's handlers. Test in Task 1 (`by` chords never match).
5. Opening the list over the setup screen or another open dialog does nothing. Test in Task 4 (e2e: menu event with New Task open).

---

### Task 1: The shared shortcut table

**Files:**
- Create: `src/shared/shortcuts.ts`
- Test: `src/shared/shortcuts.test.ts`

**Interfaces:**
- Produces:
  - `type System = 'mac' | 'windows' | 'linux'`; `systemOf(platform: NodeJS.Platform): System` (darwin → mac, win32 → windows, else linux).
  - `type Mod = 'command' | 'ctrl' | 'shift' | 'alt'` (`command` = Cmd on the Mac, Ctrl elsewhere).
  - `interface Chord { mods: Mod[]; key: string; by?: 'terminal' | 'system' }` — `key` is a `KeyboardEvent.key` value (`'Enter'`, `'Escape'`, `'Tab'`, `'ArrowUp'`, `'Backspace'`, `'PageUp'`, `','`, `'+'`, `'-'`, `'0'`), a lower-case letter, or one of `'1…9'`, `'click'`, `'right-click'`. `by` marks a chord Mainframe doesn't match (text only).
  - `type PerSystem<T> = { mac: T; other: T; windows?: T; linux?: T }`.
  - `interface Shortcut { group: Group; does: string; keys: PerSystem<Chord[] | null>; note?: Partial<PerSystem<string>> }`; `type Group = 'Mainframe' | 'New task and to-dos' | 'Terminal' | 'Diff and images'`.
  - `const SHORTCUTS` — an object keyed by id (`satisfies Record<string, Shortcut>`), in display order; `type ShortcutId = keyof typeof SHORTCUTS`.
  - `type Mods = { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }`.
  - `chordsFor(s: Shortcut, system: System): Chord[]` — the system's chords (`[]` for `null`).
  - `held(chord: Chord, e: Mods, onMac: boolean, ignore: (keyof Mods)[] = []): boolean` — exactly the chord's modifiers are down (for each of the four raw modifiers not in `ignore`, down iff the chord wants it).
  - `pressed(s: Shortcut, e: Mods, key: string, system: System, ignore?: (keyof Mods)[]): boolean` — some chord of the system without `by`, whose `key` equals `key`, is `held`. The caller passes the key it reads (`e.key`, `shortcutLetter(e)`, …).
  - `keyLabel(chord: Chord, system: System): string`; `accelerator(chord: Chord): string` (Electron, Mac menu).
  - `shortcutRows(system: System): { group: Group; rows: { id: ShortcutId; does: string; keys: string[]; note?: string }[] }[]` — groups in the order above, rows with `null` keys left out, notes resolved like keys.
  - `ALTGR_NOTE`: the README's AltGr sentence, for the dialog's Windows/Linux footer.

- [ ] **Step 0: Install dependencies** — `npm --prefix /Users/simonekholm/Developer/Simmesolo/Mainframe/.claude/worktrees/show-all-keyboard-shortcuts-in-the-app ci` (the worktree has no `node_modules`).

- [ ] **Step 1: Write the failing tests** in `src/shared/shortcuts.test.ts`, one `it.each` table per behaviour:

```ts
// keyLabel
['mac', { mods: ['command'], key: 'w' }, '⌘W'],
['mac', { mods: ['shift', 'ctrl'], key: 'Tab' }, '⌃⇧Tab'],
['mac', { mods: ['command'], key: 'Enter' }, '⌘↩'],
['mac', { mods: ['command', 'shift'], key: 'PageUp' }, '⌘⇧PgUp'],
['mac', { mods: ['alt'], key: 'Backspace' }, '⌥⌫'],
['mac', { mods: ['command'], key: '-' }, '⌘−'],
['mac', { mods: ['command'], key: '1…9' }, '⌘1…9'],
['mac', { mods: ['command'], key: 'click' }, '⌘-click'],
['windows', { mods: ['command', 'shift'], key: 'w' }, 'Ctrl+Shift+W'],
['windows', { mods: ['command'], key: '+' }, 'Ctrl++'],
['linux', { mods: [], key: 'Escape' }, 'Esc'],
['linux', { mods: ['alt'], key: 'ArrowUp' }, 'Alt+↑'],
['windows', { mods: ['command'], key: 'click' }, 'Ctrl+click'],
['windows', { mods: [], key: 'right-click' }, 'Right-click'],
// accelerator
[{ mods: ['command'], key: ',' }, 'Cmd+,'], [{ mods: ['command'], key: 'o' }, 'Cmd+O'],
[{ mods: ['command'], key: '+' }, 'Cmd+Plus'], [{ mods: ['command'], key: '-' }, 'Cmd+-'], [{ mods: ['command'], key: '0' }, 'Cmd+0'],
// pressed (key, mods, system → expected)
[SHORTCUTS.closePane, 'w', { ctrlKey: true, shiftKey: true }, 'windows', true],
[SHORTCUTS.closePane, 'w', { ctrlKey: true, shiftKey: true, altKey: true }, 'windows', false], // AltGr
[SHORTCUTS.closePane, 'w', { metaKey: true }, 'mac', true],
[SHORTCUTS.previousWord, 'Backspace', { ctrlKey: true }, 'linux', true],
[SHORTCUTS.previousWord, 'Backspace', { ctrlKey: true }, 'windows', false], // xterm's there
[SHORTCUTS.lineStart, 'Home', {}, 'windows', false], // text only
[SHORTCUTS.paste, 'v', { metaKey: true }, 'mac', false], // the Edit menu's
[SHORTCUTS.paste, 'v', { ctrlKey: true }, 'mac', true],
[SHORTCUTS.zoomIn, '+', { metaKey: true, shiftKey: true }, 'mac', true /* ignore: ['shiftKey'] */],
// shortcutRows
// mac has no right-click row; windows/linux do. linux's previousWord shows 'Ctrl+Backspace'. closePane's mac keys are ['⌘W'],
// windows' ['Ctrl+Shift+W'] with note 'Plain Ctrl+W deletes a word in the terminal.'. Groups come in the order of `Group`.
```

- [ ] **Step 2: Run** `npx vitest run src/shared/shortcuts.test.ts` — Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/shared/shortcuts.ts`.** No `electron` import. Entries (id: does — mac / other, with overrides and notes; `cmd` = `command`, `[text]` = `by` set):
  - Mainframe: `project`: Jump to project 1–9 — cmd 1…9 / same. `closePane`: Take the focused pane off screen — cmd w / cmd shift w, note other "Plain Ctrl+W deletes a word in the terminal." `openProject`: Open Project… — cmd o / cmd shift o, note other "Plain Ctrl+O is Claude Code's." `settings`: Settings — cmd , / same. `zoomIn` / `zoomOut` / `zoomReset`: Zoom in / Zoom out / Back to normal size (both windows; remembered) — cmd + / cmd - / cmd 0, zoomOut note other "In a terminal, undo is Ctrl+Shift+−.". `nextNeedsYou` / `previousNeedsYou`: Next / Previous session that needs you — ctrl Tab / ctrl shift Tab on every system.
  - New task and to-dos: `startTask`: Start a task from the New task box — cmd Enter. `moveUp` / `moveDown`: Move the focused project or to-do up / down — alt ArrowUp / alt ArrowDown. `fieldSave`: Save a ticket field — Enter. `fieldSaveLines`: Save a ticket field of several lines (Enter is a new line there) — mac [cmd Enter, ctrl Enter] / [cmd Enter]. `fieldLeave`: Leave a ticket field without saving — Escape. `closeTicket`: Close the open ticket — Escape.
  - Terminal: `newLine`: New line in the prompt — shift Enter. `copy`: Copy — mac [cmd c, by system] / [cmd c, cmd shift c], note other "Ctrl+C copies only when text is selected; otherwise it interrupts, as usual.". `paste`: Paste text, files or images — mac [cmd v by system, ctrl v] note mac "⌃V pastes a file or image too; other text goes on to the agent." / [cmd v, cmd shift v]. `openLink`: Open a link — [cmd click, by terminal] both. `contextMenu`: Copy / Paste menu — mac null / [right-click, by system]. `lineStart` / `lineEnd`: Start / End of the line — cmd ArrowLeft / cmd ArrowRight; other [Home] / [End] by terminal. `deleteToLineStart`: Delete to the start of the line — cmd Backspace / null. `previousWord`: Delete the previous word — mac [alt Backspace, by terminal] / [ctrl Backspace, by terminal], linux [ctrl Backspace]. `scrollLineUp` / `scrollLineDown`: Scroll up / down a line — cmd shift ArrowUp / ArrowDown, same on other. `scrollPageUp` / `scrollPageDown`: Scroll up / down a page — cmd shift PageUp / PageDown; other [shift PageUp] / [shift PageDown] by terminal.
  - Diff and images: `closeDiff`: Close the diff window — [Escape, cmd w]. `imagePrevious` / `imageNext`: Previous / Next image — ArrowLeft / ArrowRight.

- [ ] **Step 4: Run** `npx vitest run src/shared/shortcuts.test.ts` — Expected: PASS. Then `npm run typecheck` — PASS.

- [ ] **Step 5: Commit** — `git add src/shared/shortcuts.ts src/shared/shortcuts.test.ts`, `git commit -m "Shortcuts: one shared table of every key (#65)"`.

### Task 2: Main process keys and the Mac menu read the table

**Files:**
- Modify: `src/main/windowKeys.ts` (`isSettingsKey`, `zoomKey`), `src/main/menu.ts`, `src/main/index.ts:583-589`, `src/shared/ipc.ts:127` and its `onShowSettings` neighbour, `src/preload/index.ts:97`
- Test: `src/main/windowKeys.test.ts` (unchanged)

**Interfaces:**
- Consumes: `SHORTCUTS`, `pressed`, `systemOf`, `chordsFor`, `accelerator` from Task 1.
- Produces: `IPC.showShortcuts = 'shortcuts:show'`; `MainframeApi.onShowShortcuts(cb: () => void): () => void`; `buildMenu({ …, openShortcuts?: () => void })`.

- [ ] **Step 1:** `isSettingsKey` and `zoomKey` match through `pressed(...)`, adapting Electron's `Input` (`meta/control/shift/alt`) to `Mods`. Zoom passes `ignore: ['shiftKey']` and reads `=` as `+`; the `Digit1-9` exclusion and AltGr refusal stay. `isDevToolsKey` is untouched (not in the dialog).
- [ ] **Step 2:** `menu.ts` takes Settings…, Open Project… and the three zoom accelerators from `accelerator(chordsFor(SHORTCUTS.x, 'mac')[0])`. Add `{ id: 'keyboard-shortcuts', label: 'Keyboard Shortcuts…', enabled: openShortcuts !== undefined, click: openShortcuts }` right after Settings…, no accelerator. `index.ts` passes `openShortcuts: () => toWindow(IPC.showShortcuts, null)`. Add the IPC name, the `onShowShortcuts` API doc line ("From the Mac's menu: the page opens Keyboard Shortcuts unless the setup screen or another dialog shows.") and the preload `listen`.
- [ ] **Step 3: Run** `npx vitest run src/main` and `npm run typecheck` — Expected: PASS, `windowKeys.test.ts` unchanged.
- [ ] **Step 4: Commit** — `"Shortcuts: window keys and the Mac menu take their keys from the table (#65)"`.

### Task 3: Renderer handlers read the table

**Files:**
- Modify: `src/renderer/src/board/shortcuts.ts`, `src/renderer/src/terminal/keybindings.ts`, `src/renderer/src/board/NewTaskDialog.tsx:207,386`, `src/renderer/src/diff/DiffApp.tsx:56-60`, `src/renderer/src/todo/LiveTicket.tsx:21-33`, `src/renderer/src/todo/TicketPanel.tsx:148`, `src/renderer/src/projects/ProjectRail.tsx:124-127`, `src/renderer/src/todo/TodoPanel.tsx:349-351`, `src/renderer/src/images/ImageViewer.tsx:58-61`, `src/renderer/src/keys.ts`
- Modify: `e2e/tasks.e2e.ts:66` (the hint's new text)
- Test: `src/renderer/src/todo/LiveTicket.test.ts` (new), existing `board/shortcuts.test.ts`, `terminal/keybindings.test.ts` unchanged

**Interfaces:**
- Consumes: Task 1's `SHORTCUTS`, `pressed`, `held`, `chordsFor`, `keyLabel`, `systemOf`.
- Produces: `export const fieldKeys` from `LiveTicket.tsx` (same signature as today).

- [ ] **Step 1: Write the failing test** `LiveTicket.test.ts`: `it.each` over `fieldKeys({ save, leave, multiline: true })` on darwin — Cmd+Enter saves, Ctrl+Enter saves, plain Enter doesn't save; single-line: Enter saves, Shift+Enter saves (today's rule); Esc calls `leave` and stops propagation; an `isComposing` Enter does nothing. Assert on `save`/`leave` calls.
- [ ] **Step 2: Run** `npx vitest run src/renderer/src/todo/LiveTicket.test.ts` — Expected: FAIL (`fieldKeys` not exported).
- [ ] **Step 3:** Each handler matches through `pressed` (or `held` for the board's digit range, which keeps `code` matching), with its literal keys gone:
  - board: `nextNeedsYou`/`previousNeedsYou`, `project`, `closePane` (Mac reads `e.key`, others `shortcutLetter(e)`, as today), `openProject` (off the Mac only; the Mac's is the menu's).
  - terminal: the Mac's `lineStart`/`lineEnd`/`deleteToLineStart` send today's sequences (`\x1b[H`, `\x1b[F`, `\x15`), scrolls from `scrollLine*`/`scrollPage*`, `newLine`, `paste`; Windows/Linux `copy` (unshifted only with a selection → `copy-and-clear`; shifted → `copy`), `paste`, `scrollLine*`, `previousWord` (matches on Linux only, by the table). Platform split and `swallowsKeyEvent` stay.
  - NewTaskDialog: `startTask`; the hint reads `` `${keyLabel(chordsFor(SHORTCUTS.startTask, system)[0], system)} starts it` `` (Mac `⌘↩ starts it`, else `Ctrl+Enter starts it`); update `e2e/tasks.e2e.ts:66` to match.
  - DiffApp: `closeDiff` (Esc and Cmd/Ctrl+W). LiveTicket: export `fieldKeys`; `fieldSave` with `ignore` of all four (today's single-line rule), `fieldSaveLines` with `ignore: ['shiftKey', 'altKey']` (today's multi-line rule checks only Cmd or Ctrl), `fieldLeave` (ignore all). TicketPanel: `closeTicket`, ignore all. ProjectRail and TodoPanel: `moveUp`/`moveDown`. ImageViewer: `imagePrevious`/`imageNext`, ignore all.
  - Delete `commandHeld` and `commandName` from `keys.ts` if nothing calls them now (and their tests in `keys.test.ts`).
- [ ] **Step 4: Run** `npm test` and `npm run typecheck` — Expected: PASS; `git diff main -- src/renderer/src/board/shortcuts.test.ts src/renderer/src/terminal/keybindings.test.ts` shows nothing.
- [ ] **Step 5: Commit** — `"Shortcuts: the board, terminal and panels take their keys from the table (#65)"`.

### Task 4: The Keyboard Shortcuts dialog

**Files:**
- Create: `src/renderer/src/shortcuts/shortcutsStore.ts`, `src/renderer/src/shortcuts/ShortcutsDialog.tsx`
- Modify: `src/renderer/src/App.tsx:164` (mount beside `SettingsDialog`), `src/renderer/src/settings/SettingsDialog.tsx` (`MainframeSection`), `src/renderer/src/app.css`, `README.md` "Keys", `CHANGELOG.md`
- Test: `e2e/shortcuts.e2e.ts` (one new test)

**Interfaces:**
- Consumes: `shortcutRows`, `systemOf`, `ALTGR_NOTE` (Task 1); `onShowShortcuts` (Task 2).
- Produces: `shortcutsOpen()`, `openShortcuts()`, `closeShortcuts()` from `shortcutsStore.ts`, with `openSettings`'s guard (not over the setup screen, nor over a `dialog:modal`); it listens to `window.mainframe.onShowShortcuts(openShortcuts)`.

- [ ] **Step 1: Write the failing e2e test** in `e2e/shortcuts.e2e.ts`: open Settings (`settings-open`), click `settings-shortcuts` → `settings-dialog` is hidden and `shortcuts-dialog` is visible; it contains the row "Take the focused pane off screen" with `⌘W` on darwin, `Ctrl+Shift+W` elsewhere; Escape hides it. Then with the New task dialog open, send the menu event (`app.evaluate` → `webContents.send('shortcuts:show')`) and expect `shortcuts-dialog` hidden.
- [ ] **Step 2: Run** (after the owner quits Mainframe) `npm run test:e2e -- e2e/shortcuts.e2e.ts` — Expected: the new test FAILS.
- [ ] **Step 3:** Invoke the `frontend-design:frontend-design` skill, then build the dialog: a native `<dialog>` with Settings' classes and look (`nt-dialog`, head with title "Keyboard Shortcuts" and close button), `data-testid="shortcuts-dialog"`; each group an `h3`, each row the sentence left, keys right as key caps (several keys joined by "or"), the note under the sentence in the hint style; the AltGr note at the foot on Windows/Linux only; scrolls inside the window at small sizes and large zoom. Settings' Mainframe section gets a link-styled button "Keyboard shortcuts" (`data-testid="settings-shortcuts"`) that closes Settings, then opens the list.
- [ ] **Step 4:** README "Keys": add the table's rows it lacks (Shift+Enter, the Mac's Ctrl+V, Alt+↑/↓, image ←/→, diff Esc / Cmd+W, ticket Enter/Esc/Cmd+Enter, Esc closes a ticket, Cmd+Backspace) and the line "The app lists the keys for your system under Settings ▸ Keyboard shortcuts, and on the Mac in the app menu." CHANGELOG, directly under `## Unreleased`, above the existing line: `New: Keyboard Shortcuts lists every key for your system; open it from Settings, or the Mac's app menu.`
- [ ] **Step 5: Run** `npm test`, `npm run typecheck`, `npm run test:e2e` — Expected: all PASS.
- [ ] **Step 6: Commit** — `"Keyboard Shortcuts: a dialog listing every key, from Settings and the Mac's menu (#65)"`.
