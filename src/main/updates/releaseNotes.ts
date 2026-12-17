import { NO_NOTES } from './versions';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** A note's HTML, as GitHub gives it, as plain lines: line breaks kept, list items as `- `, other tags dropped. */
function htmlToText(html: string): string {
  return html
    .replace(/<\/p>|<br\s*\/?>|<\/li>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? entity;
      return String.fromCodePoint(name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * The release feed's notes as Markdown: per release, newest first as the feed lists them, `## <version>` then its note.
 * A single note (not a list) is the latest release's.
 */
export function releaseNotesText(
  notes: string | { version: string; note: string | null }[] | null | undefined,
  latest: string,
): string {
  const releases = typeof notes === 'string' ? (notes ? [{ version: latest, note: notes }] : []) : (notes ?? []);
  if (releases.length === 0) return NO_NOTES;
  return releases.map(({ version, note }) => `## ${version}\n\n${(note && htmlToText(note)) || NO_NOTES}`).join('\n\n');
}
