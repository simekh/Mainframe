import { describe, it, expect } from 'vitest';
import type { TaskView, TodoCard, TodoNote, TodoSource, TodoView } from '../../../shared/types';
import {
  commentedLine, endedLine, finishedTasks, rankBefore, reopenTaskId, sourcePlace, startsFromTicket, syncedAgo, syncedLine, todoItems, visibleItems,
} from './todoItems';

const card = (id: string, extra: Partial<TodoCard> = {}): TodoCard => ({
  id,
  number: `#${id}`,
  title: `Card ${id}`,
  description: `About ${id}`,
  labels: [],
  checklists: [],
  url: null,
  forOwner: false,
  urgent: false,
  ...extra,
});

const note = (id: string): TodoNote => ({ id, title: `Note ${id}`, text: `Text ${id}` });

const view = (extra: Partial<TodoView> = {}): TodoView => ({
  source: { kind: 'Tracker', board: 'Shop', list: 'To do', url: null },
  syncedAt: 0,
  cards: [],
  notes: [],
  syncing: false, longSync: false,
  error: null,
  ask: null,
  setUp: true,
  sourceKind: 'agent',
  trello: null,
  pollMs: null,
  notice: null,
  ...extra,
});

/** A task started from the card `cardId` of `sourceKind`: open while it has a session. */
const task = (id: string, cardId: string, o: { open: boolean; sourceKind?: string }): TaskView => ({
  id,
  title: id,
  description: '',
  slug: id,
  branch: `worktree-${id}`,
  worktreePath: `/repo/.claude/worktrees/${id}`,
  createdAt: 0,
  closedAt: o.open ? null : 1,
  place: null,
  endedAt: null,
  merged: false,
  asks: null,
  puttingBack: false,
  problem: null,
  card: { sourceKind: o.sourceKind ?? 'Tracker', id: cardId, number: null, url: null, labels: [], position: 0, urgent: false },
  agent: 'claude',
  session: o.open ? { id: `s-${id}`, startedWithPrompt: true } : null,
});

const keys = (v: TodoView, tasks: TaskView[] = []) => todoItems(v, tasks).map((item) => item.key);

