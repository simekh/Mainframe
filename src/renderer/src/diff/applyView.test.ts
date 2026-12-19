import { expect, it } from 'vitest';
import type { DiffView } from '../../../shared/types';
import { rereadRequests, takesRead } from './applyView';

const v = (seq: number, rev: number) => ({ seq, rev }) as DiffView;
it.each([
  ['a later re-read of the open shown', v(1, 0), v(1, 1), true],
  ['an older re-read', v(1, 2), v(1, 1), false],
  ['a re-read of an earlier open', v(2, 0), v(1, 3), false],
  ['nothing shown yet', null, v(1, 1), false],
])('takesRead: %s', (_n, shown, next, takes) => expect(takesRead(shown, next)).toBe(takes));

it("a poll's re-read asks for what was picked while its read is on the way, and for the view's once that read is done", () => {
  const shown = { scope: { kind: 'all' }, context: 3 } as const;
  const requests = rereadRequests();
  expect(requests.of(shown)).toEqual(shown);
  const picked = requests.ask({ scope: { kind: 'uncommitted' }, context: 3 });
  const later = requests.ask({ scope: { kind: 'uncommitted' }, context: 25 });
  requests.done(picked);
  expect(requests.of(shown)).toBe(later);
  requests.done(later);
  expect(requests.of(shown)).toEqual(shown);
});
