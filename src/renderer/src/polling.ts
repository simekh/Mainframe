import { createEffect, on, onCleanup } from 'solid-js';

/**
 * Calls `read` now, every `ms`, and when the window shows again, while the window is visible and, with `shown`, while
 * that is true (and at once when it turns true). One call at a time. Stops when the calling scope is cleaned up, after
 * which the `current` it was handed is false, so a late answer can be dropped. `read` handles its own failures.
 */
export function pollWhileVisible(ms: number, read: (current: () => boolean) => Promise<unknown>, shown?: () => boolean): void {
  let cancelled = false;
  let inFlight = false;
  const current = () => !cancelled;
  const release = () => {
    inFlight = false;
  };
  const poll = () => {
    if (inFlight || document.visibilityState !== 'visible' || (shown && !shown())) return;
    inFlight = true;
    read(current).then(release, release);
  };
  if (shown) createEffect(on(shown, (now) => now && poll(), { defer: true }));
  const timer = setInterval(poll, ms);
  document.addEventListener('visibilitychange', poll);
  poll();
  onCleanup(() => {
    cancelled = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', poll);
  });
}
