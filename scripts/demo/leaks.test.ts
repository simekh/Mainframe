import { expect, test } from 'vitest';
import { leaksIn } from './leaks';

test.each([
  { name: 'a private word on screen is found, whatever its capitals', text: 'Welcome back Sam!', found: ['sam'] },
  { name: 'the home folder is found at the start of a longer path', text: '$ cat /Users/sam/notes/a.txt', found: ['/Users/sam', 'sam'] },
  { name: 'a word that only sits inside a longer one is not', text: 'The same sample, in January', found: [] },
  { name: 'a word a terminal broke across two rows is found', text: '  $ cat /Users/sa\n    m/notes/a.txt', found: ['/Users/sam', 'sam'] },
])('$name', ({ text, found }) => {
  expect(leaksIn(text, ['/Users/sam', 'sam', 'jan'])).toEqual(found);
});
