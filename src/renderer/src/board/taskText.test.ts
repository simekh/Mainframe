import { expect, it } from 'vitest';
import { splitTaskText } from './taskText';

const long = 'Make the board remember which lanes were folded when the window closes and opens again';

it.each([
  ['one line is the title alone', '  Fix login  ', { title: 'Fix login', description: '' }],
  ['the first line is the title and the rest the description', 'Fix login\n\nKeep the old form\nand its fields', { title: 'Fix login', description: 'Keep the old form\nand its fields' }],
  ['blank lines before the first are skipped', '\n\n  Fix login\nKeep it', { title: 'Fix login', description: 'Keep it' }],
  ['a long first line is cut at a word, and stays whole in the description', `${long}\nKeep it`, { title: 'Make the board remember which lanes were folded when the…', description: `${long}\nKeep it` }],
  ['blank text has no title', ' \n ', { title: '', description: '' }],
])('%s', (_, text, expected) => {
  expect(splitTaskText(text)).toEqual(expected);
});
