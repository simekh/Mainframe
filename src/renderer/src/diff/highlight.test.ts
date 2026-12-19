import { describe, expect, it } from 'vitest';
import type { DiffLine } from '../../../shared/types';
import { cachedHunk, highlightHunk, languageOf } from './highlight';

const ctx = (text: string, oldLine: number, newLine: number): DiffLine => ({ kind: 'context', text, oldLine, newLine });
const rem = (text: string, oldLine: number): DiffLine => ({ kind: 'remove', text, oldLine, newLine: null });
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
    const { new: [opener, inside] } = await highlightHunk(hunk, 'typescript', 'ember');
    expect(new Set(inside.map((t) => t.color))).toEqual(new Set([opener[0].color]));
  });

  it('a context line after a removed comment opener is a comment on the old side only', async () => {
    const hunk: DiffLine[] = [rem('/* start', 1), ctx('const x = 1', 2, 1)];
    const tokens = await highlightHunk(hunk, 'typescript', 'ember');
    const comment = tokens.old[0][0].color;
    expect(tokens.old[1].map((t) => t.color)).toEqual(tokens.old[1].map(() => comment));
    expect(tokens.new[1].some((t) => t.color !== comment)).toBe(true);
  });

  it('a minified line past the length cap comes back as its text, uncoloured', async () => {
    const long = 'a'.repeat(5000);
    const { new: [line] } = await highlightHunk([add(long, 1)], 'javascript', 'midnight');
    expect(line.map((t) => t.text).join('')).toBe(long);
  });
});

describe('cachedHunk', () => {
  it("a hunk read again with the same lines has its colours at once; another theme's don't count", async () => {
    const lines = () => [ctx('const a = 1', 1, 1), add('const b = 2', 2)];
    const tokens = await highlightHunk(lines(), 'typescript', 'ember');
    expect(cachedHunk(lines(), 'typescript', 'ember')).toEqual(tokens);
    expect(cachedHunk(lines(), 'typescript', 'midnight')).toBeUndefined();
  });
});
