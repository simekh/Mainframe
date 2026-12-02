# Mainframe's logo (#35)

Design, 2026-12-01. Decisions the owner made are stated plainly. Decisions the designer made are marked **(designer's call)**.

## Why

Mainframe shows Electron's icon in the Dock and the taskbar and has no logo. The owner asked for one, saw four ideas and then nine more drawn from two of them, and picked **C2, doorway**.

## The logo

An aisle between two rows of machines. The near cabinets and the light strips overhead make an M. At the end a lit doorway throws amber light along the floor towards you: the session that needs you. Dark rounded tile, the app's cyan `#67d9ed`, amber `#f2a33c`. The drawing as picked, in both its full and its small form, is C2 in `docs/superpowers/mockups/2026-12-01-logo.html`.

## Goals

- Mainframe's own icon wherever a running Mainframe shows one: the Mac's Dock, the window and taskbar on Windows and Linux (main window and diff window), and the About panel.
- The logo at the top of the README.
- Clear at 16 px: the small sizes have their own, simpler drawing.

## Non-goals

- The installed app: the Mac's `.icns` or `.icon`, the name "Electron" under the Dock icon, the installer's icons (#37).
- The badge and notifications (#36).
- The welcome screen, which keeps its block letters.

## Anti-goals

- A missing or unreadable icon must never keep Mainframe from starting.
- Nothing changes inside the downloaded Electron app.

## Constraints

- Mainframe runs from a terminal on macOS, Windows and Linux, and its icon names no project.
- Electron loads PNG and JPEG everywhere and ICO on Windows, never SVG, so PNG and ICO files are kept next to the SVGs.
- The Mac adds no rounded shape to an icon set at run time, so the drawing has its own tile and margin.

## Approaches

1. **Set the icon as Mainframe starts (picked by the owner).** Works for everyone who runs `npm start`. On a Mac, Electron's icon may show for a moment first.
2. Replace the icon inside the downloaded Electron app. Right from the first moment, but it changes a signed app on each user's machine and is undone by each Electron update.
3. Only the image files and the README. The app keeps Electron's icon until #37.

## How it gets made (designer's calls)

- `resources/icon.svg` and `resources/icon-small.svg` are the sources. Background, cabinets, M and light are separate groups, as Apple's Icon Composer wants its layers (#37).
- A small script renders `resources/icon.png` (1024 px) and `resources/icon.ico` (16, 20, 24, 32, 40, 48, 64, 256; the small drawing up to 32) from them with the Electron that is already installed. No new package. The outputs are committed.
- The main process imports the files with electron-vite's `?asset`. The main window and the diff window take the same `icon` (ICO on Windows, PNG on Linux), from one place. On the Mac `app.dock.setIcon` gets the PNG once the app is ready, and a failure is only logged; the Mac's About panel shows the Dock's icon. Windows and Linux have no About item (no menu).
- The README shows the SVG above its first heading.
- `CHANGELOG.md`: `New: Mainframe has its own icon, in the Dock, the taskbar and its windows.`
- No test of its own: which picture the system shows can't be read back. It is checked by eye on the Mac, and the existing suites prove that the app still starts on all three systems.

## When Mainframe becomes an installed app (#37)

The drawing and the sources stay. What changes:

- macOS: the icon comes from the app bundle, so it is right from the first moment, also when Mainframe isn't running. The run-time `dock.setIcon` goes: it would put a flat picture over the icon the system draws.
- macOS 26: its icons are layered `.icon` files that the system shapes and tints. The layered SVG is the start of one, without our tile and margin.
- Windows: the `.ico` goes into the `.exe`, and the window's `icon` can be left out, as Electron then uses the executable's.
- Linux: the packages carry the PNG and a `.desktop` file for the launcher. GNOME on Wayland takes the icon only from that file, so until #37 a running Mainframe shows its icon on Linux only under X11. The window's `icon` stays until #37 finds it isn't needed.

#37's card gets these points as a comment when this merges.
