import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstalledUpdates, type UpdaterPort } from './installedUpdates';
import { releaseNotesText } from './releaseNotes';

const NOTES = [{ version: '0.5.0', note: '<p>New: reorder projects</p>' }];
const PAGE = 'https://github.com/someone/mainframe/releases/latest';

class FakeUpdater extends EventEmitter implements UpdaterPort {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  fullChangelog = false;
  checkForUpdates = vi.fn<UpdaterPort['checkForUpdates']>(async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: '0.5.0', releaseNotes: NOTES },
  }));
  downloadUpdate = vi.fn<UpdaterPort['downloadUpdate']>(async () => []);
  quitAndInstall = vi.fn<UpdaterPort['quitAndInstall']>();
}

function make(over: { asksPassword?: boolean; releasePage?: string | null } = {}) {
  const updater = new FakeUpdater();
  const onChange = vi.fn();
  const requestQuit = vi.fn();
  const relaunch = vi.fn();
  const updates = new InstalledUpdates({
    updater,
    version: '0.4.0',
    releasePage: over.releasePage === undefined ? PAGE : over.releasePage,
    asksPassword: over.asksPassword ?? false,
    onChange,
    requestQuit,
    relaunch,
  });
  return { updates, updater, onChange, requestQuit, relaunch };
}

afterEach(() => vi.useRealTimers());

describe('InstalledUpdates.check', () => {
  it('is up to date when the feed has the running version, and downloads nothing by itself', async () => {
    const { updates, updater, onChange } = make();
    updater.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: '0.4.0' } });
    expect(await updates.check()).toEqual({ kind: 'up-to-date' });
    expect(await updates.view()).toEqual({ current: '0.4.0', available: null, failure: null, downloading: null });
    expect(onChange).not.toHaveBeenCalled();
    expect(updater.autoDownload).toBe(false);
  });

  it.each([
    ['one click', false, { kind: 'one-click' }],
    ['one click that asks for a password, for a .deb', true, { kind: 'one-click', asksPassword: true }],
  ])('finds a newer release, with its notes, taken by %s', async (_name, asksPassword, how) => {
    const { updates, onChange } = make({ asksPassword });
    expect(await updates.check()).toEqual({ kind: 'available' });
    const view = await updates.view();
    expect(view.available).toEqual({ latest: '0.5.0', notes: releaseNotesText(NOTES, '0.5.0'), how });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(view);
  });

  it.each([
    ['there is no update feed', () => Promise.resolve(null), 'This copy of Mainframe has no update feed.'],
    ['the feed fails', () => Promise.reject(new Error('net::ERR_INTERNET_DISCONNECTED')), 'net::ERR_INTERNET_DISCONNECTED'],
  ])('says why it failed when %s', async (_name, answer, why) => {
    const { updates, updater } = make();
    updater.checkForUpdates.mockImplementation(answer);
    expect(await updates.check()).toEqual({ kind: 'failed', why });
  });
});

describe('InstalledUpdates.install', () => {
  it('downloads once, showing how far it got, then quits and installs', async () => {
    const { updates, updater, requestQuit } = make();
    let done!: (files: string[]) => void;
    updater.downloadUpdate.mockReturnValue(new Promise((resolve) => (done = resolve)));
    await updates.check();
    const installs = [updates.install(), updates.install()];
    updater.emit('download-progress', { percent: 42.7, transferred: 427, total: 1000, bytesPerSecond: 100 });
    expect((await updates.view()).downloading).toBe(42);
    expect(requestQuit).not.toHaveBeenCalled();
    done(['/cache/Mainframe.zip']);
    await Promise.all(installs);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(requestQuit).toHaveBeenCalledTimes(1);
    updates.finishQuit();
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });

  it.each([
    ['offers the release page to download it by hand', PAGE, { kind: 'download', url: PAGE }],
    ['keeps one click when there is no release page', null, { kind: 'one-click' }],
  ] as const)('when the download fails, says why and %s', async (_name, releasePage, how) => {
    const { updates, updater, requestQuit } = make({ releasePage });
    updater.downloadUpdate.mockRejectedValue(new Error('sha512 checksum mismatch'));
    await updates.check();
    await expect(updates.install()).rejects.toThrow('sha512 checksum mismatch');
    const view = await updates.view();
    expect(view).toMatchObject({ downloading: null, failure: 'sha512 checksum mismatch' });
    expect(view.available?.how).toEqual(how);
    expect(requestQuit).not.toHaveBeenCalled();
  });
});

describe('InstalledUpdates.finishQuit', () => {
  it.each([
    ['starts the running release again, once, when the install fails', true, 1],
    ['leaves the app alone on an error before it', false, 0],
  ])('%s', async (_name, finishing, relaunches) => {
    const { updates, updater, relaunch } = make();
    await updates.check();
    await updates.install();
    if (finishing) updates.finishQuit();
    updater.emit('error', new Error('pkexec: Request dismissed'));
    updater.emit('error', new Error('dpkg failed'));
    expect(relaunch).toHaveBeenCalledTimes(relaunches);
  });
});

describe('InstalledUpdates.start', () => {
  it('checks 10 s after start, then every 6 hours, until stopped', async () => {
    vi.useFakeTimers();
    const { updates, updater } = make();
    updates.start();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    updates.stop();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });
});
