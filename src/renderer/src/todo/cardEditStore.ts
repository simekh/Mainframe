import { createSignal, untrack } from 'solid-js';
import { editedCard, editedList } from '../../../shared/cardEdits';
import type { CardEdit, CardEditResult, LiveCard, NewCard, TodoCard } from '../../../shared/types';
import { errorMessage } from '../bridgeError';
import { keepNoteDraft, todoOf } from './todoStore';

/** How long an archive can be undone, from its click. */
const UNDO_MS = 6000;

/** What the last edit has to say: an archive, with its Undo, at the foot of the panel; or why one failed, in its ticket while that is open. */
export interface EditNotice {
  /** The ticket it is about: a card's, or the new todo's. */
  ticket: string;
  text: string;
  undo?: () => void;
}

/** A title or a description being typed, or sent and not saved yet. */
export interface TextDraft {
  /** The text it started from. */
  base: string;
  value: string;
  /** A save found the text changed in Trello since: the owner overwrites it or reloads. */
  conflict?: true;
}

/** What is typed in a card's ticket and not saved. It comes back when the ticket opens again, until Mainframe quits or the project closes. */
export interface CardDraft {
  title?: TextDraft;
  description?: TextDraft;
  comment?: string;
}

/** A project's edits: those Trello has yet to answer, oldest first, the cards as their tickets last read them, and the notice. */
interface Edits {
  /** `done` settles with the edit's `submitEdit`. */
  pending: { cardId: string; edit: CardEdit; done: Promise<unknown> }[];
  live: Record<string, LiveCard>;
  notice: EditNotice | null;
  /** The new card on its way to Trello; resolves with whether it got there. */
  adding: Promise<boolean> | null;
}

const NONE: Edits = { pending: [], live: {}, notice: null, adding: null };

/** By project folder. Plain data, replaced whole at each change, and gone with its project. */
const [store, setStore] = createSignal<Record<string, Edits>>({});
const of = (dir: string): Edits => store()[dir] ?? NONE;
function change(dir: string, to: (edits: Edits) => Partial<Edits>): void {
  const edits = of(dir);
  setStore({ ...store(), [dir]: { ...edits, ...to(edits) } });
}

/** The project's cards with the edits Trello has yet to answer. */
export const listedCards = (dir: string): TodoCard[] => editedList(todoOf(dir)?.cards ?? [], of(dir).pending);

/** The card as its ticket last read it, with those edits; undefined before the first read. */
export function liveCard(dir: string, cardId: string): LiveCard | undefined {
  const card = of(dir).live[cardId];
  return card && editedCard(card, pendingOf(dir, cardId));
}

export const pendingOf = (dir: string, cardId: string): CardEdit[] =>
  of(dir).pending.flatMap((p) => (p.cardId === cardId ? [p.edit] : []));

/** By project folder and card; apart from the edits, as it changes with each key typed. */
const [drafts, setDrafts] = createSignal<Record<string, Record<string, CardDraft>>>({});
export const draftOf = (dir: string, cardId: string): CardDraft => drafts()[dir]?.[cardId] ?? {};
/** Changes what is typed in the card's ticket; undefined forgets a part. Not for a project that has closed. */
export function keepDraft(dir: string, cardId: string, draft: CardDraft): void {
  if (!todoOf(dir)) return;
  setDrafts({ ...drafts(), [dir]: { ...drafts()[dir], [cardId]: { ...draftOf(dir, cardId), ...draft } } });
}

/** A card's ticket, as the panel's rows key it. */
export const ticketOf = (cardId: string) => `card:${cardId}`;
export const noticeOf = (dir: string): EditNotice | null => of(dir).notice;
export const dismissNotice = (dir: string): void => change(dir, () => ({ notice: null }));

/** By project and card, the number of its last read or change: a read that began before one is dropped. */
const latest = new Map<string, number>();
function next(dir: string, cardId: string): () => boolean {
  const key = `${dir}\n${cardId}`;
  const n = (latest.get(key) ?? 0) + 1;
  latest.set(key, n);
  return () => latest.get(key) === n;
}

/** Reads a card for its ticket; rejects with why it can't be read. */
export async function readLiveCard(dir: string, cardId: string): Promise<void> {
  const isLatest = next(dir, cardId);
  const card = await window.mainframe.openCard(dir, cardId);
  if (isLatest() && todoOf(dir)) change(dir, ({ live }) => ({ live: { ...live, [cardId]: card } }));
}

/** A card, and what a notice calls it by. */
type CardName = Pick<TodoCard, 'id' | 'number' | 'title'>;

/** What an edit that failed was for, after "Couldn't". */
function attempt(edit: CardEdit, name: string): string {
  switch (edit.kind) {
    case 'text':
      return `save the ${edit.field} of ${name}`;
    case 'label':
      return `change the labels of ${name}`;
    case 'comment':
      return `comment on ${name}`;
    case 'move':
    case 'rank':
      return `move ${name}`;
    case 'archive':
      return edit.on ? `archive ${name}` : `bring back ${name}`;
    default:
      return `change the checklists of ${name}`;
  }
}

