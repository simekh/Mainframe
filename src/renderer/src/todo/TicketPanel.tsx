import { createEffect, createSignal, createUniqueId, For, type JSX, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { httpUrl } from '../../../shared/httpUrl';
import { pressed, SHORTCUTS, systemOf } from '../../../shared/shortcuts';
import type { NewCard, StartCheck, TodoCard } from '../../../shared/types';
import { now } from '../board/ageClock';
import StartCheckWarning from '../board/StartCheckWarning';
import { errorMessage } from '../bridgeError';
import { openLinkLogged } from '../openLink';
import ResumeIcon from '../panel/ResumeIcon';
import { useProject } from '../projects/projectContext';
import { isFocused } from '../projects/projectsStore';
import { reopenErrorOf } from '../tasksStore';
import { trelloSignedIn } from '../settings/trelloStore';
import { addingTo, dismissNotice, noticeOf, submitNewCard } from './cardEditStore';
import LiveTicket from './LiveTicket';
import Markdown from './MarkdownView';
import { reopenTaskId, syncedAgo, type StartOptions, type TodoItem } from './todoItems';
import { keepNoteDraft, noteDraft, todoOf } from './todoStore';

// Its buttons don't take the focus on click, as the Todo panel's don't: typing stays where it was.
const keepFocus = (e: MouseEvent) => e.preventDefault();

/**
 * A card or a note in full, joined to the Todo panel's right edge and over the board and the manager. A card is
 * shown as the last sync left it; a note, or the new one, can be edited and saved. Mounted for one item: the pane
 * mounts it anew for another. What is typed in a note and not saved stays as its draft, and comes back when its ticket
 * opens again.
 */
export default function TicketPanel(props: {
  item: TodoItem | 'new-note';
  warning: StartCheck | null;
  /** Why the last Start of this item failed. */
  error: string | null;
  /** A start is under way in the project, or the ticket's start check: Start waits for it. */
  starting: boolean;
  onClose(): void;
  onStart(o: StartOptions): void;
  onReopen(taskId: string): void;
}) {
  const project = useProject();
  const view = () => todoOf(project.dir);
  const item = () => (props.item === 'new-note' ? null : props.item);
  const card = () => item()?.card ?? null;
  const note = () => item()?.note ?? null;
  const isNote = () => props.item === 'new-note' || props.item.kind === 'note';
  const action = () => (props.item === 'new-note' ? { kind: 'start' as const } : props.item.action);
  const reopenId = () => reopenTaskId(action());
  // A card for the owner that has no task has no action: its Start is the owner's own choice, as Start anyway.
  const ownersStart = () => action() === null;
  // Where the card opens in its source: only for a card with a web address, which is all the browser hand-off opens, from a
  // source the last sync named.
  const link = () => {
    const url = httpUrl(card()?.url);
    const source = view()?.source;
    return url && source ? { url, kind: source.kind } : null;
  };

  const cardLink = () => (
    <Show when={link()}>
      {(l) => (
        <button class="ticket-link" data-testid="ticket-link" onMouseDown={keepFocus} onClick={() => openLinkLogged(l().url, 'todo')}>
          Open in {l().kind} ↗
        </button>
      )}
    </Show>
  );
  const syncedNote = () => {
    const syncedAt = view()?.syncedAt;
    return syncedAt ? `The card as of the last sync, ${syncedAgo(syncedAt, now())}` : null;
  };
  // The ticket's key, for its draft and its notice: it is mounted for one item.
  const key = props.item === 'new-note' ? 'new-note' : props.item.key;
  // Why the last change to this card, or the new card, failed: said here, over the footer, wherever it was made.
  const editError = () => {
    const notice = noticeOf(project.dir);
    return notice && !notice.undo && notice.ticket === key ? notice.text : null;
  };
  // Seen here, it doesn't show again at the panel's foot.
  onCleanup(() => editError() !== null && dismissNotice(project.dir));

  const draft = isNote() ? noteDraft(project.dir, key) : undefined;
  const [title, setTitle] = createSignal(draft?.title ?? note()?.title ?? '');
  const [text, setText] = createSignal(draft?.text ?? note()?.text ?? '');
  const [noQuestions, setNoQuestions] = createSignal(false);
  const [noteError, setNoteError] = createSignal<string | null>(null);
  // The new note is all edits; main trims a saved title.
  const edited = () => {
    const n = note();
    return !n || title().trim() !== n.title || text() !== n.text;
  };
  const fields = () => (isNote() && edited() ? { title: title(), text: text() } : undefined);
  // What is typed stays as the draft until it is saved: a saved note matches it again, and a new note's goes below.
  createEffect(() => {
    if (!isNote()) return;
    const typed = note() ? edited() : title() !== '' || text() !== '';
    keepNoteDraft(project.dir, key, typed ? { title: title(), text: text() } : null);
  });

  const save = () => {
    setNoteError(null);
    // The new note shows in the list once saved, which opens it from there.
    window.mainframe.saveTodoNote(project.dir, { id: note()?.id, title: title(), text: text() }).then(
      () => {
        if (props.item !== 'new-note') return;
        keepNoteDraft(project.dir, key, null);
        props.onClose();
      },
      (err: unknown) => setNoteError(errorMessage(err)),
    );
  };
  // On a Trello project signed in to, the new todo is a card on its list unless the owner keeps it here.
  const offersTrello = () => props.item === 'new-note' && view()?.trello != null && trelloSignedIn();
  const [inTrello, setInTrello] = createSignal(true);
  const [at, setAt] = createSignal<NewCard['at']>('top');
  // Another project's Quick Add may be open beside this one, and radios of one name are one group in the whole window.
  const ids = createUniqueId();
  const addsCard = () => offersTrello() && inTrello();
  // Kept with the project: a Quick Add closed and opened again while its card is on the way shows that, and can't add it twice.
  const adding = () => props.item === 'new-note' && addingTo(project.dir) !== null;
  let gone = false;
  onCleanup(() => (gone = true));
  // Closed meanwhile, another ticket may be open.
  const closeOnceAdded = (add: Promise<boolean>) => void add.then((added) => added && !gone && props.onClose());
  const addCard = () => {
    setNoteError(null);
    closeOnceAdded(submitNewCard(project.dir, { title: title(), description: text(), at: at() }));
  };
  const onItsWay = props.item === 'new-note' && addingTo(project.dir);
  if (onItsWay) closeOnceAdded(onItsWay);
  const remove = (id: string) => {
    setNoteError(null);
    window.mainframe.deleteTodoNote(project.dir, id).then(
      () => {
        keepNoteDraft(project.dir, key, null);
        props.onClose();
      },
      (err: unknown) => setNoteError(errorMessage(err)),
    );
  };

  let titleInput: HTMLInputElement | undefined;
  onMount(() => {
    if (props.item === 'new-note') titleInput?.focus();
  });

  // Esc closes the ticket of the project the owner works in, unless a modal dialog or a menu is open: that takes the
  // Esc. A terminal keeps its own Esc, which never reaches the document.
  const onKeyDown = (e: KeyboardEvent) => {
    const esc = pressed(SHORTCUTS.closeTicket, e, e.key, systemOf(window.mainframe.platform), ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']);
    if (esc && isFocused(project.dir) && !document.querySelector('dialog:modal, :popover-open')) props.onClose();
  };
  document.addEventListener('keydown', onKeyDown);
  onCleanup(() => document.removeEventListener('keydown', onKeyDown));

  return (
    <section
      class="ticket-panel"
      data-testid="ticket-panel"
      aria-label={props.item === 'new-note' ? 'New todo' : props.item.title}
    >
      <button
        class="ticket-close"
        data-testid="ticket-close"
        aria-label="Close ticket"
        title="Close ticket"
        onMouseDown={keepFocus}
        onClick={() => props.onClose()}
      >
        <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
        </svg>
      </button>

      <div class="ticket-body">
        <Show
          when={card()}
          fallback={
            <>
              <h3 class="ticket-title">{props.item === 'new-note' ? 'New todo' : 'Todo'}</h3>
              <label class="ticket-field">
                <span>Title</span>
                <input
                  ref={titleInput}
                  type="text"
                  autocomplete="off"
                  value={title()}
                  readOnly={adding()}
                  onInput={(e) => setTitle(e.currentTarget.value)}
                />
              </label>
              <label class="ticket-field">
                <span>Text</span>
                <textarea value={text()} readOnly={adding()} onInput={(e) => setText(e.currentTarget.value)} />
              </label>
              <Show when={offersTrello()}>
                <div class="nt-agents" role="radiogroup" aria-label="Where it goes">
                  <Choice name={`where-${ids}`} label="Add to Trello" on={inTrello()} pick={() => setInTrello(true)} />
                  <Choice name={`where-${ids}`} label="Keep in Mainframe" on={!inTrello()} pick={() => setInTrello(false)} />
                </div>
              </Show>
              <Show when={addsCard()}>
                <div class="nt-agents" role="radiogroup" aria-label="Place on the list">
                  <Choice name={`place-${ids}`} label="Top of the list" on={at() === 'top'} pick={() => setAt('top')} />
                  <Choice name={`place-${ids}`} label="Bottom" on={at() === 'bottom'} pick={() => setAt('bottom')} />
                </div>
              </Show>
              <div class="ticket-note-actions">
                <Show
                  when={addsCard()}
                  fallback={
                    <button
                      class="btn"
                      data-testid="note-save"
                      disabled={!title().trim() || !edited()}
                      onMouseDown={keepFocus}
                      onClick={save}
                    >
                      Save todo
                    </button>
                  }
                >
                  <button
                    class="btn primary"
                    data-testid="card-add"
                    disabled={!title().trim() || adding()}
                    onMouseDown={keepFocus}
                    onClick={addCard}
                  >
                    {adding() ? 'Adding…' : 'Add card'}
                  </button>
                </Show>
                <Show when={note()}>
                  {(n) => (
                    <button
                      class="btn ticket-delete"
                      data-testid="note-delete"
                      // A put-back task is reached only through its note, so it goes back to the board with the note.
                      title={n().taskId === undefined ? undefined : 'Delete this todo; its task goes back to Paused on the board'}
                      onMouseDown={keepFocus}
                      onClick={() => remove(n().id)}
                    >
                      Delete todo
                    </button>
                  )}
                </Show>
              </div>
              <Show when={noteError()}>
                {(message) => (
                  <p class="ticket-error" role="alert">
                    {message()}
                  </p>
                )}
              </Show>
            </>
          }
        >
          {(c) => (
            <Show when={view()?.trello} fallback={<CardCopy card={c()} link={cardLink()} note={syncedNote()} />}>
              <LiveTicket
                card={c()}
                link={cardLink()}
                copy={(why) => <CardCopy card={c()} link={cardLink()} note={why === null ? null : `${syncedNote() ?? 'The last copy of the card'}. ${why}`} />}
              />
            </Show>
          )}
        </Show>
      </div>

      <Show when={editError()}>
        {(message) => (
          <p class="ticket-error ticket-edit-error" data-testid="ticket-edit-error" role="alert">
            {message()}
          </p>
        )}
      </Show>

      <Switch
        fallback={
          <footer class="ticket-foot">
            <Show when={ownersStart()}>
              <p class="ticket-owner-note">This card is marked as yours.</p>
            </Show>
            <Show when={props.warning}>{(check) => <StartCheckWarning check={check()} testId="ticket-warning" />}</Show>
            <Show when={props.error}>
              {(message) => (
                <p class="ticket-error" data-testid="ticket-error" role="alert">
                  {message()}
                </p>
              )}
            </Show>
            <div class="ticket-actions">
              <button
                class="btn primary"
                data-testid={ownersStart() ? 'ticket-start-owner' : 'ticket-start'}
                disabled={props.starting || (isNote() && !title().trim())}
                onMouseDown={keepFocus}
                onClick={() => props.onStart({ noQuestions: noQuestions(), note: fields(), ownersCard: ownersStart() })}
              >
                {ownersStart() || props.warning ? 'Start anyway' : 'Start'}
              </button>
              <label class="ticket-noq">
                <input
                  type="checkbox"
                  data-testid="ticket-no-questions"
                  checked={noQuestions()}
                  onChange={(e) => setNoQuestions(e.currentTarget.checked)}
                />
                Don't ask me questions
              </label>
            </div>
          </footer>
        }
      >
        {/* Started from its row, once it is on the list. */}
        <Match when={addsCard()}>{null}</Match>
        <Match when={reopenId()}>
          {(taskId) => (
            <footer class="ticket-foot">
              <Show when={reopenErrorOf(project.dir, taskId(), 'todo')}>
                {(why) => (
                  <p class="ticket-error" data-testid="ticket-error" role="alert">
                    {why()}
                  </p>
                )}
              </Show>
              <div class="ticket-actions">
                <button class="btn" data-testid="ticket-reopen" onMouseDown={keepFocus} onClick={() => props.onReopen(taskId())}>
                  <ResumeIcon />
                  Reopen
                </button>
              </div>
            </footer>
          )}
        </Match>
        <Match when={action()?.kind === 'continue'}>
          <footer class="ticket-foot">
            <Show when={props.error}>
              {(message) => (
                <p class="ticket-error" data-testid="ticket-error" role="alert">
                  {message()}
                </p>
              )}
            </Show>
            <div class="ticket-actions">
              <button
                class="btn primary"
                data-testid="ticket-continue"
                disabled={props.starting}
                onMouseDown={keepFocus}
                // Through the item as Start goes, which main routes to the task; a card for the owner is the owner's own choice.
                onClick={() => props.onStart({ noQuestions: false, ownersCard: item()?.forOwner })}
              >
                <ResumeIcon />
                Continue
              </button>
            </div>
          </footer>
        </Match>
      </Switch>
    </section>
  );
}

function Choice(props: { name: string; label: string; on: boolean; pick(): void }) {
  return (
    <label class="nt-agent">
      <input type="radio" name={props.name} checked={props.on} onChange={() => props.pick()} />
      {props.label}
    </label>
  );
}

/** A card as the list's last read left it, which can't be changed here. `note`: how old that copy is, and why it is shown. */
function CardCopy(props: { card: TodoCard; link: JSX.Element; note: string | null }) {
  return (
    <>
      <h3 class="ticket-title">
        <Show when={props.card.number}>{(number) => <span class="card-number">{number()} </span>}</Show>
        {props.card.title}
      </h3>
      <Show when={props.card.labels.length > 0 || props.card.url}>
        <div class="ticket-meta">
          <For each={props.card.labels}>{(label) => <span class="todo-label">{label}</span>}</For>
          {props.link}
        </div>
      </Show>
      <Show when={props.card.description}>
        <Markdown text={props.card.description} />
      </Show>
      <For each={props.card.checklists}>
        {(list) => (
          <div class="ticket-checklist">
            <h4>{list.name}</h4>
            <ul aria-label={list.name}>
              <For each={list.items}>
                {(entry) => (
                  <li>
                    <label>
                      <input type="checkbox" checked={entry.done} disabled />
                      <span>{entry.text}</span>
                    </label>
                  </li>
                )}
              </For>
            </ul>
          </div>
        )}
      </For>
      <Show when={props.note}>
        {(note) => (
          <p class="ticket-synced" data-testid="ticket-copy">
            {note()}
          </p>
        )}
      </Show>
    </>
  );
}
