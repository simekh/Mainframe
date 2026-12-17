import type { CheckResult, UpdateView } from '../../shared/types';

export const FIRST_CHECK_MS = 10_000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Mainframe's updates, as the page and the quit see them: from git for a clone, from the release feed when installed. */
export interface Updates {
  view(): Promise<UpdateView>;
  /** Never rejects: a check that fails says why. */
  check(): Promise<CheckResult>;
  /** Takes the known release and quits; rejects when it can't, with the view saying why. */
  install(): Promise<void>;
  /** The automatic checks, now and then. */
  start(): void;
  stop(): void;
  /** Ends a quit that install() asked for, once the sessions have ended, so the update is taken. */
  finishQuit(): void;
}

/** Runs `check` after `firstDelayMs`, then every 6 hours. Returns what stops it. */
export function scheduleChecks(check: () => void, firstDelayMs: number): () => void {
  let interval: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    check();
    interval = setInterval(check, CHECK_EVERY_MS);
  }, firstDelayMs);
  return () => {
    clearTimeout(first);
    clearInterval(interval);
  };
}
