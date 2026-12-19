import { createEffect, on, onCleanup } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { CardGitStatus } from '../../../shared/types';
import type { ProjectScope } from '../projects/projectContext';
import { settingsView } from '../settings/settingsStore';

const POLL_MS = 10_000;

/** Each open project's cards' git, by project folder and then task. */
const [store, setStore] = createStore<Record<string, Record<string, CardGitStatus> | undefined>>({});

/** Undefined until git has answered for the task, and while Git status on cards is off. */
export const cardGitOf = (dir: string, taskId: string): CardGitStatus | undefined => store[dir]?.[taskId];

/**
 * Keeps the project's cards' git read, every 10 s while Git status on cards is on, its pane shows and the window is
 * visible, one read at a time. Off, nothing is asked and nothing shows. Called once by the project's board.
 */
export function pollCardGit(project: ProjectScope): void {
  // Only the switch is tracked: the reads below, the pane's showing among them, start nothing over.
  createEffect(on(() => settingsView()?.git.cardStatus, (enabled) => {
    if (!enabled) return;
    // Set once it is switched off or the board goes: a slow answer then shows nothing.
    let cancelled = false;
    let inFlight = false;
    const refresh = () => {
      if (inFlight || document.visibilityState !== 'visible' || !project.shown()) return;
      inFlight = true;
      window.mainframe
        .cardGitStatus(project.dir)
        .then((status) => {
          if (!cancelled) setStore(project.dir, reconcile(status));
        })
        .catch((err: unknown) => console.warn(`[git] could not read the cards' git of ${project.dir}`, err))
        .finally(() => {
          inFlight = false;
        });
    };
    // At once when the pane comes on screen, rather than at the next tick.
    createEffect(on(project.shown, (shown) => shown && refresh(), { defer: true }));
    const timer = setInterval(refresh, POLL_MS);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    onCleanup(() => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      setStore(project.dir, undefined);
    });
  }));
}
