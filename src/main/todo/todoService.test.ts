import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentName, CardEdit, CardEditResult, LiveCard, SyncModel, TaskCardRef, TaskView, TodoCard, TodoListRef, TodoSource, TrelloPick } from '../../shared/types';
import type { AgentInUse, AgentSetting } from '../agents/agent';
import { ADAPTERS } from '../agents/adapters';
import { syncArgv, syncSettings } from '../agents/claudeSync';
import { projectKey } from '../tasks/naming';
import type { TaskService } from '../tasks/taskService';
import { NODE } from '../testing/lookups';
import { SYNC_STOPPED, SYNC_TIMEOUT_MS, syncPrompt, type runSync, type SyncStep } from './syncRun';
import { TodoService, type TodoServiceDeps } from './todoService';
import { TrelloError } from './trello/trelloApi';

const prompt = (step: SyncStep) => syncPrompt(step, ADAPTERS.claude.sync.words);
const CLAUDE: AgentInUse = { adapter: ADAPTERS.claude, bin: 'claude', setting: {} };

const cleanup: string[] = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = { PATH: '/usr/bin', HOME: '/home/owner' };
const NOW = 1_700_000_000_000;

const SOURCE: TodoSource = { kind: 'Tracker', board: 'Sprint', list: 'To do', url: 'https://tracker.example/b/sprint' };
const card = (id: string, over: Partial<TodoCard> = {}): TodoCard => ({
  id,
  number: `#${id}`,
  title: `Card ${id}`,
  description: `About ${id}`,
  labels: [],
  checklists: [],
  url: `https://tracker.example/c/${id}`,
  forOwner: false,
  urgent: false,
  ...over,
});
const CARDS = [card('c1', { labels: ['bug'], urgent: true }), card('c2')];

const TOOLS = ['mcp__tracker__get_list', 'mcp__tracker__get_card'];
const TOOLS_ANSWER = { kind: 'tools', connector: 'Tracker', readTools: TOOLS };
const CARDS_ANSWER = { kind: 'cards', source: SOURCE, cards: CARDS };
const DOING: TodoListRef = { name: 'Doing', board: 'Sprint', url: 'https://tracker.example/l/doing' };
const BACKLOG: TodoListRef = { name: 'Backlog', board: 'Sprint', url: null };
const LISTS_ANSWER = { kind: 'lists', lists: [BACKLOG, DOING] };

const TASK = { id: 'task-1', title: 'Card c1' } as TaskView;

/** The `-p` JSON that `claude` prints for a run that answered. */
const printed = (structured: unknown) =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: structured });

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A call of the fake `run`: the test settles it when it wants the run to end. */
interface Call {
  options: Parameters<typeof runSync>[0];
  cancelled: boolean;
  answer(structured: unknown): void;
  print(stdout: string): void;
  /** Rejects as runSync does; a run that was stopped carries what it had printed as `stdout`. */
  fail(message: string, stdout?: string): void;
}

/** A write the fake Trello was asked for: its name and arguments. Held until the test settles it. */
interface Write {
  asked: unknown[];
  land(result?: CardEditResult): void;
  fail(err: Error): void;
}

/** A call of the fake Trello reader: the test settles it when it wants the read to end. */
interface Read {
  pick: TrelloPick;
  resolve(cards?: TodoCard[]): void;
  fail(err: Error): void;
}

const PICK: TrelloPick = {
  boardId: 'b1', boardName: 'Sprint', boardUrl: 'https://trello.com/b/b1', listId: 'l1', listName: 'To do',
  inProgressListId: null, mineLabelIds: [], urgentLabelIds: [],
};
/** A Trello card's id, as the tracker's own cards above never have. */
const HEX = '65f000000000000000000012';
const LIVE: LiveCard = { id: HEX, title: 'Card', description: '', labels: [], checklists: [], comments: [], attachments: [] };
const TRELLO_SOURCE: TodoSource = { kind: 'Trello', board: 'Sprint', list: 'To do', url: 'https://trello.com/b/b1' };

function setup(todoFile?: string, agent: AgentInUse = CLAUDE) {
  const dataDir = mkdtempSync(join(tmpdir(), 'mainframe-todo-data-'));
  cleanup.push(dataDir);
  const projectDir = join(mkdtempSync(join(tmpdir(), 'mainframe-todo-project-')), 'Acme');
  cleanup.push(join(projectDir, '..'));
  mkdirSync(projectDir);

  const dir = join(dataDir, 'todo', projectKey(projectDir));
  const file = join(dir, 'todo.json');
  const settingsFile = join(dir, 'sync-settings.json');
  if (todoFile !== undefined) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, todoFile);
  }

  const calls: Call[] = [];
  const run: typeof runSync = (options) => {
    let resolve!: (stdout: string) => void;
    let reject!: (err: Error) => void;
    const done = new Promise<string>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const call: Call = {
      options,
      cancelled: false,
      answer: (structured) => resolve(printed(structured)),
      print: resolve,
      fail: (message, stdout) => reject(Object.assign(new Error(message), stdout === undefined ? {} : { stdout })),
    };
    calls.push(call);
    return { done, cancel: () => (call.cancelled = true) };
  };

  const clock = { now: NOW };
  const reads: Read[] = [];
  const writes: Write[] = [];
  const write = (...asked: unknown[]) =>
    new Promise<never>((resolve, reject) =>
      writes.push({ asked, land: (result = { kind: 'saved', card: LIVE }) => resolve(result as never), fail: reject }),
    );
  const trello: TodoServiceDeps['trello'] = {
    card: (id) => control.card(id),
    edit: (_pick, id, edit) => write('edit', id, edit),
    create: (_pick, made) => write('create', made),
    toProgress: (_pick, id) => write('toProgress', id),
    toList: (_pick, id, position, o) => write('toList', id, position, o),
    read: (pick) =>
      new Promise((resolve, reject) => reads.push({ pick, resolve: (cards = CARDS) => resolve({ source: TRELLO_SOURCE, cards }), fail: reject })),
    pollMs: () => 60_000,
  };

  const starts: Parameters<TaskService['start']>[0][] = [];
  const control = {
    /** What Trello answers for a card as it is now: by default it can't be reached, so a start takes the synced copy. */
    card: (_id: string): Promise<LiveCard> => Promise.reject(new TrelloError('offline', "Can't reach Trello")),
    startFails: null as Error | null,
    /** The card of a task whose start is still under way: the list leaves that task out. */
    starting: null as string | null,
  };
  /** What the fake task service was asked, other than start, in order. */
  const taskCalls: unknown[][] = [];
  /** The tasks `list` returns; a test sets them. */
  const taskViews: TaskView[] = [];
  /** Settles the put-back session `putBackCard` waits on; a test may hold it. */
  const putBackHooks = {
    /** What `putBackCard` settles with: false when its session ended in an error. */
    card: async (_taskId: string): Promise<boolean> => true,
    /** What `continueTask` does to the task's view: by default it is back on the board. */
    continued: (view: TaskView): TaskView => ({ ...view, place: null }),
  };
  const tasks: TodoServiceDeps['tasks'] = {
    start: async (req) => {
      starts.push(req);
      if (control.startFails) throw control.startFails;
      return TASK;
    },
    list: () => taskViews,
    hasTaskFor: (cardId) => control.starting === cardId || taskViews.some((v) => v.card?.id === cardId && v.place !== 'discarded'),
    continueTask: async (taskId) => {
      taskCalls.push(['continueTask', taskId]);
      return putBackHooks.continued(taskViews.find((v) => v.id === taskId)!);
    },
    reopen: async (taskId) => {
      taskCalls.push(['reopen', taskId]);
      return putBackHooks.continued(taskViews.find((v) => v.id === taskId)!);
    },
    noteProblem: (taskId, problem) => void taskCalls.push(['noteProblem', taskId, problem]),
    putBackCard: async (taskId) => {
      taskCalls.push(['putBackCard', taskId]);
      return putBackHooks.card(taskId);
    },
    markPutBack: (taskId) => {
      taskCalls.push(['markPutBack', taskId]);
      const view = taskViews.find((v) => v.id === taskId)!;
      if (view.place !== null) return false;
      view.place = 'putBack';
      return true;
    },
    returnToBoard: (taskId, problem) => {
      taskCalls.push(problem === undefined ? ['returnToBoard', taskId] : ['returnToBoard', taskId, problem]);
    },
    // As the task service does: one Put back at a time, the mark shown on the task's view meanwhile.
    whilePuttingBack: async (taskId, run) => {
      const view = taskViews.find((v) => v.id === taskId)!;
      if (view.puttingBack) throw new Error(`${view.title} is being put back`);
      view.puttingBack = true;
      try {
        return await run();
      } finally {
        view.puttingBack = false;
      }
    },
  };

  const changes: ReturnType<TodoService['view']>[] = [];
  const warnings: string[] = [];
  // As AgentsInUse does: a saved setting is what the next `agent()` gives.
  const saves: [AgentName, Partial<AgentSetting>][] = [];
  let current = agent;
  let counter = 0;
  // The long-sync timers: a test fires one by hand.
  const timers: { ms: number; cleared: boolean; fire(): void }[] = [];
  const setTimer = (fn: () => void, ms: number) => {
    const timer = { ms, cleared: false, fire: fn };
    timers.push(timer);
    return () => (timer.cleared = true);
  };
  const make = () =>
    new TodoService({
      projectDir,
      dataDir,
      nodeBin: NODE,
      env: ENV,
      agent: () => current,
      saveAgentSetting: (name, patch) => {
        saves.push([name, patch]);
        current = { ...current, setting: { ...current.setting, ...patch } };
      },
      tasks,
      onChange: (view) => changes.push(view),
      run,
      trello,
      newId: () => `id-${++counter}`,
      now: () => clock.now,
      warn: (msg) => warnings.push(msg),
      setTimer,
    });

  const service = make();
  return {
    clock,
    service,
    make,
    projectDir,
    calls,
    last: () => calls[calls.length - 1],
    reads,
    writes,
    lastRead: () => reads[reads.length - 1],
    starts,
    control,
    taskCalls,
    taskViews,
    putBackHooks,
    saves,
    changes,
    warnings,
    timers,
    file,
    settingsFile,
    todo: () => JSON.parse(readFileSync(file, 'utf8')),
    settings: () => JSON.parse(readFileSync(settingsFile, 'utf8')),
  };
}

type Setup = ReturnType<typeof setup>;

/** The first sync, the owner's confirmation, and the run that reads: ends with the list synced. */
async function synced(t: Setup, answer: unknown = CARDS_ANSWER) {
  const first = t.service.sync();
  t.last().answer(TOOLS_ANSWER);
  await first;
  const second = t.service.confirmTools();
  t.last().answer(answer);
  return second;
}

