import { expect, it } from 'vitest';
import type { DiffLine } from '../../../shared/types';
import { newLineFor } from './lineTarget';

const add = (n: number): DiffLine => ({ kind: 'add', text: '', oldLine: null, newLine: n });
const ctx = (o: number, n: number): DiffLine => ({ kind: 'context', text: '', oldLine: o, newLine: n });
const rm = (o: number): DiffLine => ({ kind: 'remove', text: '', oldLine: o, newLine: null });

it.each([
  ['an added line', [ctx(4, 4), add(5)], 1, 5],
  ['a context line', [ctx(4, 4), add(5), ctx(5, 6)], 2, 6],
  ['a removed line before an added one', [ctx(4, 4), rm(5), rm(6), add(5)], 1, 5],
  ['a removed line at the hunk end', [ctx(4, 4), rm(5)], 1, 5],
  ['a hunk of removed lines alone', [rm(1), rm(2)], 0, 1],
])('newLineFor: %s', (_n, hunk, index, line) => expect(newLineFor(hunk, index)).toBe(line));
