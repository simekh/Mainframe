import type { DiffRequest, DiffView } from '../../../shared/types';

/**
 * Whether a re-read (`diffRead`) replaces the view shown: only one of the same open, read later. A re-read of another
 * task, or one that lands after a later click loaded the window, is dropped.
 */
export const takesRead = (shown: DiffView | null, next: DiffView): boolean =>
  shown !== null && next.seq === shown.seq && next.rev > shown.rev;

/**
 * What the window's re-reads ask for: the request picked last (a scope, a Context) while its read is on the way, else
 * the view's. A poll that started before the pick then reads what was picked, and can't land after it with the old
 * choice.
 */
export function rereadRequests() {
  let wanted: DiffRequest | null = null;
  return {
    /** Notes a pick; its read is done (`done`) once it lands or fails. */
    ask(req: DiffRequest): DiffRequest {
      wanted = req;
      return req;
    },
    done(req: DiffRequest): void {
      if (wanted === req) wanted = null;
    },
    /** Forgets every pick: another open starts afresh. */
    reset(): void {
      wanted = null;
    },
    of(shown: DiffRequest): DiffRequest {
      return wanted ?? { scope: shown.scope, context: shown.context };
    },
  };
}
