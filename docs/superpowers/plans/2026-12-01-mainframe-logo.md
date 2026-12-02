# Mainframe's logo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mainframe shows the C2 "doorway" logo as its icon while it runs, and at the top of the README.

**Architecture:** Two hand-written SVGs in `resources/` are the sources; a script run with the installed Electron renders a PNG and an ICO from them, committed beside them. The main process imports the files with electron-vite's `?asset` and gives them to the Dock (Mac), both windows (Windows, Linux) and the About panel (Windows, Linux).

**Tech Stack:** Electron 44, electron-vite 6, TypeScript, plain SVG.

**Spec:** `docs/superpowers/specs/2026-12-01-mainframe-logo-design.md`

## Global Constraints

- The drawing is C2 in `docs/superpowers/mockups/2026-12-01-logo.html` (`c2` and `c2S` in its source): cyan `#67d9ed`, amber `#f2a33c`, tile `#0c1218` with a `#29343d` edge.
- A missing or unreadable icon never keeps Mainframe from starting.
- Nothing changes inside the downloaded Electron app; no new package.
- The icon names no project and works the same for every user, on macOS, Windows and Linux, with several projects open.

## Review Focus

- The ICO on Windows: Electron loads ICO from a path only; its entries must be ones Windows reads (PNG-compressed entries are fine on Windows 10/11). Checked by loading it with `nativeImage` in the render script (Task 1, step 3).
- `app.dock` is undefined off the Mac: the Dock call is guarded by `onMac`, not by optional chaining that hides a typo.
- The built app (`npm start`, preview) and `npm run dev` both find the files: `?asset` resolves public-dir files against `__dirname`; checked by starting the built app in Task 2.
- The 16 px drawing stays the small one: the ICO's 16–32 entries come from `icon-small.svg`, the rest from `icon.svg`.
- An e2e run's hidden Mac window must stay hidden: setting the Dock icon doesn't show or focus anything.

---

### Task 1: The artwork and its renders

**Files:**
- Create: `resources/icon.svg`, `resources/icon-small.svg`, `scripts/render-icon.mjs`
- Create (generated, committed): `resources/icon.png`, `resources/icon.ico`

**Interfaces:**
- Produces: `resources/icon.png` (1024×1024) and `resources/icon.ico` (16, 20, 24, 32, 40, 48, 64, 256), used by Task 2.

- [ ] **Step 1: Write `resources/icon.svg`** — viewBox `0 0 1024 1024`, the mockup's `c2` exactly, with four groups in drawing order: `<g id="tile">`, `<g id="cabinets">` (the far walls), `<g id="light">` (floor light and doorway), `<g id="m">` (the near cabinets and light strips). Each group says in a comment what it is. `resources/icon-small.svg` is `c2S` on viewBox `0 0 16 16` with `shape-rendering="crispEdges"` on its rectangles.
- [ ] **Step 2: Write `scripts/render-icon.mjs`**, run as `npx electron scripts/render-icon.mjs`. A header comment says what it makes and how to run it. It opens a hidden `BrowserWindow`, and in the page draws each SVG onto a `<canvas>` at the size asked (via `executeJavaScript`, an `Image` from a `data:` URL), takes `toDataURL('image/png')`, writes `icon.png` at 1024 from `icon.svg`, and writes `icon.ico` with one PNG-compressed entry per size (16–32 from `icon-small.svg`, 40–256 from `icon.svg`; ICO header 6 bytes, 16-byte directory entries, width/height byte 0 for 256). Then it quits.
- [ ] **Step 3: Run it and check the output**

Run: `npx electron scripts/render-icon.mjs` then `file resources/icon.png resources/icon.ico`
Expected: `PNG image data, 1024 x 1024`, and `MS Windows icon resource - 8 icons`. The script itself ends by loading `icon.ico` with `nativeImage.createFromPath` and exits non-zero if `isEmpty()` (on the Mac this only proves the PNG; the ICO is checked by `file`).
- [ ] **Step 4: Look at the renders** — open `icon.png`, and the ICO's 16 and 32 entries, next to the mockup's C2; they match.
- [ ] **Step 5: Commit** `resources/ scripts/render-icon.mjs` — `Logo: C2 as SVG sources, with a PNG and an ICO rendered from them (#35)`

### Task 2: The app uses it

**Files:**
- Create: `src/main/appIcon.ts`, `src/main/env.d.ts`
- Modify: `src/main/index.ts` (`createWindow`, the `setAboutPanelOptions` call near line 305, the start in `launch`), `src/main/diff/diffWindow.ts:58` (`new BrowserWindow`), `README.md:1`, `CHANGELOG.md` (under `## Unreleased`)

**Interfaces:**
- Consumes: Task 1's `resources/icon.png`, `resources/icon.ico`.
- Produces: `export const WINDOW_ICON: string | undefined` (ICO on Windows, PNG on Linux, `undefined` on the Mac, where windows have no icon) and `export function showDockIcon(): void` in `src/main/appIcon.ts`.

- [ ] **Step 1: `src/main/env.d.ts`** holds `/// <reference types="electron-vite/node" />` so `?asset` imports type-check.
- [ ] **Step 2: `src/main/appIcon.ts`** imports `png from '../../resources/icon.png?asset'` and `ico from '../../resources/icon.ico?asset'`, exports `WINDOW_ICON` as above and `showDockIcon()`, which on the Mac calls `app.dock.setIcon(png)` inside try/catch and logs `[icon] could not set the Dock icon` with the error.
- [ ] **Step 3: Use it** — `icon: WINDOW_ICON` in both `BrowserWindow`s; `showDockIcon()` at the start of `launch` (after ready); `iconPath: png` added to the existing `setAboutPanelOptions` call (export `ABOUT_ICON = png` from `appIcon.ts` for it).
- [ ] **Step 4: README and changelog** — `<p align="center"><img src="resources/icon.svg" width="128" alt=""></p>` above `# Mainframe`; `New: Mainframe has its own icon, in the Dock, the taskbar and its windows.` directly under `## Unreleased`.
- [ ] **Step 5: Verify**

Run: `npm run typecheck && npm test && npm run build`
Expected: all pass; `out/main` has no copied icon (public-dir assets resolve to `resources/`).
Then start the built app by hand (owner's go first, as their Mainframe may be running): the Dock shows the logo, and About Mainframe shows it.
- [ ] **Step 6: Commit** — `Logo: Mainframe's icon in the Dock, its windows and the README (#35)`
