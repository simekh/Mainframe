import * as z from 'zod/v4';
import type { CardEdit, CardEditResult, LiveCard, NewCard, TrelloPick } from '../../../shared/types';
import type { TrelloApi } from './trelloApi';
import { byPos, LABELS, readable } from './trelloSource';

type Api = Pick<TrelloApi, 'get' | 'send'>;
type Pos = 'top' | 'bottom' | number;

export const cardPath = (cardId: string) => `/1/cards/${encodeURIComponent(cardId)}`;

const CARD = z.object({
  id: z.string(),
  name: z.string(),
  desc: z.string(),
  labels: LABELS,
  checklists: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      pos: z.number(),
      checkItems: z.array(z.object({ id: z.string(), name: z.string(), state: z.string(), pos: z.number() })),
    }),
  ),
  actions: z.array(
    z.object({
      id: z.string(),
      date: z.string(),
      data: z.object({ text: z.string() }),
      // None for an account that has been deleted.
      memberCreator: z.object({ fullName: z.string().nullish(), username: z.string().nullish() }).nullish(),
    }),
  ),
  attachments: z.array(z.object({ id: z.string(), name: z.string(), url: z.string() })),
});

/** The card as it is now, with its comments and attachments. */
export async function readCard(api: Api, cardId: string): Promise<LiveCard> {
  const raw = await api.get<unknown>(cardPath(cardId), {
    fields: 'name,desc,labels',
    checklists: 'all',
    actions: 'commentCard',
    actions_limit: '50',
    attachments: 'true',
    attachment_fields: 'name,url',
  });
  return readable(() => {
    const card = CARD.parse(raw);
    return {
      id: card.id,
      title: card.name,
      description: card.desc,
      labels: card.labels,
      checklists: card.checklists.sort(byPos).map(({ id, name, checkItems }) => ({
        id,
        name,
        items: checkItems.sort(byPos).map((item) => ({ id: item.id, text: item.name, done: item.state === 'complete' })),
      })),
      comments: card.actions.map(({ id, date, data, memberCreator }) => ({
        id,
        author: memberCreator?.fullName || memberCreator?.username || 'Someone',
        text: data.text,
        at: Date.parse(date),
      })),
      attachments: card.attachments,
    };
  });
}

/** Trello trims no title and takes an empty one, so Mainframe does the first and refuses the second. */
export function titleOf(title: string): string {
  if (!title.trim()) throw new Error('A card needs a title');
  return title.trim();
}

/** The to-do list's cards but `cardId`, in order, with their places. */
async function othersOnList(api: Api, pick: TrelloPick, cardId: string): Promise<{ id: string; pos: number }[]> {
  const cards = await api.get<{ id: string; pos: number }[]>(`/1/lists/${encodeURIComponent(pick.listId)}/cards`, { fields: 'pos' });
  return cards.filter((c) => c.id !== cardId).sort(byPos);
}

/** The `pos` that puts a card at place `at` among `others`. */
function posAt(others: { pos: number }[], at: number): Pos {
  if (at <= 0) return 'top';
  if (at >= others.length) return 'bottom';
  return (others[at - 1].pos + others[at].pos) / 2;
}

/** After an edit that changes where the card is, not what its ticket shows. */
const MOVED: CardEditResult = { kind: 'saved', card: null };

/** Makes one change. A text Trello has changed since the edit began is a conflict, and nothing is written. */
export async function editCard(api: Api, pick: TrelloPick, cardId: string, edit: CardEdit): Promise<CardEditResult> {
  const path = cardPath(cardId);
  const itemPath = (itemId: string) => `${path}/checkItem/${encodeURIComponent(itemId)}`;
  switch (edit.kind) {
    case 'move':
      await api.send('PUT', path, { idList: edit.listId, pos: 'top' });
      return MOVED;
    case 'archive':
      await api.send('PUT', path, { closed: edit.on });
      return MOVED;
    case 'rank': {
      const others = await othersOnList(api, pick, cardId);
      const at = edit.beforeId === null ? others.length : others.findIndex((c) => c.id === edit.beforeId);
      if (at < 0) throw new Error('The list has changed in Trello');
      await api.send('PUT', path, { pos: posAt(others, at) });
      return MOVED;
    }
    case 'text': {
      const value = edit.field === 'title' ? titleOf(edit.value) : edit.value;
      if (!edit.overwrite) {
        const current = (await readCard(api, cardId))[edit.field];
        if (current !== edit.base && current !== value) return { kind: 'conflict' };
      }
      await api.send('PUT', path, edit.field === 'title' ? { name: value } : { desc: value });
      break;
    }
    case 'label':
      if (edit.on) await api.send('POST', `${path}/idLabels`, { value: edit.label.id });
      else await api.send('DELETE', `${path}/idLabels/${encodeURIComponent(edit.label.id)}`);
      break;
    case 'tick':
      await api.send('PUT', itemPath(edit.itemId), { state: edit.done ? 'complete' : 'incomplete' });
      break;
    case 'renameItem':
      await api.send('PUT', itemPath(edit.itemId), { name: edit.text });
      break;
    case 'removeItem':
      await api.send('DELETE', itemPath(edit.itemId));
      break;
    case 'addItem':
      await api.send('POST', `/1/checklists/${encodeURIComponent(edit.checklistId)}/checkItems`, { name: edit.text, pos: 'bottom' });
      break;
    case 'addChecklist':
      await api.send('POST', `${path}/checklists`, { name: edit.name, pos: 'bottom' });
      break;
    case 'comment':
      await api.send('POST', `${path}/actions/comments`, { text: edit.text });
      break;
  }
  // The write landed, whether or not the card can be read again.
  return { kind: 'saved', card: await readCard(api, cardId).catch(() => null) };
}

/** Adds a card to the project's to-do list. */
export async function createCard(api: Api, pick: TrelloPick, card: NewCard): Promise<void> {
  await api.send('POST', '/1/cards', { idList: pick.listId, name: titleOf(card.title), desc: card.description, pos: card.at });
}

/** Where the card is; one on another board (the project was set up again since) is not Mainframe's to move. */
async function placeOf(api: Api, pick: TrelloPick, cardId: string): Promise<{ idList: string; closed: boolean }> {
  const at = await api.get<{ idBoard: string; idList: string; closed: boolean }>(cardPath(cardId), { fields: 'idBoard,idList,closed' });
  if (at.idBoard !== pick.boardId) throw new Error('it is on another board');
  return at;
}

/** Moves a card to the top of the in-progress list, as its task starts. One there already keeps its place. */
export async function cardToProgress(api: Api, pick: TrelloPick, cardId: string): Promise<void> {
  const { idList } = await placeOf(api, pick, cardId);
  if (idList !== pick.inProgressListId) await api.send('PUT', cardPath(cardId), { idList: pick.inProgressListId, pos: 'top' });
}

/**
 * Moves a card back to the to-do list, at `position` among the cards there now. One there already keeps its place, and
 * with `onlyFromProgress` so does one that has been archived or moved on to another list.
 */
export async function cardToList(api: Api, pick: TrelloPick, cardId: string, position: number, o: { onlyFromProgress: boolean }): Promise<void> {
  const { idList, closed } = await placeOf(api, pick, cardId);
  if (idList === pick.listId || (o.onlyFromProgress && (closed || idList !== pick.inProgressListId))) return;
  await api.send('PUT', cardPath(cardId), { idList: pick.listId, pos: posAt(await othersOnList(api, pick, cardId), position) });
}
