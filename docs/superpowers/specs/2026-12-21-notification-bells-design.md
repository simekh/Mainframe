# Notification bells on Needs you cards and projects (#86)

Short design. The owner asked for it on 2026-12-21 and left the calls to the builder ("do what you think is best").

## Why

Some tasks sit in Needs you on purpose: they wait for a check the owner will do later, or ask something the owner will
answer another day. Some projects are only open on the side. Each of them still counts on the app's icon, pings, and
comes up every time the owner presses Ctrl+Tab to go through the sessions that need them. The owner wants to turn that
off for one task, or for a whole project, so the jump lands only on what they want next.

## What it does

- **Task bell**, on each card in Needs you. Turned off, the task leaves the Needs you count (app icon, projects list,
  folded list, top row) and Ctrl+Tab / Ctrl+Shift+Tab / Next that needs you skip it. Its card stays in the lane.
  It turns itself back on the next time the task's session reports working: a new turn means something new may come
  up, so the owner can't miss a fresh question. It is a "seen it, not now", not a permanent mute.
- **Project bell**, on each row of the projects list. Turned off, every task of the project behaves as above and no
  OS notification is sent for it. It stays off until turned on again, across restarts and a close and reopen of the
  project.
- An off bell shows at rest (bell with a slash); an on bell shows only when the pointer or focus is on its card or row,
  like the rows' other buttons.
- A card in a project whose bell is off shows its bell off and disabled, with a tooltip that says the project's is off.
- The lane's own count ("Needs you 3") still counts every card in it: the cards are there.

## Approaches considered

1. **In the renderer, kept in localStorage (chosen).** Lanes, pings, the icon count and the jump queue are all worked
   out in the renderer; main only forwards a ping and a count. Keeping the bells beside the window layout, which lives in
   localStorage the same way, is a small change with no new IPC. Task bells are kept per project, so a project's list
   prunes its own: a task no longer on the board drops out.
2. **Task bell in `state.json`, project bell in `projects.json`.** Survives a data-folder move with the tasks, but needs a
   new IPC call, a field in each record and in `TaskView`, and a second field in `projects.json` that older builds would
   drop. Main would store a value it never reads.
3. **Task bell that stays off until turned on.** Simpler rule, but a muted task that later asks a real question would go
   unnoticed. Rejected for the task bell; the project bell is the permanent one.

## Constraints

- Works with several projects open: bells are keyed by project folder and task id, never one global switch.
- Nothing project-specific in the product.
- The re-arm rule listens for a `working` report, not for the card leaving the lane: a restored session shows as
  Starting… (Working lane) at launch, which would otherwise clear every task bell on each restart.

## Left to the builder

Icon drawing, exact placement in the card's last row and the projects row, tooltip wording.
