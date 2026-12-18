const MAX_TITLE_LENGTH = 60;

/**
 * New Task's one box, as a task's title and description. The title, its first line, names the card and the branch; a
 * long one is cut at a word. The description is the whole text, which a text of the title alone doesn't repeat.
 */
export function splitTaskText(text: string): { title: string; description: string } {
  const description = text.trim();
  const line = description.split('\n', 1)[0].trim();
  if (line.length <= MAX_TITLE_LENGTH) return { title: line, description: description === line ? '' : description };
  const lastSpace = line.slice(0, MAX_TITLE_LENGTH + 1).lastIndexOf(' ');
  return { title: `${line.slice(0, lastSpace > 0 ? lastSpace : MAX_TITLE_LENGTH)}…`, description };
}
