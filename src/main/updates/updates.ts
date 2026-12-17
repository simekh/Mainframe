import type { CheckResult, UpdateView } from '../../shared/types';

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
