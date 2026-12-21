import { beforeEach, expect, it, vi } from 'vitest';
import type { ProgramState, StatusEvent, TaskView } from '../../shared/types';
import { loadBells, setProjectQuiet, setTaskQuiet, taskQuiet } from './notify/bells';

vi.mock('./terminal/registry', () => ({ getTerminal: () => undefined }));
vi.mock('./todo/todoStore', () => ({ todoOf: () => ({ view: null }) }));

const DIR = '/p/Acme';

const view = (id: string, place: TaskView['place']): TaskView => ({
  id,
  title: id,
  description: '',
  slug: id,
  branch: `worktree-${id}`,
  worktreePath: `/p/Acme/.claude/worktrees/${id}`,
  createdAt: 0,
  closedAt: 5,
  place,
  endedAt: place === null ? null : 6,
  merged: false,
  asks: null,
  puttingBack: false,
  problem: null,
  card: null,
  agent: 'claude',
  session: null,
});

/** The main process's side of the bridge: what a test's continueTask answers, and the list it sends. */
const bridge = {
  continueTask: vi.fn<(dir: string, id: string) => Promise<TaskView>>(),
  onTasks: null as ((e: { dir: string; tasks: TaskView[] }) => void) | null,
  onStatus: null as ((e: StatusEvent) => void) | null,
};

vi.stubGlobal('window', {
  mainframe: {
    continueTask: (dir: string, id: string) => bridge.continueTask(dir, id),
    onTasks: (fn: typeof bridge.onTasks) => (bridge.onTasks = fn),
    onStatus: (fn: typeof bridge.onStatus) => (bridge.onStatus = fn),
    onTodo: () => {},
  },
});

const store = await import('./tasksStore');

beforeEach(() => {
  loadBells({ getItem: () => null, setItem: () => {} } as unknown as Storage);
  bridge.onTasks!({ dir: DIR, tasks: [view('paused', null), view('done', 'finished')] });
  store.select(DIR, 'paused');
});

it('a Continue that main answers without starting the task gives the selection back to the task selected before', async () => {
  // Busy, or the app quitting: the task is still finished.
  bridge.continueTask.mockResolvedValue(view('done', 'finished'));
  await store.continueTask(DIR, 'done');
  expect(store.tasksOf(DIR).selectedId).toBe('paused');
});

it('a Continue that puts the task on the board keeps it selected', async () => {
  bridge.continueTask.mockResolvedValue(view('done', null));
  await store.continueTask(DIR, 'done');
  expect(store.tasksOf(DIR).selectedId).toBe('done');
});

it('a refused Continue gives the selection back, and rejects', async () => {
  bridge.continueTask.mockRejectedValue(new Error('refused'));
  await expect(store.continueTask(DIR, 'done')).rejects.toThrow('refused');
  expect(store.tasksOf(DIR).selectedId).toBe('paused');
});

it.each([
  ['a card on the board', DIR, 'live', true, 'live'],
  // Nothing moves: the window comes forward as it was.
  ['a task that has left the board', DIR, 'done', false, 'paused'],
  ['a project that has closed since', '/p/Gone', 'x', false, 'paused'],
])('a clicked notification of %s brings it on screen only if it is still there', (_name, dir, id, revealed, selected) => {
  bridge.onTasks!({ dir: DIR, tasks: [view('paused', null), view('live', null), view('done', 'finished')] });
  const reveal = vi.fn();
  store.showTask(dir, id, reveal);
  expect(reveal).toHaveBeenCalledTimes(revealed ? 1 : 0);
  expect(store.tasksOf(DIR).selectedId).toBe(selected);
});

/** A task on the board with a session running; `report` gives what that session says. */
const running = (id: string): TaskView => ({ ...view(id, null), session: { id: `s-${id}`, startedWithPrompt: false } });
const report = (id: string, state: ProgramState) =>
  bridge.onStatus!({ sessionId: `s-${id}`, status: { state, id: '', updatedAt: 0 } });

it.each([
  ['nothing silenced', () => {}, 2, ['a', 'b']],
  ['a task bell off', () => setTaskQuiet(DIR, 'b', true), 1, ['a', 'a']],
  // Nothing to go to: the selection stays where it was.
  ['the project bell off', () => setProjectQuiet(DIR, true), 0, ['paused', 'paused']],
])('with %s, the Needs you count and Ctrl+Tab leave out what is silenced', (_name, silence, count, jumps) => {
  bridge.onTasks!({ dir: DIR, tasks: [view('paused', null), running('a'), running('b')] });
  report('a', 'done');
  report('b', 'blocked');
  silence();
  expect(store.needsYouCount(DIR)).toBe(count);
  const seen = [1, 2].map(() => {
    store.jumpToNeedsYou(1, [DIR], () => {});
    return store.tasksOf(DIR).selectedId;
  });
  expect(seen).toEqual(jumps);
});

it.each<[string, ProgramState, boolean]>([
  ['works again', 'working', false],
  ['says again that its turn is over', 'done', true],
  ['comes back idle, as a restored session does at launch', 'idle', true],
])('a silenced task that %s turns its bell back on only for a new turn', (_name, state, stillQuiet) => {
  bridge.onTasks!({ dir: DIR, tasks: [running('a')] });
  report('a', 'blocked');
  setTaskQuiet(DIR, 'a', true);
  report('a', state);
  expect(taskQuiet(DIR, 'a')).toBe(stillQuiet);
});

it('a silenced task that leaves the board comes back with its bell on', () => {
  bridge.onTasks!({ dir: DIR, tasks: [running('a')] });
  setTaskQuiet(DIR, 'a', true);
  bridge.onTasks!({ dir: DIR, tasks: [view('a', 'finished')] });
  bridge.onTasks!({ dir: DIR, tasks: [running('a')] });
  expect(taskQuiet(DIR, 'a')).toBe(false);
});
