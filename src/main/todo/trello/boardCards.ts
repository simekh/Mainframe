import { trelloId } from '../../../shared/cardKey';
import { labelName } from '../../../shared/labelName';
import type { NewCard, TrelloLabel, TrelloPick } from '../../../shared/types';
import type { TrelloApi } from './trelloApi';
import { cardPath, readCard, titleOf } from './trelloCards';
import { byPos, openLists } from './trelloSource';

/**
 * What the sessions' and the manager's card tools do, on the project's board only: every card and list they name is
 * checked to be on it before anything is read or written. Nothing here deletes.
 */

type Api = Pick<TrelloApi, 'get' | 'send'>;
type Position = 'top' | 'bottom';

/** A card as a tool gives it: its comments the newest first, at most 25. */
export interface BoardCard {
  id: string;
  number: string;
  title: string;
  description: string;
  labels: string[];
  list: { id: string; name: string | null };
  url: string;
  checklists: { id: string; name: string; items: { id: string; text: string; done: boolean }[] }[];
  comments: { author: string; text: string; at: string }[];
}

/** A card of a list, as `listCards` gives it. */
export interface ListedCard {
  id: string;
  number: string;
  title: string;
  labels: string[];
  url: string;
}

/** One change a tool makes to a card. */
export type CardChange =
  | { kind: 'update'; title?: string; description?: string }
  | { kind: 'move'; listId: string; at: Position }
  | { kind: 'comment'; text: string }
  | { kind: 'tick'; itemId: string; done: boolean }
  /** `checklist`: a checklist's id or name on the card; a name it has none of makes that checklist. */
  | { kind: 'addItem'; checklist: string; text: string }
  | { kind: 'archive' };

const enc = encodeURIComponent;
const notOnBoard = (what: string) => new Error(`No ${what} on this project's board`);
const names = (labels: TrelloLabel[]) => labels.flatMap((l) => labelName(l) || []);

async function checkList(api: Api, pick: TrelloPick, listId: string): Promise<void> {
  if (!(await openLists(api, pick.boardId)).some((l) => l.id === listId)) throw notOnBoard(`open list ${listId}`);
}

async function placeOf(api: Api, pick: TrelloPick, cardId: string, ref = cardId): Promise<{ idList: string; idShort: number; shortUrl: string }> {
  const card = await api.get<{ idBoard: string; idList: string; idShort: number; shortUrl: string }>(cardPath(cardId), { fields: 'idBoard,idList,idShort,shortUrl' });
  if (card.idBoard !== pick.boardId) throw notOnBoard(`card ${ref}`);
  return card;
}

/** The id of the card `ref` names: its id (an agent sync's ARI too), or its number among the board's open cards, as #12 or 12. */
export async function findCard(api: Api, pick: TrelloPick, ref: string): Promise<string> {
  const number = /^#?(\d+)$/.exec(ref.trim());
  if (number) {
    const cards = await api.get<{ id: string; idShort: number }[]>(`/1/boards/${enc(pick.boardId)}/cards`, { fields: 'idShort' });
    const found = cards.find((c) => c.idShort === Number(number[1]));
    if (!found) throw notOnBoard(`open card ${ref}`);
    return found.id;
  }
  const id = trelloId(ref.trim());
  if (!id) throw notOnBoard(`card ${ref}`);
  await placeOf(api, pick, id, ref);
  return id;
}

/** The card; one on another board is refused before its text leaves here. */
export async function getCard(api: Api, pick: TrelloPick, cardId: string): Promise<BoardCard> {
  const [place, card, lists] = await Promise.all([placeOf(api, pick, cardId), readCard(api, cardId), openLists(api, pick.boardId)]);
  return {
    id: card.id,
    number: `#${place.idShort}`,
    title: card.title,
    description: card.description,
    labels: names(card.labels),
    list: { id: place.idList, name: lists.find((l) => l.id === place.idList)?.name ?? null },
    url: place.shortUrl,
    checklists: card.checklists,
    comments: card.comments.slice(0, 25).map(({ author, text, at }) => ({ author, text, at: new Date(at).toISOString() })),
  };
}

/** The open cards of one of the board's lists, in order. */
export async function listCards(api: Api, pick: TrelloPick, listId: string): Promise<ListedCard[]> {
  await checkList(api, pick, listId);
  const cards = await api.get<{ id: string; idShort: number; name: string; pos: number; shortUrl: string; labels: TrelloLabel[] }[]>(
    `/1/lists/${enc(listId)}/cards`,
    { fields: 'idShort,name,pos,shortUrl,labels' },
  );
  return cards.sort(byPos).map((c) => ({ id: c.id, number: `#${c.idShort}`, title: c.name, labels: names(c.labels), url: c.shortUrl }));
}

/** Adds a card to one of the board's lists. */
export async function createOnList(api: Api, pick: TrelloPick, listId: string, card: NewCard): Promise<{ id: string; number: string; url: string }> {
  await checkList(api, pick, listId);
  const made = await api.send('POST', '/1/cards', { idList: listId, name: titleOf(card.title), desc: card.description, pos: card.at });
  const { id, idShort, shortUrl } = made as { id: string; idShort: number; shortUrl: string };
  return { id, number: `#${idShort}`, url: shortUrl };
}

/** Makes one change to a card of the board. */
export async function changeCard(api: Api, pick: TrelloPick, cardId: string, change: CardChange): Promise<void> {
  await placeOf(api, pick, cardId);
  switch (change.kind) {
    case 'update': {
      const fields = {
        ...(change.title !== undefined && { name: titleOf(change.title) }),
        ...(change.description !== undefined && { desc: change.description }),
      };
      if (Object.keys(fields).length === 0) throw new Error('Give a title or a description to change');
      await api.send('PUT', cardPath(cardId), fields);
      return;
    }
    case 'move':
      await checkList(api, pick, change.listId);
      await api.send('PUT', cardPath(cardId), { idList: change.listId, pos: change.at });
      return;
    case 'comment':
      await api.send('POST', `${cardPath(cardId)}/actions/comments`, { text: change.text });
      return;
    case 'tick': {
      const { checklists } = await readCard(api, cardId);
      if (!checklists.some((c) => c.items.some((i) => i.id === change.itemId))) throw new Error(`No checklist item ${change.itemId} on this card`);
      await api.send('PUT', `${cardPath(cardId)}/checkItem/${enc(change.itemId)}`, { state: change.done ? 'complete' : 'incomplete' });
      return;
    }
    case 'addItem': {
      const { checklists } = await readCard(api, cardId);
      const named = checklists.find((c) => c.id === change.checklist) ?? checklists.find((c) => c.name === change.checklist);
      const checklistId = named?.id ?? ((await api.send('POST', `${cardPath(cardId)}/checklists`, { name: change.checklist, pos: 'bottom' })) as { id: string }).id;
      await api.send('POST', `/1/checklists/${enc(checklistId)}/checkItems`, { name: change.text, pos: 'bottom' });
      return;
    }
    case 'archive':
      await api.send('PUT', cardPath(cardId), { closed: true });
      return;
  }
}
