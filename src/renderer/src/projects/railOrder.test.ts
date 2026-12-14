import { describe, expect, it } from 'vitest';
import { dropIndex, moved, shiftOf } from './railOrder';

it('moved puts the item at its new place', () => {
  expect(moved(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  expect(moved(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  expect(moved(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'b', 'c']);
});

describe('dropIndex', () => {
  // A tall row over two short ones, 6 px apart.
  const rows = [
    { top: 0, bottom: 80 },
    { top: 86, bottom: 116 },
    { top: 122, bottom: 152 },
  ];

  it.each([
    ['the tall row, hardly moved', 0, 10, 0],
    ['the tall row, its bottom past the middle of the next', 0, 25, 1],
    ['the tall row, as far down as the list goes', 0, 72, 2],
    ['the last row, its top past the middle of the one before', 2, -25, 1],
    ['the last row, as far up as the list goes', 2, -122, 0],
  ])('%s lands where its leading edge has got to', (_, from, dy, want) => {
    expect(dropIndex(rows, from, dy)).toBe(want);
  });
});

it('shiftOf slides the rows between the dragged row and its slot', () => {
  expect([0, 1, 2, 3].map((i) => shiftOf(i, 0, 2))).toEqual([0, -1, -1, 0]);
  expect([0, 1, 2, 3].map((i) => shiftOf(i, 3, 1))).toEqual([0, 1, 1, 0]);
  expect([0, 1, 2].map((i) => shiftOf(i, 1, 1))).toEqual([0, 0, 0]);
});
