# Easier-to-read text and a choice of colour theme: implementation plan (#56)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two colour themes, Classic (today's look) and Ink (the new default), picked in Settings and applied live everywhere. The terminals use a medium-weight font (JetBrains Mono, Intel One Mono or Atkinson Hyperlegible Mono) with line height 1.5 by default, and interface text is 1 px larger.

**Architecture:**
- **Colours:** `app.css` holds both themes' interface colours, Classic in `:root` and Ink in `html[data-theme='ink']`. A small shared module holds the theme names and window backgrounds. The renderer's `terminalOptions.ts` holds each theme's xterm palette and bold and link colours.
- **Saving:** the theme is saved in `settings.json` by `AgentsInUse`, like `notify`. The font rides in `TerminalText`, like size.
- **Delivery:** main passes the theme to each page in its URL (first paint) and broadcasts changes to every window. The renderer keeps one `theme` signal that the `<html>` attribute and every terminal follow.

**Tech stack:** Electron, SolidJS, xterm.js 6 (WebGL), zod, vitest, Playwright, `@fontsource/*`.

**Spec:** `docs/superpowers/specs/2026-12-16-mainframe-readable-text-and-themes-design.md` (read it first; its tables hold the Ink values).

## Global constraints

- **Project-agnostic:** no project, path or owner value in `src/`.
- **Several projects at once:** the theme is app-wide, and a change reaches every pane and both windows (main and diff).
- **Theme names and defaults:** the themes are `'classic' | 'ink'`, with `'ink'` when unset or invalid. The fonts are `'jetbrains-mono' | 'intel-one-mono' | 'atkinson-hyperlegible-mono'`, with `'jetbrains-mono'` when unset or invalid.
- **Terminal text default:** `TERMINAL_TEXT_DEFAULT = { fontSize: 13, lineHeight: 1.5, font: 'jetbrains-mono' }`, with xterm `fontWeight: 500` and `fontWeightBold: 700`. Limits stay as they are: size 10–20, line height 1.0–1.6 in steps of 0.1.
- **Classic is exactly today:** its CSS values, its xterm palette, and bold `#addb67` with link `#82aaff`.
- **Contrast:** WCAG AA (4.5:1 for text) for every text colour on the surfaces it sits on, in both themes. Palette `black` is exempt.
- **`minimumContrastRatio` stays unset** (pinned in `terminalOptions.test.ts`).
- **New dependencies:** `@fontsource/intel-one-mono` and `@fontsource/atkinson-hyperlegible-mono`, latest 5.x, pinned exactly with no `^`. Nothing else is added or updated.
- **e2e runs:** they run beside the owner's Mainframe only when the owner has said so for this branch; the controller asks once and passes the answer on. Before each run, check `pgrep -f "^node [^ ]*/playwright test"` on its own, and wait for any other session's run to finish.
- **Commit subjects end with `(#56)`.** No AI attribution in commits.
- **e2e command:** e2e runs need a build first. Use `npx electron-vite build && npx playwright test <files>`, or `npm run test:e2e` for the full suite.
- **Visual work:** Tasks 1, 4 and 5 change what users see, so the implementer uses the `frontend-design:frontend-design` skill for them.
- **Tests:** follow the global testing rule (CLAUDE.md, Tests): one test per behaviour, through its public entry point, with variants as rows of one table.

## Review focus

1. **Several projects side by side, with tasks off screen:** a theme or font change reaches every terminal. A hidden one takes it, and fits when shown. *(Task 3 e2e)*
2. **The diff window open during a switch:** it changes colour too, and a diff window opened later starts in the current theme. *(Task 2 unit, Task 4 e2e)*
3. **A hand-edited or older `settings.json`:** an unknown theme, an unknown font, or a `terminalText` saved before fonts existed falls back to the default, and the rest of the file is kept. *(Task 2 unit)*
4. **Launch with Classic saved:** no Ink flash; `data-theme` is right before Settings loads. *(Task 2 e2e)*
5. **Colours an agent sets itself** (truecolour) are drawn as sent in both themes. Only bold without a colour of its own gets the theme's bold colour. *(Task 3: the existing `termStyle` tests stay green with the getter.)*

---

### Task 1: The themes' colours, with a contrast test

**Files:**
- Create: `src/shared/theme.ts`
- Modify: `src/renderer/src/app.css` (the `:root` block, a new `html[data-theme='ink']` block, `.app::before`, and the two `rgba(5, 8, 11, 0.85)` and `rgba(3, 6, 9, 0.6)` backdrops)
- Modify: `src/renderer/src/terminal/terminalOptions.ts`
- Test: `src/renderer/src/theme/themeColours.test.ts`

