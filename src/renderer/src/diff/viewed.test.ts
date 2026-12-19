import { describe, expect, it } from 'vitest';
import type { ChangedFile, DiffLine, FileDiff } from '../../../shared/types';
import { diffHash, markState, readMarks, sameListing, writeMarks } from './viewed';

const KIND: Record<string, DiffLine['kind']> = {
  '+': 'add',
  '-': 'remove',
  ' ': 'context',
};

/** `a.ts`'s diff of one hunk, from `+`/`-`/` `-prefixed lines; numbers counted from 1 on each side. */
function file(lines: string[]): FileDiff {
  let oldLine = 1;
  let newLine = 1;
  const hunk = lines.map((l): DiffLine => {
    const kind = KIND[l[0]];
    return {
      kind,
      text: l.slice(1),
      oldLine: kind === 'add' ? null : oldLine++,
      newLine: kind === 'remove' ? null : newLine++,
    };
  });
  return {
    path: 'a.ts',
    status: 'M',
    stamp: null,
    added: null,
    removed: null,
    hunks: [hunk],
    note: null,
  };
}

const cf = (
  path: string,
  status: ChangedFile['status'],
  added: number | null,
  removed: number | null,
  stamp: string | null = '1:1',
): ChangedFile => ({ path, status, added, removed, stamp });

function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

describe('viewed', () => {
  it.each([
    ['the same changes', file(['+a']), 'viewed'],
    ['more context around them', file([' x', '+a', ' y']), 'viewed'],
    ['a changed line', file(['+b']), 'changed'],
    // Which files show is down to the clicked file and Context, so a note says nothing of the changes.
    ['no room left for it', { ...file([]), hunks: [], note: 'notShown' as const }, 'viewed'],
    ['a context too long to show', { ...file([]), hunks: [], note: 'tooLarge' as const }, 'viewed'],
  ])('a file marked viewed, then read with %s, is %s', (_n, later, state) => {
    const marks = { 'a.ts': diffHash(file(['+a'])) };
    expect(markState(marks, later)).toBe(state);
  });

  it.each([
    ['the same listing', [cf('a', 'M', 1, 1), cf('n', '?', null, null)], true],
    ['other counts', [cf('a', 'M', 2, 1), cf('n', '?', null, null)], false],
    ['a new file', [cf('a', 'M', 1, 1), cf('n', '?', null, null), cf('z', '?', null, null)], false],
    ['an edit with the same counts', [cf('a', 'M', 1, 1, '1:2'), cf('n', '?', null, null)], false],
    ['an untracked file rewritten', [cf('a', 'M', 1, 1), cf('n', '?', null, null, '2:2')], false],
  ])('sameListing against the last poll: %s', (_n, now, same) =>
    expect(sameListing([cf('a', 'M', 1, 1), cf('n', '?', null, null)], now)).toBe(same),
  );

  it('marks are kept per task, and only the 100 tasks written last', () => {
    const storage = memoryStorage();
    for (let i = 0; i <= 100; i++) writeMarks(storage, '/p', `t${i}`, { a: 'h' }, i);
    expect(readMarks(storage, '/p', 't0')).toEqual({});
    expect(readMarks(storage, '/p', 't100')).toEqual({ a: 'h' });
    expect(readMarks(storage, '/q', 't100')).toEqual({});
  });
});
