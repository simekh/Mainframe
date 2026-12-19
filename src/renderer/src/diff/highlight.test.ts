import { describe, expect, it } from 'vitest';
import type { DiffLine } from '../../../shared/types';
import { highlightHunk, languageOf } from './highlight';

const ctx = (text: string, oldLine: number, newLine: number): DiffLine => ({ kind: 'context', text, oldLine, newLine });
const add = (text: string, newLine: number): DiffLine => ({ kind: 'add', text, oldLine: null, newLine });

describe('languageOf', () => {
  it.each([
    ['src/a.ts', 'typescript'],
    ['A.TSX', 'tsx'],
    ['build/Dockerfile', 'docker'],
    ['notes.unknownext', null],
    ['LICENSE', null],
    ['lib/constructor', null],
  ])('languageOf(%s) is %s', (path, lang) => expect(languageOf(path)).toBe(lang));
});

describe('highlightHunk', () => {
  it('a line inside a comment opened in an earlier context line takes the comment colour', async () => {
    const hunk: DiffLine[] = [ctx('/* start', 1, 1), add('const x = 1', 2), ctx('*/', 2, 3)];
    const [opener, inside] = await highlightHunk(hunk, 'typescript', 'ember');
    expect(new Set(inside.map((t) => t.color))).toEqual(new Set([opener[0].color]));
  });

  it('a minified line past the length cap comes back as its text, uncoloured', async () => {
    const long = 'a'.repeat(5000);
    const [line] = await highlightHunk([add(long, 1)], 'javascript', 'midnight');
    expect(line.map((t) => t.text).join('')).toBe(long);
  });
});
