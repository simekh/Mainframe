import { app, nativeImage, Notification, type BrowserWindow } from 'electron';
import type { NotificationLike, NotifierDeps } from './notifier';

/** Where the notifications reach the system: the banner, Windows' taskbar flash, and the count on the app's icon. */
export interface NotifyOutlets {
  makeNotification: NotifierDeps['makeNotification'];
  flash(): void;
  /** `overlay`: Windows' taskbar mark for the count, drawn by the page. */
  showCount(count: number, overlay: string | null): void;
}

export function systemOutlets(win: BrowserWindow): NotifyOutlets {
  return {
    makeNotification: (options) => new Notification(options),
    // Not while focused: the flash stops at the window's next focus, which a focused window never gets.
    flash: () => {
      if (!win.isFocused()) win.flashFrame(true);
    },
    showCount: (count, overlay) => {
      // Linux has no count: Electron 44 dropped its badge there.
      if (process.platform === 'darwin') app.setBadgeCount(count);
      else if (process.platform === 'win32') {
        win.setOverlayIcon(count > 0 && overlay ? nativeImage.createFromDataURL(overlay) : null, count > 0 ? `${count} waiting for you` : '');
      }
    },
  };
}

/** What an e2e run records in `globalThis.__mainframeNotify`: `click` fires the recorded banner's click. */
interface NotifyRecord {
  pings: { title: string; body: string; click(): void }[];
  counts: number[];
}

/** An e2e run's outlets (MAINFRAME_E2E=1): a record in place of the system, so no test posts a banner or asks for permission. */
export function recordingOutlets(): NotifyOutlets {
  const record: NotifyRecord = { pings: [], counts: [] };
  (globalThis as { __mainframeNotify?: NotifyRecord }).__mainframeNotify = record;
  return {
    makeNotification: ({ title, body }) => {
      const handlers = new Map<string, () => void>();
      return {
        on: ((event: string, cb: () => void) => void handlers.set(event, cb)) as NotificationLike['on'],
        show: () => void record.pings.push({ title, body, click: () => handlers.get('click')?.() }),
      };
    },
    flash: () => {},
    showCount: (count) => void record.counts.push(count),
  };
}
