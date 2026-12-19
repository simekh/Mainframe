/** A task's key among every open project's: its project folder and its id. */
export const taskKey = (dir: string, taskId: string) => JSON.stringify([dir, taskId]);

/** How many tasks a stored record keeps: those written last. */
const KEPT = 100;
type Stored<T> = Record<string, { at: number; value: T }>;

function stored<T>(storage: Pick<Storage, 'getItem'>, key: string): Stored<T> {
  try {
    const all: unknown = JSON.parse(storage.getItem(key) ?? '{}');
    return all && typeof all === 'object' ? (all as Stored<T>) : {};
  } catch {
    return {};
  }
}

/** What is stored under `key` for the task; undefined when nothing is. */
export const readPerTask = <T>(storage: Pick<Storage, 'getItem'>, key: string, dir: string, taskId: string): T | undefined =>
  stored<T>(storage, key)[taskKey(dir, taskId)]?.value;

/** Stores `value` under `key` for the task, keeping only the tasks written last. */
export function writePerTask<T>(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  key: string,
  dir: string,
  taskId: string,
  value: T,
  now: number,
): void {
  const all = { ...stored<T>(storage, key), [taskKey(dir, taskId)]: { at: now, value } };
  const kept = Object.entries(all)
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, KEPT);
  storage.setItem(key, JSON.stringify(Object.fromEntries(kept)));
}
