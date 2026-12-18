import { expect, it } from 'vitest';
import { splitBrief } from './splitBrief';

const longLine = `${'word '.repeat(23)}end`; // 118 characters, a space every 5
const longWord = 'x'.repeat(100);

it.each([
  ['Fix login', 'Fix login', ''],
  ['\n  Fix login  \nKeep the old form\n', 'Fix login', 'Keep the old form'],
  ['Fix login\n\nLine two\nLine three', 'Fix login', 'Line two\nLine three'],
  [`${longLine}\nMore`, 'word '.repeat(16).trim(), `${longLine}\nMore`],
  [longWord, 'x'.repeat(80), longWord],
])('splits %j into its title and description', (text, title, description) => {
  expect(splitBrief(text)).toEqual({ title, description });
});
