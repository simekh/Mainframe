import { batch } from 'solid-js';
import { createStore, produce, reconcile, unwrap } from 'solid-js/store';
import type { MainframeApi } from '../../shared/ipc';
import type { TaskView } from '../../shared/types';
import { errorMessage } from './bridgeError';
import { laneOrder, nextNeedsYou } from './board/lanes';
import { isQuiet, keepTaskBells, setTaskQuiet } from './notify/bells';
import { addedTask, nextSessionState, onBoard, updateTerminals, type SessionState, type TerminalEntry } from './taskModel';
import { getTerminal } from './terminal/registry';
import { todoOf } from './todo/todoStore';

/** One open project's tasks, as its board and its session panel show them. */
export interface ProjectTasks {
  tasks: TaskView[];
  terminals: TerminalEntry[];
  selectedId: string | null;
  /**
   * Whether the session panel is open rather than folded, pinned or not; it opens once a task is selected. Null until
   * the owner first folds or opens it: the pane then reads the panel's pin as shown.
   */
  panelOpen: boolean | null;
  /** Why a task's last Reopen failed, and where it was clicked, by task id: until its next Reopen, or a session for it. */
  reopenFailed: Record<string, { place: ReopenPlace; why: string } | undefined>;
}

/** Where a Reopen was clicked: a task's card on the board, the session panel, or the Todo panel. */
export type ReopenPlace = 'card' | 'panel' | 'todo';

/** Each project's own, so no two share an array the store would change in place. */
const noTasks = (): ProjectTasks => ({ tasks: [], terminals: [], selectedId: null, panelOpen: null, reopenFailed: {} });
/** What `tasksOf` reads for a project whose list hasn't come in; never stored. */
const NO_TASKS: ProjectTasks = Object.freeze(noTasks());

const [store, setStore] = createStore<{
  /** By project folder. */
  projects: Record<string, ProjectTasks>;
  /** By session id, which no two projects share. */
  sessions: Record<string, SessionState>;
  /** The sessions whose screen shows a Claude Code suggestion, by session id; read off the screen, so never a lane's input. */
  suggesting: Record<string, boolean>;
  /** The task selected last, in whichever project: where Ctrl+Tab goes on from. */
  lastSelected: string | null;
}>({ projects: {}, sessions: {}, suggesting: {}, lastSelected: null });

export const tasksStore = store;

/** The project's tasks; none before its first list comes in. */
export const tasksOf = (dir: string): ProjectTasks => store.projects[dir] ?? NO_TASKS;

/** The projects whose tasks changed since their list was asked for. */
const changed = new Set<string>();
/**
 * The project of each start under way. New task and the Todo panel each allow one at a time, so a project may be
 * in it twice: it is pending until its last start has finished, and the list that brings a task selects it meanwhile.
 */
const startPending: string[] = [];

function setTasks(dir: string, tasks: TaskView[]): void {
  batch(() => {
    if (!store.projects[dir]) setStore('projects', dir, noTasks());
    // The list that brings a started task selects it in the batch that adds its terminal, so the
    // terminal mounts on screen and its session starts at the size it shows.
    const started = startPending.includes(dir) ? addedTask(unwrap(store.projects[dir].tasks), tasks) : null;
    // Keyed, so cards and terminals stay mounted across changes.
    setStore('projects', dir, 'tasks', reconcile(tasks, { key: 'id' }));
    setStore('projects', dir, 'terminals', updateTerminals(unwrap(store.projects[dir].terminals), tasks));
    // A failed Reopen has nothing left to say once its task runs, reopened from anywhere, or is gone.
    for (const id of Object.keys(store.projects[dir].reopenFailed)) {
      const task = tasks.find((t) => t.id === id);
      if (!task || task.session) setReopenFailed(dir, id, undefined);
    }
    if (started) select(dir, started);
    keepTaskBells(dir, tasks.filter(onBoard).map((t) => t.id));
  });
}

