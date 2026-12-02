import type { Lane } from '../board/lanes';

/** One task on the board as the pings see it. */
export interface LaneRow {
  id: string;
  lane: Lane;
  /** Its session has reported something other than idle: a restored or reopened one that never worked has not. */
  started: boolean;
  /** The user is looking at its session: the window focused, its project on screen, it selected with the panel open. */
  lookedAt: boolean;
}

/**
 * The tasks to ping for, in row order: in Needs you now, in Working before, started, and not looked at. A task seen for
 * the first time has no lane before, so cards restored at start never ping.
 */
export function pingsFor(before: ReadonlyMap<string, Lane>, rows: readonly LaneRow[]): string[] {
  return rows.filter((r) => r.lane === 'needs-you' && before.get(r.id) === 'working' && r.started && !r.lookedAt).map((r) => r.id);
}
