import type { Ping } from '../../shared/types';

/** What the Notifier uses of Electron's Notification. */
export interface NotificationLike {
  on(event: 'show' | 'click' | 'close', cb: () => void): void;
  on(event: 'failed', cb: (e: unknown, error: string) => void): void;
  show(): void;
}

export interface NotifierDeps {
  platform: NodeJS.Platform;
  /** The Settings switch, read at each ping. */
  enabled(): boolean;
  makeNotification(options: { title: string; body: string }): NotificationLike;
  /** Windows: flashes the taskbar button until the window is focused. */
  flash(): void;
  /** A click on the banner: bring the card on screen. */
  onClick(dir: string, taskId: string): void;
  /** Why the last banner wasn't shown; null once one is. */
  onProblem(why: string | null): void;
}

/**
 * Shows the ping for a card that has just entered Needs you: a system banner, with the system's own sound, on macOS and
 * Linux; on Windows, where a banner needs a Start Menu shortcut Mainframe doesn't make, a flash of the taskbar button.
 */
export class Notifier {
  /** Kept until they are done with: Electron drops the handlers of a notification that is collected, and a later click would reach nothing. */
  private readonly live = new Set<NotificationLike>();

  constructor(private readonly deps: NotifierDeps) {}

  ping(p: Ping): void {
    if (!this.deps.enabled()) return;
    if (this.deps.platform === 'win32') {
      this.deps.flash();
      return;
    }
    const n = this.deps.makeNotification({ title: p.title, body: p.body });
    this.live.add(n);
    const done = () => this.live.delete(n);
    n.on('show', () => this.deps.onProblem(null));
    n.on('click', () => {
      done();
      this.deps.onClick(p.dir, p.taskId);
    });
    n.on('close', done);
    n.on('failed', (_e, error) => {
      done();
      this.deps.onProblem(
        this.deps.platform === 'darwin'
          ? `macOS didn't show Mainframe's notification (${error}). Allow Mainframe in System Settings › Notifications, or start Mainframe with npm start if it isn't listed there.`
          : `The notification couldn't be shown (${error}).`,
      );
    });
    n.show();
  }
}