**Interfaces:**
- Produces in `src/shared/theme.ts`:
  - `export const THEMES = ['ink', 'classic'] as const; export type ThemeName = (typeof THEMES)[number];`
  - `export const THEME_DEFAULT: ThemeName = 'ink';`
  - `export const isThemeName = (v: unknown): v is ThemeName`
  - `export const WINDOW_BACKGROUND: Record<ThemeName, string>` (Classic `#080c10`, Ink `#050505`; each equals that theme's `--bg`)
- Produces in `terminalOptions.ts`: `export const TERMINAL_THEMES: Record<ThemeName, { theme: ITheme; bold: string; link: string }>`. Classic is today's `theme` object with `BOLD_AND_LINK_COLORS`. Ink uses the spec's palette, with bold `#f5a03a` and link `#7cb4ff`. `TERMINAL_OPTIONS` no longer carries `theme`, and `BOLD_AND_LINK_COLORS` is removed: its one caller moves in Task 3.

- [ ] **Step 1: Write the failing test** `themeColours.test.ts`. It reads `app.css` as text and parses the variables of the `:root` block (Classic) and of the `html[data-theme='ink']` block. Ink inherits any variable it doesn't set. It needs three cases:
  - `it.each(THEMES)('%s: every text colour meets AA on every surface it sits on')`. It runs a table of pairs. On `--bg`, `--island`, `--bg-elevated`, `--task-container-bg`, `--bg-input`, `--hover` and `--terminal`, the text colours are `--fg`, `--fg-muted`, `--fg-subtle`, `--accent`, `--success`, `--warning`, `--error` and `--project`. It also checks `--accent-text` on `--accent`. Every pair must be ≥ 4.5. The test writes the WCAG relative-luminance formula itself, in about 10 lines.
  - `it.each(THEMES)('%s: the terminal palette, bold and link meet AA on the terminal background')`. Every `TERMINAL_THEMES[name].theme` colour except `black`, plus `foreground`, `bold` and `link`, must be ≥ 4.5 on `theme.background`.
  - `it.each(THEMES)('%s: the pane, the terminal and the window share one background')`. It checks that `--terminal` equals `TERMINAL_THEMES[name].theme.background`, and that `--bg` equals `WINDOW_BACKGROUND[name]`.

- [ ] **Step 2: Run it to see it fail:** `npx vitest run src/renderer/src/theme/themeColours.test.ts`. It fails: the module is missing.

- [ ] **Step 3: Implement.**
  - `src/shared/theme.ts` as above.
  - The `html[data-theme='ink']` block uses the spec's Ink table. Its other variables are your call, within AA and the spec's look: neutral greys, and orange where Classic is cyan.
  - The `.app::before` wash is `opacity: 0` under Ink.
  - Each backdrop becomes `color-mix(in srgb, var(--bg) 85%, transparent)` or `60%`.
  - `TERMINAL_THEMES` as above.
  - Classic's existing contrast failures, if the test finds any: report them to the controller, don't change Classic. The owner decides.

- [ ] **Step 4: Run** `npx vitest run src/renderer/src/theme/ && npm run typecheck`. Expected: the tests pass. The typecheck may fail only at `BOLD_AND_LINK_COLORS`'s caller in `TerminalView.tsx`. If it does, keep a temporary `BOLD_AND_LINK_COLORS = TERMINAL_THEMES.classic` alias until Task 3, so each commit builds.

- [ ] **Step 5: Commit:** `Themes: Ink's colours next to Classic's, both checked for AA contrast (#56)`.

### Task 2: The theme setting, the first paint, and every window following a change

**Files:**
- Modify: `src/shared/types.ts`: `SettingsView.theme: ThemeName`; `TerminalText` gets `font`, defined in Task 3, so leave it for now.
- Modify: `src/main/setup/settings.ts`: `theme?: ThemeName` in `AppSettings`, and `theme: z.enum(THEMES).optional().catch(undefined)` in the schema.
- Modify: `src/main/setup/agentsInUse.ts`: `theme(): ThemeName`, `setTheme(name: ThemeName): void`, and `view().theme`.
- Modify: `src/shared/ipc.ts`, `src/preload/index.ts`, `src/main/ipc.ts`:
  - `IPC.setTheme = 'settings:set-theme'`, with `setTheme(name: ThemeName): Promise<void>`. Main refuses a value that isn't a `ThemeName` with `Error('Unknown theme')`.
  - `IPC.themeChanged = 'theme:changed'`, with `onTheme(cb: (name: ThemeName) => void): () => void`.
- Modify: `src/main/index.ts`:
  - `launch()` reads the saved theme with `readSettings(config.dataDir, console.warn).theme ?? THEME_DEFAULT` before `createWindow`.
  - `loadPage(win, view?, theme)` adds `theme` to the query, next to `view`.
  - `backgroundColor` becomes `WINDOW_BACKGROUND[theme]`.
  - The `AgentsInUse` `onChange` sends `themeChanged` to every window, using `BrowserWindow.getAllWindows()`, and calls `setBackgroundColor`, when `view.theme` differs from the last one sent.
- Modify: `src/main/diff/diffWindow.ts` and its `prepare` in `index.ts`: the diff window opens with the current theme in its query and `backgroundColor`.
- Modify: `src/main/windowOptions.ts`: drop `APP_BACKGROUND` in favour of `WINDOW_BACKGROUND`.
- Create: `src/renderer/src/theme/currentTheme.ts`:
  - `export const theme: Accessor<ThemeName>`, initialised from `new URLSearchParams(location.search).get('theme')` through `isThemeName`, else `THEME_DEFAULT`;
  - it is updated by `window.mainframe.onTheme`;
  - an effect keeps `document.documentElement.dataset.theme` equal to it.
- Modify: `src/renderer/src/main.tsx`: import `./theme/currentTheme` before the view loads, so `data-theme` is set before the first render.
- Test: `src/main/setup/agentsInUse.test.ts`, `src/main/setup/settings.test.ts`, `e2e/theme.e2e.ts` (new).

**Interfaces:**
- Consumes: `ThemeName`, `THEMES`, `THEME_DEFAULT`, `isThemeName`, `WINDOW_BACKGROUND` (Task 1).
- Produces: `theme()` signal in `currentTheme.ts`, `window.mainframe.setTheme`, `SettingsView.theme`.

- [ ] **Step 1: Failing unit tests.**
  - In `agentsInUse.test.ts`, `it('Settings shows Ink until a theme is saved, and a saved theme is kept and sent')`. Use the existing `onDisk` helper. The view starts as `'ink'`. After `setTheme('classic')`, `saved()?.theme` is `'classic'` and `sent.at(-1)?.theme` is `'classic'`.
  - In `settings.test.ts`, a table row: a file with `theme: 'sepia'` reads `theme` as undefined and keeps its other settings. Follow how the file tests `notify`'s `.catch`.
- [ ] **Step 2: Run** `npx vitest run src/main/setup/`. Expected: FAIL.
- [ ] **Step 3: Implement** the settings, `AgentsInUse` and IPC parts above.
- [ ] **Step 4: Run** `npx vitest run src/main/setup/ && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Failing e2e** in `e2e/theme.e2e.ts`.
  - `test('a window opens in the saved theme, before Settings loads')`: launch with `settings: { welcomeSeen: true, theme: 'classic' }`. Expect `document.documentElement.dataset.theme` to be `'classic'`, read at `domcontentloaded`. Then launch with no theme saved, and expect `'ink'`.
- [ ] **Step 6: Implement** the main window parts, `currentTheme.ts` and `main.tsx`. Run `npx electron-vite build && npx playwright test e2e/theme.e2e.ts`. Expected: PASS.
- [ ] **Step 7: Commit:** `Themes: the saved theme reaches every window from its first paint, and a change reaches them all (#56)`.

### Task 3: Terminals follow the theme and the chosen font, at medium weight

**Files:**
- Modify: `package.json` and `package-lock.json`: `npm install --save-exact @fontsource/intel-one-mono@5 @fontsource/atkinson-hyperlegible-mono@5`.
- Modify: `src/renderer/src/App.tsx` imports. Import weights 500 and 700 of all three terminal fonts. Drop JetBrains Mono 400 only if nothing else uses it: `grep -n "font-mono" app.css` shows interface code text uses `--font-mono`, so keep 400 unless every such rule is moved to 500.
- Modify: `src/shared/types.ts`:
  - `export const TERMINAL_FONTS = ['jetbrains-mono', 'intel-one-mono', 'atkinson-hyperlegible-mono'] as const; export type TerminalFont = …;`
  - `TerminalText` gains `font: TerminalFont`, and `TERMINAL_TEXT_DEFAULT` becomes the Global constraints value.
- Modify: `src/main/setup/settings.ts`: the `terminalText` schema gets `font: z.enum(TERMINAL_FONTS).optional().catch(undefined)`. A missing or unknown font must not drop the size or line height.
- Modify: `src/main/setup/agentsInUse.ts`:
  - `terminalText()` returns `{ ...TERMINAL_TEXT_DEFAULT, ...saved }`, with an unknown font read as the default.
  - `setTerminalText` refuses an unknown font with `Error('Unknown terminal font')`.
- Modify: `src/main/ipc.ts`: `setTerminalText` passes `font` when it is a string, and `AgentsInUse` validates it.
- Modify: `src/renderer/src/terminal/terminalOptions.ts`:
  - `export const TERMINAL_FONT_FAMILY: Record<TerminalFont, string>`, with the CSS family names `'JetBrains Mono'`, `'Intel One Mono'` and `'Atkinson Hyperlegible Mono'`;
  - `fontWeight: 500` and `fontWeightBold: 700` in `TERMINAL_OPTIONS`.
- Modify: `src/renderer/src/terminal/terminalFont.ts`: `loadTerminalFont` loads every family in `TERMINAL_FONT_FAMILY` at 500 and 700. It keeps its warn-don't-block behaviour.
- Modify: `src/renderer/src/terminal/terminalText.ts`: `terminalTextChanged` also sets `fontFamily` from `text.font`, and reports a change when only the font changed.
- Modify: `src/renderer/src/terminal/termStyle.ts`:
  - `createTermStyler(colors: () => TermStyleColors)` reads the colours each time it inserts a bold or link SGR, so output after a theme change gets the new colours;
  - the parser state is untouched;
  - update `termStyle.test.ts`'s calls to pass `() => COLORS`.
- Modify: `src/renderer/src/terminal/TerminalView.tsx`:
  - creation takes `theme: TERMINAL_THEMES[theme()].theme`;
  - the styler takes `() => TERMINAL_THEMES[theme()]`;
  - a new effect on `theme()` sets `term.options.theme` and calls `redrawAllTerminals()`;
  - the existing `terminalText` effect now also covers the font;
  - remove the temporary alias from Task 1.
- Modify: `src/renderer/src/App.tsx` e2e hook `termText`: it also returns `font: options.fontFamily`. Add `termTheme: (taskId) => options.theme?.background ?? null`. Update the type in `env.d.ts`.
- Modify: `THIRD_PARTY_NOTICES.md`: the two new fonts, OFL-1.1, with their copyright lines from each package's LICENSE.
- Test: `agentsInUse.test.ts`, `settings.test.ts`, `terminalText.test.ts`, `e2e/terminal.e2e.ts`, `e2e/theme.e2e.ts`.

**Interfaces:**
- Consumes: `theme()` (Task 2), `TERMINAL_THEMES` (Task 1).
- Produces: `TerminalFont`, `TERMINAL_FONTS`, `TERMINAL_FONT_FAMILY`, and `setTerminalText({ font })`.

- [ ] **Step 1: Failing unit tests.**
  - `agentsInUse.test.ts`, as rows of the existing default and limits tests:
    - a saved `{ fontSize: 14, lineHeight: 1.2 }` with no font reads as `{ fontSize: 14, lineHeight: 1.2, font: 'jetbrains-mono' }`;
    - `setTerminalText({ font: 'intel-one-mono' })` saves and sends it;
    - `setTerminalText({ font: 'comic-sans' as TerminalFont })` throws `'Unknown terminal font'`.
  - `terminalText.test.ts`: a row where only `font` changes, giving `true` and the family set.
  - The default-text test now expects `lineHeight: 1.5`.
- [ ] **Step 2: Run** `npx vitest run src/main/setup/ src/renderer/src/terminal/`. Expected: FAIL.
- [ ] **Step 3: Implement** the types, settings, `AgentsInUse`, IPC, `terminalOptions`, `terminalFont`, `terminalText` and `termStyle` changes.
- [ ] **Step 4: Run** `npx vitest run && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: e2e.**
  - Update the tests whose defaults changed:
    - in `terminal.e2e.ts`, the defaults test expects `{ fontSize: 13, lineHeight: 1.5 }`, and the stepper starts at `'1.5'`. Step up to `'1.6'` and down, since the limit is 1.6;
    - "bold text and links take the owner's colours" becomes "…take the theme's colours", with `#f5a03a` and `#7cb4ff` under the default Ink. Add a row launched with `theme: 'classic'` that expects `#addb67` and `#82aaff`;
    - the JetBrains Mono measurement test measures `"500 13px 'JetBrains Mono'"`.
  - Add to `theme.e2e.ts`: `test('a theme switched from code reaches every terminal, the one off screen too')`. Start tasks A and B, with B off screen, call `window.mainframe.setTheme('classic')`, and poll `termTheme` for both until it is `'#13191f'`. Then show B and check it fitted. The Settings buttons come in Task 4: this test drives the IPC directly, and Task 4 switches it to the button.
  - Run `npx electron-vite build && npx playwright test e2e/terminal.e2e.ts e2e/theme.e2e.ts`. Expected: PASS.
- [ ] **Step 6: Commit:** `Terminals: medium weight, line height 1.5, a choice of three fonts, and the theme's colours, switched live (#56)`.

### Task 4: Settings, with the theme and the terminal font

**Files:**
- Modify: `src/renderer/src/settings/SettingsDialog.tsx`: `TerminalTextSection` becomes `TextAndColoursSection`, with the heading "Text and colours". It holds, in order:
  - **Theme:** two buttons, Ink and Classic. Each shows a small swatch of the theme's `--bg`, `--fg` and `--accent`; the current one has `aria-pressed="true"`. They carry `data-testid="settings-theme-ink"` and `"settings-theme-classic"`.
  - **Terminal font:** a `<select data-testid="settings-terminal-font">` with "JetBrains Mono", "Intel One Mono" and "Atkinson Hyperlegible Mono".
  - **Size** and **Line height:** unchanged.

  Errors show in the section's existing `settings-error` line.
- Modify: `src/renderer/src/app.css`: the swatch and buttons, in the dialog's existing control style.
- Test: `e2e/theme.e2e.ts`.

- [ ] **Step 1: Change the Task 3 e2e test** to click `settings-theme-classic`, and add `test('the terminal font changes from Settings without a restart, and is kept')`. Select Intel One Mono, then poll `termText` until `font` contains `Intel One Mono`. Relaunch with the same data folder and expect the same.
- [ ] **Step 2: Run it to see it fail** `npx electron-vite build && npx playwright test e2e/theme.e2e.ts`.
- [ ] **Step 3: Implement** the section.
- [ ] **Step 4: Run** `npx electron-vite build && npx playwright test e2e/theme.e2e.ts e2e/agents.e2e.ts e2e/notify.e2e.ts e2e/trello.e2e.ts e2e/top-row.e2e.ts e2e/updates.e2e.ts && npm run typecheck`. Expected: PASS. Fix any settings e2e that looked for the old heading.
- [ ] **Step 5: Commit:** `Settings: pick the theme and the terminal font (#56)`.

### Task 5: Interface text 1 px larger, checked in the running app

**Files:**
- Modify: `src/renderer/src/app.css`: every `font-size` value, and the size in every `font:` shorthand, goes up 1 px. That includes `0.85em`-style relative sizes only if they are set against a px root (leave `em` sizes). The `body` rule's 13 px becomes 14 px, and the 8 px badge becomes 9 px.
- Modify: `CHANGELOG.md`: the spec's three lines, directly under `## Unreleased`, above the lines already there.

- [ ] **Step 1: Make the change** with one scripted pass (a small node script in the scratchpad, not committed). It adds 1 to the number before `px` in `font-size:` declarations and in the size slot of `font:` shorthands. Then `git diff --stat` and read the diff: only font sizes changed.
- [ ] **Step 2: Look at it in the running app,** in both themes, with the `run` skill or `npm run dev` on an e2e-style temporary data folder, never the owner's own. Check for text that now clips, especially fixed px line heights (`13px/18px`, `12px/22px`, `12px/16px`, `700 8px/10px`), `--row-height`, chips, badges, the strip of a folded panel and the setup screen. Raise a line height or height only where the text clips, and list each such fix in the commit body.
- [ ] **Step 3: Run the full suites** `npx vitest run && npm run typecheck && npm run test:e2e`. Expected: PASS. A test that pinned a pixel size or a layout that grew is updated with a one-line reason.
- [ ] **Step 4: Commit:** `Interface: text one step larger (#56)`, and separately `Changelog: themes, terminal fonts and easier-to-read text (#56)`.

After Task 5, the repo's CLAUDE.md applies: `/simplify` then `/test-cleanup` on `main...HEAD`, the final whole-branch review, then `/code-review high`, each with its suites and records, before the owner tries it.
