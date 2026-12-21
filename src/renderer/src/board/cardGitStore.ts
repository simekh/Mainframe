import { onCleanup } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { CardGitStatus } from '../../../shared/types';
import { pollWhileVisible } from '../polling';
import type { ProjectScope } from '../projects/projectContext';

const POLL_MS = 10_000;

/** Each open project's cards' git, by project folder and then task. */
const [store, setStore] = createStore<Record<string, Record<string, CardGitStatus> | undefined>>({});

/** Undefined until git has answered for the task. */
export const cardGitOf = (dir: string, taskId: string): CardGitStatus | undefined => store[dir]?.[taskId];

/**
 * Keeps the project's cards' git read, every 10 s while its pane shows and the window is visible, one read at a time.
 * Called once by the project's board.
 */
export function pollCardGit(project: ProjectScope): void {
  // Once the board goes, a slow answer shows nothing.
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
}