window.mainframe.onTasks(({ dir, tasks }) => {
  changed.add(dir);
  setTasks(dir, tasks);
});

window.mainframe.onStatus((e) => {
  setStore('sessions', e.sessionId, nextSessionState(store.sessions[e.sessionId], e.status, Date.now()));
  // A new turn may bring something new to answer: a task silenced in Needs you is heard again.
  if (e.status?.state !== 'working') return;
  for (const [dir, { tasks }] of Object.entries(store.projects)) {
    const task = tasks.find((t) => t.session?.id === e.sessionId);
    if (task) setTaskQuiet(dir, task.id, false);
  }
});

export async function loadTasks(dir: string): Promise<void> {
  const tasks = await window.mainframe.listTasks(dir);
  // Every change carries the whole list, so one that came in meanwhile is at least as new.
  if (!changed.has(dir)) setTasks(dir, tasks);
}

/** A project that closed: its cards and terminals go. Its sessions have ended in main. */
export function forgetTasks(dir: string): void {
  changed.delete(dir);
  setStore('projects', produce((projects) => void delete projects[dir]));
}

/** Selects the task `start` starts once it is on the board; rejects with the reason it couldn't start. */
async function startAndSelect(dir: string, start: () => Promise<TaskView>): Promise<void> {
  startPending.push(dir);
  try {
    const task = await start();
    // Selected already, unless the reply came before the list.
    select(dir, task.id);
  } finally {
    startPending.splice(startPending.indexOf(dir), 1);
  }
}

export const startTask = (dir: string, req: Parameters<MainframeApi['startTask']>[1]): Promise<void> =>
  startAndSelect(dir, () => window.mainframe.startTask(dir, req));

/** Starts a task from a card or a note on the project's Todo list. */
export const startTodoItem = (dir: string, req: Parameters<MainframeApi['startTodoItem']>[1]): Promise<void> =>
  startAndSelect(dir, () => window.mainframe.startTodoItem(dir, req));

/**
 * Reopens a closed task; false when that failed, and `reopenErrorOf` then says why, at `place`, until the next try.
 * Selected first, so the new session's terminal mounts on screen. A reopen that fails leaves the closed task selected,
 * where the owner just asked for it.
 */
export async function reopenTask(dir: string, id: string, place: ReopenPlace): Promise<boolean> {
  select(dir, id);
  setReopenFailed(dir, id, undefined);
  try {
    await window.mainframe.reopenTask(dir, id);
    return true;
  } catch (err) {
    setReopenFailed(dir, id, { place, why: `Couldn't reopen: ${errorMessage(err)}` });
    return false;
  }
}

/** Why the task's last Reopen, clicked at `place`, failed; null when it was clicked elsewhere, or didn't fail. */
export const reopenErrorOf = (dir: string, id: string, place: ReopenPlace): string | null => {
  const failed = tasksOf(dir).reopenFailed[id];
  return failed?.place === place ? failed.why : null;
};

/** A project closed meanwhile keeps nothing. */
function setReopenFailed(dir: string, id: string, failed: ProjectTasks['reopenFailed'][string]): void {
  if (store.projects[dir]) setStore('projects', dir, 'reopenFailed', id, failed);
}

/**
 * Brings a put-back, finished or discarded task back to the board; selected first, as a reopen is. One that is refused,
 * or that main leaves where it is (busy, or the app quitting), stays off the board, so the task selected before it is
 * selected again, unless the owner has picked another meanwhile.
 */
export async function continueTask(dir: string, id: string): Promise<void> {
  const before = store.projects[dir]?.selectedId ?? null;
  const giveBack = () => {
    if (store.projects[dir]?.selectedId === id) select(dir, before);
  };
  select(dir, id);
  let task: TaskView;
  try {
    task = await window.mainframe.continueTask(dir, id);
  } catch (err) {
    giveBack();
    throw err;
  }
  if (!onBoard(task)) giveBack();
}

