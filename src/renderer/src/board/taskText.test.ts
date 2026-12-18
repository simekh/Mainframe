import { expect, it } from 'vitest';
import { splitTaskText } from './taskText';

const long = 'Make the board remember which lanes were folded when the window closes and opens again';

it.each([
  ['one line is the title alone', '  Fix login  ', { title: 'Fix login', description: '' }],
  ['the first line titles the whole text', 'Fix login\nKeep the old form', { title: 'Fix login', description: 'Fix login\nKeep the old form' }],
  ['blank lines before the first are skipped', '\n\n  Fix login\nKeep it', { title: 'Fix login', description: 'Fix login\nKeep it' }],
  ['a long first line is cut at a word', long, { title: 'Make the board remember which lanes were folded when the…', description: long }],
  ['blank text has no title', ' \n ', { title: '', description: '' }],
])('%s', (_, text, expected) => {
  expect(splitTaskText(text)).toEqual(expected);
});
