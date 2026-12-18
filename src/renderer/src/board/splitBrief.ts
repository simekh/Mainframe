import { cutAtWord, MAX_TASK_TITLE } from '../../../shared/cutAtWord';

/**
 * New Task's one box as a task's title and description. The title is the first non-blank line; the description is the
 * lines after it, so the opening prompt reads as when the two were typed apart. A longer first line is cut at a word for
 * the title, and the whole text stays the description, so nothing is lost.
 */
export function splitBrief(text: string): { title: string; description: string } {
  const lines = text.trim().split('\n');
  const first = lines[0].trim();
  if (first.length <= MAX_TASK_TITLE) return { title: first, description: lines.slice(1).join('\n').trim() };
  return { title: cutAtWord(first, MAX_TASK_TITLE), description: text.trim() };
}
