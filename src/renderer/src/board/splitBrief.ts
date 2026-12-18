/** The longest title New Task makes from its text; the card clamps it further. */
const MAX_TITLE = 80;

/**
 * New Task's one box as a task's title and description. The title is the first non-blank line; the description is the
 * lines after it, so the opening prompt reads as when the two were typed apart. A longer first line is cut at a word for
 * the title, and the whole text stays the description, so nothing is lost.
 */
export function splitBrief(text: string): { title: string; description: string } {
  const lines = text.trim().split('\n');
  const first = lines[0].trim();
  if (first.length <= MAX_TITLE) return { title: first, description: lines.slice(1).join('\n').trim() };
  const lastSpace = first.lastIndexOf(' ', MAX_TITLE);
  return { title: (lastSpace > 0 ? first.slice(0, lastSpace) : first.slice(0, MAX_TITLE)).trim(), description: text.trim() };
}
