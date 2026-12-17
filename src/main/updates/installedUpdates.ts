import type { CheckResult, UpdateAvailable, UpdateHow, UpdateView } from '../../shared/types';
import { releaseNotesText } from './releaseNotes';
import { CHECK_EVERY_MS, FIRST_CHECK_MS } from './updateService';
import type { Updates } from './updates';

const NO_FEED = 'This copy of Mainframe has no update feed.';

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
  onChange(view: UpdateView): void;
  /** Quits the normal way, ending in finishQuit(). */
  requestQuit(): void;
  /** Starts the running release again: the install failed after the quit had ended its sessions and closed its window. */
  relaunch(): void;
}

/** Checks the installed app's release feed, now and then and when asked, and downloads and installs a release. One per app. */
export class InstalledUpdates implements Updates {
  private available: UpdateAvailable | null = null;
  private failure: string | null = null;
  private downloading: number | null = null;
  private checking: Promise<CheckResult> | null = null;
  private installing: Promise<void> | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private finishing = false;

  constructor(private readonly deps: InstalledUpdateDeps) {
    const { updater } = deps;
    // Nothing is downloaded or installed until the user asks.
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    // The notes of every release since the running one, not only the latest's.
    updater.fullChangelog = true;
    updater.on('download-progress', ({ percent }) => {
      if (this.downloading !== null) this.show({ downloading: Math.floor(percent) });
    });
    // The calls reject with the same error; without a listener the updater's emit would throw it instead. Once the
    // quit is finishing, nothing else would end the app, so the error starts the running release again, once.
    updater.on('error', (err) => {
      console.warn('Update:', err.message);
      if (!this.finishing) return;
      this.finishing = false;
      deps.relaunch();
    });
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
    this.installing ??= this.runInstall().finally(() => (this.installing = null));
    return this.installing;
  }

  /** The automatic checks: the first shortly after start, then every 6 hours. */
  start(): void {
    this.timers.push(
      setTimeout(() => {
        void this.check();
        this.timers.push(setInterval(() => void this.check(), CHECK_EVERY_MS));
      }, FIRST_CHECK_MS),
    );
  }

  stop(): void {
    // clearTimeout clears an interval too.
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  /** Installs silently and starts the new release. */
  finishQuit(): void {
    this.finishing = true;
    this.deps.updater.quitAndInstall(true, true);
  }

  private snapshot(): UpdateView {
    return { current: this.deps.version, available: this.available, failure: this.failure, downloading: this.downloading };
  }

  /** One click, or, once a download has failed, the release page when there is one: another click would likely fail the same way. */
  private how(): UpdateHow {
    const { releasePage, asksPassword } = this.deps;
    if (this.failure && releasePage) return { kind: 'download', url: releasePage };
    return asksPassword ? { kind: 'one-click', asksPassword: true } : { kind: 'one-click' };
  }

  private async runCheck(): Promise<CheckResult> {
    try {
      const result = await this.deps.updater.checkForUpdates();
      if (!result) return { kind: 'failed', why: NO_FEED };
      if (!result.isUpdateAvailable) {
        this.show({ available: null });
        return { kind: 'up-to-date' };
      }
      const { version, releaseNotes } = result.updateInfo;
      this.show({ available: { latest: version, notes: releaseNotesText(releaseNotes, version), how: this.how() } });
      return { kind: 'available' };
    } catch (err) {
      return { kind: 'failed', why: err instanceof Error ? err.message : String(err) };
    }
  }

  private async runInstall(): Promise<void> {
    this.show({ downloading: 0 });
    try {
      await this.deps.updater.downloadUpdate();
    } catch (err) {
      this.show({ downloading: null, failure: err instanceof Error ? err.message : String(err) });
      // how() offers the release page now.
      if (this.available) this.show({ available: { ...this.available, how: this.how() } });
      throw err;
    }
    this.deps.requestQuit();
  }

  /** Tells the page only when what it shows changes. */
  private show(change: Partial<Pick<UpdateView, 'available' | 'failure' | 'downloading'>>): void {
    const before = JSON.stringify(this.snapshot());
    if (change.available !== undefined) this.available = change.available;
    if (change.failure !== undefined) this.failure = change.failure;
    if (change.downloading !== undefined) this.downloading = change.downloading;
    const view = this.snapshot();
    if (JSON.stringify(view) !== before) this.deps.onChange(view);
  }
}
