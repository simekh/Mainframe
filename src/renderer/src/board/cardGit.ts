import type { CardGitStatus } from '../../../shared/types';

/** The card's short line: commits ahead and behind the base, and a dot for uncommitted changes; '' when there is none. */
export function cardGitLine(s: CardGitStatus): string {
  return [s.ahead > 0 && `↑${s.ahead}`, s.behind > 0 && `↓${s.behind}`, s.dirty && '●'].filter(Boolean).join(' ');
}

/** The same in words, for the side panel; '' when there is nothing to say. */
export function cardGitWords(s: CardGitStatus): string {
  const commits = (n: number) => `${n} ${n === 1 ? 'commit' : 'commits'}`;
  const counts =
    s.ahead > 0 ? `${commits(s.ahead)} ahead${s.behind > 0 ? `, ${s.behind} behind` : ''}` : s.behind > 0 ? `${commits(s.behind)} behind` : '';
  return [counts, s.dirty && 'uncommitted changes'].filter(Boolean).join(', ');
}

const NAMED = 5;

/** One line for each other task that changes the same files, naming up to five of them; null when none does. */
export function overlapNote(s: CardGitStatus): string | null {
  if (s.overlaps.length === 0) return null;
  return s.overlaps
    .map(({ title, paths }) => {
      const more = paths.length - NAMED;
      return `Also changed by ${title}: ${paths.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    })
    .join('\n');
}
