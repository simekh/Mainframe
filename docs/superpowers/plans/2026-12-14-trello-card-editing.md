# Trello card editing and moves (part 2 of 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Todo panel edits Trello cards (create, edit, comment, rank, move, archive), and Mainframe moves a task's card itself on Start, Continue, Reopen, Put back and Discard.

**Architecture:** `TrelloApi` learns to write; a new `trelloCards.ts` turns one card edit, create or move into REST calls. `TodoService` is the only caller: it runs every write of a project through one queue, then reads the list again before it answers. The renderer keeps the edits main has not answered yet and lays them over what it shows, so a change shows at once and a failure rolls back by dropping the edit.

**Tech Stack:** Electron 44, Solid 1.9, zod 4, marked 18, vitest 5, Playwright 1.64. No new packages.

**Spec:** `docs/superpowers/specs/2026-11-23-mainframe-trello-direct-design.md` §7, §9 (and §6.1, §6.4). Card #33.

## Global Constraints

- Project-agnostic: no board, list, label or tracker workflow named in code, prompts or copy. Every call names its project by folder.
- All moves by Mainframe happen only with an in-progress list set. Without one, and on agent-source projects, Start, Put back and Discard work exactly as today.
- No move resumes a session or runs a model. A failed move never stops a Start, Continue, Reopen or Discard.
- Nothing deletes a card, checklist or comment. Removing a checklist *item* deletes it, as spec §7 lists it (Trello has no archive for items).
- `TODO_CARD` and `SYNC_ANSWER` do not change: they are what agent syncs answer with. Ids of labels, checklists and items live in `LiveCard` only.
- Comments, author names and attachments are never written to disk.
- Card ids go through `cardKey()` before any REST path, and only a 24-hex id is a Trello card (old tasks hold ARI ids; other trackers' ids must never reach Trello).
- A write is never retried by itself (a 401 that refreshes the token aside): a repeated POST would comment or create twice.
- Renderer tasks use the `frontend-design:frontend-design` skill and match the panel's current look.

## Decisions made while planning

- **Conflict check compares the text, not `dateLastActivity`:** at save, main reads the card's name or description afresh and asks only when it differs from what the edit started from. Mainframe's own comments and ticks then never raise the question.
- **Discard, by hand or by itself after an hour (owner, 2026-12-14):** the card goes back only while it is still on the in-progress list.
- **Start moves the card first, then starts,** so the opening prompt can say whether it moved. A start that fails after the move puts the card back. Every Trello request now times out after 10 s (was 30 s), which bounds the wait.
- **The prompt says "Mainframe has moved the card to the in-progress list."** in place of the "mark as in progress" line, so a session that follows its `CLAUDE.md` doesn't move it again.
- **A create isn't optimistic:** the card has no id yet. The form says Adding… and keeps what was typed if it fails.
- **Rank sends the card it lands before,** not an index: the visible list leaves out open tasks' cards and, with Hide my tasks, the owner's.

## Review Focus

1. **Typed text must survive:** a description being edited when the ticket closes (Esc, another row, a sync that drops the card) or whose save fails or conflicts comes back when the ticket opens again (Task 7).
2. **A poll in flight when a write lands** answers with the old list: the change must not flicker back (Task 4 `reads again after a read that began before the write`; Task 6 overlay tests).
3. **Several quick edits** (three ticks, Alt+↓ twice) end in the order they were made, and one that fails takes back only itself (Task 4 `writes run one at a time`, Task 6).
4. **The card isn't where Mainframe thinks:** on another board after Set up again, already in progress, moved on to another list, or gone (Task 2 move tests, Task 5).
5. **A start that fails after its card moved** (agent missing, the app quitting) leaves the card on the to-do list with the reason in its ticket, and never takes the card from a task that did start (Task 5).

---

### Task 0: Check the API for real (controller)

- [ ] **Step 1:** Run the throwaway probe with the owner's Allow: JSON bodies on POST/PUT, the 16,384-character description limit, name and description trimming, repeated label add/remove, equal `pos`, the live card's shape, and whether a Bearer token downloads an uploaded attachment's preview.
- [ ] **Step 2:** Record the answers under spec §11 as "Settled while planning part 2". If previews can't be downloaded with the token, Task 7 shows attachments as links only.

### Task 1: `TrelloApi` writes

**Files:** Modify `src/main/todo/trello/trelloApi.ts`; Test `trelloApi.test.ts`

**Interfaces:**
- Produces: `get<T>(path, query?)` as today; `send<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: Record<string, unknown>): Promise<T>` (JSON body); `REQUEST_TIMEOUT_MS = 10_000`.

- [ ] **Step 1: Failing tests**
  - `sends a write's body as JSON, with the token`: PUT `/1/cards/c` `{ desc: 'a' }` → fetch got method `PUT`, `content-type: application/json`, body `{"desc":"a"}`.
  - `refreshes once on a 401 and sends the write again`.
  - `a write that times out is sent once`: fetch rejects → one call, kind `offline`.
  - `a refused write carries Trello's own words`: 400 with body `invalid value for desc` → kind `http`, message `Trello answered 400: invalid value for desc` (the body cut at 200 characters; a JSON body's `message` when it has one).
- [ ] **Step 2:** `npx vitest run src/main/todo/trello/trelloApi.test.ts` → the new ones fail.
- [ ] **Step 3:** Move `get`'s pause, 401, 429 and error handling into one private request both use.
- [ ] **Step 4:** Same command → pass. **Step 5:** Commit `Trello: the API client can write (#33)`.

### Task 2: One card's reads, edits and moves

**Files:** Create `src/main/todo/trello/trelloCards.ts`, `trelloCards.test.ts`; Modify `src/shared/types.ts`, `src/main/todo/todoSchema.ts` (`CARD_EDIT` zod schema, for IPC)

**Interfaces:**
- Produces, in `shared/types.ts`:
```ts
export interface TrelloLabel { id: string; name: string; color: string | null }   // TrelloBoardChoices.labels uses it
export interface LiveCard {
  id: string; title: string; description: string;
  labels: TrelloLabel[];
  checklists: { id: string; name: string; items: { id: string; text: string; done: boolean }[] }[];
  comments: { id: string; author: string; text: string; at: number }[];            // newest first, at most 50
  attachments: { id: string; name: string; url: string; image: boolean }[];
}
export type CardEdit =
  | { kind: 'text'; field: 'title' | 'description'; value: string; base: string; overwrite?: boolean }
  | { kind: 'label'; label: TrelloLabel; on: boolean }
  | { kind: 'tick'; itemId: string; done: boolean }
  | { kind: 'renameItem'; itemId: string; text: string }
  | { kind: 'removeItem'; itemId: string }
  | { kind: 'addItem'; checklistId: string; text: string }
  | { kind: 'addChecklist'; name: string }
  | { kind: 'comment'; text: string }
  | { kind: 'move'; listId: string }
  | { kind: 'rank'; beforeId: string | null }                                      // null: last
  | { kind: 'archive'; on: boolean };
export type CardEditResult = { kind: 'saved'; card: LiveCard | null } | { kind: 'conflict'; current: string };
export interface NewCard { title: string; description: string; at: 'top' | 'bottom' }
```
- Produces, in `trelloCards.ts` (each takes `api: Pick<TrelloApi, 'get' | 'send'>` first):
  - `readCard(api, cardId): Promise<LiveCard>`
  - `editCard(api, pick, cardId, edit): Promise<CardEditResult>`; `card` is the card read again, null for `move`, `rank` and `archive`.
  - `createCard(api, pick, card: NewCard): Promise<void>`
  - `cardToProgress(api, pick, cardId): Promise<void>`: to the top of `pick.inProgressListId`; nothing when it is there already; throws `it is on another board` when `idBoard` isn't `pick.boardId`.
  - `cardToList(api, pick, cardId, position: number, o: { onlyFromProgress: boolean }): Promise<void>`: between the cards now at `position`, `top` at 0, `bottom` past the end; nothing when the card is on the to-do list already, or with `onlyFromProgress` when it is archived or not on the in-progress list. Same board check.

- [ ] **Step 1: Failing tests** against a fake api that records calls and answers by path:
  - `readCard` maps checklists and items by `pos`, comments newest first, a label with no name with its colour, an image attachment; an answer of another shape throws kind `http`.
  - `each edit is one write`: a table of every `CardEdit` kind → method, path and body (`tick` → `PUT /1/cards/c/checkItem/i { state: 'complete' }`, `comment` → `POST /1/cards/c/actions/comments { text }`, `archive` → `PUT /1/cards/c { closed: true }`, `move` → `{ idList, pos: 'top' }`).
  - `a title or description changed in Trello since is a conflict, and nothing is written`; with `overwrite` it is written; unchanged, or already equal to `value`, it is saved.
  - `rank`: before the first → `top`; between → the middle of its neighbours' `pos`, the card itself left out; null → `bottom`; `beforeId` gone from the list → throws `The list has changed in Trello`.
  - `cardToProgress` and `cardToList`: the rows their contracts above name.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. **Step 4:** Run → pass. **Step 5:** Commit `Trello: read, edit, create and move one card (#33)`.

### Task 3: The task side of a moved card

**Files:** Modify `src/shared/types.ts` (`TaskCardRef.inProgress?: boolean`), `todoSchema.ts`, `src/main/tasks/openingPrompt.ts`, `src/main/tasks/taskService.ts`, `src/renderer/src/board/TaskCard.tsx`, `src/renderer/src/todo/FinishedList.tsx`, `app.css`; Test `openingPrompt.test.ts`, `taskService.test.ts`

**Interfaces:**
- Produces: `TaskCardRef.inProgress`: Mainframe moved the card as the task started. `TaskService.noteProblem(taskId: string, problem: string): void` (unknown task: nothing). `TaskServiceDeps.onDiscarded?: (task: TaskView) => void`, called once a task has moved to Discarded, by hand or by a round.

- [ ] **Step 1: Failing tests**
  - The prompt of a card with text and `inProgress` contains `Mainframe has moved the card to the in-progress list.` and not `mark the card as in progress`; without `inProgress` it is as today.
  - `a discard, and a round that discards, say so once`; a round that finishes a task doesn't.
  - `noteProblem shows on the task's view, running or ended, until its next launch`.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. A running task's problem is a line of its own on its card (`data-testid="task-problem"`), since its activity line shows what the session says; a Finished row shows it under its meta line.
- [ ] **Step 4:** `npx vitest run src/main/tasks` → pass. **Step 5:** Commit `Tasks: a card Mainframe moved, and why a move failed (#33)`.

### Task 4: `TodoService` edits and creates

**Files:** Modify `src/main/todo/todoService.ts`, `src/main/ipc.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/main/index.ts`; Test `todoService.test.ts`

**Interfaces:**
- Consumes: Task 2.
- Produces: `TrelloReader` becomes `TrelloAccess`: `read`, `pollMs`, and Task 2's five functions with `api` bound (`card`, `edit`, `create`, `toProgress`, `toList`). `TodoService.openCard(cardId): Promise<LiveCard>`, `editCard(cardId, edit): Promise<CardEditResult>`, `addCard(card: NewCard): Promise<void>`. `TodoView.trello: TrelloPick | null`. `MainframeApi.openCard(dir, cardId)`, `editCard(dir, cardId, edit)`, `addCard(dir, card)`; main checks `edit` with `CARD_EDIT` and refuses a card id that isn't 24 hex digits.

- [ ] **Step 1: Failing tests**
  - `writes run one at a time, in the order asked`, and one that fails doesn't stop the next.
  - `an edit answers once the list is read again`: the view with the new list comes before the edit resolves; a re-read that fails doesn't fail the edit.
  - `reads again after a read that began before the write`.
  - `a conflict reads nothing again`.
  - A table of failures → reason: offline `Can't reach Trello`; busy `Trello is busy; try again in a moment`; auth `Reconnect Trello in Settings`; notFound `The card is gone, or you can't change it in Trello`; http → its own message.
  - `an agent-source project refuses a card edit`; `a closing project refuses a write`.
- [ ] **Step 2–4:** fail, implement, pass. `putBackPaused` uses the same read-after-write. **Step 5:** Commit `Todo: edit and add Trello cards through main (#33)`.

### Task 5: The card follows its task

**Files:** Modify `src/main/todo/todoService.ts`, `src/main/ipc.ts`, `src/main/index.ts`; `e2e/fakeTrello.ts`; Test `todoService.test.ts`, `e2e/trello.e2e.ts`

**Interfaces:**
- Produces: `TodoService.reopenTask(id)`, `continueTask(id)` (what the IPC calls now; `restore` still calls `TaskService.reopen`, so a launch moves nothing), `returnDiscarded(task)` (wired to `onDiscarded`). `FakeTrello` takes writes: it changes its boards in place, so `fake.list('Doing'): number[]` gives the card numbers in order, `fake.card(number)` the card, and `failNext(method, status, body?)` fails the next request of that method only.

- [ ] **Step 1: Failing unit tests**
  - Start: moves, then starts with `card.inProgress: true`; a failed move starts without it and notes `Couldn't move the card in Trello: <reason>`; a start that fails after the move puts the card back, reads the list and throws the start's error; with the card now another task's, it isn't put back; a card that has a paused task isn't moved.
  - Continue (of a put-back, finished or discarded task, also through `startItem`) and Reopen: `toProgress` once a session runs, not when the task went to Finished or stayed busy; a failure is noted.
  - Put back: `toList` at `card.position`, no session, then marked once listed; a failure leaves it Paused with `Put back: <reason>`.
  - Discard: `toList` with `onlyFromProgress`; not when the task was continued, or the card started afresh, meanwhile; a failure is noted on the Finished row.
  - `without an in-progress list, an agent source, or a card that isn't Trello's, nothing moves` (table), and Put back runs the session as today.
- [ ] **Step 2–3:** fail, implement, pass.
- [ ] **Step 4: e2e** (`e2e/trello.e2e.ts`; `setUpTrello` takes `inProgress?: string`): `the card follows its task`: Start → `Doing` holds it on top and the prompt names the move; close, Put back → back at its old place, no new launch of the agent; Continue → `Doing`; close, Discard → its old place, with Start again. `a move Trello refuses shows on the task's card, and the task runs`.
- [ ] **Step 5:** Commit `Todo: Mainframe moves a task's Trello card itself (#33)`.

### Task 6: Edits that show at once

**Files:** Create `src/renderer/src/todo/cardEdits.ts` (pure), `cardEdits.test.ts`, `cardEditStore.ts`; Modify `TodoPanel.tsx`, `app.css`

**Interfaces:**
- Produces: `editedCard(card: LiveCard, edits: CardEdit[]): LiveCard`; `editedList(cards: TodoCard[], edits: { cardId: string; edit: CardEdit }[]): TodoCard[]`. `cardEditStore.ts`: `listedCards(dir)` (the view's cards with the pending edits), `pendingOf(dir, cardId)`, `submitEdit(dir, card: { id; title }, edit): Promise<CardEditResult | { kind: 'failed'; reason: string }>`, `toastOf(dir): { text: string; undo?: () => void; error: boolean } | null`, `dismissToast(dir)`.

- [ ] **Step 1: Failing tests**
  - `editedCard`: a row per kind; applying an edit the card already has changes nothing.
  - `editedList`: a new title shows; archived and moved cards are out; archive then unarchive leaves the card in its place; rank before a card, and last; two ranks in a row; an edit for a card not listed changes nothing.
- [ ] **Step 2–3:** fail, implement, pass. `todoItems` and the ticket read `listedCards`. The toast sits at the foot of the panel: `Archived #12` with Undo for 6 s, counted from the click; a rank, move or archive that failed says `Couldn't archive #12: <reason>` until dismissed or replaced. `role="status"`, errors `role="alert"`.
- [ ] **Step 4:** Commit `Todo panel: card edits show at once and roll back (#33)`.

### Task 7: The live ticket

**Files:** Create `src/renderer/src/todo/LiveTicket.tsx`; Modify `TicketPanel.tsx`, `TodoPanel.tsx`, `todoStore.ts` (drafts), `app.css`; Test `e2e/trello.e2e.ts`

- [ ] **Step 1: Failing e2e**
  - `the ticket edits the card in Trello`: title, description, a label, a tick, a new item, a rename, a removed item, a new checklist, a comment; each shows at once and `fake.card(12)` has it.
  - `an edit Trello refuses rolls back and says why`: `failNext('PUT', 400, 'invalid value')`, tick → unticked again, reason in the ticket; a description keeps what was typed, in its open editor.
  - `a description changed in Trello asks`: Overwrite writes; Reload shows Trello's text.
  - `a description being typed comes back when the ticket opens again`, after Esc twice (the first leaves the editor, the second closes the ticket) and after another row was opened.
  - `Archive leaves the list, and Undo brings the card back to its place`; `Move to` another list takes it off the list.
  - `offline, the ticket shows the last copy and says so`, with nothing to edit.
- [ ] **Step 2:** Implement. The ticket opens on the last synced copy, then the live card takes its place; it reads again when a sync changes the card and no edit is pending. Labels and lists come from `trelloBoardChoices` when their menu first opens. Attachments are links that open in the browser; images have a thumbnail if Task 0 allows (main fetches it, `data:` URL, never from a host other than Trello's API). Agent-source tickets stay as they are.
- [ ] **Step 3:** Run the file → pass. **Step 4:** Commit `Todo panel: the Trello ticket is live (#33)`.

### Task 8: Quick Add to Trello

**Files:** Modify `TicketPanel.tsx`, `TodoPanel.tsx`, `app.css`; Test `e2e/trello.e2e.ts`

- [ ] **Step 1: Failing e2e** `Quick Add puts a card at the top or the bottom of the Trello list, or keeps a todo in Mainframe`; `a card Trello refuses keeps what was typed and says why`.
- [ ] **Step 2:** Implement: on a connected Trello project the new ticket asks `Add to Trello` (default) or `Keep in Mainframe`, and for Trello `Top of the list` (default) or `Bottom`. With Trello picked there is no Start: the new row has it. Any other project's Quick Add is as today.
- [ ] **Step 3:** Run → pass; commit `Todo panel: Quick Add makes a Trello card (#33)`.

### Task 9: Rank by drag and keys

**Files:** Create `src/renderer/src/rowDrag.ts` (from `ProjectRail.tsx`'s `pressRow`, with scrolling at the list's edges); Modify `ProjectRail.tsx`, `TodoPanel.tsx`, `app.css`; Test `e2e/trello.e2e.ts`; `e2e/projects.e2e.ts` guards the rail

**Interfaces:**
- Produces: `createRowDrag(o: { keys(): string[]; onDrop(key: string, to: number): void; ignore: string; scroller?(): HTMLElement }): { press(e, key): void; offset(key): number; dragging(): string | null }`

- [ ] **Step 1: Failing e2e** `a card dragged, and one moved with Alt+↓, take that place in Trello`: `fake.list('To do')` has the new order, the focus stays on the row, and a click still opens the ticket; `a rank Trello refuses goes back and says why`; a todo kept in Mainframe doesn't drag, and no card lands among them.
- [ ] **Step 2:** Implement. Only Trello rows drag. A held Alt+↓ moves one step (`e.repeat` ignored), as each step is a write.
- [ ] **Step 3:** Run both files → pass; commit `Todo panel: rank Trello cards by drag and Alt+arrows (#33)`.

### Task 10: Words

**Files:** Modify `CHANGELOG.md`, `README.md` (lines 9 and 138), `PRIVACY.md` (what it reads: comments and attachments, not kept; what it changes), spec §7 and §11

- [ ] **Step 1:** Changelog, at the top under `## Unreleased`:
  `New: Edit your Trello cards in the Todo panel: add, change, comment, move, rank by drag and archive them.`
  `New: Pick an in-progress list for a Trello project, and Mainframe moves a card there when its task starts, and back on Put back or Discard.`
- [ ] **Step 2:** Commit `Docs: Trello card editing (#33)`.

### Then, per this repo's `CLAUDE.md`

`/simplify` on `main...HEAD`, `/test-cleanup`, unit tests, typecheck, e2e, record; the final whole-branch review and its fixes; `/code-review high main...HEAD`, fixes, the three suites, record; then the owner tries it.
