import { createComputed, createEffect, createSignal, createUniqueId, For, type JSX, on, onMount, Show, untrack } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { httpUrl } from '../../../shared/httpUrl';
import type { CardEdit, LiveCard, TodoCard, TrelloBoardChoices } from '../../../shared/types';
import { now } from '../board/ageClock';
import { errorMessage } from '../bridgeError';
import { focusFirstItem, moveInMenu } from '../menu';
import { openLinkLogged } from '../openLink';
import { useProject } from '../projects/projectContext';
import { isNew } from './cardEdits';
import { draftOf, keepDraft, liveCard, pendingOf, readLiveCard, submitEdit, type TextDraft } from './cardEditStore';
import Markdown from './MarkdownView';
import { commentedLine } from './todoItems';
import { todoOf } from './todoStore';

const keepFocus = (e: MouseEvent) => e.preventDefault();

/** Enter and Esc in a field of the ticket. The Esc goes no further, as it would close the ticket too: a native listener (`on:keydown`). */
const fieldKeys = (o: { save(): void; leave(): void; saves?: (e: KeyboardEvent) => boolean }) => (e: KeyboardEvent) => {
  // The Enter or Esc that ends an input method's composition is its own.
  if (e.isComposing) return;
  if (e.key === 'Escape') {
    e.stopPropagation();
    o.leave();
  } else if (e.key === 'Enter' && (o.saves?.(e) ?? true)) {
    e.preventDefault();
    o.save();
  }
};
/** In a field of several lines Enter is a new line. */
const withModifier = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;

/**
 * A Trello card as it is now, to change in place: each change shows at once and goes to Trello. Until the card has been
 * read, and when it can't be, `copy` shows the list's last copy of it, which can't be changed, and why.
 */
