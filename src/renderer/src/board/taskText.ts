const MAX_TITLE_LENGTH = 60;

/**
 * New Task's one box, as a task's title and description. The title, its first line, names the card and the branch, and
 * the description is the rest. A long first line is cut at a word in the title, so the description keeps the whole text.
 */
export function splitTaskText(text: string): { title: string; description: string } {
  const [first, ...rest] = text.trim().split('\n');
  const line = first.trim();
  if (line.length <= MAX_TITLE_LENGTH) return { title: line, description: rest.join('\n').trim() };
  const lastSpace = line.slice(0, MAX_TITLE_LENGTH + 1).lastIndexOf(' ');
  return { title: `${line.slice(0, lastSpace > 0 ? lastSpace : MAX_TITLE_LENGTH)}…`, description: text.trim() };
}
