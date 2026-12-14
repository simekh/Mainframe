/** A copy of the list with the item at `from` now at `to`. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const copy = [...list];
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}

/**
 * Where the row at `from` lands once dragged by `dy`: past each row whose middle its leading edge has passed. The edge
 * rather than its own middle, which in rows of unlike heights may never get as far as the last row's.
 */
export function dropIndex(rows: readonly { top: number; bottom: number }[], from: number, dy: number): number {
  const { top, bottom } = rows[from];
  return rows.filter((row, i) => i !== from && (row.top + row.bottom) / 2 < (i < from ? top : bottom) + dy).length;
}

/** Which way another row slides while the row at `from` hovers over the slot at `to`: up (-1), down (1) or not at all. */
export function shiftOf(i: number, from: number, to: number): -1 | 0 | 1 {
  if (from < i && i <= to) return -1;
  if (to <= i && i < from) return 1;
  return 0;
}
