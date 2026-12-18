# Keyboard shortcuts list in the app (#65)

## Why

The shortcuts are listed only in the README's "Keys" table, so people using the installed app never find them. The
owner wants every shortcut shown inside the app, built from one source the key code itself uses, so the list can't
drift from what the keys really do.

## Decided with the owner (2026-12-18)

- **Rebinding is a later card**, #67. This card only shows the keys. The shared table it adds is what #67 will build on.
- **One shared table the key code reads** (approach 1 below).
- **Its own dialog**, "Keyboard Shortcuts". It opens from the Mac's app menu, as an item right under Settings…, and from
  a link inside Settings. Windows and Linux have no menu, so there the Settings link is the way in.
- **Only the user's system:** the app shows the keys of the system it runs on, with no tabs. The README keeps both
  columns for people reading it on GitHub.

## Goals, non-goals

- **Goals:** every shortcut a user can press in Mainframe, with what it does, in one dialog; each key's text and the
  key the code matches come from one entry in a shared table.
- **Non-goals:** rebinding (#67); a key of its own to open the dialog (Ctrl+/ reaches the terminal as Ctrl+_, which is
  undo in shells and agents' prompts); changing any key's behaviour.
- **Anti-goals:** a refactor that changes what a key does on some layout (AltGr, Caps Lock, Dvorak, AZERTY, Russian).
  The existing key tests (`board/shortcuts.test.ts`, `terminal/keybindings.test.ts`, `main/windowKeys.test.ts`,
  `e2e/shortcuts.e2e.ts`) must pass with their expectations unchanged.

## Approaches

1. **One shared table the key code reads (chosen).** `src/shared/shortcuts.ts` lists each shortcut. Mainframe's own
   handlers take their keys from it, keeping their layout rules; the Mac menu takes its accelerators from it; the
   dialog renders it. Keys that xterm or the system handle are rows with text only. A medium change, and the
   groundwork #67 needs.
2. **A separate list plus a test** that presses each listed key into the real handlers. Smaller, but a new shortcut
   added without a row goes unnoticed, so it misses "one source the code also uses".
3. **A generic key engine** that drives every key from one matcher. That is #67's work, and out of proportion here.

## Design

### The table: `src/shared/shortcuts.ts`

In `src/shared` so main (`menu.ts`, `windowKeys.ts`) and the renderer can both import it. No `electron` import.

Each entry:

- `id`: a stable name (`closePane`, `openProject`, `zoomIn`, …), which #67 will key saved choices by.
- `group`: the dialog's heading for it (see Rows below).
- `does`: one plain sentence for the dialog ("Take the focused pane off screen").
- `keys`: per system, `mac` and `other` (Windows and Linux), with `windows` / `linux` overrides only where the two
  differ. Each value is a list of chords, or `null` where the system has no such shortcut. A chord is modifiers
  (`command`, `ctrl`, `shift`, `alt`) plus the key. `command` means Cmd on the Mac and Ctrl elsewhere, as
  `commandHeld` does. A list holds the keys that do the same thing (Ctrl+C or Ctrl+Shift+C; a ticket field's
  Cmd+Enter or Ctrl+Enter on the Mac), and the dialog shows them as "or".
- `note`: optional per-system text, for what a chord can't say ("only with text selected; otherwise it interrupts").
- `handled`, per system: `'mainframe'` when Mainframe's code matches the key there, or `'terminal'` / `'system'` for
  text only. It differs by system for several rows (my call, from the builder check): copy and paste are the Edit
  menu's on the Mac but Mainframe's elsewhere; line start/end and page scroll are Mainframe's on the Mac but xterm's
  elsewhere; previous word is Mainframe's only on Linux.

Two small functions in the same file:

- `keyLabel(chord, system)`: the text the dialog shows. Mac: symbols in Apple's order, as its menus show them
  (⌃⌥⇧⌘, then the key: `⌘W`, `⌃⇧Tab`). Windows and Linux: words (`Ctrl+Shift+W`).
- `accelerator(chord)`: Electron's accelerator string for the Mac menu (`Cmd+,`, `Cmd+O`, `Cmd+0`).

A range such as "projects 1–9" is one row with a range key (`1…9`); the handler still matches each digit by its code.

### Handlers read the table

Every row with `handled: 'mainframe'` is matched through its table entry, not a literal key in the handler:

- `board/shortcuts.ts`: next/previous needs-you, projects 1–9, close pane, Open Project.
- `main/windowKeys.ts` and `main/menu.ts`: Settings, zoom in/out/reset, the new Keyboard Shortcuts item (no key);
  the menu's accelerators come from `accelerator()`.
- `terminal/keybindings.ts`: the Mac's Cmd+← / Cmd+→ / Cmd+Backspace, Cmd+Shift+↑/↓/PgUp/PgDn, Shift+Enter, Ctrl+V;
  Windows/Linux Ctrl+C / Ctrl+Shift+C, Ctrl+V / Ctrl+Shift+V, Ctrl+Shift+↑/↓, Linux Ctrl+Backspace.
- `NewTaskDialog.tsx` (start task), `DiffApp.tsx` (close the diff window), `LiveTicket.tsx` (save / leave a field),
  `TicketPanel.tsx` (Esc closes the ticket),
  `ProjectRail.tsx` and `TodoPanel.tsx` (Alt+↑/↓ moves a row), `ImageViewer.tsx` (←/→).

The layout rules stay where they are and keep their comments: AltGr refused, `shortcutLetter` for the letter, digits
by `code`, the board's stricter Mac Cmd check, zoom's `+`/`=` pair, Ctrl+C copying only a selection. The table says
*which* key; the handler keeps *how* a key is recognised. How a handler asks the table (a shared `pressed(entry, event,
platform)` helper, or reading the entry's key and modifiers inline) is the builder's call; pick what keeps each
handler's diff smallest while removing its literal key.

Watch: `LiveTicket.tsx` saves a multi-line field on Cmd *or* Ctrl+Enter on every system, not through `commandHeld`.
Its entry lists both chords on the Mac, so reading the table keeps Ctrl+Enter saving there; no test guards this today,
so the change adds one row for it to an existing or new test.

DevTools (Ctrl+Shift+I off the Mac) isn't in the dialog, so `isDevToolsKey` keeps its own key.

### Rows

Groups, in this order: **Mainframe** (projects, panes, Open Project, Settings, zoom, needs-you), **New task and
to-dos** (start task, ticket fields, moving a project or a to-do), **Terminal** (copy, paste, links, line start/end,
previous word, scroll, new line), **Diff and images** (close the diff window, previous/next image).

Every row of today's README table, plus the keys the README doesn't list: Shift+Enter (new line in the prompt),
Ctrl+V on the Mac (paste an image), Alt+↑/↓ on a focused project or to-do, ←/→ in the image viewer, Esc / Cmd+W in
the diff window, Enter / Esc / Cmd+Enter in a ticket's fields, Esc closing the open ticket (`TicketPanel.tsx`), and
the Mac's Cmd+Backspace (delete to the start of the line).

Text-only rows (`handled: 'terminal'` or `'system'`): Home/End, Shift+PgUp/PgDn, Option+Delete, Cmd/Ctrl+click on a
link, the Windows/Linux right-click menu. The AltGr note from the README goes at the foot of the dialog, Windows/Linux only.

Left out (my call): the Mac's standard menu items (Quit, Hide, Minimize, Full Screen, Edit's Undo/Cut/Copy/Paste/
Select All), which the menus already show; DevTools (Ctrl+Shift+I, View ▸ Developer Tools), a developer's tool;
arrow keys in menus and on resize edges, which are standard keyboard use.

### The dialog

- `src/renderer/src/shortcuts/ShortcutsDialog.tsx`, mounted once for the window next to `SettingsDialog` (one dialog
  for the whole app, whatever projects are open), with its own open signal, as `settingsStore` has.
- A native `<dialog>` like Settings, using its classes and look: title "Keyboard Shortcuts", a close button, Esc
  closes. Each group a heading, each row the sentence on the left and the keys on the right as key caps, the note
  under the sentence in the hint style. It scrolls inside the window at small sizes and at large zoom.
- It shows `window.mainframe.platform`'s keys only: `mac` on darwin; `windows` / `linux` override, else `other`. A row
  with `null` for this system isn't shown.
- **Ways in:**
  - Mac: app menu, "Keyboard Shortcuts…" right under "Settings…", no key. Main sends a `showShortcuts` IPC event to
    the main window, as `showSettings` does; disabled until the projects have started, like Settings….
  - Settings: a "Keyboard shortcuts" link-styled button in the Mainframe section. It closes Settings and opens the
    shortcuts dialog (`openSettings` refuses to open over another dialog, so the two never stack). Closing the
    shortcuts dialog returns to the board, not to Settings.
  - Not over the setup screen, nor over another open dialog, as Settings.

### README and CHANGELOG

- README "Keys": keep both columns, add the rows the table has and the README lacks, and a line saying the app lists
  the keys for your system under Settings ▸ Keyboard shortcuts (and the Mac's app menu). Kept by hand.
- CHANGELOG, under `## Unreleased`: `New: Keyboard Shortcuts lists every key for your system; open it from Settings, or the Mac's app menu.`

## Tests

- `keyLabel` and the per-system pick (Mac symbols and order, Windows/Linux words, a `windows`/`linux` override, a
  `null` row hidden): one table test.
- The existing key tests stay unchanged and pass; they are the check that reading keys from the table changed no key.
- One e2e test: open Settings, follow the link, see a known row with this system's key, Esc closes it.
- No test of the dialog's layout or wording.

## Left to the builder

- How handlers ask the table (above), and the exact chord type.
- The key-cap styling within the app's current look (use `frontend-design` for the dialog).
- The exact wording of each row's sentence, kept to the README's plain style.
