import { expect, it } from 'vitest';
import { reviewPaste } from './reviewPaste';

it.each([
  ['an early paste end', 'a\x1b[201~b', 'a[201~b'],
  ['Ctrl-C and DEL', 'a\x03b\x7f', 'ab'],
  ['a C1 CSI', 'a\x9b2Jb', 'a2Jb'],
  ['a carriage return', 'a\r\nb', 'a\rb'],
  ['nothing from a tab', 'a\tb', 'a\tb'],
])('reviewPaste removes %s', (_n, text, inside) => expect(reviewPaste(text)).toBe(`\x1b[200~${inside}\x1b[201~`));
