import { describe, expect, it } from 'vitest';
import type { CardEdit, TrelloPick } from '../../../shared/types';
import { cardToList, cardToProgress, createCard, editCard, readCard } from './trelloCards';

const pick: TrelloPick = {
  boardId: 'b1', boardName: 'Board', boardUrl: 'https://trello.com/b/b1', listId: 'todo', listName: 'To do',
  inProgressListId: 'doing', mineLabelIds: [], urgentLabelIds: [],
};

const RAW = {
  id: 'c1',
  idBoard: 'b1',
  idList: 'todo',
  closed: false,
  name: 'Title',
  desc: 'Body',
  labels: [{ id: 'x', name: '', color: 'red', uses: 3 }],
  checklists: [
    { id: 'k2', name: 'Later', pos: 2, checkItems: [] },
    {
      id: 'k1',
      name: 'Steps',
      pos: 1,
      checkItems: [
        { id: 'i2', name: 'Check', state: 'incomplete', pos: 2 },
        { id: 'i1', name: 'Do it', state: 'complete', pos: 1 },
      ],
    },
  ],
  actions: [
    { id: 'a2', date: '2026-12-02T10:00:00.000Z', data: { text: 'Second' }, memberCreator: { fullName: 'Ada Example', username: 'ada' } },
    { id: 'a1', date: '2026-12-01T10:00:00.000Z', data: { text: 'First' } },
  ],
  attachments: [{ id: 't1', name: 'shot.png', url: 'https://trello.com/1/cards/c1/attachments/t1/download/shot.png' }],
};

/** A Trello with the card `c1` (`card` laid over RAW) and the to-do list's cards: answers the reads, records the writes. */
function fakeApi(card: Record<string, unknown> = {}, list: { id: string; pos: number }[] = []) {
  const writes: [string, string, unknown?][] = [];
  return {
    writes,
    get: async <T>(path: string): Promise<T> => (path === '/1/lists/todo/cards' ? [...list].reverse() : { ...RAW, ...card }) as T,
    send: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      writes.push(body === undefined ? [method, path] : [method, path, body]);
      return {} as T;
    },
  };
}

const LIST = [{ id: 'a', pos: 10 }, { id: 'b', pos: 20 }, { id: 'c', pos: 40 }];

describe('readCard', () => {
  it('maps the card, its checklists in order and its comments with who wrote them', async () => {
    expect(await readCard(fakeApi(), 'c1')).toEqual({
      id: 'c1',
      title: 'Title',
      description: 'Body',
      labels: [{ id: 'x', name: '', color: 'red' }],
      checklists: [
        { id: 'k1', name: 'Steps', items: [{ id: 'i1', text: 'Do it', done: true }, { id: 'i2', text: 'Check', done: false }] },
        { id: 'k2', name: 'Later', items: [] },
      ],
      comments: [
        { id: 'a2', author: 'Ada Example', text: 'Second', at: Date.parse('2026-12-02T10:00:00.000Z') },
        { id: 'a1', author: 'Someone', text: 'First', at: Date.parse('2026-12-01T10:00:00.000Z') },
      ],
      attachments: [{ id: 't1', name: 'shot.png', url: 'https://trello.com/1/cards/c1/attachments/t1/download/shot.png' }],
    });
  });

  it('refuses an answer it cannot read', async () => {
    await expect(readCard(fakeApi({ name: null }), 'c1')).rejects.toMatchObject({ kind: 'http' });
  });
});

