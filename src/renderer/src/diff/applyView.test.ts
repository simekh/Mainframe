import { expect, it } from 'vitest';
import type { DiffView } from '../../../shared/types';
import { takesRead } from './applyView';

const v = (seq: number, rev: number) => ({ seq, rev }) as DiffView;
it.each([
  ['a later re-read of the open shown', v(1, 0), v(1, 1), true],
  ['an older re-read', v(1, 2), v(1, 1), false],
  ['a re-read of an earlier open', v(2, 0), v(1, 3), false],
  ['nothing shown yet', null, v(1, 1), false],
])('takesRead: %s', (_n, shown, next, takes) => expect(takesRead(shown, next)).toBe(takes));
