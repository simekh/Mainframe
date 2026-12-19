import { describe, expect, it } from 'vitest';
import type { CardGitStatus } from '../../../shared/types';
import { cardGitLine, overlapNote } from './cardGit';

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

  it('overlapNote names at most five files', () => {
    expect(overlapNote(status(['1', '2', '3', '4', '5', '6', '7']))).toBe('Also changed by B: 1, 2, 3, 4, 5 and 2 more');
  });
});
