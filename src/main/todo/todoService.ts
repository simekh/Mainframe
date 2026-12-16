import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { editedList } from '../../shared/cardEdits';
import type { AgentName, CardEdit, CardEditResult, LiveCard, NewCard, TaskCardRef, TaskView, TodoAsk, TodoCard, TodoItemRef, TodoNote, TodoNoteDraft, TodoSource, TodoView, TrelloPick } from '../../shared/types';
import { cardKey, sameCard } from '../../shared/cardKey';
import { cheapestKnown, type AgentAdapter, type AgentInUse, type AgentSetting, type SyncAdapter, type SyncRunSpec } from '../agents/agent';
import { projectKey } from '../tasks/naming';
import type { TaskService } from '../tasks/taskService';
import { LONG_SYNC_MS, runSync, SYNC_STOPPED, SYNC_TIMEOUT_MS, type SyncStep } from './syncRun';
import { emptyTodo, loadTodo, NewerTodoError, saveTodo, type TodoRecord } from './todoFile';
import type { SyncAnswer } from './todoSchema';
import { TrelloError } from './trello/trelloApi';

const TODO_FILE = 'todo.json';
const UNASKED = "The sync run answered something Mainframe didn't ask for";
const PUT_BACK_FAILED = 'Put back: the card is not on the to-do list';
const NOT_MOVED = "Couldn't move the card in Trello";
const LIST_GONE = 'This list is gone or you no longer have access. Set up again to pick another.';
const OFFLINE = 'Offline; showing the last copy';
const TRELLO_BUSY = 'Trello is busy; retrying';
const RECONNECT = 'Reconnect Trello in Settings';
const NOT_TRELLO = "This project doesn't read its list from Trello";

/** Why a call on one card failed, as its ticket or its task's card says it. */
function cardProblem(err: unknown): string {
  const kind = err instanceof TrelloError ? err.kind : null;
  if (kind === 'offline') return "Can't reach Trello";
  if (kind === 'busy') return 'Trello is busy; try again in a moment';
  if (kind === 'auth') return RECONNECT;
  if (kind === 'notFound') return 'Gone from Trello, or not yours to change';
  return err instanceof Error ? err.message : String(err);
}

/** A card's id as Trello's own calls take it; null for another tracker's, which must never reach them. */
function trelloId(id: string): string | null {
  const key = cardKey(id);
  return /^[0-9a-f]{24}$/i.test(key) ? key : null;
}

