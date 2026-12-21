import { createStore, produce } from 'solid-js/store';

/**
 * The bells the owner turned off, kept in the window's storage beside its layout. A project's stays off until turned on
 * again. A task's, by project folder, until its session works again or it leaves the board (see tasksStore): a new turn
 * may bring something new to answer.
 */
interface Bells {
  projects: string[];
  tasks: Record<string, string[]>;
}

const KEY = 'mainframe.bells';
const none = (): Bells => ({ projects: [], tasks: {} });
const without = (list: string[] = [], id: string) => list.filter((x) => x !== id);

/** The window's storage, as far as the bells use it. */
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

function read(storage: Store): Bells {
  try {
    const { projects, tasks } = JSON.parse(storage.getItem(KEY) ?? 'null') ?? {};
    if (strings(projects) && tasks && typeof tasks === 'object' && Object.values(tasks).every(strings)) return { projects, tasks };
  } catch {
    // Not one this build wrote: every bell is on.
  }
  return none();
}

const [bells, setBells] = createStore<Bells>(none());
let saveTo: Store | null = null;

/** Starts from the bells `storage` keeps, and keeps each change there. */
export function loadBells(storage: Store): void {
  saveTo = storage;
  setBells(read(storage));
}

function change(fn: (b: Bells) => void): void {
  setBells(produce(fn));
  try {
    saveTo?.setItem(KEY, JSON.stringify(bells));
  } catch {
    // Storage full or off: the bells hold for this run, as the layout does.
  }
}

export const projectQuiet = (dir: string): boolean => bells.projects.includes(dir);
export const taskQuiet = (dir: string, id: string): boolean => bells.tasks[dir]?.includes(id) ?? false;
/** Whether the task neither counts nor comes up at Ctrl+Tab: its own bell or its project's is off. */
export const isQuiet = (dir: string, id: string): boolean => projectQuiet(dir) || taskQuiet(dir, id);

export function setProjectQuiet(dir: string, quiet: boolean): void {
  if (quiet !== projectQuiet(dir)) change((b) => void (b.projects = [...without(b.projects, dir), ...(quiet ? [dir] : [])]));
}

export function setTaskQuiet(dir: string, id: string, quiet: boolean): void {
  if (quiet !== taskQuiet(dir, id)) change((b) => void (b.tasks[dir] = [...without(b.tasks[dir], id), ...(quiet ? [id] : [])]));
}

/** Turns on the bell of each of the project's tasks that is no longer among `onBoard`. */
export function keepTaskBells(dir: string, onBoard: string[]): void {
  const quiet = bells.tasks[dir] ?? [];
  if (quiet.some((id) => !onBoard.includes(id))) change((b) => void (b.tasks[dir] = quiet.filter((id) => onBoard.includes(id))));
}
