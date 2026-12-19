import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import type { DiffView } from '../../shared/types';
import { DiffWindow } from './diffWindow';

/** The window `show` makes, doing nothing. */
vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = { send: () => {} };
    on() {}
    setTitle() {}
    isMinimized() {
      return false;
    }
    focus() {}
  },
  screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
}));
vi.mock('../windowOptions', () => ({ WINDOW_ICON: undefined, webPreferences: () => ({}) }));

const dataDir = mkdtempSync(join(tmpdir(), 'mainframe-diffwindow-'));
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

const viewOf = (seq: number, rev: number, taskTitle: string) =>
  ({ seq, rev, taskTitle, projectName: 'p', dir: '/p', taskId: 't', focus: '', scope: { kind: 'all' }, context: 3 }) as unknown as DiffView;

it("keep takes a later re-read of the open shown, and drops one of another open or older than the one it keeps", () => {
  const diff = new DiffWindow({
    parent: { isDestroyed: () => false, getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), webContents: { getZoomFactor: () => 1 } },
    dataDir,
    hidden: true,
    theme: () => 'ember',
    prepare: () => {},
    warn: () => {},
  } as unknown as ConstructorParameters<typeof DiffWindow>[0]);
  const first = diff.nextSeq();
  diff.show(viewOf(first, 0, 'A'));

  const reread = viewOf(first, diff.nextRev(), 'A again');
  const older = viewOf(first, diff.nextRev(), 'A older');
  const later = viewOf(first, diff.nextRev(), 'A later');
  diff.keep(reread);
  diff.keep(later);
  diff.keep(older);
  diff.keep(viewOf(first - 1, diff.nextRev(), 'another open'));
  expect(diff.current()).toBe(later);
});
