import { describe, expect, it } from 'vitest';
import type { Ping } from '../../shared/types';
import { Notifier, type NotificationLike } from './notifier';

const PING: Ping = { dir: '/p/one', taskId: 't1', title: 'Fix the login', body: 'one · Needs input' };

/** A Notifier over fakes: the notifications it made (with their handlers), the flashes and what it reported. */
function harness(platform: NodeJS.Platform, on = true) {
  const made: { options: { title: string; body: string }; shown: boolean; fire(event: string, ...args: unknown[]): void }[] = [];
  const clicks: [string, string][] = [];
  const problems: (string | null)[] = [];
  let flashes = 0;
  const notifier = new Notifier({
    platform,
    enabled: () => on,
    makeNotification: (options) => {
      const handlers = new Map<string, (...args: unknown[]) => void>();
      const n = { options, shown: false, fire: (event: string, ...args: unknown[]) => handlers.get(event)?.(...args) };
      made.push(n);
      const like: NotificationLike = {
        on: (event: string, cb: (...args: never[]) => void) => void handlers.set(event, cb as (...args: unknown[]) => void),
        show: () => void (n.shown = true),
      };
      return like;
    },
    flash: () => void flashes++,
    onClick: (dir, taskId) => void clicks.push([dir, taskId]),
    onProblem: (why) => void problems.push(why),
  });
  return { notifier, made, clicks, problems, flashes: () => flashes };
}

describe('Notifier', () => {
  it.each([
    ['darwin', true, 1, 0],
    ['linux', true, 1, 0],
    ['win32', true, 0, 1],
    ['darwin', false, 0, 0],
    ['linux', false, 0, 0],
    ['win32', false, 0, 0],
  ] as const)('on %s with pings on: %s, it shows %i banner(s) and flashes %i time(s)', (platform, on, banners, flashes) => {
    const h = harness(platform, on);
    h.notifier.ping(PING);
    expect(h.made.filter((n) => n.shown).map((n) => n.options)).toEqual(Array(banners).fill({ title: PING.title, body: PING.body }));
    expect(h.flashes()).toBe(flashes);
  });

  it('a click on the banner reveals its card', () => {
    const h = harness('darwin');
    h.notifier.ping(PING);
    h.made[0].fire('click');
    expect(h.clicks).toEqual([[PING.dir, PING.taskId]]);
  });

  it.each([
    [
      'darwin',
      "macOS didn't show Mainframe's notification (Notifications are not allowed for this application). Allow Mainframe in System Settings › Notifications, or start Mainframe with npm start if it isn't listed there.",
    ],
    ['linux', "The notification couldn't be shown (Notifications are not allowed for this application)."],
  ] as const)('on %s a failed banner says why, and the next one shown clears it', (platform, why) => {
    const h = harness(platform);
    h.notifier.ping(PING);
    h.made[0].fire('failed', {}, 'Notifications are not allowed for this application');
    h.notifier.ping(PING);
    h.made[1].fire('show');
    expect(h.problems).toEqual([why, null]);
  });
});
