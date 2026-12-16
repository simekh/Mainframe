# Easier-to-read text and a choice of colour theme (#56)

## Intent

The owner finds Mainframe's text hard on the eyes and wants it more readable, with a new set of colours. They compared mockups drawn with the real terminal engine (xterm with WebGL, as in the app) on 2026-12-16 and chose:

- the **Ink** colours: neutral near-black instead of blue-black, orange bold words, purple headings;
- **JetBrains Mono at medium weight** in the terminals;
- more space between terminal lines;
- slightly larger interface text.

They want the colours to be **a theme the user picks**: Ink becomes the default, and today's look stays available as Classic.

What made a colleague's screen easier to read was measured from their screenshot. It is not dimmer text: it is near-white on neutral near-black, with line spacing of about 1.45 × the text size (Mainframe's default is 1.0, and the owner uses 1.2) and orange bold.

## Goals

- **Two themes, Classic and Ink,** picked in Settings. The choice applies at once to the whole app: every window and every open project pane, the terminals included. It is remembered across restarts.
- **Ink is the default** for new users, and for existing users, who have never had a theme setting.
- **Terminal text:** JetBrains Mono at medium weight (500, with bold at 700) in both themes. Default line height 1.5.
- **A terminal font choice** in Settings: JetBrains Mono (default), Intel One Mono, or Atkinson Hyperlegible Mono. The last two were made for readers with low vision. All three are bundled, under the SIL Open Font License.
- **Interface text one step larger,** in both themes: every interface font size goes up 1 px. For example, a 12 px card title becomes 13 px and 11 px small text becomes 12 px.
- **WCAG AA:** every text colour of both themes, on every surface it sits on, has a contrast ratio of at least 4.5:1, or 3:1 for large text. A test checks this from the theme values.
- One `CHANGELOG.md` line per change users would notice.

**Headings (owner, 2026-12-16):** agents such as Claude Code draw headings and table headers as plain bold, and Mainframe colours all bold text alike. In Ink, headings are therefore orange like other bold words. Purple shows only where an agent asks for magenta itself. The owner accepted this: no heading detection.

## Non-goals

- Colour pickers or user-made themes. They may come later as their own card.
- Any font installed on the user's computer.
- A light theme.
- A proportional font in the terminals. A terminal is a grid of equal-width cells, so a proportional font breaks tables, borders and columns. The owner saw this in a mockup.
- The read view, which shows the agent's last answer as a document. That is card #58, a spike that comes first.
- Changing a user's saved terminal text size or line height. A saved value stays as the user chose it. The owner has 1.2 saved, and changes it themselves in Settings.

## Anti-goals

- **A theme that leaves text below AA.** Colours that agents set themselves in their own output (truecolour) are outside Mainframe's control. `minimumContrastRatio` stays unset, as `terminalOptions.test.ts` pins, so the theme's own bold and link colours are drawn exactly as chosen.
- **A flash of the wrong theme at launch.** The setup screen, the main window and the diff window open in the saved theme from their first paint.
- **A one-project or one-window assumption.** The theme is app-wide, in `settings.json`, and reaches every pane and every window.

## Approaches considered

1. **Ready-made themes and a short font list (chosen).** Few choices, all checked for contrast, so nobody can end up with unreadable text. It costs the least.
2. **Option 1, plus pickers** for background, text, bold and accent, with a contrast warning. This is about twice the work, and the other ~20 interface colours and 16 terminal colours would have to be worked out from the four picked. Left for later.
3. **Everything custom:** any colour, and any installed font. This is the most work and the heaviest Settings screen. Rejected.

The owner chose option 1 ("make it a pick as a theme").

A text box instead of a terminal was also considered. It is split out to #58: no documented way was found to carry every agent's prompts, questions, slash commands and sign-in outside its own terminal screen.

## Design

### Theme values

Classic keeps today's values exactly: the `:root` block in `app.css`, the xterm theme in `terminalOptions.ts`, and `BOLD_AND_LINK_COLORS` as lime `#addb67` with link `#82aaff`.

Ink, as the owner saw it in `.superpowers/brainstorm/…/content/proposal.html`:

| Role | Ink value |
|---|---|
| `--bg` (frame) | `#050505` |
| `--island` | `#0e0e0f` |
| `--island-border` | `#26262a` |
| `--bg-elevated` / card | `#18181a` |
| `--border` | `#2f2f34` |
| `--fg` | `#e8e8e8` |
| `--fg-muted` | `#b5b5b8` |
| `--fg-subtle` | `#929297` |
| `--accent` | `#f5a03a` |
| `--accent-text` (text on the accent) | `#0b0b0c` |
| `--terminal` (= xterm background) | `#0b0b0c` |
| bold | `#f5a03a` |
| link | `#7cb4ff` |
| magenta (headings in the mockup only; see above) | `#b18cf2` |

The Ink terminal palette:

| Colour | Normal | Bright |
|---|---|---|
| black | `#2c2c30` | `#8c8c8c` |
| red | `#f2837d` | `#f7a29d` |
| green | `#8fd3a8` | `#addfbf` |
| yellow | `#f5c46b` | `#f8d48f` |
| blue | `#8ab4f8` | `#a9c8fa` |
| magenta | `#b18cf2` | `#c7aaf6` |
| cyan | `#6fd0d8` | `#93dde3` |
| white | `#c8c8cc` | `#f4f4f4` |

Foreground is `#e8e8e8`, the cursor `#e8e8e8`, and the selection a neutral grey with enough contrast for selected text.

Every other variable in `:root` gets an Ink value in the same spirit: neutral greys, and orange where Classic uses cyan. These include `--bg-input`, `--task-container-bg`, `--hover`, `--border-subtle`, `--border-focus`, `--accent-hover`, `--success`, `--warning`, `--error` and `--project`. The builder picks them and proves AA in the contrast test.