/** A card's description, then each checklist with its ticked and unticked items: empty when it has neither. */
const cardText = ({ description, checklists }: Pick<TodoCard, 'description' | 'checklists'>): string =>
  [
    description.trim(),
    ...checklists.map((c) => [`Checklist: ${c.name}`, ...c.items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`)].join('\n')),
  ]
    .filter(Boolean)
    .join('\n\n');

/** Reads and changes a picked Trello list directly, for every Trello project. The card calls are `trelloCards`'. */
export interface TrelloAccess {
  read(pick: TrelloPick): Promise<{ source: TodoSource; cards: TodoCard[] }>;
  /** How often the panel polls the list now. */
  pollMs(): number;
  card(cardId: string): Promise<LiveCard>;
  edit(pick: TrelloPick, cardId: string, edit: CardEdit): Promise<CardEditResult>;
  create(pick: TrelloPick, card: NewCard): Promise<void>;
  toProgress(pick: TrelloPick, cardId: string): Promise<void>;
  toList(pick: TrelloPick, cardId: string, position: number, o: { onlyFromProgress: boolean }): Promise<void>;
}

export interface TodoServiceDeps {
  projectDir: string;
  dataDir: string;
  /** What an agent's sync guard may run: a real program path; null when no node was found. */
  nodeBin: string | null;
  env: Record<string, string>;
  /** The agent the next sync runs on: asked at each sync, so a change in Settings takes effect at the next one. */
  agent(): AgentInUse;
  /** Saves an agent's setting for every project, so the next `agent()` has it. */
  saveAgentSetting(name: AgentName, patch: Partial<AgentSetting>): void;
  tasks: Pick<TaskService, 'start' | 'list' | 'hasTaskFor' | 'reopen' | 'continueTask' | 'putBackCard' | 'markPutBack' | 'returnToBoard' | 'whilePuttingBack' | 'noteProblem'>;
  onChange(view: TodoView): void;
  run?: typeof runSync;
  newId?: () => string;
  now?: () => number;
  warn?: (msg: string) => void;
  /** Calls `fn` after `ms`; the function it returns cancels that. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  trello: TrelloAccess;
}

export type SyncOutcome = { cards: number } | { ask: TodoAsk['kind'] } | { error: string };

/** The sync run that is under way. Whatever a run answers after it stopped being this one is ignored. */
interface Running {
  outcome: Promise<SyncOutcome>;
  settle(outcome: SyncOutcome): void;
  /** Replaced once the run starts, when it had to wait for `prepare`. */
  cancel: () => void;
  /** Whether it has gone on past LONG_SYNC_MS and the owner has not said to keep going. */
  long: boolean;
  stopTimer(): void;
}

/** One project's to-do list: the synced cards, the owner's notes, and the sync run that fills the cards. */
export class TodoService {
  private readonly dir: string;
  private readonly file: string;
  private readonly newId: () => string;
  private readonly now: () => number;
  /** Why the file is not used, when a newer Mainframe wrote it: this one then neither syncs nor saves. */
  private readonly newer: string | null = null;
  private record: TodoRecord;
  private running: Running | null = null;
  /** Once the project's close or the app's quit has begun, for good: no sync starts after it. */
  private closed = false;
  // What the sync last said: not kept in the file, so a restart starts without them.
  private ask: TodoAsk | null = null;
  /** The agent whose sync asked about tools or a model: the names in that ask are its own. Set with every such ask. */
  private askedBy: AgentName | null = null;
  private error: string | null = null;
  private notice: string | null = null;
  /** The Trello read under way; `shown` while a sync that is not quiet waits on it. */
  private reading: { outcome: Promise<SyncOutcome>; shown: boolean } | null = null;
  /** Bumped when the source changes or the project closes: a Trello read begun before then is dropped. */
  private generation = 0;
  /** Settles once every write to Trello asked for so far has: the next waits for it, so they land in the order made. */
  private writes: Promise<unknown> = Promise.resolve();
  /** The starts of a card under way: each reads its card, and may move it, first. */
  private readonly moving = new Set<Promise<TaskView>>();

  constructor(private readonly deps: TodoServiceDeps) {
    this.newId = deps.newId ?? randomUUID;
    this.now = deps.now ?? Date.now;
    this.dir = join(deps.dataDir, 'todo', projectKey(deps.projectDir));
    this.file = join(this.dir, TODO_FILE);
    try {
      this.record = loadTodo(this.file, this.now(), deps.warn ?? console.warn);
    } catch (err) {
      if (!(err instanceof NewerTodoError)) throw err;
      this.record = emptyTodo();
      this.newer = this.error = err.message;
    }
  }

  view(): TodoView {
    const { source, syncedAt, cards, notes, readTools, pickedList, trello } = this.record;
    return {
      source: source ?? null,
      syncedAt: syncedAt ?? null,
      cards,
      notes,
      syncing: this.running !== null || this.reading?.shown === true,
      longSync: this.running?.long ?? false,
      error: this.error,
      ask: this.ask,
      setUp: readTools !== undefined || pickedList !== undefined || trello !== undefined,
      trello: trello ?? null,
      pollMs: trello ? this.deps.trello.pollMs() : null,
      notice: this.notice,
    };
  }

  /**
   * Reads the list: a picked Trello list directly, else with a background run. A call while one runs gets that run's
   * outcome. A quiet one (a poll) shows no syncing. Tools confirmed on another agent are not this one's names, so the
   * run finds the connector again.
   */
  sync(opts: { quiet?: boolean } = {}): Promise<SyncOutcome> {
    if (this.closed) return Promise.reject(new Error('The project is closing'));
    if (this.running) return this.running.outcome;
    if (this.newer) return Promise.reject(new Error(this.newer));
    if (this.record.trello) return this.readTrello(this.record.trello, opts.quiet ?? false);
    const agent = this.deps.agent();
    const { readTools, pickedList } = this.record;
    const confirmed = readTools !== undefined && (readTools.agent ?? 'claude') === agent.adapter.name;
    const step: SyncStep = confirmed ? { kind: 'read', list: pickedList ?? null } : { kind: 'discover' };
    const { models } = agent.adapter.sync;
    return models ? this.withModel(agent, models, step) : this.launch(agent, step);
  }

  /** Keeps the model the sync asked about as the one it runs on, in settings.json, then syncs. */
  async pickModel(id: string): Promise<SyncOutcome> {
    if (this.ask?.kind !== 'model' || !this.ask.models.some((m) => m.id === id)) throw new Error('No such model; sync again');
    this.deps.saveAgentSetting(this.askedBy!, { syncModel: id });
    return this.sync();
  }

  /** Keeps the tools the sync asked about as the ones it may read with, then syncs. */
  async confirmTools(): Promise<SyncOutcome> {
    if (this.ask?.kind !== 'tools') throw new Error('Nothing to allow; sync again');
    const { connector, tools } = this.ask;
    this.save({ ...this.record, readTools: { connector, tools, agent: this.askedBy! } });
    return this.sync();
  }

  /** Keeps the list the sync asked about as the one to read, then syncs. */
  async pickList(index: number): Promise<SyncOutcome> {
    const list = this.ask?.kind === 'lists' ? this.ask.lists[index] : undefined;
    if (!list) throw new Error('No such list; sync again');
    this.save({ ...this.record, pickedList: list });
    return this.sync();
  }

  /** Forgets the confirmed tools, the picked list and the Trello pick, so the next sync begins again. The cards and notes stay. */
  resetSource(): void {
    this.replaceSource({});
  }

  /** Reads `pick` directly from now on, in place of the agent's tools and list, then syncs. */
  async useTrello(pick: TrelloPick): Promise<SyncOutcome> {
    this.replaceSource({ trello: pick });
    return this.sync();
  }

  private replaceSource(next: Pick<TodoRecord, 'trello'>): void {
    this.cancel();
    this.dropRead();
    const { readTools, pickedList, trello, ...kept } = this.record;
    this.save({ ...kept, ...next });
    this.ask = this.error = this.notice = null;
    this.changed();
  }

  /** A card of the Trello list as it is now, for its ticket. */
  async openCard(cardId: string): Promise<LiveCard> {
    this.pickToWrite();
    return this.deps.trello.card(this.idToWrite(cardId)).catch((err: unknown) => {
      throw new Error(cardProblem(err));
    });
  }

  /** Makes one change to a card, and answers once the list has been read again; a conflict changes nothing. */
  async editCard(cardId: string, edit: CardEdit): Promise<CardEditResult> {
    const pick = this.pickToWrite();
    const id = this.idToWrite(cardId);
    const result = await this.write(() => this.deps.trello.edit(pick, id, edit));
    if (result.kind === 'saved' && !('cards' in (await this.readAgain()))) this.showMade(id, edit, result.card);
    return result;
  }

  /** Makes an edit Trello has on the last copy of the list, which couldn't be read again: a start takes its card from there. */
  private showMade(cardId: string, edit: CardEdit, live: LiveCard | null): void {
    if (this.closed || !this.record.trello) return;
    const checklists = live?.checklists.map(({ name, items }) => ({ name, items: items.map(({ text, done }) => ({ text, done })) }));
    const cards = editedList(this.record.cards, [{ cardId, edit }]);
    this.save({ ...this.record, cards: checklists ? cards.map((c) => (c.id === cardId ? { ...c, checklists } : c)) : cards });
    this.changed();
  }

  /** Adds a card to the Trello list, and answers once the list has been read again. */
  async addCard(card: NewCard): Promise<void> {
    const pick = this.pickToWrite();
    await this.write(() => this.deps.trello.create(pick, card));
    await this.readAgain();
  }

  /**
   * Runs a card tool's read or change of the project's Trello board, with the pick it is on. A change waits its turn
   * after the changes asked for before it, as the panel's do, and the list is read again after it.
   */
  async onBoard<T>(run: (pick: TrelloPick) => Promise<T>, o: { write: boolean }): Promise<T> {
    const pick = this.pickToWrite();
    if (!o.write) {
      return run(pick).catch((err: unknown) => {
        throw new Error(cardProblem(err));
      });
    }
    const result = await this.write(() => run(pick));
    void this.readAgain();
    return result;
  }

  /** The Trello id of a task's card, for its card tools: null on a project that doesn't read its list from Trello, and for another tracker's card. */
  trelloCardOf(card: Pick<TaskCardRef, 'id'> | null): string | null {
    return this.record.trello && card ? trelloId(card.id) : null;
  }

  private pickToWrite(): TrelloPick {
    if (this.closed) throw new Error('The project is closing');
    if (!this.record.trello) throw new Error(NOT_TRELLO);
    return this.record.trello;
  }

  private idToWrite(cardId: string): string {
    const id = trelloId(cardId);
    if (!id) throw new Error(`No Trello card ${cardId}`);
    return id;
  }

  /** Runs a write once those asked for before it have settled; one that fails says why in plain words. */
  private write<T>(run: () => Promise<T>): Promise<T> {
    const done = this.writes.then(run).catch((err: unknown) => {
      throw new Error(cardProblem(err));
    });
    this.writes = done.catch(() => {});
    return done;
  }

  /** Once the writes asked for have settled, and the starts whose card has moved, which may move it back: a quit waits for it. */
  async settled(): Promise<void> {
    await Promise.allSettled(this.moving);
    await this.writes;
  }

  /**
   * Reads the list again after a change to it, once a run or read already under way has ended: that one may have read
   * it before the change. Its outcome; a project that is closing, or whose file is a newer Mainframe's, gives an error.
   * So does one that has left Trello meanwhile, unless `byAgent`: an agent's run costs the owner, so none starts unasked.
   */
  private async readAgain(byAgent = false): Promise<SyncOutcome> {
    await (this.running?.outcome ?? this.reading?.outcome);
    if (!byAgent && !this.record.trello) return { error: NOT_TRELLO };
    return this.sync({ quiet: true }).catch((err: Error) => ({ error: err.message }));
  }

  saveNote(note: TodoNoteDraft): TodoNote {
    this.writable();
    const title = note.title.trim();
    if (!title) throw new Error('A todo needs a title');
    const { notes } = this.record;
    // An edit from the panel names no task: the note keeps the one it has.
    const taskId = note.taskId ?? notes.find((n) => n.id === note.id)?.taskId;
    const saved: TodoNote = { id: note.id ?? this.newId(), title, text: note.text, ...(taskId !== undefined && { taskId }) };
    if (note.id === undefined) {
      this.save({ ...this.record, notes: [...notes, saved] });
    } else {
      if (!notes.some((n) => n.id === note.id)) throw new Error(`No todo ${note.id}`);
      this.save({ ...this.record, notes: notes.map((n) => (n.id === note.id ? saved : n)) });
    }
    this.changed();
    return saved;
  }

  /** Deletes a note; a put-back task's note sends its task back to Paused on the board, so it never goes missing. */
  deleteNote(id: string): void {
    this.writable();
    const note = this.record.notes.find((n) => n.id === id);
    if (!note) return;
    if (note.taskId !== undefined) this.deps.tasks.returnToBoard(note.taskId);
    this.removeNote(id);
  }

  /**
   * With each change to the project's tasks: a put-back task's note lasts only while its task is put back. Once a round
   * finishes it, or a Continue or a Reopen brings it back to the board, the Finished tab or the board shows it, and the
   * note goes. A task the list doesn't show keeps its note. Never throws: a failure only warns.
   */
  tasksChanged(tasks: TaskView[]): void {
    const moved = new Set(tasks.filter((t) => t.place !== 'putBack').map((t) => t.id));
    const notes = this.record.notes.filter((n) => n.taskId === undefined || !moved.has(n.taskId));
    if (notes.length === this.record.notes.length) return;
    try {
      this.save({ ...this.record, notes });
      this.changed();
    } catch (err) {
      (this.deps.warn ?? console.warn)(`Could not drop the notes of tasks no longer put back: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private removeNote(id: string): void {
    this.save({ ...this.record, notes: this.record.notes.filter((n) => n.id !== id) });
    this.changed();
  }

  /** Reopens a task, and moves its card to in progress. */
  async reopenTask(taskId: string): Promise<TaskView> {
    return this.cardFollows(await this.deps.tasks.reopen(taskId));
  }

  /** Continues a put-back, finished or discarded task, and moves its card to in progress. */
  async continueTask(taskId: string): Promise<TaskView> {
    return this.cardFollows(await this.deps.tasks.continueTask(taskId));
  }

  /** Moves the card of a task whose session has just been started again. The session doesn't wait for it. */
  private cardFollows(task: TaskView): TaskView {
    const move = this.movable(task.card);
    if (move && task.session) {
      this.moveFor(task.id, () => this.deps.trello.toProgress(move.pick, move.id));
    }
    return task;
  }

  /**
   * As a task moves to Discarded, by hand or by a round: its card goes back to the to-do list, while it is still in
   * progress and no task has taken it up again.
   */
  returnDiscarded({ id, card }: TaskView): void {
    const move = this.movable(card);
    if (!move) return;
    this.moveFor(id, async () => {
      if (!this.deps.tasks.hasTaskFor(move.id)) await this.deps.trello.toList(move.pick, move.id, card!.position, { onlyFromProgress: true });
    });
  }

  /** Moves a task's card without keeping the task waiting; a move that fails says why on the task. */
  private moveFor(taskId: string, run: () => Promise<void>): void {
    this.write(run).then(
      () => this.readAgain(),
      (err: Error) => this.deps.tasks.noteProblem(taskId, `${NOT_MOVED}: ${err.message}`),
    );
  }

  /** A card Mainframe moves itself, with the pick to move it by: a Trello card, with an in-progress list set. Null for any other. */
  private movable(card: Pick<TaskCardRef, 'id'> | null): { pick: TrelloPick; id: string } | null {
    const pick = this.record.trello;
    const id = card && trelloId(card.id);
    return pick?.inProgressListId && id ? { pick, id } : null;
  }

  /** The card's one task, discarded ones aside. */
  private taskOfCard(cardId: string): TaskView | undefined {
    return this.deps.tasks.list().find((t) => t.card && sameCard(t.card.id, cardId) && t.place !== 'discarded');
  }

  /**
   * Takes a Paused task off the board and back onto the to-do list, keeping its branch. A note's task comes back as a
   * note linked to it. A card's task has its card moved back, by Mainframe where it moves cards itself and else by the
   * task's own agent, then the list is synced: the task is put back once the card is on it, and stays Paused with Put
   * back's failure line when it is not. A session that errs gives Put back up. A Put back that fails says why on the
   * task's card while it is still Paused.
   */
  async putBack(taskId: string): Promise<void> {
    const task = this.viewOf(taskId);
    if (!task) throw new Error(`Unknown task ${taskId}`);
    if (task.place !== null) throw new Error(`Task ${task.title} is not paused on the board, so it cannot be put back`);
    if (task.session !== null || task.closedAt === null) throw new Error(`Close ${task.title} before putting it back`);
    // A second Put back meanwhile is refused here, before it can touch the task.
    await this.deps.tasks.whilePuttingBack(taskId, async () => {
      try {
        await this.putBackPaused(task);
      } catch (err) {
        // Paused, or marked put back without its note: back on the board with the reason.
        this.returnIfPaused(taskId, `Put back: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    });
  }

  /** Back on the board with Put back's failure line, unless the task runs again: its session must not carry the line. */
  private returnIfPaused(taskId: string, problem: string): void {
    const now = this.viewOf(taskId);
    if (now && now.session === null && now.closedAt !== null) this.deps.tasks.returnToBoard(taskId, problem);
  }

  private async putBackPaused(task: TaskView): Promise<void> {
    const { id: taskId, card } = task;
    if (!card) {
      this.writable();
      // Marked first: a task the service won't move (a reopen or a round got to it) gets no note.
      if (!this.deps.tasks.markPutBack(taskId)) throw new Error(`Close ${task.title} before putting it back`);
      // Without its note the task could be found nowhere: a failed write returns it to the board, in `putBack`.
      this.saveNote({ title: task.title, text: task.description, taskId });
      return;
    }

    const move = this.movable(card);
    if (move) {
      await this.write(() => this.deps.trello.toList(move.pick, move.id, card.position, { onlyFromProgress: false }));
    } else if (!(await this.deps.tasks.putBackCard(taskId))) {
      // An error leaves an ordinary task on the board, which the owner deals with: no sync, no move.
      return;
    }
    const outcome = await this.readAgain(move === null);
    const listed = 'cards' in outcome && this.record.cards.some((c) => sameCard(c.id, card.id));
    if (listed) this.deps.tasks.markPutBack(taskId);
    else this.returnIfPaused(taskId, PUT_BACK_FAILED);
  }

  /**
   * Starts a task from a card or a note. A card is found by its id, or when none has that id, by its number as the
   * list shows it, with or without a leading #: a card whose id matches comes before one whose number does. A card
   * marked for the owner starts only with `ownersCard`, which only the ticket's Start anyway sets: the manager's tools
   * never do. A note leaves the list once its task has started. A card whose task was put back or finished, and a
   * put-back task's note, continue that task instead.
   *
   * Where Mainframe moves cards itself, the card is in progress before its task starts, so the session is told so.
   */
  async startItem(item: TodoItemRef, opts: { noQuestions: boolean; brief?: string; ownersCard?: boolean }): Promise<TaskView> {
    if (item.kind === 'card') {
      const { source, cards } = this.record;
      const bare = (s: string) => s.replace(/^#/, '');
      // An agent sync's ARI id, which the manager may still name, finds the bare-id card the direct read gives.
      const key = cardKey(item.id);
      let position = cards.findIndex((c) => cardKey(c.id) === key);
      if (position < 0) position = cards.findIndex((c) => c.number !== null && bare(c.number) === bare(item.id));
      if (position < 0 || !source) throw new Error(`No card ${item.id} in the synced list; sync it again`);
      const card = cards[position];
      if (card.forOwner && !opts.ownersCard) {
        throw new Error(`${card.number ?? card.title} is marked as the owner's; the owner starts it from its ticket with Start anyway`);
      }
      const own = this.taskOfCard(card.id);
      if (own?.place === 'putBack' || own?.place === 'finished') return this.continueTask(own.id);
      const start = (fresh: LiveCard | null, inProgress: boolean) =>
        this.deps.tasks.start({
          title: fresh?.title ?? card.title,
          description: opts.brief ?? '',
          noQuestions: opts.noQuestions,
          card: {
            sourceKind: source.kind,
            id: card.id,
            number: card.number,
            url: card.url,
            labels: card.labels,
            position,
            urgent: card.urgent,
            // Read directly, the card is in no connector the session may have: its prompts carry its text.
            ...(this.record.trello && { text: cardText(fresh ?? card) }),
            ...(inProgress && { inProgress }),
          },
        });
      // A start the card's own task will refuse reads and moves nothing.
      if (own) return start(null, false);
      const begin = async () => {
        const fresh = await this.liveCard(card.id);
        const move = this.movable(card);
        return move ? this.startInProgress(move, position, (inProgress) => start(fresh, inProgress)) : start(fresh, false);
      };
      const starting = begin().finally(() => this.moving.delete(starting));
      this.moving.add(starting);
      return starting;
    }

    this.writable();
    const note = this.record.notes.find((n) => n.id === item.id);
    if (!note) throw new Error(`No todo ${item.id}`);
    if (note.taskId !== undefined) {
      const task = await this.continueTask(note.taskId);
      // A Continue that started nothing (the task is busy) keeps the note, the task's only way back.
      if (task.place === null) this.removeNote(note.id);
      return task;
    }
    const task = await this.deps.tasks.start({ title: note.title, description: note.text, noQuestions: opts.noQuestions });
    this.removeNote(note.id);
    return task;
  }

  /**
   * A Trello card as it is now, for its task's brief, once the changes on their way have landed (a draft Start saved,
   * say); null for another tracker's card, and when Trello can't be read: the synced copy stands in.
   */
  private async liveCard(cardId: string): Promise<LiveCard | null> {
    const id = this.record.trello ? trelloId(cardId) : null;
    return id ? this.write(() => this.deps.trello.card(id)).catch(() => null) : null;
  }

  /** Moves a card to the in-progress list, then starts its task. One that can't be moved starts all the same; one whose start fails goes back. */
  private async startInProgress(
    { pick, id }: { pick: TrelloPick; id: string },
    position: number,
    start: (inProgress: boolean) => Promise<TaskView>,
  ): Promise<TaskView> {
    const problem = await this.write(() => this.deps.trello.toProgress(pick, id)).then(
      () => null,
      (err: Error) => err.message,
    );
    if (problem !== null) {
      const task = await start(false);
      this.deps.tasks.noteProblem(task.id, `${NOT_MOVED}: ${problem}`);
      return task;
    }
    try {
      const task = await start(true);
      void this.readAgain();
      return task;
    } catch (err) {
      // Another start may have taken the card meanwhile: it is that task's now.
      if (!this.deps.tasks.hasTaskFor(id)) {
        await this.write(() => this.deps.trello.toList(pick, id, position, { onlyFromProgress: true })).catch((moveErr: Error) =>
          (this.deps.warn ?? console.warn)(`Could not move the card of a task that did not start back to the to-do list: ${moveErr.message}`),
        );
        await this.readAgain();
      }
      throw err;
    }
  }

  /** The owner chose to go on past the long-sync line: it stays hidden for the rest of this run. */
  keepSyncing(): void {
    if (!this.running?.long) return;
    this.running.long = false;
    this.changed();
  }

  /** Stops a running sync: its callers get the stopped outcome, the view shows no error, and nothing the run answers is kept. */
  cancel(): void {
    const running = this.running;
    if (!running) return;
    running.cancel();
    this.end(running, () => ({ error: SYNC_STOPPED }));
  }

  /** As the project's close or the app's quit begins: stops a running sync as `cancel` does, and refuses every later one. */
  close(): void {
    this.closed = true;
    this.cancel();
    this.dropRead();
  }

  /** Drops the Trello read under way: its callers get the stopped outcome, and nothing it reads is kept. */
  private dropRead(): void {
    this.generation++;
    this.reading = null;
  }

  /** Reads `pick` from Trello. A call while a read runs joins it; one that is not quiet shows it as syncing. */
  private readTrello(pick: TrelloPick, quiet: boolean): Promise<SyncOutcome> {
    if (this.reading) {
      if (!quiet && !this.reading.shown) {
        this.reading.shown = true;
        this.changed();
      }
      return this.reading.outcome;
    }
    const { generation } = this;
    const finish = (outcome: () => SyncOutcome): SyncOutcome => {
      if (generation !== this.generation) return { error: SYNC_STOPPED };
      this.reading = null;
      let result: SyncOutcome;
      try {
        result = outcome();
      } catch (err) {
        result = this.refuse((err as Error).message);
      }
      this.changed();
      return result;
    };
    const outcome = this.deps.trello.read(pick).then(
      ({ source, cards }) =>
        finish(() => {
          const syncedAt = this.now();
          // An unchanged list rewrites nothing: only the time it was read moves, in memory.
          if (JSON.stringify({ source, cards }) === JSON.stringify({ source: this.record.source, cards: this.record.cards })) {
            this.record = { ...this.record, syncedAt };
          } else {
            this.save({ ...this.record, source, cards, syncedAt });
          }
          this.returnPutBacksOffList(new Set(cards.map((c) => cardKey(c.id))));
          this.error = this.notice = null;
          return { cards: cards.length };
        }),
      (err: unknown) => finish(() => this.trelloFailed(err)),
    );
    this.reading = { outcome, shown: !quiet };
    if (!quiet) this.changed();
    return outcome;
  }

  /** What a failed Trello read shows: an error, a notice over the last copy, or nothing (Reconnect is the connection's). */
  private trelloFailed(err: unknown): SyncOutcome {
    this.error = this.notice = null;
    const kind = err instanceof TrelloError ? err.kind : 'http';
    if (kind === 'auth') return { error: RECONNECT };
    if (kind === 'notFound') return this.refuse(LIST_GONE);
    if (kind === 'offline' || kind === 'busy') {
      this.notice = kind === 'offline' ? OFFLINE : TRELLO_BUSY;
      return { error: this.notice };
    }
    return this.refuse(err instanceof Error ? err.message : String(err));
  }

  /**
   * Lists the agent's models before the run, and asks the owner for one when the saved model is not among them (none
   * saved yet, or its provider since removed). While it lists, the sync counts as running: a second Sync joins it and
   * Stop ends it.
   */
  private withModel(agent: AgentInUse, list: NonNullable<SyncAdapter['models']>, step: SyncStep): Promise<SyncOutcome> {
    const { adapter, bin, setting } = agent;
    const listing = this.begin(() => {});

    list({ bin, dir: this.dir, env: this.deps.env }).then(
      (models) => {
        if (this.running !== listing) return;
        if (models.some((m) => m.id === setting.syncModel)) {
          this.running = null;
          void this.launch(agent, step).then(listing.settle);
          return;
        }
        this.end(listing, () => {
          this.ask = { kind: 'model', models, suggested: cheapestKnown(models) };
          this.askedBy = adapter.name;
          return { ask: 'model' };
        });
      },
      (err: Error) => this.end(listing, () => this.refuse(err.message)),
    );
    return listing.outcome;
  }

  /** Makes a run the sync in progress, with no ask or error shown; its outcome settles when `end` ends it. */
  private begin(cancel: () => void): Running {
    let settle!: Running['settle'];
    const outcome = new Promise<SyncOutcome>((resolve) => (settle = resolve));
    const running: Running = { outcome, settle, cancel, long: false, stopTimer: () => {} };
    this.running = running;
    this.ask = this.error = null;
    this.changed();
    return running;
  }

  private launch({ adapter, bin, setting }: AgentInUse, step: SyncStep): Promise<SyncOutcome> {
    const { nodeBin, projectDir, env } = this.deps;
    const tools = step.kind === 'read' ? (this.record.readTools?.tools ?? []) : [];
    let prepared: SyncRunSpec | Promise<SyncRunSpec>;
    try {
      prepared = adapter.sync.prepare({ bin, nodeBin, dir: this.dir, projectDir, env, step, tools, setting });
    } catch (err) {
      // Said in the view, as a run that fails is: Sync is pressed from the panel, which only logs a call main refuses.
      this.ask = null;
      const refused = this.refuse((err as Error).message);
      this.changed();
      return Promise.resolve(refused);
    }
    if (!(prepared instanceof Promise)) return this.startRun(adapter, bin, step, tools, prepared);

    // A prepare that asks the agent first: the sync counts as running meanwhile, as while models are listed.
    const preparing = this.begin(() => {});
    prepared.then(
      (spec) => {
        if (this.running !== preparing) return;
        try {
          void this.startRun(adapter, bin, step, tools, spec, preparing);
        } catch (err) {
          this.end(preparing, () => this.refuse((err as Error).message));
        }
      },
      (err: Error) => this.end(preparing, () => this.refuse(err.message)),
    );
    return preparing.outcome;
  }

  /** Starts the run `spec` describes as the sync in progress: `waiting` when it already counts as running, else a new one. */
  private startRun(adapter: AgentAdapter, bin: string, step: SyncStep, tools: string[], spec: SyncRunSpec, waiting?: Running): Promise<SyncOutcome> {
    const { env } = this.deps;
    const { done, cancel } = (this.deps.run ?? runSync)({ ...spec, input: adapter.sync.prompt(step), timeoutMs: SYNC_TIMEOUT_MS });

    const setTimer = this.deps.setTimer ?? ((fn, ms) => {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    });
    const running = waiting ?? this.begin(cancel);
    if (waiting) waiting.cancel = cancel;
    running.stopTimer = setTimer(() => {
      if (this.running !== running) return;
      running.long = true;
      this.changed();
    }, LONG_SYNC_MS);

    done.then(
      (stdout) => {
        adapter.sync.afterRun({ bin, dir: this.dir, env, stdout });
        this.end(running, () => this.apply(adapter, step, adapter.sync.readAnswer(stdout, tools)));
      },
      (err: Error & { stdout?: string }) => {
        // A stopped run still had what it printed until then.
        if (err.stdout !== undefined) adapter.sync.afterRun({ bin, dir: this.dir, env, stdout: err.stdout });
        this.end(running, () => this.refuse(err.message));
      },
    );
    return running.outcome;
  }

  /** Ends `running` with what `compute` makes of its answer, unless it was stopped or replaced meanwhile. */
  private end(running: Running, compute: () => SyncOutcome): void {
    if (this.running !== running) return;
    running.stopTimer();
    this.running = null;
    let outcome: SyncOutcome;
    try {
      outcome = compute();
    } catch (err) {
      outcome = this.refuse((err as Error).message);
    }
    this.changed();
    running.settle(outcome);
  }

  /** What the answer of `adapter`'s run for `step` changes: the cards, an ask for the owner, or an error. */
  private apply(adapter: AgentAdapter, step: SyncStep, answer: SyncAnswer): SyncOutcome {
    if (answer.kind === 'none') {
      const message = answer.message ?? 'The sync run found nothing to read, and did not say why';
      const { noConnector } = adapter.sync.words;
      return this.refuse(step.kind === 'discover' && noConnector !== '' ? `${message} ${noConnector}` : message);
    }

    if (step.kind === 'discover') {
      const { connector, readTools } = answer;
      if (answer.kind !== 'tools' || !connector || !readTools?.length) return this.refuse(UNASKED);
      const notTools = readTools.filter((name) => !adapter.sync.isToolName(name));
      if (notTools.length > 0) return this.refuse(`The sync named tools that aren't a connector's: ${notTools.join(', ')}`);
      this.ask = { kind: 'tools', connector, tools: readTools };
      this.askedBy = adapter.name;
      return { ask: 'tools' };
    }

    if (answer.kind === 'lists' && answer.lists?.length) {
      this.ask = { kind: 'lists', lists: answer.lists };
      return { ask: 'lists' };
    }
    const { source, cards } = answer;
    if (answer.kind !== 'cards' || !source || !cards) return this.refuse(UNASKED);
    // The panel keys a row by its card's id, and a task's card guard matches by it.
    if (cards.some((c) => c.id.trim() === '')) return this.refuse('The sync gave a card no id; sync again');
    const seen = new Set<string>();
    for (const { id } of cards) {
      const key = cardKey(id);
      if (seen.has(key)) return this.refuse(`The sync gave two cards the id ${id}; sync again`);
      seen.add(key);
    }
    this.save({ ...this.record, source, cards, syncedAt: this.now() });
    this.returnPutBacksOffList(seen);
    return { cards: cards.length };
  }

  /** A put-back task is seen only through its card: once the card is off the list (`listed`, by `cardKey`), the task goes back to the board. */
  private returnPutBacksOffList(listed: Set<string>): void {
    for (const task of this.deps.tasks.list()) {
      if (task.place === 'putBack' && task.card && !listed.has(cardKey(task.card.id))) this.deps.tasks.returnToBoard(task.id);
    }
  }

  private viewOf(taskId: string): TaskView | undefined {
    return this.deps.tasks.list().find((t) => t.id === taskId);
  }

  private refuse(error: string): { error: string } {
    this.error = error;
    return { error };
  }

  private writable(): void {
    if (this.newer) throw new Error(this.newer);
  }

  /** Writes the file first, so that what the service holds is never ahead of it. */
  private save(next: TodoRecord): void {
    this.writable();
    saveTodo(this.file, next);
    this.record = next;
  }

  private changed(): void {
    this.deps.onChange(this.view());
  }
}
