# Changelog

## Unreleased

## 0.6.1 · 22 Dec 2026

Fixed: The bells of a muted project's cards no longer show over the project on screen.

## 0.6.0 · 21 Dec 2026

New: Mute a card in Needs you with its bell, so it leaves the count and Ctrl+Tab skips it until it works again; mute a whole project from the projects list.
New: Commit, push and merge a task's branch from the side panel; turn the buttons on in Settings › Git.
New: Cards show commits ahead and behind, uncommitted changes, and a warning when two tasks change the same files.
New: Open a changed file in your editor from the diff window, at the line you clicked; choose the editor in Settings › Git.
New: Comment on lines in the diff window and send all your comments to the task's session in one message; unsent ones stay when you close the window.
New: The diff window refreshes as the task changes files, and you can mark files viewed; a file that changes again says so.
New: The diff window colours code by language, shows 3 or 25 lines around each change or the whole file, and can show old and new side by side.
New: The diff window can show all changes, only uncommitted ones, or one commit at a time.
Fixed: With two projects side by side, the Settings button and the Update available button are no longer cut off at the window's right edge.
Fixed: On a Mac, banners that still showed Electron's icon show Mainframe's; on a Mac, don't use Install for this version (it ends your sessions, then fails), but download it from its release page, then allow its notifications again and click Always Allow if macOS asks about Mainframe's stored sign-in.

## 0.5.0 · 18 Dec 2026

New: Keyboard Shortcuts lists every key for your system; open it from Settings, or the Mac's app menu.
Fixed: Setup finds Claude Code, Codex and OpenCode installed with Homebrew, and Claude Code installed with WinGet, instead of asking you to pick them by hand.
New: Claude Code sessions show a status line with context used, model, effort, branch or worktree, cache time left and usage limits, unless you have a status line of your own.
Fixed: On macOS 26, Mainframe's icon no longer sits on a grey square.

## 0.4.0 · 18 Dec 2026

New: The New task box has one text box instead of a title and a description; Mainframe gives the task a short name from it.
New: The first start can install git for you, asks for git's name and email when it has none, and offers to make a plain project folder a git repository with a first commit.
New: Mainframe comes as an app to install on macOS, Windows and Linux, and updates itself.
Fixed: A Claude Code task in a folder Claude Code hasn't trusted yet shows Claude Code's trust question in its own pane and starts after a yes, instead of failing with a worktree error.
Fixed: On a Mac, Mainframe's notification banners show its own icon instead of Electron's, and a deleted copy of Mainframe no longer makes macOS refuse them.
New: Choose a colour theme in Settings: Ember, the new default, or Midnight, the previous look.
New: Choose the terminals' font in Settings: JetBrains Mono, Intel One Mono or Atkinson Hyperlegible Mono.
Fixed: Text is easier to read: the terminals use a medium-weight font with more space between lines by default, and the interface text is slightly larger.
New: Task sessions and the manager read and update a Trello project's cards through Mainframe, with or without a Trello connector of their own; the manager asks you before it changes a card.
Fixed: A Reopen that fails now says why where you clicked it, on the card, in the side panel or in the Todo panel, instead of seeming to do nothing.
Fixed: A task with attached files starts and restarts at once, instead of waiting at Claude Code's question about trusting the files' folder.
New: Edit your Trello cards in the Todo panel: add, change, comment, move, rank by drag and archive them.
New: Pick an in-progress list for a Trello project, and Mainframe moves a card there when its task starts, and back on Put back or Discard.
Fixed: A merged task goes to Done only when its last message asks you nothing; one that asks stays in Needs you, and so does an OpenCode or Codex task, whose messages Mainframe can't read.
Fixed: Discard now lists commits whose pushed branch has been deleted on the server, instead of saying nothing would be lost.
Fixed: Starting Mainframe with an empty MAINFRAME_DATA_DIR now stops with a message, instead of writing its files into the current folder.
Fixed: Text you copy in Claude Code's fullscreen mode reaches the clipboard even when Mainframe's window isn't in front.
Fixed: A task whose session already removed its worktree and branch moves to Finished at a restart or a Reopen, instead of coming back as a new, empty task.
Fixed: A paused task whose branch holds no work of its own, with nothing uncommitted, now moves to Discarded by itself an hour after it closes, instead of staying in Paused.
New: Attach images and files to a new task by pasting, dropping or picking them in the New task box; the session gets them with its brief.
New: Mainframe has its own icon, in the Mac's Dock and in Windows' taskbar.
New: A notification with your system's sound when a card needs you, and the number waiting on the app's icon (on Windows the taskbar button flashes; banners there come later).

## 0.3.0 · 24 Nov 2026

New: The Todo panel reads a Trello list directly, in about a second and without an AI run: connect Trello once in Settings and pick the board and list.

## 0.2.1 · 20 Nov 2026

Fixed: After a restart, Claude Code's [Image #1] no longer opens an image pasted before the restart.
Fixed: Images whose [Image #N] label Claude Code wraps onto the next line are kept, and Cmd+click on either part opens them.

## 0.2.0 · 20 Nov 2026

New: On the Mac, Ctrl+V pastes a copied image or file, as Cmd+V does.
New: Cmd+click (Ctrl+click on Windows and Linux) on Claude Code's [Image #N] label opens the image you pasted or dropped full size.
New: New Task can start a task on a chosen model and effort.
New: Settings can make the terminal text larger and give it more line height.

## 0.1.1 · 18 Nov 2026

Fixed: A finished task's worktree is cleaned up even when its closed Claude Code session left the worktree locked.

## 0.1.0 · 18 Nov 2026

Fixed: Mainframe runs on a newer Electron with Chromium's latest security fixes; on Linux, run the two `chrome-sandbox` lines from the README again to keep the sandbox.
New: The manager and the Todo sync run on Codex too.
New: Codex can run your tasks, beside Claude Code and OpenCode.
Fixed: After a restart, restored sessions no longer stay on "Starting…": each card shows what its session is doing.
New: Mainframe tells you when there's a new release, and updates in one click.
