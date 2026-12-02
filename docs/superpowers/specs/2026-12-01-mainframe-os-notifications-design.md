# OS notifications: a ping when a card needs you (#36)

## Intent

The owner runs several sessions and works in other apps meanwhile. When a card moves into **Needs you**, Mainframe
should say so through the operating system: a banner with its sound, and a number on the app's icon. "Customizable on
the OS where it allows": the system's own notification settings decide sound, banner style and badge; Mainframe adds
only an on/off switch for its pings.

## Goals

- One ping each time a task's card enters Needs you, in any open project, whether or not it is on screen.
- A banner names the card and the project; a click on it brings Mainframe forward with that card's session in front.
- The app icon shows how many cards wait in Needs you, summed over every open project.
- Settings has one switch for the pings (on unless turned off). The number always shows.

## Non-goals

- No ping for a card whose session the user is looking at: Mainframe's window focused, the card's project on screen,
  the card selected and its session panel open.
- No ping for cards restored at start, for the manager, or for cards that reach the Done lane.
- No sound of Mainframe's own: the banner's sound is the system's, set in its settings.
- No per-project or per-state choices.
- Windows banners (see below): a follow-up card.

## Anti-goals

- A ping for every change while the user types in a session they are looking at.
- Mainframe overriding a choice the user made in the system's notification settings.
- An e2e run that shows a real banner or asks the real system for permission.

## Approaches

- **A. Mainframe's own sound and the icon number.** Needs no signing; says that something waits but not what.
- **B. A plus a banner where the system shows one** (picked by the owner, 2026-12-01). The banner names the card, and
  a click opens it.
- **C. Banners only.** The least code, but nothing at all where banners fail.

With the owner's reading of "customizable", B became: the banner brings the system's sound, so Mainframe plays none of
its own.

## What the spike found (macOS, Electron 44.11.4)

- The `Electron.app` in `node_modules` is only linker-signed. Every notification fails with `UNErrorDomain error 1`,
  even when run from the home folder.
- A copy ad-hoc signed (`codesign --force --deep --sign -`, no Apple account) with its own bundle id posts banners and
  sounds once the user allows them. The permission prompt arrives in Notification Center and is easy to miss. Until
  it is allowed, `show` still fires and nothing appears.
- A copy under `/private/tmp` is refused ("Failed to find or validate client"); one under the home folder works.
- With `CFBundleName` and `CFBundleDisplayName` set to `Mainframe` and signed again, the copy still starts, and its
  banner still shows with sound: the permission given before held across the new signature (same bundle id).
- The Dock number shows on both copies, unsigned and signed (the owner saw both, 2026-12-01): it needs no signing.

## Design

### macOS: `npm start` and `npm run dev` prepare Electron once

`scripts/start.mjs`, before it starts electron-vite, makes the `Electron.app` in this clone's `node_modules` able to
notify, when it isn't already:

- sets `CFBundleIdentifier` to Mainframe's own (`dev.mainframe.app`), so the permission and the System Settings entry
  belong to Mainframe and not to every Electron app on the machine;
- sets `CFBundleName` and `CFBundleDisplayName` to `Mainframe`, so the banner, System Settings and the Dock say
  Mainframe (the spike checked that Electron still starts with them);
- ad-hoc signs the bundle.

"Already" is read from the Info.plist's bundle id, so a second start never re-signs an app a running Mainframe uses. An
`npm install` that brings a new Electron replaces the bundle, and the next start prepares it again. A failure (no
`codesign`) is printed, and Mainframe starts without banners.

Costs to name in the README and check at acceptance: the re-signed app is a new identity to the Keychain, so macOS may
ask once to let Mainframe read its stored Trello sign-in, and again after an Electron update; the notification
permission may also be asked again after one.

### Which change pings (renderer)

The lanes live in the renderer, so the decision does too, as one pure function tested by a table. A ping goes when a
task's lane changes from Working to Needs you and its session has reported something other than idle (`started`).
That leaves out a restored session (Starting, then Waiting, never started), a reopen without a prompt, Needs you to
Needs you, a merged task going to Done, and the manager. The looked-at test above is checked at the moment of the
change.

The renderer sends main the banner: the card's title as the title, `<project> · <state label>` as the body, and the
project and task for a click. Main shows it unless the switch is off. A click focuses the window and sends the page the
project and task, which it reveals, selects and focuses as the "next that needs you" jump does.

### The number

The renderer sums `needsYouCount` over every open project and sends main the total when it changes (a closed project
drops out). Main shows it:

- macOS: `app.setBadgeCount`.
- Windows: the taskbar overlay icon (`setOverlayIcon`), a small round mark with the number, `9+` above nine, drawn by
  the renderer on a canvas and sent as a PNG; none at 0. With no banner there, the taskbar button also flashes
  (`flashFrame`) at each ping, until the window is focused.
- Linux: none. Electron 44 dropped the badge there.

### Linux banners

`Notification` through libnotify, as Electron does by default; the desktop sets the sound.

### Windows banners: follow-up card

A toast needs a Start Menu shortcut with Mainframe's AppUserModelID and a toast activator CLSID. Mainframe would have
to create that shortcut itself, and this Mac can't check it. It becomes its own card, and until then Windows gets the
overlay and the flash.

### Settings

A **Notifications** row in Settings: a switch for the pings, saved in `settings.json` as `notify` (missing means on).
Its hint says the system's notification settings choose sound, banner style and badge. On macOS a second line says
that with no banner, macOS may be waiting for Allow in Notification Center or System Settings: an unanswered prompt
reports the banner as shown, so the failure line below can't catch it. When the last banner failed
(macOS's `failed` event), the row says why in one line.

### e2e

With `MAINFRAME_E2E=1`, main records the banners, the number and the overlay in memory instead of calling the system,
as `openedLinks` does. No e2e run posts a notification or asks for permission.

## Left to the builder

The IPC names, the overlay's look (use the app's tokens), where the transition check sits in the stores, and the test
rows past those named here.
