import type { DiffView } from '../../../shared/types';

/**
 * Whether a re-read (`diffRead`) replaces the view shown: only one of the same open, read later. A re-read of another
 * task, or one that lands after a later click loaded the window, is dropped.
 */
export const takesRead = (shown: DiffView | null, next: DiffView): boolean =>
  shown !== null && next.seq === shown.seq && next.rev > shown.rev;
