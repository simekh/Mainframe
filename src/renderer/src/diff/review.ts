import type { DiffLine, DiffScope } from '../../../shared/types';
import { readPerTask, writePerTask } from './perTask';

/** A comment on a run of lines on one side of a file's diff, kept for its task until it is sent or discarded. */
export interface DraftComment {
  id: string;
  path: string;
  /** What the window showed when it was written: its lines are numbered there. */
  scope: DiffScope;
  /** Old for a removed line (the left side by side), new for an added or unchanged one. */
  side: 'old' | 'new';
  from: number;
  to: number;
  /** The lines commented on, as they read when the comment was saved. */
  quote: string[];
  text: string;
}

/** Where the comment being written is. Kept by the window, so a re-read of the files keeps it; its text is kept apart. */
export interface CommentBox {
  path: string;
  side: DraftComment['side'];
  from: number;
  to: number;
}

/** A line's number on a side: a removed line has none on the new side, an added one none on the old. */
export const numberOn = (line: DiffLine, side: DraftComment['side']) => (side === 'old' ? line.oldLine : line.newLine);

/** The text of a file's lines from `from` to `to` on one side, as its hunks show them. */
export function linesOn(hunks: DiffLine[][], side: DraftComment['side'], from: number, to: number): string[] {
  return hunks.flat().flatMap((line) => {
    const n = numberOn(line, side);
    return n !== null && n >= from && n <= to ? [line.text] : [];
  });
}

/** Whether two scopes are the same: the same kind, and for a commit the same one. */
export const sameScope = (a: DiffScope, b: DiffScope) =>
  a.kind === b.kind && (a.kind !== 'commit' || (b.kind === 'commit' && a.sha === b.sha));

/**
 * Where a saved comment shows in its file's lines as read now: under its last line when the lines shown in its range
 * read as they did (`placed`), apart when its whole range shows and has changed since (`outdated`), or otherwise
 * (`hidden`: less Context, say, or a range written across a gap between hunks that now shows more).
 */
export function draftPlace(draft: DraftComment, hunks: DiffLine[][]): 'placed' | 'outdated' | 'hidden' {
  const now = linesOn(hunks, draft.side, draft.from, draft.to);
  if (now.length === draft.quote.length && now.every((line, i) => line === draft.quote[i])) return 'placed';
  const span = draft.to - draft.from + 1;
  return now.length === span && draft.quote.length === span ? 'outdated' : 'hidden';
}

const DRAFTS_KEY = 'mainframe.drafts';

/** The task's unsent comments, kept over a close of the window; none when it has no stored ones. */
export const readDrafts = (storage: Pick<Storage, 'getItem'>, dir: string, taskId: string): DraftComment[] =>
  readPerTask<DraftComment[]>(storage, DRAFTS_KEY, dir, taskId) ?? [];

/** Stores the task's unsent comments, keeping only the tasks written last. */
export const writeDrafts = (
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  dir: string,
  taskId: string,
  drafts: DraftComment[],
  now: number,
) => writePerTask(storage, DRAFTS_KEY, dir, taskId, drafts, now);

/** "line 4", or "lines 12–18". */
export const placeOf = (c: { from: number; to: number }) => (c.from === c.to ? `line ${c.from}` : `lines ${c.from}–${c.to}`);

/** How much of the commented lines a comment quotes: enough to place it, not the whole of a long range. */
const QUOTE_LINES = 5;
const QUOTE_CHARS = 200;

/**
 * The comments as one message to the task's agent: each under its file, lines and side (and the commit, for one made
 * on a commit), with what it quotes.
 */
export function reviewMessage(drafts: DraftComment[]): string {
  const sorted = [...drafts].sort((a, b) => (a.path === b.path ? a.from - b.from : a.path < b.path ? -1 : 1));
  const parts = sorted.map((d) =>
    [
      `${d.path} ${placeOf(d)} (${d.side})${d.scope.kind === 'commit' ? ` in commit ${d.scope.sha.slice(0, 7)}` : ''}:`,
      ...d.quote.slice(0, QUOTE_LINES).map((line) => `> ${line.slice(0, QUOTE_CHARS)}`),
      d.text,
    ].join('\n'),
  );
  return ['Review comments on your changes:', ...parts].join('\n\n');
}
