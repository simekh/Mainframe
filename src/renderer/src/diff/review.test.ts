import { expect, it } from 'vitest';
import { reviewMessage, type DraftComment } from './review';

const draft = (o: Partial<DraftComment>): DraftComment => ({
  id: 'd', path: 'a.ts', side: 'new', from: 1, to: 1, quote: ['x'], text: 'Note', ...o,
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
