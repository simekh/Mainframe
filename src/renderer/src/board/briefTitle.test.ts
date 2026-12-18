import { expect, it } from 'vitest';
import { briefTitle } from './briefTitle';

const longLine = `${'word '.repeat(23)}end`; // 118 characters, a space every 5

it.each([
  ['Fix login', 'Fix login'],
  ['\n  Fix login  \nKeep the old form\n', 'Fix login'],
  [`${longLine}\nMore`, 'word '.repeat(16).trim()],
  ['x'.repeat(100), 'x'.repeat(80)],
])('titles %j as %j', (text, title) => {
  expect(briefTitle(text)).toBe(title);
});
