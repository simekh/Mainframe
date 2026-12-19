import type { ChangedFile, FileDiff } from '../../../shared/types';

/** Whether two listings of a task's changes name the same files, statuses, counts and stamps, in the same order. */
export const sameListing = (a: ChangedFile[], b: ChangedFile[]): boolean =>
  a.length === b.length &&
  a.every(
    (f, i) =>
      f.path === b[i].path &&
      f.status === b[i].status &&
      f.added === b[i].added &&
      f.removed === b[i].removed &&
      f.stamp === b[i].stamp,
  );

/**
 * A file's changes as a short hash (FNV-1a, 32-bit, hex): its note and its added and removed lines. Context lines and
 * line numbers are left out, so showing more lines around the changes keeps a file viewed.
 */
export function diffHash(file: FileDiff): string {
  let hash = 0x811c9dc5;
  const take = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  };
  take(String(file.note));
  for (const hunk of file.hunks)
    for (const line of hunk) if (line.kind !== 'context') take(`\n${line.kind === 'add' ? '+' : '-'}${line.text}`);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Each viewed file's path, with the hash of its changes when it was ticked. */
export type Marks = Record<string, string>;

const KEY = 'mainframe.viewed';
const KEPT = 100;
type Stored = Record<string, { at: number; marks: Marks }>;

/** A task's key among every open project's: its project folder and its id. */
export const taskKey = (dir: string, taskId: string) => JSON.stringify([dir, taskId]);

function stored(storage: Pick<Storage, 'getItem'>): Stored {
  try {
    const all: unknown = JSON.parse(storage.getItem(KEY) ?? '{}');
    return all && typeof all === 'object' ? (all as Stored) : {};
  } catch {
    return {};
  }
}

/** The task's viewed marks; none when it has no stored ones. */
export const readMarks = (storage: Pick<Storage, 'getItem'>, dir: string, taskId: string): Marks =>
  stored(storage)[taskKey(dir, taskId)]?.marks ?? {};

/** Stores the task's viewed marks, keeping only the tasks written last. */
export function writeMarks(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  dir: string,
  taskId: string,
  marks: Marks,
  now: number,
): void {
  const all = {
    ...stored(storage),
    [taskKey(dir, taskId)]: { at: now, marks },
  };
  const kept = Object.entries(all)
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, KEPT);
  storage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
}

/** Whether the file was ticked viewed and is as it was then, has changed since, or was never ticked. */
export function markState(marks: Marks, file: FileDiff): 'viewed' | 'changed' | 'none' {
  if (!Object.hasOwn(marks, file.path)) return 'none';
  return marks[file.path] === diffHash(file) ? 'viewed' : 'changed';
}
