import { createEffect, createMemo, createRoot, createSignal } from 'solid-js';
import type { TaskView } from '../../../shared/types';
import { laneOf, stateLabel, type Lane } from '../board/lanes';
import { allNeedsYou, isShown, projectsStore, revealProject } from '../projects/projectsStore';
import { onBoard } from '../taskModel';
import { sessionOf, showTask, tasksOf } from '../tasksStore';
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
      const rows: (LaneRow & { dir: string; project: string; task: TaskView })[] = [];
      for (const { dir, name } of projectsStore.projects) {
        const { tasks, selectedId, panelOpen } = tasksOf(dir);
        for (const task of tasks.filter(onBoard)) {
          const session = sessionOf(task);
          rows.push({
            id: task.id,
            lane: laneOf(task, session),
            // A trust question is the session's first ask: it reports nothing before it.
            started: (session?.started ?? false) || task.session?.asksTrust === true,
            lookedAt: document.hasFocus() && isShown(dir) && selectedId === task.id && panelOpen !== false,
            dir,
            project: name,
            task,
          });
        }
      }
      const pinged = new Set(pingsFor(before, rows));
      for (const { id, dir, project, task } of rows.filter((row) => pinged.has(row.id))) {
        window.mainframe.ping({ dir, taskId: id, title: task.title, body: `${project} · ${stateLabel(task, sessionOf(task)).text}` });
      }
      before = new Map(rows.map((row) => [row.id, row.lane]));
    });

    // A memo, so the count goes to main only when it changes.
    const total = createMemo(allNeedsYou);
    createEffect(() => {
      const count = total();
      window.mainframe.setAttention(count, window.mainframe.platform === 'win32' && count > 0 ? drawOverlay(count) : null);
    });
  });
}
