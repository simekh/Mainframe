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
const NONE = (): Bells => ({ projects: [], tasks: {} });

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

function read(storage: Storage): Bells {
  try {
    const { projects, tasks } = JSON.parse(storage.getItem(KEY) ?? 'null') ?? {};
    if (strings(projects) && tasks && typeof tasks === 'object' && Object.values(tasks).every(strings)) return { projects, tasks };
  } catch {
    // Not one this build wrote: every bell is on.
  }
  return NONE();
}

const [bells, setBells] = createStore<Bells>(NONE());
let saveTo: Storage | null = null;

/** Starts from the bells `storage` keeps, and keeps each change there. */
export function loadBells(storage: Storage): void {
  saveTo = storage;
  setBells(read(storage));
}

function change(fn: (b: Bells) => void): void {
  setBells(produce(fn));
  saveTo?.setItem(KEY, JSON.stringify(bells));
}

export const projectQuiet = (dir: string): boolean => bells.projects.includes(dir);
export const taskQuiet = (dir: string, id: string): boolean => bells.tasks[dir]?.includes(id) ?? false;
/** Whether the task neither counts nor comes up at Ctrl+Tab: its own bell or its project's is off. */
export const isQuiet = (dir: string, id: string): boolean => projectQuiet(dir) || taskQuiet(dir, id);

export function setProjectQuiet(dir: string, quiet: boolean): void {
  if (quiet !== projectQuiet(dir)) change((b) => void (b.projects = quiet ? [...b.projects, dir] : b.projects.filter((d) => d !== dir)));
}

export function setTaskQuiet(dir: string, id: string, quiet: boolean): void {
  if (quiet === taskQuiet(dir, id)) return;
  const kept = (bells.tasks[dir] ?? []).filter((t) => t !== id);
  change((b) => void (b.tasks[dir] = quiet ? [...kept, id] : kept));
}

/** Turns on the bell of each of the project's tasks that is no longer among `onBoard`. */
export function keepTaskBells(dir: string, onBoard: string[]): void {
  const quiet = bells.tasks[dir] ?? [];
  if (quiet.some((id) => !onBoard.includes(id))) change((b) => void (b.tasks[dir] = quiet.filter((id) => onBoard.includes(id))));
}
