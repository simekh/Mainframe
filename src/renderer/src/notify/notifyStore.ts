import { createEffect, createRoot, createSignal } from 'solid-js';
import { laneOf, stateLabel, type Lane } from '../board/lanes';
import { isShown, projectsStore, revealProject } from '../projects/projectsStore';
import { onBoard } from '../taskModel';
import { needsYouCount, sessionOf, showTask, tasksOf } from '../tasksStore';
import { drawOverlay } from './overlay';
import { pingsFor, type LaneRow } from './pings';

/** Why the last notification wasn't shown, as main said; null once one is. */
const [problem, setProblem] = createSignal<string | null>(null);
export const notifyProblem = problem;

let installed = false;

/**
 * Starts the notifications, once the projects have started: a ping for each card that enters Needs you in any open
 * project, the Needs you total of them all for the app's icon, and a clicked notification's card brought on screen.
 */
export function installNotifications(): void {
  if (installed) return;
  installed = true;
  window.mainframe.onShowTask(({ dir, taskId }) => showTask(dir, taskId, revealProject));
  window.mainframe.onNotifyProblem(setProblem);
  createRoot(() => {
    // Each task's lane at the last change, to tell which cards have just entered Needs you.
    let before = new Map<string, Lane>();
    createEffect(() => {
      const rows: (LaneRow & { send: () => void })[] = [];
      for (const { dir, name } of projectsStore.projects) {
        const { tasks, selectedId, panelOpen } = tasksOf(dir);
        for (const task of tasks.filter(onBoard)) {
          const session = sessionOf(task);
          rows.push({
            id: task.id,
            lane: laneOf(task, session),
            started: session?.started ?? false,
            lookedAt: document.hasFocus() && isShown(dir) && selectedId === task.id && panelOpen !== false,
            send: () => window.mainframe.ping({ dir, taskId: task.id, title: task.title, body: `${name} · ${stateLabel(task, session).text}` }),
          });
        }
      }
      const pinged = new Set(pingsFor(before, rows));
      for (const row of rows) if (pinged.has(row.id)) row.send();
      before = new Map(rows.map((row) => [row.id, row.lane]));
    });

    let sent = -1;
    createEffect(() => {
      const total = projectsStore.projects.reduce((sum, { dir }) => sum + needsYouCount(dir), 0);
      if (total === sent) return;
      sent = total;
      window.mainframe.setAttention(total, window.mainframe.platform === 'win32' && total > 0 ? drawOverlay(total) : null);
    });
  });
}
