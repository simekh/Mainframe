import { createEffect, createMemo, on, onCleanup } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { CardGitStatus } from '../../../shared/types';
import { pollWhileVisible } from '../polling';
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
  // Only the switch is tracked, as a memo so a save of other settings starts nothing over; nor do the reads below, the
  // pane's showing among them.
  const enabled = createMemo(() => settingsView()?.git.cardStatus);
  createEffect(on(enabled, (enabled) => {
    if (!enabled) return;
    // Once it is switched off or the board goes, a slow answer shows nothing.
    pollWhileVisible(
      POLL_MS,
      (current) =>
        window.mainframe
          .cardGitStatus(project.dir)
          .then((status) => {
            if (current()) setStore(project.dir, reconcile(status));
          })
          .catch((err: unknown) => console.warn(`[git] could not read the cards' git of ${project.dir}`, err)),
      project.shown,
    );
    onCleanup(() => setStore(project.dir, undefined));
  }));
}
