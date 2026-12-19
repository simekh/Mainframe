import type { DiffLine } from '../../../shared/types';

/** One row of the side-by-side view: the old line on the left, the new on the right, either missing. */
export interface SideRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/** A hunk's lines as side-by-side rows: context on both sides, and each run of removed lines beside the added ones after it. */
export function pairRows(hunk: DiffLine[]): SideRow[] {
  const rows: SideRow[] = [];
  for (let i = 0; i < hunk.length; ) {
    if (hunk[i].kind === 'context') {
      rows.push({ left: hunk[i], right: hunk[i] });
      i++;
      continue;
    }
    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    while (i < hunk.length && hunk[i].kind === 'remove') removed.push(hunk[i++]);
    while (i < hunk.length && hunk[i].kind === 'add') added.push(hunk[i++]);
    for (let k = 0; k < Math.max(removed.length, added.length); k++)
      rows.push({ left: removed[k] ?? null, right: added[k] ?? null });
  }
  return rows;
}
