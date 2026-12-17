import { writeFile } from 'node:fs/promises';
import type { CheckResult, UpdateAvailable, UpdateHow, UpdateView } from '../../shared/types';
import { byHand, changelogAt, howToUpdate, releaseRemote, remoteNewest, runningVersion } from './updateGit';
import type { Updates } from './updates';
import { compareVersions, formatVersion, notesSince, type Version } from './versions';

/** The exit code that asks start.mjs to update to the tag in its file, then start Mainframe again. */
export const UPDATE_EXIT_CODE = 75;

export const FIRST_CHECK_MS = 10_000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const NO_REMOTE = 'This copy of Mainframe has no git remote to check.';

/** Why a check failed, in plain words: git's own message without the command line, or that the remote timed out. */
function plainWhy(err: unknown): string {
  const { killed, stderr } = err as { killed?: boolean; stderr?: unknown };
  if (killed) return "The remote didn't answer within 30 seconds.";
  if (typeof stderr === 'string' && stderr.trim()) return stderr.trim();
  return err instanceof Error ? err.message : String(err);
}

/** Where a release comes from: the remote and its tag. */
type Source = { remote: string; tag: string };

export interface UpdateDeps {
  /** The Mainframe clone to check and update. */
  dir: string;
  /** Where start.mjs reads the tag to update to; undefined when Mainframe wasn't started by it. */
  launcherFile: string | undefined;
  /** Why the last update did not happen, from start.mjs. */
  failure: string | undefined;
  onChange(view: UpdateView): void;
  /** Quits the normal way, ending in finishQuit(). */
  requestQuit(): void;
  /** Ends the app with this exit code. */
  exit(code: number): void;
}

/** Checks the clone's remote for newer releases, now and then and when asked, and hands one to start.mjs. One per app. */
export class UpdateService implements Updates {
  /** The running release, read once: it changes only by an update, which restarts the app. Null on any failure. */
  private readonly running: Promise<Version | null>;
  private current: Version | null = null;
  private available: UpdateAvailable | null = null;
  /** The remote and tag the known release came from, for install(). */
  private source: Source | null = null;
  private checking: Promise<CheckResult> | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly deps: UpdateDeps) {
    this.running = runningVersion(deps.dir).then(
      (v) => (this.current = v),
      () => null,
    );
    // After an update that didn't finish, the page opens its dialog at once, and a check finds the commands to
    // finish it by hand. It runs whether or not start() is called.
    if (deps.failure) void this.check();
  }

  /** Waits for the running version, so a released clone never shows as unreleased. */
  async view(): Promise<UpdateView> {
    await this.running;
    return this.snapshot();
  }

  /** Never rejects: a check that fails says why, and keeps the release it knew of. A check asked for during one joins it. */
  check(): Promise<CheckResult> {
    this.checking ??= this.runCheck().finally(() => (this.checking = null));
    return this.checking;
  }

  /**
   * Leaves the release's tag for start.mjs and quits. Asks git again how first: a commit or an edit since the check
   * would make a fast-forward fail. Rejects when it must be done by hand, with the view showing the commands.
   */
  async install(): Promise<void> {
    const { available, source } = this;
    if (!available || !source) throw new Error('There is no update to install.');
    const how = await this.how(source);
    // how() is by hand without a launcher file; the check only narrows its type.
    const file = this.deps.launcherFile;
    if (how.kind === 'by-hand' || !file) {
      this.show({ ...available, how }, source);
      throw new Error('This update has to be made by hand.');
    }
    await writeFile(file, source.tag);
    this.deps.requestQuit();
  }

  /** The automatic checks: the first shortly after start, then every 6 hours. After an update that didn't finish, the constructor made the first. */
  start(): void {
    this.timers.push(
      setTimeout(
        () => {
          void this.check();
          this.timers.push(setInterval(() => void this.check(), CHECK_EVERY_MS));
        },
        this.deps.failure ? CHECK_EVERY_MS : FIRST_CHECK_MS,
      ),
    );
  }

  stop(): void {
    // clearTimeout clears an interval too.
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  /** Ends in the code that has start.mjs take the update. */
  finishQuit(): void {
    this.deps.exit(UPDATE_EXIT_CODE);
  }

  private snapshot(): UpdateView {
    return {
      current: this.current && formatVersion(this.current),
      available: this.available,
      failure: this.deps.failure ?? null,
      downloading: null,
    };
  }

  /**
   * What git allows, and by hand when start.mjs didn't start the app (then nothing would take the update) or when its
   * last one-click update didn't finish (another click would likely fail the same way).
   */
  private async how({ remote, tag }: Source): Promise<UpdateHow> {
    const how = await howToUpdate(this.deps.dir, remote, tag);
    if (how.kind === 'by-hand') return how;
    if (this.deps.launcherFile === undefined) return byHand(remote, tag, 'not-launcher');
    return this.deps.failure ? byHand(remote, tag, 'one-click-failed') : how;
  }

  private async runCheck(): Promise<CheckResult> {
    const { dir } = this.deps;
    const current = await this.running;
    try {
      const remote = await releaseRemote(dir);
      if (!remote) return { kind: 'failed', why: NO_REMOTE };
      const latest = await remoteNewest(dir, remote);
      if (!latest || (current && compareVersions(latest, current) <= 0)) {
        this.show(null, null);
        return { kind: 'up-to-date' };
      }
      const source = { remote, tag: `v${formatVersion(latest)}` };
      // changelogAt fetches the tag, which howToUpdate needs, and start.mjs then updates to.
      const changelog = await changelogAt(dir, remote, source.tag);
      const how = await this.how(source);
      this.show({ latest: formatVersion(latest), notes: notesSince(changelog, current, latest), how }, source);
      return { kind: 'available' };
    } catch (err) {
      return { kind: 'failed', why: plainWhy(err) };
    }
  }

  /** Tells the page only when what it shows changes. */
  private show(available: UpdateAvailable | null, source: Source | null): void {
    const before = JSON.stringify(this.snapshot());
    this.available = available;
    this.source = source;
    const view = this.snapshot();
    if (JSON.stringify(view) !== before) this.deps.onChange(view);
  }
}