it("a first sync runs with no tools allowed, then asks the owner to confirm the connector's read tools", async () => {
  const t = setup();

  const pending = t.service.sync();

  expect(t.calls).toHaveLength(1);
  expect(t.last().options).toEqual({
    argv: syncArgv('claude', t.settingsFile),
    cwd: t.projectDir,
    env: ENV,
    input: prompt({ kind: 'discover' }),
    timeoutMs: SYNC_TIMEOUT_MS,
  });
  expect(t.settings().permissions).toBeUndefined();
  expect(readFileSync(t.settingsFile, 'utf8')).toBe(syncSettings(NODE, []));
  expect(t.service.view().syncing).toBe(true);

  t.last().answer(TOOLS_ANSWER);

  expect(await pending).toEqual({ ask: 'tools' });
  expect(t.service.view()).toEqual({
    source: null,
    syncedAt: null,
    cards: [],
    notes: [],
    syncing: false,
    longSync: false,
    error: null,
    ask: { kind: 'tools', connector: 'Tracker', tools: TOOLS },
    setUp: false,
    trello: null,
    pollMs: null,
    notice: null,
  });
  // Nothing is kept until the owner confirms.
  expect(existsSync(t.file)).toBe(false);
  expect(t.changes.map((view) => view.syncing)).toEqual([true, false]);
});

it.each([
  [['Bash', 'mcp__tracker__get_list'], "The sync named tools that aren't a connector's: Bash"],
  [['mcp__tracker__get_list', 'Read', 'mcp__tracker'], "The sync named tools that aren't a connector's: Read, mcp__tracker"],
  [[], "The sync run answered something Mainframe didn't ask for"],
])("read tools that aren't all connector tools are refused whole (%j)", async (readTools, message) => {
  const t = setup();

  const pending = t.service.sync();
  t.last().answer({ kind: 'tools', connector: 'Tracker', readTools });

  expect(await pending).toEqual({ error: message });
  expect(t.service.view()).toMatchObject({ error: message, ask: null, setUp: false });
  await expect(t.service.confirmTools()).rejects.toThrow('Nothing to allow; sync again');
  expect(existsSync(t.file)).toBe(false);
});

it('confirming keeps the tools and syncs with exactly those allowed; the cards, the source and the time are kept', async () => {
  const t = setup();
  const first = t.service.sync();
  t.last().answer(TOOLS_ANSWER);
  await first;

  const confirming = t.service.confirmTools();

  expect(t.calls).toHaveLength(2);
  expect(t.last().options.input).toBe(prompt({ kind: 'read', list: null }));
  expect(t.settings().permissions).toEqual({ allow: TOOLS });
  expect(readFileSync(t.settingsFile, 'utf8')).toBe(syncSettings(NODE, TOOLS));
  expect(t.todo().readTools).toEqual({ connector: 'Tracker', tools: TOOLS, agent: 'claude' });
  expect(t.service.view()).toMatchObject({ syncing: true, ask: null, setUp: true });

  t.last().answer(CARDS_ANSWER);

  expect(await confirming).toEqual({ cards: 2 });
  const expected = {
    source: SOURCE,
    syncedAt: NOW,
    cards: CARDS,
    notes: [],
    syncing: false,
    longSync: false,
    error: null,
    ask: null,
    setUp: true,
    trello: null,
    pollMs: null,
    notice: null,
  };
  expect(t.service.view()).toEqual(expected);
  expect(t.todo()).toEqual({
    version: 2,
    readTools: { connector: 'Tracker', tools: TOOLS, agent: 'claude' },
    source: SOURCE,
    syncedAt: NOW,
    cards: CARDS,
    notes: [],
  });

  // Another sync reads with the same tools; a restart finds the list, and no ask.
  void t.service.sync();
  expect(t.last().options.input).toBe(prompt({ kind: 'read', list: null }));
  expect(t.settings().permissions).toEqual({ allow: TOOLS });
  expect(t.make().view()).toEqual(expected);
});

it("confirmed tools saved without an agent are Claude Code's", async () => {
  const t = setup(JSON.stringify({ version: 1, readTools: { connector: 'Tracker', tools: TOOLS }, cards: [], notes: [] }));

  void t.service.sync();

  expect(t.last().options.input).toBe(prompt({ kind: 'read', list: null }));
  expect(readFileSync(t.settingsFile, 'utf8')).toBe(syncSettings(NODE, TOOLS));
});

it('a switch of agent syncs at discover again and keeps the cards and notes', async () => {
  const notes = [{ id: 'n1', title: 'Call the bank', text: '' }];
  const record = {
    version: 2,
    readTools: { connector: 'Tracker', tools: TOOLS, agent: 'claude' },
    pickedList: DOING,
    source: SOURCE,
    syncedAt: NOW,
    cards: CARDS,
    notes,
  };
  const t = setup(JSON.stringify(record), { adapter: { ...ADAPTERS.claude, name: 'opencode' }, bin: 'claude', setting: {} });

  void t.service.sync();

  expect(t.last().options.input).toBe(prompt({ kind: 'discover' }));
  expect(readFileSync(t.settingsFile, 'utf8')).toBe(syncSettings(NODE, []));
  expect(t.service.view().cards).toEqual(CARDS);
  expect(t.service.view().notes).toEqual(notes);
  expect(t.todo()).toEqual(record);
});

it('several candidate lists: the one picked is kept and read', async () => {
  const t = setup();
  await synced(t, LISTS_ANSWER);
  expect(t.service.view().ask).toEqual({ kind: 'lists', lists: [BACKLOG, DOING] });
  expect(t.todo().pickedList).toBeUndefined();
  // A pick that is not on the list is refused, and the choices stay.
  await expect(t.service.pickList(2)).rejects.toThrow('No such list; sync again');
  expect(t.service.view().ask).not.toBeNull();

  const picking = t.service.pickList(1);

  expect(t.last().options.input).toBe(prompt({ kind: 'read', list: DOING }));
  expect(t.settings().permissions).toEqual({ allow: TOOLS });
  expect(t.todo().pickedList).toEqual(DOING);
  expect(t.service.view()).toMatchObject({ ask: null, setUp: true });

  t.last().answer(CARDS_ANSWER);

  expect(await picking).toEqual({ cards: 2 });
  // The answer of cards keeps the tools and the picked list; the next sync reads that list again.
  expect(t.todo()).toMatchObject({ readTools: { connector: 'Tracker', tools: TOOLS }, pickedList: DOING });
  void t.service.sync();
  expect(t.last().options.input).toBe(prompt({ kind: 'read', list: DOING }));
});

const MODELS: SyncModel[] = [
  { id: 'prov/cheap', name: 'Cheap', status: 'active', price: { input: 0.11, output: 0.55 } },
  { id: 'prov/dear', name: 'Dear', status: 'active', price: { input: 2.4, output: 12 } },
  { id: 'prov/unknown', name: 'Unknown', status: 'active', price: null },
];
/** OpenCode, with `models` answering as the test says. */
const opencode = (models: () => Promise<SyncModel[]>, setting: AgentSetting = {}): AgentInUse => ({
  adapter: { ...ADAPTERS.opencode, sync: { ...ADAPTERS.opencode.sync, models } },
  bin: 'opencode',
  setting,
});

it.each([
  ['a first OpenCode sync', {}],
  ['a saved model that is gone', { syncModel: 'gone/model' }],
])('%s asks for a model and runs nothing', async (_what, setting: AgentSetting) => {
  const t = setup(undefined, opencode(async () => MODELS, setting));

  expect(await t.service.sync()).toEqual({ ask: 'model' });

  expect(t.service.view()).toMatchObject({ syncing: false, error: null, ask: { kind: 'model', models: MODELS, suggested: 'prov/cheap' } });
  expect(t.calls).toHaveLength(0);
});

it('picking a model saves it and syncs with it', async () => {
  const t = setup(undefined, opencode(async () => MODELS));
  await t.service.sync();
  await expect(t.service.pickModel('other/model')).rejects.toThrow('No such model; sync again');
  expect(t.saves).toEqual([]);

  const picking = t.service.pickModel('prov/dear');
  await flush();

  expect(t.saves).toEqual([['opencode', { syncModel: 'prov/dear' }]]);
  expect(t.calls).toHaveLength(1);
  expect(t.last().options.argv.slice(-2)).toEqual(['-m', 'prov/dear']);
  expect(t.service.view()).toMatchObject({ syncing: true, ask: null });
  t.last().fail('opencode exited with code 1');
  expect(await picking).toEqual({ error: 'opencode exited with code 1' });
  // Once picked, the next sync asks nothing.
  void t.service.sync();
  await flush();
  expect(t.calls).toHaveLength(2);
});

it('a model list that fails says why', async () => {
  const t = setup(undefined, opencode(() => Promise.reject(new Error('OpenCode could not list its models: no providers'))));

  expect(await t.service.sync()).toEqual({ error: 'OpenCode could not list its models: no providers' });

  expect(t.service.view()).toMatchObject({ syncing: false, ask: null, error: 'OpenCode could not list its models: no providers' });
  expect(t.calls).toHaveLength(0);
});

it('a second Sync while the models are listed joins it, and Stop ends it', async () => {
  let listed!: (models: SyncModel[]) => void;
  const t = setup(undefined, opencode(() => new Promise((resolve) => (listed = resolve)), { syncModel: 'prov/cheap' }));

  const first = t.service.sync();
  expect(t.service.sync()).toBe(first);
  expect(t.service.view().syncing).toBe(true);
  t.service.cancel();
  listed(MODELS);

  expect(await first).toEqual({ error: SYNC_STOPPED });
  await flush();
  expect(t.calls).toHaveLength(0);
  expect(t.service.view()).toMatchObject({ syncing: false, ask: null });
});

it('confirming or picking with nothing to confirm or pick is refused', async () => {
  const t = setup();

  await expect(t.service.confirmTools()).rejects.toThrow('Nothing to allow; sync again');
  await expect(t.service.pickList(0)).rejects.toThrow('No such list; sync again');
  // Tools to confirm are not lists to pick from.
  const first = t.service.sync();
  t.last().answer(TOOLS_ANSWER);
  await first;
  await expect(t.service.pickList(0)).rejects.toThrow('No such list; sync again');
  expect(t.calls).toHaveLength(1);
  expect(existsSync(t.file)).toBe(false);
});

it('a run that fails or answers none leaves the list as it was and says why', async () => {
  const t = setup();
  const first = t.service.sync();
  t.last().answer({ kind: 'none', message: 'No connector holds a to-do list' });
  expect(await first).toEqual({ error: 'No connector holds a to-do list' });
  expect(t.service.view()).toMatchObject({ error: 'No connector holds a to-do list', syncing: false, ask: null });

  await synced(t);
  const kept = readFileSync(t.file, 'utf8');
  const keptView = t.service.view();

  const failing = t.service.sync();
  t.last().fail('claude exited with code 1');
  expect(await failing).toEqual({ error: 'claude exited with code 1' });
  expect(t.service.view()).toEqual({ ...keptView, error: 'claude exited with code 1' });

  const none = t.service.sync();
  t.last().answer({ kind: 'none', message: "Can't read the list" });
  expect(await none).toEqual({ error: "Can't read the list" });
  expect(t.service.view()).toEqual({ ...keptView, error: "Can't read the list" });

  const unreadable = t.service.sync();
  t.last().print('not json');
  expect(await unreadable).toEqual({ error: "The sync run printed something Mainframe can't read" });
  expect(t.service.view()).toEqual({ ...keptView, error: "The sync run printed something Mainframe can't read" });
  expect(readFileSync(t.file, 'utf8')).toBe(kept);

  // The next good sync clears the error.
  const again = t.service.sync();
  t.last().answer(CARDS_ANSWER);
  expect(await again).toEqual({ cards: 2 });
  expect(t.service.view().error).toBeNull();
});

