import { describe, expect, it } from 'vitest';
import type { Lane } from '../board/lanes';
import { pingsFor, type LaneRow } from './pings';

const row = (id: string, lane: Lane, o: Partial<LaneRow> = {}): LaneRow => ({ id, lane, started: true, lookedAt: false, ...o });

describe('pingsFor', () => {
  it.each<[string, Record<string, Lane>, LaneRow[], string[]]>([
    ['a session that worked and now needs you', { a: 'working' }, [row('a', 'needs-you')], ['a']],
    ['a restored or reopened session that never worked', { a: 'working' }, [row('a', 'needs-you', { started: false })], []],
    ['a card already in Needs you', { a: 'needs-you' }, [row('a', 'needs-you')], []],
    ['a paused card reopened straight into Needs you', { a: 'paused' }, [row('a', 'needs-you')], []],
    ['a merged task going to Done', { a: 'working' }, [row('a', 'done')], []],
    ['a card seen for the first time', {}, [row('a', 'needs-you')], []],
    ['a card the user is looking at', { a: 'working' }, [row('a', 'needs-you', { lookedAt: true })], []],
    ['two cards entering together', { a: 'working', b: 'working' }, [row('b', 'needs-you'), row('a', 'needs-you')], ['b', 'a']],
  ])('%s', (_name, before, rows, pinged) => {
    expect(pingsFor(new Map(Object.entries(before)), rows)).toEqual(pinged);
  });
});
