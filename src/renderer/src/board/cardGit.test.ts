import { describe, expect, it } from 'vitest';
import type { CardGitStatus } from '../../../shared/types';
import { cardGitLine, cardGitWords, overlapNote } from './cardGit';

const status = (paths: string[]): CardGitStatus => ({
  ahead: 0,
  behind: 0,
  dirty: false,
  overlaps: [{ taskId: 'b', title: 'B', paths }],
});

describe('cardGit', () => {
  it.each([
    [{ ahead: 3, behind: 1, dirty: true }, '↑3 ↓1 ●'],
    [{ ahead: 0, behind: 2, dirty: false }, '↓2'],
    [{ ahead: 0, behind: 0, dirty: false }, ''],
  ])('cardGitLine(%o) is %s', (s, line) => expect(cardGitLine({ ...s, overlaps: [] })).toBe(line));

  it.each([
    [{ ahead: 3, behind: 1, dirty: true }, '3 commits ahead, 1 behind, uncommitted changes'],
    [{ ahead: 1, behind: 0, dirty: false }, '1 commit ahead'],
    [{ ahead: 0, behind: 1, dirty: false }, '1 commit behind'],
    [{ ahead: 0, behind: 2, dirty: true }, '2 commits behind, uncommitted changes'],
    [{ ahead: 0, behind: 0, dirty: false }, ''],
  ])('cardGitWords(%o) is %s', (s, words) => expect(cardGitWords({ ...s, overlaps: [] })).toBe(words));

  it('overlapNote names at most five files', () => {
    expect(overlapNote(status(['1', '2', '3', '4', '5', '6', '7']))).toBe('Also changed by B: 1, 2, 3, 4, 5 and 2 more');
  });
});
