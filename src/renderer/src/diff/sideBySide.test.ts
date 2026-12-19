import { expect, it } from 'vitest';
import type { DiffLine } from '../../../shared/types';
import { pairRows } from './sideBySide';

const ctx = (text: string, oldLine: number, newLine: number): DiffLine => ({ kind: 'context', text, oldLine, newLine });
const rem = (text: string, oldLine: number): DiffLine => ({ kind: 'remove', text, oldLine, newLine: null });
const add = (text: string, newLine: number): DiffLine => ({ kind: 'add', text, oldLine: null, newLine });

it.each<[string, DiffLine[], (string | null)[][]]>([
  ['context on both sides', [ctx('a', 1, 1)], [['a', 'a']]],
  ['a change pairs row by row', [rem('a', 1), rem('b', 2), add('A', 1)], [['a', 'A'], ['b', null]]],
  ['more added than removed', [rem('a', 1), add('A', 1), add('B', 2)], [['a', 'A'], [null, 'B']]],
  ['an add after context stands alone', [ctx('x', 1, 1), add('y', 2)], [['x', 'x'], [null, 'y']]],
])('pairRows: %s', (_n, hunk, texts) =>
  expect(pairRows(hunk).map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual(texts));
