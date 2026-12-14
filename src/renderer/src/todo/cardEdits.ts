import type { CardEdit, LiveCard, TodoCard } from '../../../shared/types';

/** An item, a checklist or a comment Trello has not given an id yet: shown, with nothing on it to change. */
const newId = (n: number) => `new:${n}`;
export const isNew = (id: string) => id.startsWith('new:');

type Checklist = LiveCard['checklists'][number];
const inItems = (card: LiveCard, change: (items: Checklist['items']) => Checklist['items']): LiveCard => ({
  ...card,
  checklists: card.checklists.map((c) => ({ ...c, items: change(c.items) })),
});

function applied(card: LiveCard, edit: CardEdit): LiveCard {
  switch (edit.kind) {
    case 'text':
      return { ...card, [edit.field]: edit.field === 'title' ? edit.value.trim() : edit.value };
    case 'label': {
      const has = card.labels.some((l) => l.id === edit.label.id);
      if (has === edit.on) return card;
      return { ...card, labels: edit.on ? [...card.labels, edit.label] : card.labels.filter((l) => l.id !== edit.label.id) };
    }
    case 'tick':
      return inItems(card, (items) => items.map((i) => (i.id === edit.itemId ? { ...i, done: edit.done } : i)));
    case 'renameItem':
      return inItems(card, (items) => items.map((i) => (i.id === edit.itemId ? { ...i, text: edit.text } : i)));
    case 'removeItem':
      return inItems(card, (items) => items.filter((i) => i.id !== edit.itemId));
    case 'addItem':
      return {
        ...card,
        checklists: card.checklists.map((c) =>
          c.id === edit.checklistId ? { ...c, items: [...c.items, { id: newId(c.items.length), text: edit.text, done: false }] } : c,
        ),
      };
    case 'addChecklist':
      return { ...card, checklists: [...card.checklists, { id: newId(card.checklists.length), name: edit.name, items: [] }] };
    case 'comment':
      return { ...card, comments: [{ id: newId(card.comments.length), author: 'You', text: edit.text, at: 0 }, ...card.comments] };
    // These change where the card is, not what its ticket shows.
    case 'move':
    case 'rank':
    case 'archive':
      return card;
  }
}

/** The card as its ticket shows it with the owner's edits that Trello has yet to answer, oldest first. */
export const editedCard = (card: LiveCard, edits: CardEdit[]): LiveCard => edits.reduce(applied, card);

/** The list as the panel shows it with those edits: an archived card, or one moved to another list, is off it. */
export function editedList(cards: TodoCard[], edits: { cardId: string; edit: CardEdit }[]): TodoCard[] {
  let list = cards;
  const gone = new Set<string>();
  for (const { cardId, edit } of edits) {
    const change = (to: (card: TodoCard) => TodoCard) => (list = list.map((c) => (c.id === cardId ? to(c) : c)));
    switch (edit.kind) {
      case 'text':
        change((c) => ({ ...c, [edit.field]: edit.field === 'title' ? edit.value.trim() : edit.value }));
        break;
      case 'label': {
        const name = edit.label.name || (edit.label.color ?? '');
        change((c) => ({ ...c, labels: [...c.labels.filter((l) => l !== name), ...(edit.on ? [name] : [])] }));
        break;
      }
      case 'rank': {
        const card = list.find((c) => c.id === cardId);
        const others = list.filter((c) => c.id !== cardId);
        const at = edit.beforeId === null ? others.length : others.findIndex((c) => c.id === edit.beforeId);
        if (card && at >= 0) list = others.toSpliced(at, 0, card);
        break;
      }
      case 'move':
        gone.add(cardId);
        break;
      case 'archive':
        if (edit.on) gone.add(cardId);
        else gone.delete(cardId);
        break;
    }
  }
  return gone.size > 0 ? list.filter((c) => !gone.has(c.id)) : list;
}
