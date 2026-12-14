import { describe, expect, it } from 'vitest';
import type { CardEdit, LiveCard, TodoCard } from '../../../shared/types';
import { editedCard, editedList } from './cardEdits';

const UI = { id: 'l1', name: 'UI', color: 'green' };
const RED = { id: 'l2', name: '', color: 'red' };
const LIVE: LiveCard = {
  id: 'c1',
  title: 'Title',
  description: 'Body',
  labels: [UI],
  checklists: [{ id: 'k1', name: 'Steps', items: [{ id: 'i1', text: 'One', done: false }, { id: 'i2', text: 'Two', done: true }] }],
  comments: [{ id: 'a1', author: 'Ada', text: 'First', at: 1 }],
  attachments: [],
};
const steps = (...items: { id: string; text: string; done: boolean }[]) => ({ checklists: [{ id: 'k1', name: 'Steps', items }] });
const [ONE, TWO] = LIVE.checklists[0].items;

describe('editedCard', () => {
  it.each<[CardEdit, Partial<LiveCard>]>([
    [{ kind: 'text', field: 'title', value: ' New ', base: 'Title' }, { title: 'New' }],
    [{ kind: 'text', field: 'description', value: 'New', base: 'Body' }, { description: 'New' }],
    [{ kind: 'label', label: RED, on: true }, { labels: [UI, RED] }],
    [{ kind: 'label', label: UI, on: true }, {}],
    [{ kind: 'label', label: UI, on: false }, { labels: [] }],
    [{ kind: 'tick', itemId: 'i1', done: true }, steps({ ...ONE, done: true }, TWO)],
    [{ kind: 'renameItem', itemId: 'i2', text: 'Again' }, steps(ONE, { ...TWO, text: 'Again' })],
    [{ kind: 'removeItem', itemId: 'i1' }, steps(TWO)],
    [{ kind: 'addItem', checklistId: 'k1', text: 'Three' }, steps(ONE, TWO, { id: 'new:2', text: 'Three', done: false })],
    [{ kind: 'addChecklist', name: 'More' }, { checklists: [...LIVE.checklists, { id: 'new:1', name: 'More', items: [] }] }],
    [{ kind: 'comment', text: 'Hi' }, { comments: [{ id: 'new:1', author: 'You', text: 'Hi', at: 0 }, ...LIVE.comments] }],
    [{ kind: 'archive', on: true }, {}],
  ])('%j shows on the card', (edit, change) => {
    expect(editedCard(LIVE, [edit])).toEqual({ ...LIVE, ...change });
  });
});

const card = (id: string): TodoCard => ({
  id, number: `#${id}`, title: id, description: '', labels: ['UI'], checklists: [], url: null, forOwner: false, urgent: false,
});
const CARDS = ['a', 'b', 'c', 'd'].map(card);
const after = (...edits: [string, CardEdit][]) => editedList(CARDS, edits.map(([cardId, edit]) => ({ cardId, edit })));
const ids = (...edits: [string, CardEdit][]) => after(...edits).map((c) => c.id).join('');

describe('editedList', () => {
  it("shows a card's new title, description and labels on its row", () => {
    const [a] = after(
      ['a', { kind: 'text', field: 'title', value: 'New', base: 'a' }],
      ['a', { kind: 'text', field: 'description', value: 'Why', base: '' }],
      ['a', { kind: 'label', label: UI, on: false }],
      ['a', { kind: 'label', label: RED, on: true }],
    );
    expect(a).toEqual({ ...CARDS[0], title: 'New', description: 'Why', labels: ['red'] });
  });

  it.each<[string, string, [string, CardEdit][]]>([
    ['an archived card goes', 'acd', [['b', { kind: 'archive', on: true }]]],
    ['an undone archive leaves it in its place', 'abcd', [['b', { kind: 'archive', on: true }], ['b', { kind: 'archive', on: false }]]],
    ['a card moved to another list goes', 'acd', [['b', { kind: 'move', listId: 'done' }]]],
    ['ranked before another', 'cabd', [['c', { kind: 'rank', beforeId: 'a' }]]],
    ['ranked last', 'bcda', [['a', { kind: 'rank', beforeId: null }]]],
    ['two ranks in a row', 'bcad', [['a', { kind: 'rank', beforeId: 'c' }], ['a', { kind: 'rank', beforeId: 'd' }]]],
    ['ranked before a card that has gone', 'abcd', [['a', { kind: 'rank', beforeId: 'x' }]]],
    ['an edit of a card that has gone', 'abcd', [['x', { kind: 'rank', beforeId: 'a' }]]],
  ])('%s', (_what, order, edits) => {
    expect(ids(...edits)).toBe(order);
  });
});