Other colours outside the variables:
- Classic's faint cyan wash across the frame (`.app::before`) is off in Ink, because Ink is plain.
- The two blue-tinted backdrops (`rgba(5, 8, 11, 0.85)` and `rgba(3, 6, 9, 0.6)`) come from the theme's `--bg`, for example through `color-mix`.

### One source per theme

A theme is one object in the renderer, for example `src/renderer/src/theme/themes.ts`. It holds:
- the CSS variable values;
- the xterm `theme`;
- the bold and link colours;
- the window background.

`app.css` keeps Classic in `:root` and gets an `html[data-theme='ink']` block. Alternatively, the renderer sets the variables from the object, which is the builder's call. Either way, a test proves the CSS and the object agree, or the variables are written from the object so they can't differ.

`--terminal` and the xterm background are one value, not two that are kept equal by hand.

### Setting and flow

The flow follows the path terminal text already uses:
- **Setting:** `settings.json` gets `theme?: 'classic' | 'ink'`, missing meaning Ink. The zod schema uses `.catch(undefined)`, as `terminalText` does, so a bad value drops only itself.
- **Terminal font:** `TerminalText` gets `font: 'jetbrains-mono' | 'intel-one-mono' | 'atkinson-hyperlegible-mono'`, with JetBrains Mono when missing. A saved `terminalText` without `font` still parses.
- **Defaults:** `TERMINAL_TEXT_DEFAULT` becomes `{ fontSize: 13, lineHeight: 1.5, font: 'jetbrains-mono' }`.
- **IPC:** a `setTheme` IPC call, validated in main like `setTerminalText`. `setTerminalText` accepts `font`. The `SettingsView` carries `theme`.
- **Startup:** main reads the saved theme before it creates a window and passes it with the page load, the way `?view=diff` is passed (for example `?theme=ink`). The page sets `data-theme` before its first paint, before `getConfig` or Settings have answered. Settings load only once the projects start. `settingsView` carries every change after that. *(Builder check: `getConfig` is async and the setup screen renders before it answers, so it can't carry the theme in time.)*
- **Window background:** main gives each window, including the diff window, its theme's background colour when it is made.

### Applying a change live

- **Interface:** `document.documentElement.dataset.theme` follows the theme in every window. That includes the diff window, which hears the change from main.
- **Terminals:** every open terminal gets the new xterm `theme` through `term.options.theme`, as `terminalText` changes reach them now (`TerminalView.tsx` effect at line ~415). Then `redrawAllTerminals()` runs.
- **Bold and link colours:** `createTermStyler` adds these to the output as it arrives, so earlier output keeps the colour it was written with, and new output gets the new one. A switch is rare, so this is accepted rather than rebuilt. If replaying the buffer turns out to be cheap, that's the builder's call.
- **Font change:** set `fontFamily`, then refit and redraw, as a size change does.

### Fonts

- **Packages:** add `@fontsource/intel-one-mono` and `@fontsource/atkinson-hyperlegible-mono` (latest 5.x, pinned exactly like the existing `@fontsource` packages), and import the 500 weight of JetBrains Mono.
- **Imports:** the three terminal fonts at weights 500 and 700, in `App.tsx`.
- **Weights:** `TERMINAL_OPTIONS` sets `fontWeight: 500` and `fontWeightBold: 700`.
- **Loading:** `loadTerminalFont` loads the three fonts at 500 and 700 before terminals open. They are local files, so this costs little. A later font switch then needs no wait.
- **Notices:** `THIRD_PARTY_NOTICES.md` lists the two new fonts.

### Settings screen

The **Terminal text** section is renamed **Text and colours**, or similar:
- **Theme:** two buttons, Classic and Ink, each with a small colour swatch;
- **Terminal font:** a select with the three fonts;
- **Size** and **Line height:** the existing steppers.

Changes save at once, as the steppers already do. The section is styled in the dialog's existing pattern.

### Interface text size

Every `font-size` in `app.css` goes up 1 px, in both themes. That includes the size inside a `font:` shorthand, for example `12px/1.4` becomes `13px/1.4`. Fixed line heights in px (`13px/18px`, `12px/22px`) and fixed-height rows (`--row-height`, chip and badge heights) are checked by eye in the running app and adjusted where text would clip.

## Tests

- **Contrast:** for both themes, every text colour on every surface it sits on passes AA. This covers the interface pairs, and the terminal colours plus bold and link on the terminal background. Palette black is left out, because programs use it as a background, and it can't pass in either theme: Ink's is about 1.4:1, and Classic's is too. *(My call, from the builder check.)*
- **Settings:** a saved theme and font are read back; a missing or bad one falls back to Ink and JetBrains Mono; a bad `setTheme` value or font is refused.
- **Live change:** an open terminal takes the new theme and font without a restart (e2e: switch in Settings, then check `term.options.theme.background` or the pane's colour).
- **First paint:** a window opens in the saved theme (e2e: launch with Classic saved, then check `data-theme` before Settings loads).

Each test drives a public entry point, per the global testing rule.

## Left to the builder

- The Ink values of the remaining variables, within AA and the look above.
- Whether the theme lives in CSS blocks or is set from the TS object, as long as there is one source.
- The Settings section's exact wording and layout.
- Fixes where the +1 px interface text clips.

## Changelog lines

- `New: Choose a colour theme in Settings: Ink, the new default, or Classic, the previous look.`
- `New: Choose the terminals' font in Settings: JetBrains Mono, Intel One Mono or Atkinson Hyperlegible Mono.`
- `Fixed: Text is easier to read: the terminals use a medium-weight font with more space between lines by default, and the interface text is slightly larger.`
