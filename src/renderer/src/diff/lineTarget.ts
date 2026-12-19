import type { DiffLine } from '../../../shared/types';

/**
 * The line of the file as it is now that the hunk's `index`th line opens at: its own new number; for a removed line,
 * where it stood: the next line's in the hunk with one, else the previous one's + 1, else 1.
 */
export function newLineFor(hunk: DiffLine[], index: number): number {
  const own = hunk[index].newLine;
  if (own !== null) return own;
  const next = hunk.slice(index + 1).find((l) => l.newLine !== null);
  if (next) return next.newLine!;
  const previous = hunk.slice(0, index).findLast((l) => l.newLine !== null);
  return previous ? previous.newLine! + 1 : 1;
}