describe('editCard', () => {
  const label = { id: 'x', name: 'UI', color: 'green' };
  it.each<[CardEdit, [string, string, unknown?]]>([
    [{ kind: 'text', field: 'title', value: ' New ', base: 'Title' }, ['PUT', '/1/cards/c1', { name: 'New' }]],
    [{ kind: 'text', field: 'description', value: 'New\n', base: 'Body' }, ['PUT', '/1/cards/c1', { desc: 'New\n' }]],
    [{ kind: 'text', field: 'title', value: 'New', base: 'Old', overwrite: true }, ['PUT', '/1/cards/c1', { name: 'New' }]],
    [{ kind: 'label', label, on: true }, ['POST', '/1/cards/c1/idLabels', { value: 'x' }]],
    [{ kind: 'label', label, on: false }, ['DELETE', '/1/cards/c1/idLabels/x']],
    [{ kind: 'tick', itemId: 'i1', done: true }, ['PUT', '/1/cards/c1/checkItem/i1', { state: 'complete' }]],
    [{ kind: 'tick', itemId: 'i1', done: false }, ['PUT', '/1/cards/c1/checkItem/i1', { state: 'incomplete' }]],
    [{ kind: 'renameItem', itemId: 'i1', text: 'Again' }, ['PUT', '/1/cards/c1/checkItem/i1', { name: 'Again' }]],
    [{ kind: 'removeItem', itemId: 'i1' }, ['DELETE', '/1/cards/c1/checkItem/i1']],
    [{ kind: 'addItem', checklistId: 'k1', text: 'More' }, ['POST', '/1/checklists/k1/checkItems', { name: 'More', pos: 'bottom' }]],
    [{ kind: 'addChecklist', name: 'Extra' }, ['POST', '/1/cards/c1/checklists', { name: 'Extra', pos: 'bottom' }]],
    [{ kind: 'comment', text: 'Hi' }, ['POST', '/1/cards/c1/actions/comments', { text: 'Hi' }]],
    [{ kind: 'move', listId: 'done' }, ['PUT', '/1/cards/c1', { idList: 'done', pos: 'top' }]],
    [{ kind: 'archive', on: true }, ['PUT', '/1/cards/c1', { closed: true }]],
    [{ kind: 'archive', on: false }, ['PUT', '/1/cards/c1', { closed: false }]],
  ])('%j is one write', async (edit, write) => {
    const api = fakeApi();
    const card = ['move', 'archive'].includes(edit.kind) ? null : expect.objectContaining({ id: 'c1' });
    expect(await editCard(api, pick, 'c1', edit)).toEqual({ kind: 'saved', card });
    expect(api.writes).toEqual([write]);
  });

  it('a write that landed is saved, though the card could not be read after it', async () => {
    const api = fakeApi();
    api.get = async () => Promise.reject(new Error('offline'));
    expect(await editCard(api, pick, 'c1', { kind: 'comment', text: 'Hi' })).toEqual({ kind: 'saved', card: null });
  });

  it.each([
    ['title', 'Title'],
    ['description', 'Body'],
  ] as const)('a %s changed in Trello since the edit began is a conflict, and nothing is written', async (field, current) => {
    const api = fakeApi();
    expect(await editCard(api, pick, 'c1', { kind: 'text', field, value: 'Mine', base: 'Older' })).toEqual({ kind: 'conflict', current });
    expect(api.writes).toEqual([]);
  });

  it('a text Trello already has is saved, whatever it started from', async () => {
    expect(await editCard(fakeApi(), pick, 'c1', { kind: 'text', field: 'title', value: 'Title', base: 'Older' })).toMatchObject({ kind: 'saved' });
  });

  it.each([
    ['before the first', 'a', 'top'],
    ['between two', 'c', 30],
    ['last', null, 'bottom'],
  ])('ranks a card %s', async (_where, beforeId, pos) => {
    const api = fakeApi({}, LIST);
    await editCard(api, pick, 'c1', { kind: 'rank', beforeId });
    expect(api.writes).toEqual([['PUT', '/1/cards/c1', { pos }]]);
  });

  it('ranks between the neighbours it will have, not itself', async () => {
    const api = fakeApi({}, LIST);
    await editCard(api, pick, 'b', { kind: 'rank', beforeId: 'c' });
    expect(api.writes).toEqual([['PUT', '/1/cards/b', { pos: 25 }]]);
  });

  it('a rank before a card that has left the list is refused', async () => {
    const api = fakeApi({}, LIST);
    await expect(editCard(api, pick, 'c1', { kind: 'rank', beforeId: 'gone' })).rejects.toThrow('The list has changed in Trello');
    expect(api.writes).toEqual([]);
  });
});

describe('createCard', () => {
  it('adds a card to the to-do list, its title trimmed', async () => {
    const api = fakeApi();
    await createCard(api, pick, { title: ' New ', description: 'Why', at: 'bottom' });
    expect(api.writes).toEqual([['POST', '/1/cards', { idList: 'todo', name: 'New', desc: 'Why', pos: 'bottom' }]]);
  });
});

it('an empty title is refused before any write: Trello would take it', async () => {
  const api = fakeApi();
  await expect(createCard(api, pick, { title: ' ', description: '', at: 'top' })).rejects.toThrow('A card needs a title');
  await expect(editCard(api, pick, 'c1', { kind: 'text', field: 'title', value: ' ', base: 'Title' })).rejects.toThrow('A card needs a title');
  expect(api.writes).toEqual([]);
});

describe("moves for a card's task", () => {
  it('to in progress: on top of that list, unless it is there already', async () => {
    const api = fakeApi();
    await cardToProgress(api, pick, 'c1');
    expect(api.writes).toEqual([['PUT', '/1/cards/c1', { idList: 'doing', pos: 'top' }]]);
    const there = fakeApi({ idList: 'doing' });
    await cardToProgress(there, pick, 'c1');
    expect(there.writes).toEqual([]);
  });

  it.each([
    [0, 'top'],
    [2, 30],
    [3, 'bottom'],
    [9, 'bottom'],
  ])('back to the to-do list at place %i', async (position, pos) => {
    const api = fakeApi({ idList: 'doing' }, LIST);
    await cardToList(api, pick, 'c1', position, { onlyFromProgress: true });
    expect(api.writes).toEqual([['PUT', '/1/cards/c1', { idList: 'todo', pos }]]);
  });

  it.each([
    ['on the to-do list already', { idList: 'todo' }, false, false],
    ['on another list', { idList: 'done' }, false, true],
    ['on another list, only from in progress', { idList: 'done' }, true, false],
    ['archived, only from in progress', { idList: 'doing', closed: true }, true, false],
  ])('back to the to-do list from where it is: %s', async (_where, card, onlyFromProgress, moves) => {
    const api = fakeApi(card, LIST);
    await cardToList(api, pick, 'c1', 0, { onlyFromProgress });
    expect(api.writes).toHaveLength(moves ? 1 : 0);
  });

  it('a card on another board is left there, saying so', async () => {
    const api = fakeApi({ idBoard: 'b2', idList: 'elsewhere' });
    await expect(cardToProgress(api, pick, 'c1')).rejects.toThrow('it is on another board');
    await expect(cardToList(api, pick, 'c1', 0, { onlyFromProgress: false })).rejects.toThrow('it is on another board');
    expect(api.writes).toEqual([]);
  });
});