export default function LiveTicket(props: { card: TodoCard; copy: (why: string | null) => JSX.Element; link: JSX.Element }) {
  const { dir } = useProject();
  // The ticket is mounted for one card.
  const { id } = props.card;
  const submit = (edit: CardEdit) => submitEdit(dir, props.card, edit);

  // Keyed by id, so a change or a fresh read updates what is on screen in place, and the focus stays. A copy, as the
  // store writes into what it is given.
  const [shown, setShown] = createStore<{ card: LiveCard | null }>({ card: null });
  createComputed(() => {
    const card = liveCard(dir, id);
    setShown('card', card ? reconcile(structuredClone(card), { key: 'id' }) : null);
  });

  const [unread, setUnread] = createSignal<string | null>(null);
  const read = () =>
    readLiveCard(dir, id).then(
      () => setUnread(null),
      (err: unknown) => setUnread(errorMessage(err)),
    );
  // As it opens, and with each read of the list, so what changes in Trello shows here too. An edit under way brings the
  // card back itself.
  createEffect(
    on(
      () => todoOf(dir)?.syncedAt,
      () => {
        if (untrack(() => pendingOf(dir, id).length === 0)) void read();
      },
    ),
  );

  return (
    <Show when={shown.card} fallback={props.copy(unread())}>
      {(card) => (
        <>
          <TextField dir={dir} cardId={id} field="title" text={card().title} submit={submit} reload={read}>
            {(edit, viewRef) => (
              <h3 class="ticket-title">
                <button class="ticket-title-edit" aria-label="Edit title" title="Edit title" ref={viewRef} onMouseDown={keepFocus} onClick={edit}>
                  <Show when={props.card.number}>{(number) => <span class="card-number">{number()} </span>}</Show>
                  {card().title}
                </button>
              </h3>
            )}
          </TextField>

          <Show when={card().labels.length > 0}>
            <div class="ticket-meta">
              <For each={card().labels}>{(label) => <span class="todo-label">{label.name || label.color}</span>}</For>
            </div>
          </Show>
          <CardActions dir={dir} card={card()} submit={submit} link={props.link} />
          <Show when={unread()}>{(why) => <p class="ticket-synced">The card as last read. {why()}</p>}</Show>

          <TextField dir={dir} cardId={id} field="description" text={card().description} submit={submit} reload={read}>
            {(edit, viewRef) => (
              <div class="ticket-description">
                <Show when={card().description}>
                  <Markdown text={card().description} />
                </Show>
                <button class="ticket-quiet" aria-label="Edit description" ref={viewRef} onMouseDown={keepFocus} onClick={edit}>
                  {card().description ? 'Edit description' : 'Add a description'}
                </button>
              </div>
            )}
          </TextField>

          <For each={card().checklists}>
            {(list) => (
              <div class="ticket-checklist live">
                <h4>{list.name}</h4>
                <ul aria-label={list.name}>
                  <For each={list.items}>{(item) => <ChecklistItem item={item} submit={submit} />}</For>
                </ul>
                <Show when={!isNew(list.id)}>
                  <AddLine
                    placeholder="Add an item"
                    label={`Add an item to ${list.name}`}
                    add={(text) => submit({ kind: 'addItem', checklistId: list.id, text })}
                  />
                </Show>
              </div>
            )}
          </For>
          <AddLine placeholder="Add a checklist" label="Add a checklist" add={(name) => submit({ kind: 'addChecklist', name })} />

          <Show when={card().attachments.length > 0}>
            <ul class="ticket-attachments" aria-label="Attachments">
              <For each={card().attachments}>
                {(file) => (
                  <li>
                    <Show when={httpUrl(file.url)} fallback={file.name}>
                      {(url) => (
                        <button class="ticket-link" onMouseDown={keepFocus} onClick={() => openLinkLogged(url(), 'todo')}>
                          {file.name} ↗
                        </button>
                      )}
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>

          <Comments dir={dir} cardId={id} comments={card().comments} submit={submit} />
        </>
      )}
    </Show>
  );
}

type Submit = (edit: CardEdit) => ReturnType<typeof submitEdit>;

/**
 * The title or the description: `children` shows it, with what opens its editor. What is typed stays as the card's
 * draft until Trello has it, so a save that fails, or finds the text changed in Trello, opens the editor again with it.
 */
function TextField(props: {
  dir: string;
  cardId: string;
  field: 'title' | 'description';
  text: string;
  submit: Submit;
  reload(): void;
  children: (edit: () => void, viewRef: (el: HTMLButtonElement) => void) => JSX.Element;
}) {
  const { dir, cardId, field } = props;
  const draft = () => draftOf(dir, cardId)[field];
  const keep = (next: TextDraft | undefined) => keepDraft(dir, cardId, { [field]: next });
  const [editing, setEditing] = createSignal(draft() !== undefined);
  const [preview, setPreview] = createSignal(false);
  const name = field === 'title' ? 'Title' : 'Description';
  const inputId = createUniqueId();
  let view: HTMLButtonElement | undefined;
  let box: HTMLDivElement | undefined;

  const edit = () => {
    if (!draft()) keep({ base: props.text, value: props.text });
    setPreview(false);
    setEditing(true);
  };
  /** Closes the editor, and hands a focus that was in it to what opens it again. */
  const leave = () => {
    const held = box?.contains(document.activeElement);
    setEditing(false);
    if (held) view?.focus();
  };
  const cancel = () => {
    keep(undefined);
    leave();
  };
  const ready = () => field === 'description' || draft()?.value.trim() !== '';
  const save = async (overwrite = false) => {
    const typed = draft();
    if (!typed || !ready()) return;
    const { base, value } = typed;
    if (value === props.text) return cancel();
    leave();
    // What is typed on meanwhile starts from this save, so the next one doesn't take it for a change made in Trello.
    keep({ base: value, value });
    const result = await props.submit({ kind: 'text', field, value, base, ...(overwrite && { overwrite }) });
    const now = draft();
    if (!now) return;
    if (result.kind === 'saved') {
      if (now.value === value) keep(undefined);
      return;
    }
    keep({ value: now.value, base, ...(result.kind === 'conflict' && { conflict: result.current }) });
    setEditing(true);
  };
  const reload = () => {
    cancel();
    props.reload();
  };

  const type = (value: string) => {
    const typed = draft();
    if (typed) keep({ ...typed, value });
  };
  const focusField = (el: HTMLInputElement | HTMLTextAreaElement) => onMount(() => el.focus());

  return (
    <Show when={editing() && draft()} fallback={props.children(edit, (el) => (view = el))}>
      {(typed) => (
        <div class="ticket-field" ref={box}>
          <label for={inputId} class="ticket-field-name">
            {name}
          </label>
          <Show
            when={field === 'description'}
            fallback={
              <input
                id={inputId}
                ref={focusField}
                type="text"
                autocomplete="off"
                value={typed().value}
                onInput={(e) => type(e.currentTarget.value)}
                on:keydown={fieldKeys({ save: () => void save(), leave })}
              />
            }
          >
            <Show when={!preview()} fallback={<div class="ticket-preview"><Markdown text={typed().value} /></div>}>
              <textarea
                id={inputId}
                ref={focusField}
                class="ticket-description-field"
                value={typed().value}
                onInput={(e) => type(e.currentTarget.value)}
                on:keydown={fieldKeys({ save: () => void save(), leave, saves: withModifier })}
              />
            </Show>
          </Show>
          <Show when={typed().conflict !== undefined}>
            <p class="ticket-conflict" data-testid="text-conflict" role="alert">
              Changed in Trello since you opened it. Overwrite it with yours, or reload and lose yours?
            </p>
          </Show>
          <div class="ticket-note-actions">
            <Show
              when={typed().conflict === undefined}
              fallback={
                <>
                  <button class="btn" onMouseDown={keepFocus} onClick={() => void save(true)}>
                    Overwrite
                  </button>
                  <button class="btn" onMouseDown={keepFocus} onClick={reload}>
                    Reload
                  </button>
                </>
              }
            >
              <button class="btn" data-testid="text-save" disabled={!ready()} onMouseDown={keepFocus} onClick={() => void save()}>
                Save
              </button>
              <button class="btn" data-testid="text-cancel" onMouseDown={keepFocus} onClick={cancel}>
                Cancel
              </button>
            </Show>
            <Show when={field === 'description'}>
              <button class="ticket-quiet" aria-pressed={preview() ? 'true' : 'false'} onMouseDown={keepFocus} onClick={() => setPreview(!preview())}>
                {preview() ? 'Write' : 'Preview'}
              </button>
            </Show>
          </div>
        </div>
      )}
    </Show>
  );
}

/** Labels, Move to and Archive, with the way to the card in Trello at the row's end. The board is read as a menu first opens. */
function CardActions(props: { dir: string; card: LiveCard; submit: Submit; link: JSX.Element }) {
  const [choices, setChoices] = createSignal<TrelloBoardChoices | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const pick = () => todoOf(props.dir)?.trello;
  const load = () => {
    const board = pick()?.boardId;
    if (choices() || !board) return;
    setError(null);
    window.mainframe.trelloBoardChoices(board).then(setChoices, (err: unknown) => setError(errorMessage(err)));
  };
  const has = (labelId: string) => props.card.labels.some((l) => l.id === labelId);
  const waiting = () => <p class="ticket-menu-note">{error() ?? 'Reading the board…'}</p>;

  return (
    <div class="ticket-tools">
      <Menu name="Labels" testId="card-labels" onOpen={load}>
        {/* A label with neither a name nor a colour can't be told apart, so it isn't offered. */}
        <For each={choices()?.labels.filter((l) => l.name || l.color)} fallback={choices() ? <p class="ticket-menu-note">No labels on this board</p> : waiting()}>
          {(label) => (
            <button
              role="menuitemcheckbox"
              aria-checked={has(label.id) ? 'true' : 'false'}
              class="card-menu-item ticket-menu-check"
              onMouseDown={keepFocus}
              onClick={() => void props.submit({ kind: 'label', label, on: !has(label.id) })}
            >
              {label.name || label.color}
            </button>
          )}
        </For>
      </Menu>
      <Menu name="Move to" testId="card-move" onOpen={load}>
        <For
          each={choices()?.lists.filter((l) => l.id !== pick()?.listId)}
          fallback={choices() ? <p class="ticket-menu-note">No other list on this board</p> : waiting()}
        >
          {(list) => (
            <button role="menuitem" class="card-menu-item" onMouseDown={keepFocus} onClick={() => void props.submit({ kind: 'move', listId: list.id })}>
              {list.name}
            </button>
          )}
        </For>
      </Menu>
      <button class="ticket-quiet" data-testid="card-archive" onMouseDown={keepFocus} onClick={() => void props.submit({ kind: 'archive', on: true })}>
        Archive
      </button>
      {props.link}
    </div>
  );
}

/** A button and the menu it opens, in the top layer: the ticket's body would clip it. */
function Menu(props: { name: string; testId: string; onOpen(): void; children: JSX.Element }) {
  const id = createUniqueId();
  const anchor = `--ticket-menu-${id}`;
  return (
    <>
      <button
        class="ticket-quiet"
        data-testid={props.testId}
        aria-haspopup="menu"
        popovertarget={`ticket-menu-${id}`}
        style={{ 'anchor-name': anchor }}
        onMouseDown={keepFocus}
        onClick={() => props.onOpen()}
      >
        {props.name}
      </button>
      <div
        id={`ticket-menu-${id}`}
        popover="auto"
        role="menu"
        class="card-menu ticket-menu"
        tabindex="-1"
        aria-label={props.name}
        style={{ 'position-anchor': anchor }}
        on:toggle={focusFirstItem}
        on:keydown={moveInMenu}
      >
        {props.children}
      </div>
    </>
  );
}

/** An item to tick, rename by a click on its text, and remove. One Trello has yet to take can't be changed. */
function ChecklistItem(props: { item: LiveCard['checklists'][number]['items'][number]; submit: Submit }) {
  const [renaming, setRenaming] = createSignal(false);
  let text: HTMLButtonElement | undefined;
  const made = () => !isNew(props.item.id);
  const leave = () => {
    setRenaming(false);
    text?.focus();
  };
  const rename = (to: string) => {
    // A blur comes after the Enter or Esc that closed the field too.
    if (!renaming()) return;
    setRenaming(false);
    if (to.trim() && to.trim() !== props.item.text) void props.submit({ kind: 'renameItem', itemId: props.item.id, text: to.trim() });
  };
  return (
    <li>
      <input
        type="checkbox"
        aria-label={props.item.text}
        checked={props.item.done}
        disabled={!made()}
        onChange={(e) => void props.submit({ kind: 'tick', itemId: props.item.id, done: e.currentTarget.checked })}
      />
      <Show
        when={renaming()}
        fallback={
          <>
            <button class="ticket-item-text" ref={text} title="Rename" disabled={!made()} onMouseDown={keepFocus} onClick={() => setRenaming(true)}>
              {props.item.text}
            </button>
            <Show when={made()}>
              <button
                class="ticket-item-remove"
                aria-label={`Remove ${props.item.text}`}
                title="Remove"
                onMouseDown={keepFocus}
                onClick={() => void props.submit({ kind: 'removeItem', itemId: props.item.id })}
              >
                <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="M4 4l6 6M10 4l-6 6" />
                </svg>
              </button>
            </Show>
          </>
        }
      >
        <input
          type="text"
          class="ticket-line"
          aria-label={`Rename ${props.item.text}`}
          value={props.item.text}
          ref={(el) => onMount(() => el.select())}
          onBlur={(e) => rename(e.currentTarget.value)}
          on:keydown={(e) =>
            fieldKeys({
              save: () => {
                rename(e.currentTarget.value);
                text?.focus();
              },
              leave,
            })(e)
          }
        />
      </Show>
    </li>
  );
}

/** A line that adds what is typed in it, and stays for the next. One Trello refuses comes back, unless more has been typed. */
function AddLine(props: { placeholder: string; label: string; add(text: string): ReturnType<Submit> }) {
  let field!: HTMLInputElement;
  const save = async () => {
    const text = field.value.trim();
    if (!text) return;
    field.value = '';
    const { kind } = await props.add(text);
    if (kind === 'failed' && !field.value) field.value = text;
  };
  return (
    <input
      ref={field}
      type="text"
      class="ticket-line"
      autocomplete="off"
      placeholder={props.placeholder}
      aria-label={props.label}
      on:keydown={fieldKeys({ save: () => void save(), leave: () => field.blur() })}
    />
  );
}

/** The comments, the newest first, under the field for a new one. */
function Comments(props: { dir: string; cardId: string; comments: LiveCard['comments']; submit: Submit }) {
  const { dir, cardId } = props;
  const typed = () => draftOf(dir, cardId).comment ?? '';
  const type = (comment: string | undefined) => keepDraft(dir, cardId, { comment });
  let field!: HTMLTextAreaElement;
  const send = async () => {
    const text = typed().trim();
    if (!text) return;
    type(undefined);
    const { kind } = await props.submit({ kind: 'comment', text });
    if (kind === 'failed' && !typed()) type(text);
  };
  return (
    <div class="ticket-comments">
      <div class="ticket-field">
        <textarea
          ref={field}
          class="ticket-comment-field"
          rows="1"
          placeholder="Write a comment"
          aria-label="Comment"
          value={typed()}
          onInput={(e) => type(e.currentTarget.value)}
          on:keydown={fieldKeys({ save: () => void send(), leave: () => field.blur(), saves: withModifier })}
        />
        <Show when={typed().trim()}>
          <div class="ticket-note-actions">
            <button class="btn" data-testid="comment-send" onMouseDown={keepFocus} onClick={() => void send()}>
              Comment
            </button>
          </div>
        </Show>
      </div>
      <ul aria-label="Comments">
        <For each={props.comments}>
          {(comment) => (
            <li data-testid="card-comment">
              <p class="ticket-comment-by">
                <strong>{comment.author}</strong> {isNew(comment.id) ? 'just now' : commentedLine(comment.at, now())}
              </p>
              <Markdown text={comment.text} />
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
