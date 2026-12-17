import type { CheckResult, UpdateAvailable, UpdateHow, UpdateView } from '../../shared/types';
import { releaseNotesText } from './releaseNotes';
import { CHECK_EVERY_MS, FIRST_CHECK_MS, scheduleChecks, type Updates } from './updates';

const NO_FEED = 'This copy of Mainframe has no update feed.';
const CANNOT_INSTALL = "This copy of Mainframe can't install updates itself. Download the new version from its release page.";

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Whether two releases show the same. Here `how` is told by its kind alone: the release page and the password ask never change. */
function sameRelease(a: UpdateAvailable | null, b: UpdateAvailable | null): boolean {
  return a === b || (!!a && !!b && a.latest === b.latest && a.notes === b.notes && a.how.kind === b.how.kind);
}

/** The slice of electron-updater's AppUpdater that InstalledUpdates uses. */
export interface UpdaterPort {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  fullChangelog: boolean;
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string; releaseNotes?: string | { version: string; note: string | null }[] | null };
  } | null>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'download-progress', listener: (info: { percent: number }) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export interface InstalledUpdateDeps {
  updater: UpdaterPort;
  /** The running release. */
  version: string;
  /** The release page to download an update from by hand; null when the feed has none. */
  releasePage: string | null;
  /** The install asks for the system password: a .deb. */
  asksPassword: boolean;
  /** Why the install before this start failed, which relaunch() was given; null when none did. */
  failure: string | null;
  /** False for a build that can't install its updates: an unsigned Mac app, which Squirrel.Mac refuses. */
  canInstall: boolean;
  /** The build wrote an update feed (app-update.yml); one built off GitHub has none. */
  hasFeed: boolean;
  onChange(view: UpdateView): void;
  /** Quits the normal way, ending in finishQuit(). */
  requestQuit(): void;
  /**
   * Starts the running release again, to be handed `why` as its `failure`: the install failed after the quit had ended
   * its sessions and closed its window.
   */
  relaunch(why: string): void;
}

/** Checks the installed app's release feed, now and then and when asked, and downloads and installs a release. One per app. */
export class InstalledUpdates implements Updates {
  private available: UpdateAvailable | null = null;
  private failure: string | null;
  private downloading: number | null = null;
  private checking: Promise<CheckResult> | null = null;
  private installing: Promise<void> | null = null;
  private stopChecks: (() => void) | null = null;
  private finishing = false;

  constructor(private readonly deps: InstalledUpdateDeps) {
    const { updater } = deps;
    this.failure = deps.failure;
    // Nothing is downloaded or installed until the user asks.
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    // The notes of every release since the running one, not only the latest's.
    updater.fullChangelog = true;
    updater.on('download-progress', ({ percent }) => {
      if (this.downloading !== null) this.show({ downloading: Math.floor(percent) });
    });
    // The calls reject with the same error; without a listener the updater's emit would throw it instead. Once the
    // quit is finishing, nothing else would end the app, so the install's error starts the running release again, once,
    // saying why. A check still under way when the quit finished fails on its own, and emits before it rejects.
    updater.on('error', (err) => {
      console.warn('Update:', err.message);
      if (!this.finishing || this.checking) return;
      this.finishing = false;
      deps.relaunch(err.message || 'The update could not be installed.');
    });
    // After an install that failed, the page opens its dialog at once, and a check finds the release to download.
    if (deps.failure) void this.check();
  }

  view(): Promise<UpdateView> {
    return Promise.resolve(this.snapshot());
  }

  /** Never rejects: a check that fails says why, and keeps the release it knew of. A check asked for during one joins it. */
  check(): Promise<CheckResult> {
    this.checking ??= this.runCheck().finally(() => (this.checking = null));
    return this.checking;
  }

  /** Downloads the release and quits, once however often it is asked. Rejects when the download fails, with the view saying why. */
  install(): Promise<void> {
    if (!this.available) return Promise.reject(new Error('There is no update to install.'));
    if (!this.deps.canInstall) return Promise.reject(new Error(CANNOT_INSTALL));
    this.installing ??= this.runInstall().finally(() => (this.installing = null));
    return this.installing;
  }

  /** The automatic checks: the first shortly after start, then every 6 hours. After an install that failed, the constructor made the first. */
  start(): void {
    this.stopChecks = scheduleChecks(() => void this.check(), this.deps.failure ? CHECK_EVERY_MS : FIRST_CHECK_MS);
  }

  stop(): void {
    this.stopChecks?.();
    this.stopChecks = null;
  }

  /** Installs silently and starts the new release. */
  finishQuit(): void {
    this.finishing = true;
    this.deps.updater.quitAndInstall(true, true);
  }

  private snapshot(): UpdateView {
    return { current: this.deps.version, available: this.available, failure: this.failure, downloading: this.downloading, installed: true };
  }

  /**
   * One click, or the release page when there is one and the build can't install, or once an update has failed:
   * another click would likely fail the same way.
   */
  private how(failure: string | null): UpdateHow {
    const { releasePage, asksPassword, canInstall } = this.deps;
    if ((failure || !canInstall) && releasePage) return { kind: 'download', url: releasePage };
    return asksPassword ? { kind: 'one-click', asksPassword: true } : { kind: 'one-click' };
  }

  private async runCheck(): Promise<CheckResult> {
    if (!this.deps.hasFeed) return { kind: 'failed', why: NO_FEED };
    try {
      const result = await this.deps.updater.checkForUpdates();
      if (!result) return { kind: 'failed', why: NO_FEED };
      if (!result.isUpdateAvailable) {
        this.show({ available: null });
        return { kind: 'up-to-date' };
      }
      const { version, releaseNotes } = result.updateInfo;
      this.show({ available: { latest: version, notes: releaseNotesText(releaseNotes, version), how: this.how(this.failure) } });
      return { kind: 'available' };
    } catch (err) {
      return { kind: 'failed', why: messageOf(err) };
    }
  }

  private async runInstall(): Promise<void> {
    this.show({ downloading: 0 });
    try {
      await this.deps.updater.downloadUpdate();
    } catch (err) {
      const failure = messageOf(err);
      // how() offers the release page now.
      this.show({ downloading: null, failure, available: this.available && { ...this.available, how: this.how(failure) } });
      throw err;
    }
    this.deps.requestQuit();
  }

  /** Tells the page only when what it shows changes. */
  private show(change: Partial<Pick<UpdateView, 'available' | 'failure' | 'downloading'>>): void {
    const { available = this.available, failure = this.failure, downloading = this.downloading } = change;
    if (sameRelease(available, this.available) && failure === this.failure && downloading === this.downloading) return;
    this.available = available;
    this.failure = failure;
    this.downloading = downloading;
    this.deps.onChange(this.snapshot());
  }
}
