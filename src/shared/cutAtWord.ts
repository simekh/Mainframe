/** `text` cut at the last space that leaves it at most `max` characters long, or at `max` when it has none. */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const lastSpace = text.lastIndexOf(' ', max);
  return (lastSpace > 0 ? text.slice(0, lastSpace) : text.slice(0, max)).trim();
}