describe('todoItems', () => {
  it("cards keep the source's order and notes follow", () => {
    const items = todoItems(view({ cards: [card('3'), card('1', { labels: ['UI'] })], notes: [note('a'), note('b')] }), []);
    expect(items.map((i) => i.key)).toEqual(['card:3', 'card:1', 'note:a', 'note:b']);
    expect(items[1]).toEqual({
      key: 'card:1',
      kind: 'card',
      id: '1',
      title: 'Card 1',
      body: 'About 1',
      number: '#1',
      labels: ['UI'],
      forOwner: false,
      action: { kind: 'start' },
      card: card('1', { labels: ['UI'] }),
      note: null,
    });
    expect(items[2]).toEqual({
      key: 'note:a',
      kind: 'note',
      id: 'a',
      title: 'Note a',
      body: 'Text a',
      number: null,
      labels: [],
      forOwner: false,
      action: { kind: 'start' },
      card: null,
      note: note('a'),
    });
  });

  it('a card whose task runs is hidden, even when a sync brings it back', () => {
    const running = [task('t1', '2', { open: true })];
    expect(keys(view({ cards: [card('1'), card('3')] }), running)).toEqual(['card:1', 'card:3']);
    // The sync ran before the session moved its card: the card is back in the list, and stays hidden.
    expect(keys(view({ cards: [card('1'), card('2'), card('3')] }), running)).toEqual(['card:1', 'card:3']);
  });

  it('a card whose task has closed offers Reopen of that task', () => {
    const [item] = todoItems(view({ cards: [card('1')] }), [task('t1', '1', { open: false })]);
    expect(item.action).toEqual({ kind: 'reopen', taskId: 't1' });
  });

  it('a card for the owner has no Start, but a closed task of it offers Reopen, as any card does', () => {
    const items = todoItems(view({ cards: [card('1', { forOwner: true }), card('2', { forOwner: true })] }), [
      task('t2', '2', { open: false }),
    ]);
    expect(items.map((i) => [i.key, i.forOwner, i.action])).toEqual([
      ['card:1', true, null],
      ['card:2', true, { kind: 'reopen', taskId: 't2' }],
    ]);
  });

  it('a task started from the ARI id matches the bare card id', () => {
    const ari = 'ari:cloud:trello::card/workspace/60c1/6b03f0975d81';
    const items = todoItems(view({ cards: [card('6b03f0975d81')] }), [
      { ...task('t1', ari, { open: false }), place: 'finished', endedAt: 1 },
    ]);
    expect(items.map((i) => i.action)).toEqual([{ kind: 'continue', taskId: 't1' }]);
  });

  it('a card whose task is put back or finished offers continue; one whose task was discarded offers start', () => {
    const placed = (id: string, cardId: string, place: TaskView['place']): TaskView => ({
      ...task(id, cardId, { open: false }),
      place,
      endedAt: 1,
    });
    const items = todoItems(view({ cards: [card('1'), card('2'), card('3'), card('4', { forOwner: true })] }), [
      placed('t1', '1', 'putBack'),
      placed('t2', '2', 'finished'),
      placed('t3', '3', 'discarded'),
      placed('t4', '4', 'finished'),
    ]);
    expect(items.map((i) => [i.key, i.action])).toEqual([
      ['card:1', { kind: 'continue', taskId: 't1' }],
      ['card:2', { kind: 'continue', taskId: 't2' }],
      ['card:3', { kind: 'start' }],
      ['card:4', { kind: 'continue', taskId: 't4' }],
    ]);
    // A discarded attempt never shadows the card's live task, before or after it in the list.
    for (const tasks of [
      [placed('old', '1', 'discarded'), task('live', '1', { open: false })],
      [task('live', '1', { open: false }), placed('old', '1', 'discarded')],
    ]) {
      expect(todoItems(view({ cards: [card('1')] }), tasks)[0].action).toEqual({ kind: 'reopen', taskId: 'live' });
    }
    expect(keys(view({ cards: [card('1')] }), [task('live', '1', { open: true }), placed('old', '1', 'discarded')])).toEqual([]);
    // Neither Reopen nor Continue has a Start in the ticket.
    expect(items.map(startsFromTicket)).toEqual([false, false, true, false]);
  });

  it('a put-back note offers continue', () => {
    const items = todoItems(view({ notes: [note('a'), { ...note('b'), taskId: 't9' }] }), []);
    expect(items.map((i) => [i.key, i.action])).toEqual([
      ['note:a', { kind: 'start' }],
      ['note:b', { kind: 'continue', taskId: 't9' }],
    ]);
    expect(startsFromTicket(items[1])).toBe(false);
  });

  it("a task matches its card whatever name the latest sync gave the source", () => {
    const renamed = [task('t1', '1', { open: true, sourceKind: 'Tracker Issues' }), task('t2', '2', { open: false, sourceKind: 'Tracker Issues' })];
    const items = todoItems(view({ cards: [card('1'), card('2'), card('3')] }), renamed);
    expect(items.map((i) => [i.key, i.action])).toEqual([
      ['card:2', { kind: 'reopen', taskId: 't2' }],
      ['card:3', { kind: 'start' }],
    ]);
  });
});

describe('finishedTasks', () => {
  const ended = (id: string, place: TaskView['place'], endedAt: number, title: string, number: string | null): TaskView => {
    const base = task(id, `c-${id}`, { open: false });
    return { ...base, title, place, endedAt, card: number === null ? null : { ...base.card!, number } };
  };

  it('finishedTasks orders by endedAt and filters on title and number', () => {
    const tasks = [
      ended('a', 'finished', 10, 'Stripe webhooks', '#112'),
      ended('b', 'discarded', 30, 'Name check on signup', null),
      ended('c', 'putBack', 40, 'Onboarding copy', '#119'),
      { ...ended('d', null, 50, 'Menu editor', '#104'), endedAt: null },
      ended('e', 'finished', 20, 'Menu editor', '#104'),
    ];
    const ids = (query: string) => finishedTasks(tasks, query).map((t) => t.id);
    expect(ids('')).toEqual(['b', 'e', 'a']);
    expect(ids('  ')).toEqual(['b', 'e', 'a']);
    expect(ids('MENU')).toEqual(['e']);
    expect(ids('112')).toEqual(['a']);
    expect(ids('#112')).toEqual(['a']);
    expect(ids('#11')).toEqual(['a']);
    expect(ids('signup')).toEqual(['b']);
    expect(ids('nothing like it')).toEqual([]);
  });
});