it.each([
  ['the first sync', 'cards', CARDS_ANSWER],
  ['the first sync', 'lists', LISTS_ANSWER],
  ['a sync with tools', 'tools', TOOLS_ANSWER],
  ['a sync with tools', 'cards without a source', { kind: 'cards', cards: CARDS }],
  ['a sync with tools', 'lists with none listed', { kind: 'lists', lists: [] }],
])('an answer of the wrong kind for the step is an error (%s answered %s)', async (step, _kind, answer) => {
  const t = setup();
  if (step === 'a sync with tools') await synced(t);
  const kept = t.service.view();

  const pending = t.service.sync();
  t.last().answer(answer);

  const message = "The sync run answered something Mainframe didn't ask for";
  expect(await pending).toEqual({ error: message });
  expect(t.service.view()).toEqual({ ...kept, error: message });
});

it.each([
  ['an empty id', [card('c1'), card('')], 'The sync gave a card no id; sync again'],
  ['an id of blanks', [card('   '), card('c2')], 'The sync gave a card no id; sync again'],
  ['a repeated id', [card('c1'), card('c2'), card('c1', { title: 'Again' })], 'The sync gave two cards the id c1; sync again'],
  ['two ids repeated', [card('c1'), card('c2'), card('c2'), card('c1')], 'The sync gave two cards the id c2; sync again'],
])('a cards answer with %s is refused whole, and the earlier cards stay', async (_what, cards, message) => {
  const t = setup();
  await synced(t);
  const kept = readFileSync(t.file, 'utf8');
  const keptView = t.service.view();

  const pending = t.service.sync();
  t.last().answer({ kind: 'cards', source: SOURCE, cards });

  expect(await pending).toEqual({ error: message });
  expect(t.service.view()).toEqual({ ...keptView, error: message });
  expect(t.service.view().cards).toEqual(CARDS);
  expect(readFileSync(t.file, 'utf8')).toBe(kept);
});