/** Resolves once the task is put back, which for a card's task takes its agent a turn. */
export const putBackTask = (dir: string, id: string): Promise<void> => window.mainframe.putBackTask(dir, id);

export const discardTask = (dir: string, id: string): Promise<void> => window.mainframe.discardTask(dir, id);

export function closeTask(dir: string, id: string): void {
  window.mainframe.closeTask(dir, id);
}

/** Whatever selects a task (a card, Answer, Reopen, New task) also brings the panel out to show it. */
export function select(dir: string, id: string | null): void {
  if (!store.projects[dir]) return;
  batch(() => {
    setStore('projects', dir, id === null ? { selectedId: id } : { selectedId: id, panelOpen: true });
    if (id !== null) setStore('lastSelected', id);
  });
}

export function setPanelOpen(dir: string, open: boolean): void {
  if (store.projects[dir]) setStore('projects', dir, 'panelOpen', open);
}

/** What the task's running session, or the manager's, has reported; nothing while it is closed. */
export function sessionOf(task: Pick<TaskView, 'session'>): SessionState | undefined {
  return task.session ? store.sessions[task.session.id] : undefined;
}

/** Whether a running session shows a suggestion. The store ignores a write of the same value. */
export function setSuggesting(sessionId: string, on: boolean): void {
  setStore('suggesting', sessionId, on);
}

/** Whether the task's running session shows a suggestion; never while it is closed. */
export function isSuggesting(task: TaskView): boolean {
  return task.session ? !!store.suggesting[task.session.id] : false;
}

/** The session id of the task's terminal: its running session, or the last one it had. */
export function terminalOf(dir: string, taskId: string): string | null {
  return tasksOf(dir).terminals.find((t) => t.taskId === taskId)?.sessionId ?? null;
}

/** Puts the cursor in the task's terminal; nothing happens when the task has none in this run. */
export function focusTerminalOf(dir: string, taskId: string): void {
  const sessionId = terminalOf(dir, taskId);
  if (sessionId) getTerminal(sessionId)?.focus();
}

/** The project's tasks in its Needs you lane, in board order, but for those whose bell or project's bell is off. */
const needsYou = (dir: string) =>
  laneOrder(tasksOf(dir).tasks, store.sessions, todoOf(dir)?.cards)['needs-you'].filter((t) => !isQuiet(dir, t.id));

/** How many of the project's tasks wait in its Needs you lane, but for the silenced ones. */
export const needsYouCount = (dir: string) => needsYou(dir).length;

/**
 * Selects the task `step` places from the one selected last in the Needs you lanes of every open
 * project, in the order `dirs` lists them and each board's order, and puts the cursor in its terminal.
 * `reveal` brings its project on screen first. Nothing happens while nothing needs the owner.
 */
export function jumpToNeedsYou(step: 1 | -1, dirs: string[], reveal: (dir: string) => void): void {
  const queue = dirs.flatMap((dir) => needsYou(dir).map((t) => ({ dir, id: t.id })));
  const id = nextNeedsYou(
    queue.map((t) => t.id),
    store.lastSelected,
    step,
  );
  const target = queue.find((t) => t.id === id);
  if (target) showTask(target.dir, target.id, reveal);
}

/**
 * Brings the task on screen, as the "next that needs you" jump and a clicked notification do: `reveal` puts its project
 * on screen, then the task is selected and the cursor put in its terminal. A task that has left the board since, or whose
 * project has closed, leaves the screen as it is: revealing a closed project would empty its pane.
 */
export function showTask(dir: string, id: string, reveal: (dir: string) => void): void {
  if (!tasksOf(dir).tasks.some((task) => task.id === id && onBoard(task))) return;
  reveal(dir);
  select(dir, id);
  // Once Solid has put the project, the panel and the terminal on show: a hidden element can't take the focus.
  queueMicrotask(() => focusTerminalOf(dir, id));
}