describe('endedLine', () => {
  // Midday, so no time zone moves it to another day.
  const nov11 = Date.UTC(2026, 10, 11, 12);
  const at = (place: TaskView['place'], card: boolean): TaskView => {
    const base = task('t', 'c', { open: false });
    return { ...base, place, endedAt: nov11, card: card ? base.card : null };
  };

  it('says where the task went and when, day and short month, and when it has no card', () => {
    expect(endedLine(at('finished', true), 'en-GB')).toBe('Finished 11 Nov');
    expect(endedLine(at('discarded', true), 'en-GB')).toBe('Discarded 11 Nov');
    expect(endedLine(at('finished', false), 'en-GB')).toBe('Finished 11 Nov · no card');
  });
});

describe('startsFromTicket', () => {
  const only = (cards: TodoCard[], tasks: TaskView[] = []) => todoItems(view({ cards }), tasks)[0];

  it("is so for a card with a Start and for a card for the owner with no task, and not for one that offers Reopen", () => {
    expect(startsFromTicket(only([card('1')]))).toBe(true);
    expect(startsFromTicket(only([card('1', { forOwner: true })]))).toBe(true);
    expect(startsFromTicket(only([card('1')], [task('t', '1', { open: false })]))).toBe(false);
  });
});

describe('reopenTaskId', () => {
  it('is the task of a Reopen, and nothing for a Start or no action', () => {
    expect(reopenTaskId({ kind: 'reopen', taskId: 't1' })).toBe('t1');
    expect(reopenTaskId({ kind: 'start' })).toBeNull();
    expect(reopenTaskId(null)).toBeNull();
  });
});

describe('sourcePlace', () => {
  const source: TodoSource = { kind: 'Tracker', board: 'Shop', list: 'To do', url: null };

  it('names the board and the list, after the service its name is shown with', () => {
    expect(sourcePlace(source)).toBe('Shop · To do');
  });

  it('leaves the board out when there is none', () => {
    expect(sourcePlace({ ...source, board: null })).toBe('To do');
  });
});

describe('syncedLine', () => {
  const at = 1_000_000_000_000;

  it('says how long ago the last sync was', () => {
    expect(syncedLine(view({ syncedAt: at }), at + 12 * 60_000)).toBe('Synced 12 min ago');
  });

  it('reads Not synced yet before the first sync', () => {
    expect(syncedLine(view({ source: null, syncedAt: null }), at)).toBe('Not synced yet');
  });
});

describe('syncedAgo', () => {
  const at = 1_000_000_000_000;

  it.each([
    [0, 'just now'],
    [30_000, 'just now'],
    [12 * 60_000, '12 min ago'],
    [3 * 3_600_000, '3 h ago'],
  ])('%i ms after a sync it reads %s, for a line that names the sync itself', (since, want) => {
    expect(syncedAgo(at, at + since)).toBe(want);
  });
});

describe('commentedLine', () => {
  const at = Date.UTC(2026, 10, 11, 12);

  it.each([
    [3 * 3_600_000, '3 h ago'],
    [24 * 3_600_000, '11 Nov'],
  ])('%i ms after a comment was written it reads %s', (since, want) => {
    expect(commentedLine(at, at + since, 'en-GB')).toBe(want);
  });
});

describe('rankBefore', () => {
  // b is hidden.
  const all = ['a', 'b', 'c', 'd'];
  const shown = ['a', 'c', 'd'];

  it.each([
    ['d', 0, 'a'],
    ['d', 1, 'c'],
    ['a', 1, 'd'],
    ['a', 2, null],
  ])('%s at place %i of the rows shown goes before %s', (id, to, want) => {
    expect(rankBefore(all, shown, id, to)).toBe(want);
  });

  it('a card put last of the rows shown goes right after the one above it, over the hidden cards under that', () => {
    expect(rankBefore(['a', 'b', 'c', 'd'], ['a', 'b'], 'a', 1)).toBe('c');
  });
});

describe('visibleItems', () => {
  const items = () =>
    todoItems(
      view({ cards: [card('1', { forOwner: true }), card('2'), card('3', { forOwner: true }), card('4'), card('5')], notes: [note('a')] }),
      [task('t4', '4', { open: false })],
    );

  it('keeps every item while the owner has not asked to hide theirs', () => {
    const all = items();
    expect(visibleItems(all, false)).toEqual(all);
  });

  it("leaves out the cards for the owner, and keeps the others, Reopen rows and notes in order", () => {
    const shown = visibleItems(items(), true);
    expect(shown.map((i) => [i.key, i.action])).toEqual([
      ['card:2', { kind: 'start' }],
      ['card:4', { kind: 'reopen', taskId: 't4' }],
      ['card:5', { kind: 'start' }],
      ['note:a', { kind: 'start' }],
    ]);
  });

});
