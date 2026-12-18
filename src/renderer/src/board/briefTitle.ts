import { cutAtWord, MAX_TASK_TITLE } from '../../../shared/cutAtWord';

/**
 * The title a task from New Task's one box starts with: the text's first non-blank line, cut at a word to fit. The whole
 * text stays the task's description, so the brief keeps that line once a naming run has renamed the task.
 */
export function briefTitle(text: string): string {
  return cutAtWord(text.trim().split('\n')[0].trim(), MAX_TASK_TITLE);
}
