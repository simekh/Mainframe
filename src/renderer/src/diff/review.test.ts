import { expect, it } from 'vitest';
import type { DiffLine } from '../../../shared/types';
import { draftPlace, reviewMessage, type DraftComment } from './review';

const draft = (o: Partial<DraftComment>): DraftComment => ({
  id: 'd', path: 'a.ts', scope: { kind: 'all' }, side: 'new', from: 1, to: 1, quote: ['x'], text: 'Note', ...o,
});

it('reviewMessage lists each comment under its place and quote, in file and line order', () => {
  expect(reviewMessage([
    draft({ path: 'src/b.ts', side: 'old', from: 4, to: 4, quote: ['gone'], text: 'Why remove it?' }),
    draft({ path: 'src/a.ts', side: 'new', from: 12, to: 18, quote: ['1', '2', '3', '4', '5', '6', '7'], text: 'Split this.' }),
  ])).toBe(
    'Review comments on your changes:\n\n' +
    'src/a.ts lines 12–18 (new):\n> 1\n> 2\n> 3\n> 4\n> 5\nSplit this.\n\n' +
    'src/b.ts line 4 (old):\n> gone\nWhy remove it?',
  );
});

it('a quoted line is cut at 200 characters', () => {
  expect(reviewMessage([draft({ quote: ['x'.repeat(300)] })])).toContain(`> ${'x'.repeat(200)}\n`);
});

it("a comment made on one commit names it, so the agent doesn't read its lines against the file as it is now", () => {
  const sha = 'abcdef1234567890abcdef1234567890abcdef12';
  expect(reviewMessage([draft({ scope: { kind: 'commit', sha } })])).toBe(
    'Review comments on your changes:\n\na.ts line 1 (new) in commit abcdef1:\n> x\nNote',
  );
});

const ctx = (text: string, n: number): DiffLine => ({ kind: 'context', text, oldLine: n, newLine: n });
it.each([
  ['its lines as they were', [[ctx('a', 1), ctx('b', 2)]], 'placed'],
  ['its lines changed since', [[ctx('a', 1), ctx('B', 2)]], 'outdated'],
  ['its last line not shown', [[ctx('a', 1)]], 'hidden'],
  ['none of its lines shown', [], 'hidden'],
])('draftPlace of a comment on lines 1–2, read with %s', (_n, hunks, place) => {
  expect(draftPlace(draft({ from: 1, to: 2, quote: ['a', 'b'] }), hunks)).toBe(place);
});

it('draftPlace keeps a comment taken across a gap between hunks under its last line', () => {
  const across = draft({ from: 1, to: 3, quote: ['a', 'c'] });
  expect(draftPlace(across, [[ctx('a', 1)], [ctx('c', 3)]])).toBe('placed');
});
