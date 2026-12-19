import { createStore } from 'solid-js/store';

/** What a git button last said for a task: done, or git's words for why not. */
export interface GitOutcome {
  ok: boolean;
  text: string;
}

interface TaskButtons {
  running: boolean;
  outcome: GitOutcome | null;
}

/**
 * Each task's git buttons, by project folder and then task: kept apart from the panel, so a push still running, or
 * its result, is there when the task is selected again.
 */
const [store, setStore] = createStore<Record<string, Record<string, TaskButtons> | undefined>>({});

export const gitButtonsOf = (dir: string, taskId: string): TaskButtons | undefined => store[dir]?.[taskId];

export function setGitButtons(dir: string, taskId: string, patch: Partial<TaskButtons>): void {
  setStore(dir, (tasks) => ({ ...tasks, [taskId]: { running: false, outcome: null, ...tasks?.[taskId], ...patch } }));
}