/**
 * Makes an edit: it shows at once, and stays until main has answered, which is after the list has been read again. One
 * that doesn't land is dropped, so the card shows what Trello has, and says why. Never rejects.
 */
export function submitEdit(
  dir: string,
  card: CardName,
  edit: CardEdit,
): Promise<CardEditResult | { kind: 'failed' }> {
  const { id: cardId } = card;
  const name = card.number ?? `“${card.title}”`;
  const notice: EditNotice | null =
    edit.kind === 'archive' && edit.on
      ? { ticket: ticketOf(cardId), text: `Archived ${name}`, undo: () => void submitEdit(dir, card, { kind: 'archive', on: false }) }
      : null;
  // Another card's Undo stays; a failure said before, or the archive this one undoes, goes.
  const keeps = (said: EditNotice | null) => (edit.kind === 'archive' || said && !said.undo ? null : said);

  const answer = async () => {
    const result = await window.mainframe.editCard(dir, cardId, edit).catch((err: unknown) => ({ kind: 'failed' as const, reason: errorMessage(err) }));
    // The project closed meanwhile.
    if (!todoOf(dir)) return result;
    const why = result.kind === 'failed' ? result.reason : result.kind === 'conflict' ? 'it has changed in Trello' : null;
    change(dir, ({ pending, live, notice }) => {
      const before = live[cardId];
      // One that landed, though the card couldn't be read after it, shows as made.
      const now = result.kind === 'saved' ? (result.card ?? (before && editedCard(before, [edit]))) : before;
      if (now !== before) next(dir, cardId);
      return {
        pending: pending.filter((p) => p.done !== done),
        live: now ? { ...live, [cardId]: now } : live,
        notice: why === null ? notice : { ticket: ticketOf(cardId), text: `Couldn't ${attempt(edit, name)}: ${why}` },
      };
    });
    return result;
  };
  const done = answer();
  untrack(() => change(dir, (now) => ({ pending: [...now.pending, { cardId, edit, done }], notice: notice ?? keeps(now.notice) })));
  if (notice) setTimeout(() => noticeOf(dir) === notice && dismissNotice(dir), UNDO_MS);
  return done;
}

export const addingTo = (dir: string): Promise<boolean> | null => of(dir).adding;
/** Adds the new todo to the Trello list; false when it didn't get there, and the notice says why. Never rejects. */
export function submitNewCard(dir: string, card: NewCard): Promise<boolean> {
  const add = async () => {
    const why = await window.mainframe.addCard(dir, card).then(() => null, errorMessage);
    // The project closed meanwhile.
    if (!todoOf(dir)) return false;
    if (why === null) keepNoteDraft(dir, 'new-note', null);
    change(dir, ({ notice }) => ({
      adding: null,
      notice: why === null ? notice : { ticket: 'new-note', text: `Couldn't add “${card.title.trim()}”: ${why}` },
    }));
    return why === null;
  };
  const adding = add();
  change(dir, ({ notice }) => ({ adding, notice: notice?.ticket === 'new-note' ? null : notice }));
  return adding;
}

/** Saves what is typed as a card's title or description, if anything; false when it didn't land, and the draft is kept. */
export async function saveText(dir: string, card: CardName, field: 'title' | 'description', overwrite = false): Promise<boolean> {
  const draft = () => draftOf(dir, card.id)[field];
  const keep = (next: TextDraft | undefined) => keepDraft(dir, card.id, { [field]: next });
  const typed = draft();
  if (!typed) return true;
  const { base } = typed;
  // As Trello will have it.
  const value = field === 'title' ? typed.value.trim() : typed.value;
  if (value === liveCard(dir, card.id)?.[field] || (value === base && !overwrite)) {
    keep(undefined);
    return true;
  }
  // What is typed on meanwhile starts from this save, so the next one doesn't take it for a change made in Trello.
  keep({ base: value, value });
  const { kind } = await submitEdit(dir, card, { kind: 'text', field, value, base, ...(overwrite && { overwrite }) });
  const now = draft();
  if (kind !== 'saved') keep({ value: now?.value ?? value, base, ...(kind === 'conflict' && { conflict: true }) });
  else if (now?.value === value) keep(undefined);
  return kind === 'saved';
}

/** Saves what is typed in a card's ticket and waits for its edits under way, so what reads the card next has them; false when a text didn't land. */
export async function settleCard(dir: string, card: CardName): Promise<boolean> {
  await Promise.all(of(dir).pending.flatMap((p) => (p.cardId === card.id ? [p.done] : [])));
  return (await saveText(dir, card, 'title')) && saveText(dir, card, 'description');
}

/** A project that closed: what its tickets read and hold, and its notice, go. */
export function forgetCardEdits(dir: string): void {
  const { [dir]: _, ...edits } = store();
  setStore(edits);
  const { [dir]: __, ...typed } = drafts();
  setDrafts(typed);
}