it("a sync whose settings can't be written says why in the view, and runs nothing", async () => {
  const t = setup();
  mkdirSync(t.settingsFile, { recursive: true });
  await expect(t.service.sync()).resolves.toEqual({ error: expect.stringMatching(/^Could not write the sync's settings: EISDIR/) });
  expect(t.calls).toHaveLength(0);
  expect(t.changes.at(-1)).toMatchObject({ syncing: false, error: expect.stringMatching(/^Could not write the sync's settings/) });
});

it('afterRun gets what each run printed', async () => {
  const afterRun = vi.fn();
  const t = setup(undefined, { ...CLAUDE, adapter: { ...ADAPTERS.claude, sync: { ...ADAPTERS.claude.sync, afterRun } } });
  const dir = dirname(t.settingsFile);

  await synced(t);
  const unreadable = t.service.sync();
  t.last().print('not json');
  await unreadable;
  const failed = t.service.sync();
  t.last().fail('claude exited with code 1');
  await failed;

  expect(afterRun.mock.calls).toEqual([
    [{ bin: 'claude', dir, env: ENV, stdout: printed(TOOLS_ANSWER) }],
    [{ bin: 'claude', dir, env: ENV, stdout: printed(CARDS_ANSWER) }],
    [{ bin: 'claude', dir, env: ENV, stdout: 'not json' }],
  ]);
});

it('afterRun gets what a stopped or timed-out run had printed', async () => {
  const afterRun = vi.fn();
  const t = setup(undefined, { ...CLAUDE, adapter: { ...ADAPTERS.claude, sync: { ...ADAPTERS.claude.sync, afterRun } } });
  const dir = dirname(t.settingsFile);

  const pending = t.service.sync();
  t.service.cancel();
  t.last().fail(SYNC_STOPPED, 'the first event');
  await pending;

  expect(afterRun.mock.calls).toEqual([[{ bin: 'claude', dir, env: ENV, stdout: 'the first event' }]]);
});

it('a discover that finds no connector says where to set it up', async () => {
  const none = { kind: 'none', message: 'No connector holds a to-do list.' };
  const { noConnector } = ADAPTERS.opencode.sync.words;
  const opencodeWords: AgentInUse = {
    ...CLAUDE,
    adapter: { ...ADAPTERS.claude, sync: { ...ADAPTERS.claude.sync, words: ADAPTERS.opencode.sync.words } },
  };
  const t = setup(undefined, opencodeWords);
  const first = t.service.sync();
  t.last().answer(none);
  expect(await first).toEqual({ error: `No connector holds a to-do list. ${noConnector}` });

  const c = setup();
  const second = c.service.sync();
  c.last().answer(none);
  expect(await second).toEqual({ error: 'No connector holds a to-do list.' });
});

it('a second Sync while one runs joins it', async () => {
  const t = setup();

  const first = t.service.sync();
  const second = t.service.sync();

  expect(second).toBe(first);
  expect(t.calls).toHaveLength(1);
  t.last().answer(TOOLS_ANSWER);
  expect(await second).toEqual({ ask: 'tools' });
  expect(await first).toEqual({ ask: 'tools' });
  expect(t.calls).toHaveLength(1);

  // Once it has ended, the next one runs again.
  void t.service.sync();
  expect(t.calls).toHaveLength(2);
});

it('Set up again forgets the tools and the list and keeps the cards and notes', async () => {
  const t = setup();
  await synced(t, LISTS_ANSWER);
  const picking = t.service.pickList(0);
  t.last().answer(CARDS_ANSWER);
  await picking;
  t.service.saveNote({ title: 'Call the bank', text: '' });
  expect(t.service.view().setUp).toBe(true);

  t.service.resetSource();

  expect(t.service.view()).toMatchObject({ setUp: false, source: SOURCE, syncedAt: NOW, cards: CARDS, notes: [{ title: 'Call the bank' }] });
  expect(t.todo().readTools).toBeUndefined();
  expect(t.todo().pickedList).toBeUndefined();
  expect(t.todo()).toMatchObject({ source: SOURCE, cards: CARDS, notes: [{ title: 'Call the bank' }] });

  // The next sync begins again: with nothing allowed.
  void t.service.sync();
  expect(t.last().options.input).toBe(prompt({ kind: 'discover' }));
  expect(t.settings().permissions).toBeUndefined();
});

it('Set up again drops an ask that was waiting, and stops a sync that is running', async () => {
  const t = setup();
  await synced(t, LISTS_ANSWER);
  expect(t.service.view().ask).not.toBeNull();

  t.service.resetSource();
  expect(t.service.view().ask).toBeNull();

  const running = t.service.sync();
  t.service.resetSource();
  expect(t.last().cancelled).toBe(true);
  expect(await running).toEqual({ error: 'The sync was stopped' });
  expect(t.service.view().syncing).toBe(false);
});

it('cancel stops the run, and an answer that comes after changes nothing', async () => {
  const t = setup();
  await synced(t);
  const kept = readFileSync(t.file, 'utf8');
  const keptView = t.service.view();
  const pending = t.service.sync();
  const run = t.last();
  expect(t.service.view().syncing).toBe(true);

  t.service.cancel();

  expect(run.cancelled).toBe(true);
  expect(await pending).toEqual({ error: 'The sync was stopped' });
  expect(t.service.view()).toEqual(keptView);
  const changesAtCancel = t.changes.length;

  // The run answers after all, with other cards: none of it is kept.
  run.answer({ kind: 'cards', source: SOURCE, cards: [card('c9')] });
  await flush();

  expect(t.service.view()).toEqual(keptView);
  expect(readFileSync(t.file, 'utf8')).toBe(kept);
  expect(t.changes).toHaveLength(changesAtCancel);
});

it('close stops a running sync, and no sync starts after it, whoever asks', async () => {
  const t = setup();
  await synced(t, LISTS_ANSWER);
  const running = t.service.sync();
  const run = t.last();
  const launched = t.calls.length;

  t.service.close();

  expect(run.cancelled).toBe(true);
  expect(await running).toEqual({ error: 'The sync was stopped' });
  expect(t.service.view().syncing).toBe(false);

  await expect(t.service.sync()).rejects.toThrow('The project is closing');
  expect(t.calls).toHaveLength(launched);
  expect(t.service.view().syncing).toBe(false);

  // Whatever the stopped run answers later, and a second close, change nothing.
  run.answer({ kind: 'cards', source: SOURCE, cards: [card('c9')] });
  await flush();
  t.service.close();
  expect(t.service.view().cards).toEqual([]);
});

it('an ask that was waiting cannot be answered once the project is closing: nothing launches', async () => {
  const tools = setup();
  const first = tools.service.sync();
  tools.last().answer(TOOLS_ANSWER);
  await first;
  tools.service.close();
  await expect(tools.service.confirmTools()).rejects.toThrow('The project is closing');
  expect(tools.calls).toHaveLength(1);

  const lists = setup();
  await synced(lists, LISTS_ANSWER);
  const launched = lists.calls.length;
  lists.service.close();
  await expect(lists.service.pickList(1)).rejects.toThrow('The project is closing');
  expect(lists.calls).toHaveLength(launched);
});

it('an answer from a stopped run does not touch the sync that replaced it', async () => {
  const t = setup();
  await synced(t);
  const stopped = t.service.sync();
  const old = t.last();
  t.service.cancel();
  await stopped;

  const next = t.service.sync();
  const current = t.last();
  expect(current).not.toBe(old);

  old.fail('The sync was stopped');
  await flush();
  expect(t.service.view().syncing).toBe(true);
  expect(t.service.view().error).toBeNull();

  current.answer({ kind: 'cards', source: SOURCE, cards: [card('c3')] });
  expect(await next).toEqual({ cards: 1 });
  expect(t.service.view().cards).toEqual([card('c3')]);
});

it('notes are added, edited and deleted, kept in todo.json, and a sync leaves them', async () => {
  const t = setup();

  const bank = t.service.saveNote({ title: '  Call the bank ', text: 'About the loan' });
  const other = t.service.saveNote({ title: 'Second', text: '' });

  expect(bank).toEqual({ id: 'id-1', title: 'Call the bank', text: 'About the loan' });
  expect(t.service.view().notes).toEqual([bank, other]);
  expect(t.changes).toHaveLength(2);

  const edited = t.service.saveNote({ id: bank.id, title: 'Call the bank today', text: 'About the loan, Monday' });

  expect(edited).toEqual({ id: 'id-1', title: 'Call the bank today', text: 'About the loan, Monday' });
  expect(t.service.view().notes).toEqual([edited, other]);
  expect(t.todo().notes).toEqual([edited, other]);

  await synced(t);
  expect(t.service.view().notes).toEqual([edited, other]);
  expect(t.todo().notes).toEqual([edited, other]);

  t.service.deleteNote(other.id);

  expect(t.service.view().notes).toEqual([edited]);
  expect(t.todo().notes).toEqual([edited]);
  expect(t.make().view().notes).toEqual([edited]);

  const changesAfterDelete = t.changes.length;
  t.service.deleteNote('nope');
  expect(t.changes).toHaveLength(changesAfterDelete);

  expect(() => t.service.saveNote({ title: '   ', text: 'No title' })).toThrow('A todo needs a title');
  expect(() => t.service.saveNote({ id: 'nope', title: 'Title', text: '' })).toThrow('No todo nope');
  expect(t.service.view().notes).toEqual([edited]);
});

it('a card starts a task with its title, the brief and its card', async () => {
  const t = setup();
  await synced(t);
  const kept = t.service.view();

  const started = await t.service.startItem({ kind: 'card', id: 'c2' }, { noQuestions: true, brief: 'Do the second thing' });

  expect(started).toBe(TASK);
  const second: TaskCardRef = {
    sourceKind: 'Tracker',
    id: 'c2',
    number: '#c2',
    url: 'https://tracker.example/c/c2',
    labels: [],
    position: 1,
    urgent: false,
  };
  expect(t.starts).toStrictEqual([{ title: 'Card c2', description: 'Do the second thing', noQuestions: true, card: second }]);

  // Without a brief the task has no description; the card's place is its index at the time.
  await t.service.startItem({ kind: 'card', id: 'c1' }, { noQuestions: false });
  expect(t.starts[1]).toStrictEqual({
    title: 'Card c1',
    description: '',
    noQuestions: false,
    card: { sourceKind: 'Tracker', id: 'c1', number: '#c1', url: 'https://tracker.example/c/c1', labels: ['bug'], position: 0, urgent: true },
  });
  // The list is the sync's: starting a task leaves it alone.
  expect(t.service.view()).toEqual(kept);

  // What the task service refuses reaches the caller.
  t.control.startFails = new Error('#c1 is already open as the task "Card c1"');
  await expect(t.service.startItem({ kind: 'card', id: 'c1' }, { noQuestions: false })).rejects.toThrow('#c1 is already open');
});

it('startItem continues the finished task whose card id is the ARI form', async () => {
  const t = setup();
  await synced(t, { kind: 'cards', source: SOURCE, cards: [card('6b03f0975d81')] });
  t.taskViews.push(
    paused({ place: 'finished', card: { sourceKind: 'Tracker', id: 'ari:cloud:trello::card/workspace/60c1/6b03f0975d81' } as TaskView['card'] }),
  );

  await t.service.startItem({ kind: 'card', id: '6b03f0975d81' }, { noQuestions: false });

  expect(t.starts).toEqual([]);
  expect(t.taskCalls).toEqual([['continueTask', 'task-7']]);
});

it('startItem finds a bare-id card by the ARI id the manager still names', async () => {
  const t = setup();
  await synced(t, { kind: 'cards', source: SOURCE, cards: [card('6b03f0975d81', { number: '#6' })] });

  await t.service.startItem({ kind: 'card', id: 'ari:cloud:trello::card/workspace/60c1/6b03f0975d81' }, { noQuestions: false });

  expect(t.starts.map((s) => s.card?.id)).toEqual(['6b03f0975d81']);
});

it("a card also starts by its number as the list shows it, with or without the #, as by its id", async () => {
  const t = setup();
  const cards = [card('x9f', { number: '#131' }), card('x1a', { number: '7' }), card('x2b', { number: null })];
  await synced(t, { ...CARDS_ANSWER, cards });
  const ref = (id: string, number: string | null, position: number): TaskCardRef => ({
    sourceKind: 'Tracker',
    id,
    number,
    url: `https://tracker.example/c/${id}`,
    labels: [],
    position,
    urgent: false,
  });

  for (const asked of ['x9f', '#131', '131']) await t.service.startItem({ kind: 'card', id: asked }, { noQuestions: false });
  expect(t.starts.map((s) => s.card)).toStrictEqual([ref('x9f', '#131', 0), ref('x9f', '#131', 0), ref('x9f', '#131', 0)]);

  // A number the service shows without the #: either way finds it.
  for (const asked of ['7', '#7']) await t.service.startItem({ kind: 'card', id: asked }, { noQuestions: false });
  expect(t.starts.slice(3).map((s) => s.card)).toStrictEqual([ref('x1a', '7', 1), ref('x1a', '7', 1)]);

  // Only one leading # is dropped, and a card without a number has none to match.
  for (const asked of ['#999', '##131', 'null', '']) {
    await expect(t.service.startItem({ kind: 'card', id: asked }, { noQuestions: false })).rejects.toThrow(
      `No card ${asked} in the synced list; sync it again`,
    );
  }
  expect(t.starts).toHaveLength(5);
});

it("a card whose id is asked for beats an earlier card whose number is the same", async () => {
  const t = setup();
  // A's number is what B's id spells; the id is the exact name, so B it is.
  const cards = [card('901', { number: '#42', title: 'Card A' }), card('42', { number: '#7', title: 'Card B' })];
  await synced(t, { ...CARDS_ANSWER, cards });

  await t.service.startItem({ kind: 'card', id: '42' }, { noQuestions: false });
  await t.service.startItem({ kind: 'card', id: '#42' }, { noQuestions: false });

  expect(t.starts.map((s) => [s.title, s.card?.id, s.card?.position])).toStrictEqual([
    ['Card B', '42', 1],
    // With no id of that name, the number is looked up.
    ['Card A', '901', 0],
  ]);
});

it("a card marked as the owner's is not started unless the owner chose it, whether asked for by its id or by its number, and says so", async () => {
  const t = setup();
  const cards = [card('c7', { number: '#7', forOwner: true }), card('c8', { number: null, title: 'Decide', forOwner: true })];
  await synced(t, { ...CARDS_ANSWER, cards });
  const refusal = (name: string) => `${name} is marked as the owner's; the owner starts it from its ticket with Start anyway`;

  await expect(t.service.startItem({ kind: 'card', id: 'c7' }, { noQuestions: false })).rejects.toThrow(refusal('#7'));
  await expect(t.service.startItem({ kind: 'card', id: '7' }, { noQuestions: false })).rejects.toThrow(refusal('#7'));
  // Without a number, the title stands in.
  await expect(t.service.startItem({ kind: 'card', id: 'c8' }, { noQuestions: false })).rejects.toThrow(refusal('Decide'));
  // Said not to be, it is refused as when it is not said at all.
  await expect(t.service.startItem({ kind: 'card', id: 'c7' }, { noQuestions: false, ownersCard: false })).rejects.toThrow(refusal('#7'));
  expect(t.starts).toEqual([]);
});

it("a card for the owner starts when the owner chose it, with the card ref any card has", async () => {
  const t = setup();
  const cards = [card('c7', { number: '#7', forOwner: true, labels: ['Decision'], urgent: true }), card('c9', { number: '#9', labels: ['Decision'], urgent: true })];
  await synced(t, { ...CARDS_ANSWER, cards });

  const started = await t.service.startItem({ kind: 'card', id: 'c7' }, { noQuestions: true, brief: 'Take it from here', ownersCard: true });
  await t.service.startItem({ kind: 'card', id: '9' }, { noQuestions: true, brief: 'Take it from here' });

  expect(started).toBe(TASK);
  expect(t.starts).toStrictEqual([
    {
      title: 'Card c7',
      description: 'Take it from here',
      noQuestions: true,
      card: { sourceKind: 'Tracker', id: 'c7', number: '#7', url: 'https://tracker.example/c/c7', labels: ['Decision'], position: 0, urgent: true },
    },
    {
      title: 'Card c9',
      description: 'Take it from here',
      noQuestions: true,
      card: { sourceKind: 'Tracker', id: 'c9', number: '#9', url: 'https://tracker.example/c/c9', labels: ['Decision'], position: 1, urgent: true },
    },
  ]);
  // By its number too.
  await t.service.startItem({ kind: 'card', id: '#7' }, { noQuestions: false, ownersCard: true });
  expect(t.starts[2].card?.id).toBe('c7');
});

it("the owner's choice changes nothing for a card for an agent or a note", async () => {
  const t = setup();
  await synced(t);
  const note = t.service.saveNote({ title: 'Fix the gate', text: 'It sticks' });
  const other = t.service.saveNote({ title: 'Oil the hinge', text: 'It squeaks' });

  await t.service.startItem({ kind: 'card', id: 'c2' }, { noQuestions: false });
  await t.service.startItem({ kind: 'card', id: 'c2' }, { noQuestions: false, ownersCard: true });
  expect(t.starts[1]).toStrictEqual(t.starts[0]);

  await t.service.startItem({ kind: 'note', id: note.id }, { noQuestions: false });
  await t.service.startItem({ kind: 'note', id: other.id }, { noQuestions: false, ownersCard: true });
  expect(t.starts.slice(2)).toStrictEqual([
    { title: 'Fix the gate', description: 'It sticks', noQuestions: false },
    { title: 'Oil the hinge', description: 'It squeaks', noQuestions: false },
  ]);
});

it('a note starts a task with its title and text, then leaves the list; a start that fails keeps it', async () => {
  const t = setup();
  const keep = t.service.saveNote({ title: 'Keep me', text: 'Stays' });
  const note = t.service.saveNote({ title: 'Fix the gate', text: 'It sticks on Tuesdays' });

  t.control.startFails = new Error('Could not start');
  await expect(t.service.startItem({ kind: 'note', id: note.id }, { noQuestions: false })).rejects.toThrow('Could not start');
  expect(t.service.view().notes).toEqual([keep, note]);
  expect(t.todo().notes).toEqual([keep, note]);

  t.control.startFails = null;
  const started = await t.service.startItem({ kind: 'note', id: note.id }, { noQuestions: true, brief: 'Not used for a note' });

  expect(started).toBe(TASK);
  expect(t.starts[1]).toStrictEqual({ title: 'Fix the gate', description: 'It sticks on Tuesdays', noQuestions: true });
  expect(t.service.view().notes).toEqual([keep]);
  expect(t.todo().notes).toEqual([keep]);
});

it('an unknown card or note is refused, saying so', async () => {
  const t = setup();
  await synced(t);

  await expect(t.service.startItem({ kind: 'card', id: 'zz' }, { noQuestions: false })).rejects.toThrow(
    'No card zz in the synced list; sync it again',
  );
  await expect(t.service.startItem({ kind: 'note', id: 'zz' }, { noQuestions: false })).rejects.toThrow('No todo zz');
  // A card's id is not a note's.
  await expect(t.service.startItem({ kind: 'note', id: 'c1' }, { noQuestions: false })).rejects.toThrow('No todo c1');
  expect(t.starts).toEqual([]);
});

it('a Todo file from a newer Mainframe: the panel says so, and nothing syncs or saves', async () => {
  const newer = JSON.stringify({ version: 3, cards: [{ id: 'c1' }], notes: [{ id: 'n1' }], extra: true });
  const t = setup(newer);
  const message = t.service.view().error!;

  expect(message).toContain('newer Mainframe');
  expect(t.service.view()).toEqual({ source: null, syncedAt: null, cards: [], notes: [], syncing: false, longSync: false, error: message, ask: null, setUp: false, trello: null, pollMs: null, notice: null });

  await expect(t.service.sync()).rejects.toThrow(message);
  expect(() => t.service.saveNote({ title: 'A note', text: '' })).toThrow(message);
  expect(() => t.service.deleteNote('n1')).toThrow(message);
  await expect(t.service.startItem({ kind: 'note', id: 'n1' }, { noQuestions: false })).rejects.toThrow(message);
  expect(() => t.service.resetSource()).toThrow(message);

  expect(t.calls).toEqual([]);
  expect(t.starts).toEqual([]);
  expect(t.service.view().error).toBe(message);
  expect(readFileSync(t.file, 'utf8')).toBe(newer);
  expect(t.warnings).toEqual([]);
});

// The long-sync line, on both agents.
const AGENTS: [string, () => AgentInUse][] = [
  ['Claude', () => CLAUDE],
  ['OpenCode', () => opencode(async () => MODELS, { syncModel: 'prov/cheap' })],
];

it.each(AGENTS)('after 2 minutes the view says the sync is still running (%s)', async (_name, agent) => {
  const t = setup(undefined, agent());
  void t.service.sync();
  await flush();

  expect(t.timers).toHaveLength(1);
  expect(t.timers[0].ms).toBe(120_000);
  expect(t.service.view().longSync).toBe(false);
  t.timers[0].fire();

  expect(t.service.view()).toMatchObject({ syncing: true, longSync: true });
  expect(t.changes.at(-1)!.longSync).toBe(true);
});

it('Keep going hides it for the rest of that run', async () => {
  const t = setup();
  void t.service.sync();
  t.timers[0].fire();

  t.service.keepSyncing();

  expect(t.service.view()).toMatchObject({ syncing: true, longSync: false });
  expect(t.changes.at(-1)!.longSync).toBe(false);
});

it('a run that ends first never shows it, and clears its timer', async () => {
  const t = setup();
  const pending = t.service.sync();
  t.last().answer(TOOLS_ANSWER);
  await pending;

  expect(t.timers[0].cleared).toBe(true);
  t.timers[0].fire();
  expect(t.service.view().longSync).toBe(false);
  expect(t.changes.some((v) => v.longSync)).toBe(false);
});

it('Stop clears it', () => {
  const t = setup();
  void t.service.sync();
  t.timers[0].fire();
  expect(t.service.view().longSync).toBe(true);

  t.service.cancel();

  expect(t.timers[0].cleared).toBe(true);
  expect(t.service.view()).toMatchObject({ syncing: false, longSync: false });
});

it('the next run starts without it, and an earlier run\'s timer cannot show it', async () => {
  const t = setup();
  void t.service.sync();
  t.timers[0].fire();
  t.service.cancel();

  void t.service.sync();
  expect(t.timers).toHaveLength(2);
  expect(t.service.view()).toMatchObject({ syncing: true, longSync: false });
  t.timers[0].fire();
  expect(t.service.view().longSync).toBe(false);
  t.timers[1].fire();
  expect(t.service.view().longSync).toBe(true);
});

const cardRef = (id: string): TaskCardRef => ({
  sourceKind: 'Tracker', id, number: `#${id}`, url: `https://tracker.example/c/${id}`, labels: [], position: 0, urgent: false,
});
/** A Paused task on the board, as the task service lists it. */
const paused = (over: Partial<TaskView> = {}): TaskView =>
  ({ id: 'task-7', title: 'Fix the gate', description: 'It sticks', place: null, session: null, closedAt: 900, card: null, ...over }) as TaskView;
const PUT_BACK_FAILED = 'Put back: the card is not on the to-do list';

it("putBack of a note's task adds the note back with the task's id and marks it put back", async () => {
  const t = setup();
  t.taskViews.push(paused());

  await t.service.putBack('task-7');

  const note = { id: 'id-1', title: 'Fix the gate', text: 'It sticks', taskId: 'task-7' };
  expect(t.service.view().notes).toEqual([note]);
  expect(t.make().view().notes).toEqual([note]);
  expect(t.taskCalls).toEqual([['markPutBack', 'task-7']]);
  // An edit from the panel, which knows nothing of the task, keeps the link.
  t.service.saveNote({ id: 'id-1', title: 'Fix the gate today', text: 'It sticks' });
  expect(t.todo().notes).toEqual([{ ...note, title: 'Fix the gate today' }]);
});

it('putBack refuses a task that is not Paused on the board, and adds no note', async () => {
  const t = setup();
  t.taskViews.push(paused({ session: { id: 's1', startedWithPrompt: false } }), paused({ id: 'task-8', place: 'finished' }));

  await expect(t.service.putBack('task-7')).rejects.toThrow('Close Fix the gate before putting it back');
  await expect(t.service.putBack('task-8')).rejects.toThrow('Task Fix the gate is not paused on the board, so it cannot be put back');
  expect(t.service.view().notes).toEqual([]);
  expect(t.taskCalls).toEqual([]);
});

it("putBack of a card's task marks it put back when the next sync lists the card", async () => {
  const t = setup();
  await synced(t);
  t.taskViews.push(paused({ card: cardRef('c1') }));
  const runs = t.calls.length;

  const putting = t.service.putBack('task-7');
  await flush();
  expect(t.calls).toHaveLength(runs + 1);
  expect(t.taskCalls).toEqual([['putBackCard', 'task-7']]);
  t.last().answer(CARDS_ANSWER);
  await putting;

  expect(t.taskCalls).toEqual([['putBackCard', 'task-7'], ['markPutBack', 'task-7']]);
});

it("putBack of a card's task returns it to the board with the problem when the sync doesn't list the card", async () => {
  const t = setup();
  await synced(t);
  t.taskViews.push(paused({ card: cardRef('c1') }));

  const missing = t.service.putBack('task-7');
  await flush();
  t.last().answer({ ...CARDS_ANSWER, cards: [card('c2')] });
  await missing;
  expect(t.taskCalls.at(-1)).toEqual(['returnToBoard', 'task-7', PUT_BACK_FAILED]);

  // A sync that fails says the same.
  const failed = t.service.putBack('task-7');
  await flush();
  t.last().fail('The run timed out');
  await failed;
  expect(t.taskCalls.at(-1)).toEqual(['returnToBoard', 'task-7', PUT_BACK_FAILED]);
  expect(t.taskCalls.filter((c) => c[0] === 'markPutBack')).toEqual([]);
});

it('a put-back sync waits for a sync already running, and syncs again', async () => {
  const t = setup();
  await synced(t);
  t.taskViews.push(paused({ card: cardRef('c1') }));
  const held = { release: () => {} };
  t.putBackHooks.card = () => new Promise<boolean>((resolve) => (held.release = () => resolve(true)));

  const putting = t.service.putBack('task-7');
  // The owner pressed Sync while the agent was moving the card.
  void t.service.sync();
  const before = t.last();
  held.release();
  await flush();
  before.answer({ ...CARDS_ANSWER, cards: [card('c2')] });
  await flush();
  expect(t.last()).not.toBe(before);
  t.last().answer(CARDS_ANSWER);
  await putting;
  expect(t.taskCalls.at(-1)).toEqual(['markPutBack', 'task-7']);
});

it('starting a put-back note continues its task and removes the note', async () => {
  const t = setup();
  t.taskViews.push(paused({ place: 'putBack' }));
  const note = t.service.saveNote({ title: 'Fix the gate', text: 'It sticks', taskId: 'task-7' });

  const continued = await t.service.startItem({ kind: 'note', id: note.id }, { noQuestions: false });

  expect(continued.id).toBe('task-7');
  expect(t.taskCalls).toEqual([['continueTask', 'task-7']]);
  expect(t.starts).toEqual([]);
  expect(t.service.view().notes).toEqual([]);
});

it('a put-back note stays when its Continue starts nothing', async () => {
  const t = setup();
  const view = paused({ place: 'putBack' });
  t.taskViews.push(view);
  const note = t.service.saveNote({ title: 'Fix the gate', text: 'It sticks', taskId: 'task-7' });
  // As a reopen does for a task a round is removing.
  t.putBackHooks.continued = (v) => v;

  await t.service.startItem({ kind: 'note', id: note.id }, { noQuestions: false });
  expect(t.service.view().notes).toEqual([note]);
});

it("a put-back task's note goes once the task's list shows it anywhere but put back, and only then", () => {
  const t = setup();
  const task = paused({ place: 'putBack' });
  t.taskViews.push(task);
  const own = t.service.saveNote({ title: 'Fix the gate', text: 'It sticks', taskId: 'task-7' });
  const plain = t.service.saveNote({ title: 'Oil the hinge', text: '' });
  const unknown = t.service.saveNote({ title: 'Other project', text: '', taskId: 'task-elsewhere' });
  const changes = t.changes.length;

  t.service.tasksChanged(t.taskViews);
  expect(t.service.view().notes).toEqual([own, plain, unknown]);
  // Nothing dropped, nothing written or sent.
  expect(t.changes.length).toBe(changes);

  // A round finished it, or it was continued or reopened: the Finished tab or the board shows it now.
  for (const place of ['finished', null] as const) {
    task.place = place;
    t.service.tasksChanged(t.taskViews);
    expect(t.service.view().notes).toEqual([plain, unknown]);
    expect(t.changes.at(-1)!.notes).toEqual([plain, unknown]);
  }
});

it.each(['finished', 'putBack'] as const)('starting a card whose task is %s continues it; one whose task was discarded starts a new task', async (place) => {
  const t = setup();
  await synced(t);
  t.taskViews.push(
    paused({ id: 'task-f', place, card: cardRef('c1') }),
    paused({ id: 'task-d', place: 'discarded', card: cardRef('c2') }),
  );

  const continued = await t.service.startItem({ kind: 'card', id: 'c1' }, { noQuestions: false });
  expect(continued.id).toBe('task-f');
  expect(t.taskCalls).toEqual([['continueTask', 'task-f']]);
  expect(t.starts).toEqual([]);

  await t.service.startItem({ kind: 'card', id: '#c2' }, { noQuestions: false });
  expect(t.starts.map((s) => s.card?.id)).toEqual(['c2']);
  expect(t.taskCalls).toHaveLength(1);
});

it('deleting a put-back note returns its task to the board', () => {
  const t = setup();
  const note = t.service.saveNote({ title: 'Fix the gate', text: 'It sticks', taskId: 'task-7' });

  t.service.deleteNote(note.id);

  expect(t.taskCalls).toEqual([['returnToBoard', 'task-7']]);
  expect(t.service.view().notes).toEqual([]);
});

it("a sync that drops a put-back task's card returns the task to the board", async () => {
  const t = setup();
  t.taskViews.push(paused({ place: 'putBack', card: cardRef('c1') }), paused({ id: 'task-8', place: 'putBack', card: cardRef('c2') }));

  await synced(t, { ...CARDS_ANSWER, cards: [card('c2')] });

  expect(t.taskCalls).toEqual([['returnToBoard', 'task-7']]);
});

it('a put-back whose session ended in an error neither syncs nor touches the task', async () => {
  const t = setup();
  await synced(t);
  t.taskViews.push(paused({ card: cardRef('c1') }));
  t.putBackHooks.card = async () => false;
  const runs = t.calls.length;

  await t.service.putBack('task-7');

  expect(t.calls).toHaveLength(runs);
  expect(t.taskCalls).toEqual([['putBackCard', 'task-7']]);
});

it("a note's put-back whose note can't be written returns the task to the board", async () => {
  const t = setup();
  t.taskViews.push(paused());
  vi.spyOn(t.service, 'saveNote').mockImplementation(() => {
    throw new Error('EACCES: permission denied');
  });

  await expect(t.service.putBack('task-7')).rejects.toThrow('EACCES');
  expect(t.taskCalls).toEqual([['markPutBack', 'task-7'], ['returnToBoard', 'task-7', 'Put back: EACCES: permission denied']]);
});

it("a put-back that fails says why on the paused task's card, and says nothing on a task that runs again", async () => {
  const t = setup();
  t.taskViews.push(paused({ card: cardRef('c1') }));
  t.putBackHooks.card = async () => {
    throw new Error('git refused');
  };
  await expect(t.service.putBack('task-7')).rejects.toThrow('git refused');
  expect(t.taskCalls.at(-1)).toEqual(['returnToBoard', 'task-7', 'Put back: git refused']);

  // Reopened meanwhile: its running session must not carry the line on.
  t.taskCalls.length = 0;
  t.putBackHooks.card = async () => {
    t.taskViews[0].session = { id: 's2', startedWithPrompt: false };
    t.taskViews[0].closedAt = null;
    throw new Error('Close Fix the gate before putting it back');
  };
  await expect(t.service.putBack('task-7')).rejects.toThrow('Close Fix the gate');
  expect(t.taskCalls).toEqual([['putBackCard', 'task-7']]);
});

it('a Put back runs marked from its session to its sync, and a second one meanwhile is refused without touching the task', async () => {
  const t = setup();
  await synced(t);
  t.taskViews.push(paused({ card: cardRef('c1') }));

  const putting = t.service.putBack('task-7');
  expect(t.taskViews[0].puttingBack).toBe(true);
  await flush();
  await expect(t.service.putBack('task-7')).rejects.toThrow('Fix the gate is being put back');
  expect(t.taskCalls).toEqual([['putBackCard', 'task-7']]);

  t.last().answer(CARDS_ANSWER);
  await putting;
  expect(t.taskViews[0].puttingBack).toBe(false);
  expect(t.taskCalls).toEqual([['putBackCard', 'task-7'], ['markPutBack', 'task-7']]);
});

it('a put-back sync that misses the card says nothing on a task that runs again', async () => {
  const t = setup();
  await synced(t);
  t.taskViews.push(paused({ card: cardRef('c1') }));

  const putting = t.service.putBack('task-7');
  await flush();
  // Reopened while the sync ran.
  t.taskViews[0].session = { id: 's2', startedWithPrompt: false };
  t.taskViews[0].closedAt = null;
  t.last().answer({ ...CARDS_ANSWER, cards: [card('c2')] });
  await putting;

  expect(t.taskCalls).toEqual([['putBackCard', 'task-7']]);
});

/** A Claude sync whose `prepare` the test settles: the way Codex's asks its agent before it can build its run. */
function slowPrepare() {
  let resolve!: (spec: ReturnType<typeof ADAPTERS.claude.sync.prepare>) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<ReturnType<typeof ADAPTERS.claude.sync.prepare>>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const adapter = { ...ADAPTERS.claude, sync: { ...ADAPTERS.claude.sync, prepare: () => promise } };
  return { agent: { adapter, bin: 'claude', setting: {} } as AgentInUse, resolve, reject };
}
const SPEC = { argv: ['-p'], cwd: '/work', env: ENV };

it('a prepare that resolves later runs then, and the sync counts as running meanwhile', async () => {
  const slow = slowPrepare();
  const t = setup(undefined, slow.agent);

  const pending = t.service.sync();
  await flush();

  expect(t.service.view().syncing).toBe(true);
  expect(t.calls).toHaveLength(0);
  slow.resolve(SPEC);
  await flush();
  expect(t.calls).toHaveLength(1);
  expect(t.last().options).toMatchObject(SPEC);
  t.last().answer(TOOLS_ANSWER);
  expect(await pending).toEqual({ ask: 'tools' });
  expect(t.service.view().syncing).toBe(false);
});

it('a run that cannot start after a prepare that resolved ends the sync with its error', async () => {
  const slow = slowPrepare();
  const sync = { ...slow.agent.adapter.sync, prompt: () => { throw new Error('no prompt'); } };
  const t = setup(undefined, { ...slow.agent, adapter: { ...slow.agent.adapter, sync } });

  const pending = t.service.sync();
  slow.resolve(SPEC);
  await flush();

  expect(await pending).toEqual({ error: 'no prompt' });
  expect(t.service.view().syncing).toBe(false);
});

it('a second Sync while prepare runs joins it', async () => {
  const slow = slowPrepare();
  const t = setup(undefined, slow.agent);

  const first = t.service.sync();
  expect(t.service.sync()).toBe(first);
  slow.resolve(SPEC);
  await flush();

  expect(t.calls).toHaveLength(1);
});

it('Stop or close while prepare runs ends the sync and no run starts', async () => {
  for (const stop of ['cancel', 'close'] as const) {
    const slow = slowPrepare();
    const t = setup(undefined, slow.agent);

    const pending = t.service.sync();
    t.service[stop]();
    slow.resolve(SPEC);

    expect(await pending).toEqual({ error: SYNC_STOPPED });
    await flush();
    expect(t.calls).toHaveLength(0);
    expect(t.service.view()).toMatchObject({ syncing: false, error: null });
  }
});

it('a Stop after prepare resolved stops the run it started', async () => {
  const slow = slowPrepare();
  const t = setup(undefined, slow.agent);

  const pending = t.service.sync();
  slow.resolve(SPEC);
  await flush();
  t.service.cancel();

  expect(t.last().cancelled).toBe(true);
  expect(await pending).toEqual({ error: SYNC_STOPPED });
});

it('a prepare that rejects says why in the view', async () => {
  const slow = slowPrepare();
  const t = setup(undefined, slow.agent);

  const pending = t.service.sync();
  slow.reject(new Error('Codex could not list its MCP servers: x'));

  expect(await pending).toEqual({ error: 'Codex could not list its MCP servers: x' });
  expect(t.service.view()).toMatchObject({ syncing: false, error: 'Codex could not list its MCP servers: x' });
  expect(t.calls).toHaveLength(0);
});

const GONE = 'This list is gone or you no longer have access. Set up again to pick another.';

/** Picks the Trello list and ends its first read with `cards`. */
async function trelloSynced(t: Setup, cards: TodoCard[] = CARDS) {
  const first = t.service.useTrello(PICK);
  t.lastRead().resolve(cards);
  return first;
}

it("with a Trello pick, a card's task starts with the card's text: its description, then each checklist", async () => {
  const t = setup();
  const checklists = [
    { name: 'Steps', items: [{ text: 'Read it', done: true }, { text: 'Show it', done: false }] },
    { name: 'After', items: [] },
  ];
  await trelloSynced(t, [card('c1', { checklists }), card('c2', { description: '  ' })]);

  await t.service.startItem({ kind: 'card', id: 'c1' }, { noQuestions: false, brief: 'web only' });
  await t.service.startItem({ kind: 'card', id: 'c2' }, { noQuestions: false });

  expect(t.starts[0].description).toBe('web only');
  expect(t.starts[0].card).toMatchObject({
    sourceKind: 'Trello',
    id: 'c1',
    text: 'About c1\n\nChecklist: Steps\n- [x] Read it\n- [ ] Show it\n\nChecklist: After',
  });
  // An empty description and no checklists: the prompt says the card has none.
  expect(t.starts[1].card?.text).toBe('');
});

it('with a Trello pick, sync reads Trello and runs no agent', async () => {
  const t = setup();

  expect(await trelloSynced(t)).toEqual({ cards: 2 });

  expect(t.reads.map((r) => r.pick)).toEqual([PICK]);
  expect(t.calls).toEqual([]);
  const view = { source: TRELLO_SOURCE, cards: CARDS, syncedAt: NOW, trello: PICK, pollMs: 60_000, setUp: true, error: null, notice: null };
  expect(t.service.view()).toMatchObject(view);
  expect(t.todo()).toMatchObject({ trello: PICK, source: TRELLO_SOURCE, cards: CARDS, syncedAt: NOW });
  expect(t.make().view()).toMatchObject(view);

  const again = t.service.sync();
  t.lastRead().resolve([card('c2')]);
  expect(await again).toEqual({ cards: 1 });
  expect(t.reads).toHaveLength(2);
  expect(t.calls).toEqual([]);
});

it('a read that finds the same list writes no file, but the view shows when it was read', async () => {
  const t = setup();
  await trelloSynced(t);
  utimesSync(t.file, 1, 1);

  t.clock.now = NOW + 60_000;
  const again = t.service.sync();
  t.lastRead().resolve(CARDS);
  await again;

  expect(statSync(t.file).mtimeMs).toBe(1000);
  expect(t.todo().syncedAt).toBe(NOW);
  expect(t.service.view().syncedAt).toBe(NOW + 60_000);

  const changed = t.service.sync();
  t.lastRead().resolve([card('c2')]);
  await changed;
  expect(t.todo()).toMatchObject({ syncedAt: NOW + 60_000, cards: [card('c2')] });
});

it('a quiet sync shows no syncing; a forced one does', async () => {
  const t = setup();
  await trelloSynced(t);
  t.changes.length = 0;

  const quiet = t.service.sync({ quiet: true });
  expect(t.service.view().syncing).toBe(false);
  expect(t.changes.map((v) => v.syncing)).not.toContain(true);
  t.lastRead().resolve();
  await quiet;

  const forced = t.service.sync();
  expect(t.service.view().syncing).toBe(true);
  t.lastRead().resolve();
  await forced;
  expect(t.service.view().syncing).toBe(false);
});

it('a second sync while a read runs joins it', async () => {
  const t = setup();
  await trelloSynced(t);

  const quiet = t.service.sync({ quiet: true });
  const forced = t.service.sync();

  expect(t.reads).toHaveLength(2);
  // The owner's Sync shows the poll's read as syncing.
  expect(t.service.view().syncing).toBe(true);
  t.lastRead().resolve([card('c1')]);
  expect(await quiet).toEqual({ cards: 1 });
  expect(await forced).toEqual({ cards: 1 });
  expect(t.service.view().syncing).toBe(false);
});

it('drops a read that finished after the source changed', async () => {
  // Set up again mid-read.
  const reset = setup();
  await trelloSynced(reset);
  const resetRead = reset.service.sync();
  reset.service.resetSource();
  reset.lastRead().resolve([card('c9')]);
  expect(await resetRead).toEqual({ error: SYNC_STOPPED });
  expect(reset.service.view()).toMatchObject({ cards: CARDS, syncing: false, trello: null });

  // Another list picked mid-read: only the new list's read counts.
  const other = setup();
  const first = other.service.useTrello(PICK);
  const second = other.service.useTrello({ ...PICK, listId: 'l2', listName: 'Doing' });
  const [oldRead, newRead] = other.reads;
  expect(newRead.pick.listId).toBe('l2');
  oldRead.resolve([card('c9')]);
  expect(await first).toEqual({ error: SYNC_STOPPED });
  expect(other.service.view()).toMatchObject({ cards: [], syncing: true });
  newRead.resolve([card('c2')]);
  expect(await second).toEqual({ cards: 1 });
  expect(other.service.view().cards).toEqual([card('c2')]);

  // Closed mid-read: neither cards nor an error are kept.
  const closing = setup();
  await trelloSynced(closing);
  const late = closing.service.sync();
  const failing = closing.service.sync({ quiet: true });
  closing.service.close();
  closing.lastRead().fail(new TrelloError('http', 'Trello answered 500'));
  expect(await late).toEqual({ error: SYNC_STOPPED });
  expect(await failing).toEqual({ error: SYNC_STOPPED });
  expect(closing.service.view()).toMatchObject({ cards: CARDS, error: null, syncing: false });
});

it('keeps an old put-back task put back', async () => {
  const t = setup();
  // Put back while the agent read the list: its card has the ARI id.
  t.taskViews.push(paused({ place: 'putBack', card: cardRef('ari:cloud:trello::card/workspace/60c1/c1') }));

  await trelloSynced(t);

  expect(t.taskCalls).toEqual([]);
});

it('returns a put-back task whose card left the list', async () => {
  const t = setup();
  t.taskViews.push(paused({ place: 'putBack', card: cardRef('c1') }), paused({ id: 'task-8', place: 'putBack', card: cardRef('c2') }));

  await trelloSynced(t, [card('c2')]);

  expect(t.taskCalls).toEqual([['returnToBoard', 'task-7']]);
});

it('a put-back on Trello waits for a read already under way, and reads again', async () => {
  const t = setup();
  await trelloSynced(t);
  t.taskViews.push(paused({ card: cardRef('c1') }));
  const held = { release: () => {} };
  t.putBackHooks.card = () => new Promise<boolean>((resolve) => (held.release = () => resolve(true)));

  const putting = t.service.putBack('task-7');
  // A poll read the list while the agent was moving the card.
  void t.service.sync({ quiet: true });
  const before = t.lastRead();
  held.release();
  await flush();
  before.resolve([card('c2')]);
  await flush();
  expect(t.lastRead()).not.toBe(before);
  t.lastRead().resolve();
  await putting;
  expect(t.taskCalls.at(-1)).toEqual(['markPutBack', 'task-7']);
});

it('a gone list says so and keeps the cards', async () => {
  const t = setup();
  await trelloSynced(t);

  const gone = t.service.sync();
  t.lastRead().fail(new TrelloError('notFound', 'Trello answered 404'));

  expect(await gone).toEqual({ error: GONE });
  expect(t.service.view()).toMatchObject({ error: GONE, notice: null, cards: CARDS, trello: PICK, syncing: false });
  expect(t.todo().trello).toEqual(PICK);

  // Picking again clears it before the read.
  void t.service.useTrello(PICK);
  expect(t.service.view().error).toBeNull();
});

it('busy and offline are notices', async () => {
  const t = setup();
  await trelloSynced(t);

  const offline = t.service.sync({ quiet: true });
  t.lastRead().fail(new TrelloError('offline', 'getaddrinfo ENOTFOUND'));
  expect(await offline).toEqual({ error: 'Offline; showing the last copy' });
  expect(t.service.view()).toMatchObject({ notice: 'Offline; showing the last copy', error: null, cards: CARDS });

  const busy = t.service.sync({ quiet: true });
  t.lastRead().fail(new TrelloError('busy', 'Trello answered 429'));
  expect(await busy).toEqual({ error: 'Trello is busy; retrying' });
  expect(t.service.view()).toMatchObject({ notice: 'Trello is busy; retrying', error: null });

  // The next read that works clears it.
  const back = t.service.sync({ quiet: true });
  t.lastRead().resolve();
  await back;
  expect(t.service.view().notice).toBeNull();
});

it('an auth failure sets no error', async () => {
  const t = setup();
  await trelloSynced(t);

  const refused = t.service.sync();
  t.lastRead().fail(new TrelloError('auth', 'Trello refused the token'));

  expect(await refused).toEqual({ error: 'Reconnect Trello in Settings' });
  expect(t.service.view()).toMatchObject({ error: null, notice: null, cards: CARDS });
});

it('any other failure says its message', async () => {
  const t = setup();
  await trelloSynced(t);

  const http = t.service.sync();
  t.lastRead().fail(new TrelloError('http', 'Trello answered 500'));
  expect(await http).toEqual({ error: 'Trello answered 500' });
  expect(t.service.view().error).toBe('Trello answered 500');

  const odd = t.service.sync();
  t.lastRead().fail(new Error('socket hang up'));
  expect(await odd).toEqual({ error: 'socket hang up' });
  expect(t.service.view().error).toBe('socket hang up');
});

it("useTrello forgets the agent's tools and list", async () => {
  const t = setup();
  await synced(t, LISTS_ANSWER);
  const picking = t.service.pickList(0);
  t.last().answer(CARDS_ANSWER);
  await picking;
  // An agent sync under way stops first.
  void t.service.sync();
  const running = t.last();

  void t.service.useTrello(PICK);

  expect(running.cancelled).toBe(true);
  expect(t.todo().readTools).toBeUndefined();
  expect(t.todo().pickedList).toBeUndefined();
  expect(t.todo().trello).toEqual(PICK);
  expect(t.service.view()).toMatchObject({ ask: null, error: null, syncing: true, trello: PICK });
});

it('resetSource forgets the pick', async () => {
  const t = setup();
  await trelloSynced(t);

  t.service.resetSource();

  expect(t.todo().trello).toBeUndefined();
  expect(t.service.view()).toMatchObject({ trello: null, pollMs: null, setUp: false, cards: CARDS });
  void t.service.sync();
  expect(t.calls).toHaveLength(1);
  expect(t.reads).toHaveLength(1);
});

/** A service whose project reads the Trello list `pick`, with that list read once. */
async function onTrello(pick: TrelloPick = PICK, cards: TodoCard[] = [card(HEX)]) {
  const t = setup();
  const first = t.service.useTrello(pick);
  t.lastRead().resolve(cards);
  await first;
  t.reads.length = t.changes.length = 0;
  return t;
}

const tick = (itemId: string): CardEdit => ({ kind: 'tick', itemId, done: true });

it('writes run one at a time, in the order asked, and one that fails does not stop the next', async () => {
  const t = await onTrello();
  const edits = [tick('a'), tick('b'), tick('c')].map((edit) => t.service.editCard(HEX, edit));
  const settled = Promise.allSettled(edits);
  await flush();
  expect(t.writes.map((w) => w.asked)).toEqual([['edit', HEX, tick('a')]]);
  t.writes[0].land();
  await flush();
  t.writes[1].fail(new TrelloError('http', 'Trello answered 400: no'));
  await flush();
  t.writes[2].land();
  await flush();
  while (t.reads.length > 0) {
    t.reads.shift()!.resolve();
    await flush();
  }
  expect((await settled).map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  expect(t.writes).toHaveLength(3);
});

it("an agent's board call refuses a project not on Trello; a change waits its turn after the panel's, is worded as the panel's, and the list is read after it", async () => {
  await expect(setup().service.onBoard(async () => 'read', { write: false })).rejects.toThrow("doesn't read its list from Trello");

  const t = await onTrello();
  expect(await t.service.onBoard(async (pick) => pick.boardId, { write: false })).toBe(PICK.boardId);
  await expect(t.service.onBoard(() => Promise.reject(new TrelloError('offline', 'x')), { write: false })).rejects.toThrow("Can't reach Trello");

  const panel = t.service.editCard(HEX, tick('a'));
  const order: string[] = [];
  const agent = t.service.onBoard(async () => (order.push('agent'), 'changed'), { write: true });
  await flush();
  expect(order).toEqual([]);
  t.writes[0].land();
  await flush();
  expect(await agent).toBe('changed');
  expect(t.reads.length).toBeGreaterThan(0);
  while (t.reads.length > 0) {
    t.reads.shift()!.resolve();
    await flush();
  }
  await panel;
});

it('an edit answers once the list is read again, also when that read fails', async () => {
  const t = await onTrello();
  let answered = false;
  const edit = t.service.editCard(HEX, { kind: 'archive', on: true }).then((r) => ((answered = true), r));
  await flush();
  t.writes[0].land({ kind: 'saved', card: null });
  await flush();
  expect([t.reads.length, answered]).toEqual([1, false]);
  t.lastRead().resolve([]);
  expect(await edit).toEqual({ kind: 'saved', card: null });
  expect(t.changes.at(-1)).toMatchObject({ cards: [], syncing: false });

  const second = t.service.addCard({ title: 'New', description: '', at: 'top' });
  await flush();
  t.writes[1].land();
  await flush();
  t.lastRead().fail(new TrelloError('offline', 'x'));
  await expect(second).resolves.toBeUndefined();
});

it('an edit that landed shows in the list though it could not be read again, and a start has it', async () => {
  const t = await onTrello(PICK, [card(HEX), card('65f000000000000000000013')]);
  const landsUnread = async (edit: CardEdit, live: LiveCard | null) => {
    const done = t.service.editCard(HEX, edit);
    await flush();
    t.writes.at(-1)!.land({ kind: 'saved', card: live });
    await flush();
    t.lastRead().fail(new TrelloError('busy', 'x'));
    await done;
  };
  const checklists = [{ id: 'k1', name: 'Steps', items: [{ id: 'i1', text: 'One', done: true }] }];
  await landsUnread({ kind: 'text', field: 'description', value: 'Newer', base: '' }, { ...LIVE, description: 'Newer', checklists });
  expect(t.service.view().cards[0]).toMatchObject({ description: 'Newer', checklists: [{ name: 'Steps', items: [{ text: 'One', done: true }] }] });
  await start(t);
  expect(t.starts[0].card!.text).toContain('Newer');

  await landsUnread({ kind: 'archive', on: true }, null);
  expect(t.service.view().cards.map((c) => c.id)).toEqual(['65f000000000000000000013']);
});

it("a write that ends after the project left Trello starts none of the agent's syncs", async () => {
  const t = await onTrello();
  const edit = t.service.editCard(HEX, tick('a'));
  await flush();
  t.service.resetSource();
  t.writes[0].land();
  await edit;
  expect([t.calls, t.reads]).toEqual([[], []]);
});

it('settled waits for the writes asked for, and for a start whose card has moved, with its move back', async () => {
  const t = await onTrello(MOVING);
  let settled = false;
  t.control.startFails = new Error('Mainframe is quitting');
  const starting = expect(start(t)).rejects.toThrow('Mainframe is quitting');
  t.service.close();
  void t.service.settled().then(() => (settled = true));
  await flush();
  t.writes[0].land();
  await flush();
  expect([t.writes[1].asked[0], settled]).toEqual(['toList', false]);
  t.writes[1].land();
  await starting;
  await flush();
  expect(settled).toBe(true);
});

it('an edit that lands while the list is being read has it read again: that read may be older', async () => {
  const t = await onTrello();
  void t.service.sync({ quiet: true });
  const edit = t.service.editCard(HEX, tick('a'));
  await flush();
  t.writes[0].land();
  await flush();
  expect(t.reads).toHaveLength(1);
  t.reads[0].resolve([card(HEX)]);
  await flush();
  expect(t.reads).toHaveLength(2);
  t.reads[1].resolve([card(HEX, { title: 'Newer' })]);
  await edit;
  expect(t.service.view().cards[0].title).toBe('Newer');
});

it.each([
  [new TrelloError('offline', 'x'), "Can't reach Trello"],
  [new TrelloError('busy', 'x'), 'Trello is busy; try again in a moment'],
  [new TrelloError('auth', 'x'), 'Reconnect Trello in Settings'],
  [new TrelloError('notFound', 'x'), 'Gone from Trello, or not yours to change'],
  [new TrelloError('http', 'Trello answered 400: no'), 'Trello answered 400: no'],
])('a Trello call that fails with %s says why', async (err, reason) => {
  const t = await onTrello();
  t.control.card = () => Promise.reject(err);
  const edit = expect(t.service.editCard(HEX, tick('a'))).rejects.toThrow(reason);
  const opened = expect(t.service.openCard(HEX)).rejects.toThrow(reason);
  await flush();
  t.writes[0].fail(err);
  await Promise.all([edit, opened]);
});

it('a card is edited only in a project that reads Trello, by a Trello id, and not once the project is closing', async () => {
  const agents = setup();
  await synced(agents);
  await expect(agents.service.editCard(HEX, tick('a'))).rejects.toThrow("This project doesn't read its list from Trello");
  await expect(agents.service.addCard({ title: 'New', description: '', at: 'top' })).rejects.toThrow("This project doesn't read its list from Trello");
  const t = await onTrello();
  await expect(t.service.editCard('../boards/b1', tick('a'))).rejects.toThrow('No Trello card ../boards/b1');
  await expect(t.service.openCard('c1')).rejects.toThrow('No Trello card c1');
  t.service.close();
  await expect(t.service.editCard(HEX, tick('a'))).rejects.toThrow('The project is closing');
  expect([...agents.writes, ...t.writes]).toEqual([]);
});

// With an in-progress list, Mainframe moves a task's card itself.

const MOVING: TrelloPick = { ...PICK, inProgressListId: 'l2' };
const REF: TaskCardRef = { sourceKind: 'Trello', id: HEX, number: '#12', url: null, labels: [], position: 1, urgent: false, text: '' };
const RUNNING = { id: 's1', startedWithPrompt: true };
const taskView = (over: Partial<TaskView> = {}) =>
  ({ id: 'task-9', title: 'Card', place: null, session: null, closedAt: 5, problem: null, puttingBack: false, card: REF, ...over }) as TaskView;
/** The writes Trello was asked for, each landed as it comes. */
async function landed(t: Setup): Promise<unknown[][]> {
  for (let i = 0; i < 5; i++) {
    t.writes.forEach((w) => w.land());
    await flush();
  }
  return t.writes.map((w) => w.asked);
}
const start = (t: Setup) => t.service.startItem({ kind: 'card', id: HEX }, { noQuestions: false });

it("a Trello card's task starts from the card as Trello has it once the changes on their way have landed, or from the synced copy when it can't be read", async () => {
  const t = await onTrello(PICK, [card(HEX, { title: 'Synced', description: 'Old text' })]);
  const asked: string[] = [];
  t.control.card = async (id) => {
    asked.push(id);
    return { ...LIVE, title: 'Live', description: 'New text', checklists: [{ id: 'k', name: 'Steps', items: [{ id: 'i', text: 'Do it', done: true }] }] };
  };
  const draft = t.service.editCard(HEX, tick('a'));
  const starting = start(t);
  await flush();
  expect(asked).toEqual([]);
  t.writes[0].land();
  await starting;
  expect(asked).toEqual([HEX]);
  expect(t.starts[0]).toMatchObject({ title: 'Live', card: { text: 'New text\n\nChecklist: Steps\n- [x] Do it' } });
  t.lastRead().resolve([card(HEX, { title: 'Synced', description: 'Old text' })]);
  await draft;

  t.control.card = () => Promise.reject(new TrelloError('busy', 'x'));
  t.taskViews.length = 0;
  await start(t);
  expect(t.starts[1]).toMatchObject({ title: 'Synced', card: { text: 'Old text' } });
});

it('a start moves the card to in progress, then starts its task saying so, and reads the list again', async () => {
  const t = await onTrello(MOVING);
  const starting = start(t);
  await flush();
  expect(t.writes.map((w) => w.asked)).toEqual([['toProgress', HEX]]);
  expect(t.starts).toEqual([]);
  t.writes[0].land();
  expect(await starting).toBe(TASK);
  expect(t.starts[0].card).toMatchObject({ id: HEX, inProgress: true });
  await flush();
  expect(t.reads).toHaveLength(1);
  expect(t.taskCalls).toEqual([]);
});

it('a card Trello refuses to move starts all the same, and its task says why', async () => {
  const t = await onTrello(MOVING);
  const starting = start(t);
  await flush();
  t.writes[0].fail(new TrelloError('offline', 'x'));
  await starting;
  expect(t.starts[0].card).not.toHaveProperty('inProgress');
  expect(t.taskCalls).toEqual([['noteProblem', 'task-1', "Couldn't move the card in Trello: Can't reach Trello"]]);
});

it('a start that fails after the card moved puts it back in its place, unless another task took it meanwhile', async () => {
  const t = await onTrello(MOVING, [card('65f000000000000000000001'), card(HEX)]);
  t.control.startFails = new Error('no agent');
  const failing = expect(start(t)).rejects.toThrow('no agent');
  await flush();
  t.writes[0].land();
  await flush();
  expect(t.writes[1].asked).toEqual(['toList', HEX, 1, { onlyFromProgress: true }]);
  t.writes[1].land();
  await flush();
  // The list has the card again before the error shows in its ticket.
  t.lastRead().resolve([card(HEX)]);
  await failing;

  const second = expect(start(t)).rejects.toThrow('no agent');
  await flush();
  // Its worktree may still be being made, so the list doesn't have it yet.
  t.control.starting = HEX;
  t.writes[2].land();
  await second;
  expect(t.writes).toHaveLength(3);
});

it("a card whose task is still on the board isn't moved by a start that is refused", async () => {
  const t = await onTrello(MOVING);
  t.taskViews.push(taskView());
  t.control.startFails = new Error('reopen it instead');
  await expect(start(t)).rejects.toThrow('reopen it instead');
  expect(t.writes).toEqual([]);
});

it.each<[string, (t: Setup) => Promise<TaskView>, Partial<TaskView>]>([
  ['Continue', (t) => t.service.continueTask('task-9'), { place: 'finished' }],
  ['Reopen', (t) => t.service.reopenTask('task-9'), {}],
  ["a put-back card's Start", start, { place: 'putBack' }],
])('%s moves the card to in progress once its session runs, and says on the task when Trello refuses', async (_how, act, at) => {
  const t = await onTrello(MOVING);
  t.taskViews.push(taskView(at));
  // It went to Finished, or something was under way for it: no session.
  t.putBackHooks.continued = (view) => view;
  await act(t);
  await flush();
  expect(t.writes).toEqual([]);

  t.putBackHooks.continued = (view) => ({ ...view, place: null, session: RUNNING });
  await act(t);
  await flush();
  expect(t.writes.map((w) => w.asked)).toEqual([['toProgress', HEX]]);
  t.writes[0].fail(new TrelloError('notFound', 'x'));
  await flush();
  expect(t.taskCalls.at(-1)).toEqual(['noteProblem', 'task-9', "Couldn't move the card in Trello: Gone from Trello, or not yours to change"]);
});

it('Put back moves the card to its old place itself, with no session, and the task is put back once the list has it', async () => {
  const t = await onTrello(MOVING, []);
  t.taskViews.push(taskView());
  const putBack = t.service.putBack('task-9');
  await flush();
  expect(t.writes.map((w) => w.asked)).toEqual([['toList', HEX, 1, { onlyFromProgress: false }]]);
  t.writes[0].land();
  await flush();
  expect(t.taskCalls).toEqual([]);
  t.lastRead().resolve([card(HEX)]);
  await putBack;
  expect(t.taskCalls).toEqual([['markPutBack', 'task-9']]);
});

it('a Put back Trello refuses leaves the task Paused, saying why', async () => {
  const t = await onTrello(MOVING, []);
  t.taskViews.push(taskView());
  const putBack = expect(t.service.putBack('task-9')).rejects.toThrow("Can't reach Trello");
  await flush();
  t.writes[0].fail(new TrelloError('offline', 'x'));
  await putBack;
  expect(t.taskCalls).toEqual([['returnToBoard', 'task-9', "Put back: Can't reach Trello"]]);
});

it('a Discard moves the card back while it is still in progress, and says on the task when Trello refuses', async () => {
  const t = await onTrello(MOVING, []);
  const gone = taskView({ place: 'discarded' });
  t.taskViews.push(gone);
  t.service.returnDiscarded(gone);
  await flush();
  expect(t.writes.map((w) => w.asked)).toEqual([['toList', HEX, 1, { onlyFromProgress: true }]]);
  t.writes[0].fail(new TrelloError('busy', 'x'));
  await flush();
  expect(t.taskCalls).toEqual([['noteProblem', 'task-9', "Couldn't move the card in Trello: Trello is busy; try again in a moment"]]);
});

it.each([
  ['the task was continued', taskView({ session: RUNNING })],
  ['its card was started afresh', taskView({ id: 'task-10', session: RUNNING })],
])("a discarded task's card stays in progress when %s before the move ran", async (_why, now) => {
  const t = await onTrello(MOVING);
  const gone = taskView({ place: 'discarded' });
  t.taskViews.push(gone);
  void t.service.editCard(HEX, tick('a'));
  t.service.returnDiscarded(gone);
  await flush();
  t.taskViews.unshift(now);
  if (now.id === gone.id) t.taskViews.pop();
  expect(await landed(t)).toEqual([['edit', HEX, tick('a')]]);
});

it.each<[string, TrelloPick | null, string]>([
  ['no in-progress list is set', PICK, HEX],
  ["the project reads its list through an agent", null, HEX],
  ["the card isn't Trello's", MOVING, 'PROJ-7'],
])('when %s, no card is moved, and Put back runs the session', async (_why, pick, id) => {
  const t = pick ? await onTrello(pick, [card(id)]) : setup();
  if (!pick) await synced(t, { ...CARDS_ANSWER, cards: [card(id)] });
  await t.service.startItem({ kind: 'card', id }, { noQuestions: false });
  expect(t.starts[0].card).not.toHaveProperty('inProgress');
  t.taskViews.push(taskView({ card: { ...REF, id } }));
  t.putBackHooks.continued = (view) => ({ ...view, session: RUNNING });
  await t.service.reopenTask('task-9');
  t.service.returnDiscarded(taskView({ place: 'discarded', card: { ...REF, id } }));
  void t.service.putBack('task-9').catch(() => {});
  await flush();
  expect(t.writes).toEqual([]);
  expect(t.taskCalls).toContainEqual(['putBackCard', 'task-9']);
});
