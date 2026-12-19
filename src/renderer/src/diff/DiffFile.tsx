import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from 'solid-js';
import type { DiffLine, FileDiff } from '../../../shared/types';
import { errorMessage } from '../bridgeError';
import { theme } from '../theme/currentTheme';
import { noteText } from './diffText';
import { gitSettings } from './diffSettings';
import { highlightHunk, languageOf, type HunkTokens, type LangId, type Token } from './highlight';
import LineCounts from './LineCounts';
import { newLineFor } from './lineTarget';
import { numberOn, placeOf, type CommentBox, type DraftComment } from './review';
import { pairRows } from './sideBySide';

const MARKER: Record<DiffLine['kind'], string> = { add: '+', remove: '−', context: ' ' };

type Side = DraftComment['side'];

/** What a line's number does to open the file there: at once, or from the menu it shows at a point in the window. */
interface LineOpen {
  open(): void;
  menu(at: { x: number; y: number }): void;
}

/** How long a refused open says why on the heading. */
const REFUSAL_MS = 5000;

/** The key that, held with a click on a line's number, opens the file there. */
const ALT_KEY = window.mainframe.platform === 'darwin' ? 'Option' : 'Alt';

/** A file's line comments, as the window keeps them: null while Line comments is off in Settings. */
export interface FileReview {
  /** This file's saved comments that show under their lines. */
  drafts: DraftComment[];
  /** Those whose lines changed since (`outdated`) or are not all shown: they show at the top of the file. */
  aside: { draft: DraftComment; outdated: boolean }[];
  /** The comment being written on this file, if any, and what is written in it. */
  box: CommentBox | null;
  text: string;
  /** A click on a line's number: a new comment there, or with Shift the one being written stretched to it. */
  pick(side: Side, line: number, extend: boolean): void;
  setText(text: string): void;
  /** The box is on screen, or gone from it (folded, or its line no longer shown). */
  boxShown(shown: boolean): void;
  save(): void;
  cancel(): void;
  remove(id: string): void;
}

/**
 * One file's heading and its hunks, in one column or side by side, or the note that stands in for them. With a `mark`
 * (All changes only) the heading has a Viewed box, and a viewed file shows only its heading.
 */
export default function DiffFile(props: {
  file: FileDiff;
  split: boolean;
  mark: 'viewed' | 'changed' | 'none' | null;
  onViewed: (viewed: boolean) => void;
  review: FileReview | null;
  /** Opens the file in the owner's editor at `line` (null: its top); rejects with why it can't. */
  onOpen: (line: number | null) => Promise<void>;
}) {
  const [refusal, setRefusal] = createSignal<string | null>(null);
  let refusalTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(refusalTimer));
  const open = (line: number | null) => {
    setRefusal(null);
    props.onOpen(line).catch((err: unknown) => {
      setRefusal(errorMessage(err));
      clearTimeout(refusalTimer);
      refusalTimer = setTimeout(() => setRefusal(null), REFUSAL_MS);
    });
  };
  // A deleted file has nothing to open.
  const deleted = () => props.file.status === 'D';
  // One right-click menu per file, shown where the click was: the window's own menu knows no line.
  let menu!: HTMLDivElement;
  let menuLine = 1;
  const lineOpen = (at: () => number): LineOpen | null =>
    deleted()
      ? null
      : {
          open: () => open(at()),
          menu: (point) => {
            menuLine = at();
            menu.style.left = `${point.x}px`;
            menu.style.top = `${point.y}px`;
            menu.showPopover();
            menu.querySelector('button')?.focus();
          },
        };
  return (
    <section class="diff-file" data-testid="diff-file" data-path={props.file.path} data-mark={props.mark ?? undefined}>
      <h2 class="diff-file-head">
        <span class="path">{props.file.path}</span>
        <Show when={props.mark === 'changed'}>
          <span class="diff-changed">Changed since you viewed it</span>
        </Show>
        <Show when={refusal()}>
          {(text) => (
            <span class="diff-open-refused" data-testid="diff-open-refused" role="status">
              {text()}
            </span>
          )}
        </Show>
        <LineCounts added={props.file.added} removed={props.file.removed} />
        <button
          type="button"
          class="diff-open"
          data-testid="diff-open"
          disabled={deleted()}
          title={deleted() ? 'The file is deleted' : 'Open in your editor'}
          aria-label={`Open ${props.file.path} in your editor`}
          onClick={() => open(null)}
        >
          Open
        </button>
        <Show when={props.mark}>
          <label class="diff-viewed">
            <input
              type="checkbox"
              data-testid="diff-viewed"
              checked={props.mark === 'viewed'}
              onChange={(e) => props.onViewed(e.currentTarget.checked)}
            />
            Viewed
          </label>
        </Show>
      </h2>
      <Show when={props.mark !== 'viewed'}>
        <Show when={props.review}>
          {(review) => (
            <For each={review().aside}>
              {(item) => (
                <div class="diff-comment diff-comment-aside" data-testid="diff-comment" data-outdated={item.outdated ? '' : undefined}>
                  <div class="diff-comment-head">
                    <span>{`${placeOf(item.draft)} (${item.draft.side})`}</span>
                    <span class="diff-comment-hint">{item.outdated ? 'Outdated: these lines have changed' : 'Its lines are not shown here'}</span>
                    <DeleteComment draft={item.draft} review={review()} />
                  </div>
                  <Show when={item.outdated}>
                    <pre class="diff-comment-quote">{item.draft.quote.join('\n')}</pre>
                  </Show>
                  <p class="diff-comment-text">{item.draft.text}</p>
                </div>
              )}
            </For>
          )}
        </Show>
        <Show
          when={noteText(props.file)}
          fallback={
            // One scroller per file, so a long line moves only its own file sideways.
            <div class="diff-body">
              <div class="diff-rows" data-layout={props.split ? 'split' : 'one'}>
                <For each={props.file.hunks}>
                  {(hunk, i) => (
                    <>
                      <Show when={i() > 0}>
                        <div class="diff-sep" aria-hidden="true" />
                      </Show>
                      <Hunk
                        lines={hunk}
                        lang={languageOf(props.file.path)}
                        split={props.split}
                        review={props.review}
                        lineOpen={lineOpen}
                      />
                    </>
                  )}
                </For>
              </div>
            </div>
          }
        >
          {(text) => (
            <p class="diff-note" data-testid="diff-note">
              {text()}
            </p>
          )}
        </Show>
      </Show>
      <div
        ref={menu}
        popover="auto"
        role="menu"
        class="card-menu diff-line-menu"
        // Esc closes the menu, not the window.
        on:keydown={(e) => e.key === 'Escape' && e.stopPropagation()}
      >
        <button
          type="button"
          role="menuitem"
          class="card-menu-item"
          data-testid="diff-open-line"
          onClick={() => {
            menu.hidePopover();
            open(menuLine);
          }}
        >
          Open at this line
        </button>
      </div>
    </section>
  );
}

/**
 * A hunk's lines: plain at once, then in colour once Shiki has read them, while Colours is on and the language known.
 * Side by side, old lines sit on the left and new on the right, each in its own side's colours.
 */
function Hunk(props: {
  lines: DiffLine[];
  lang: LangId | null;
  split: boolean;
  review: FileReview | null;
  lineOpen: (at: () => number) => LineOpen | null;
}) {
  const [tokens, setTokens] = createSignal<HunkTokens | null>(null);
  createEffect(() => {
    const { lines, lang } = props;
    if (!gitSettings().colours || !lang) return setTokens(null);
    // A hunk read again with the same lines keeps its colours instead of showing plain until Shiki is done.
    const tokens = highlightHunk(lines, lang, theme());
    if (!(tokens instanceof Promise)) return setTokens(tokens);
    setTokens(null);
    let current = true;
    onCleanup(() => (current = false));
    tokens.then((t) => current && setTokens(t)).catch((err: unknown) => console.warn('[diff] could not colour the code', err));
  });
  const place = createMemo(() => new Map(props.lines.map((line, i) => [line, i])));
  const tokensOf = (line: DiffLine, side: keyof HunkTokens) => tokens()?.[side][place().get(line)!];
  // Where a line's number opens the file: the line as it is now, or where a removed one stood.
  const opener = (line: DiffLine) => props.lineOpen(() => newLineFor(props.lines, place().get(line)!));
  return (
    <Show
      when={props.split}
      fallback={
        <For each={props.lines}>
          {(line) => {
            const target = () => commentTarget(line);
            const lineNumber = (side: Side, shown: number | null) => (
              <LineNumber side={side} shown={shown} at={target()} review={props.review} open={opener(line)} />
            );
            return (
              <>
                <div class="diff-line" data-kind={line.kind}>
                  {lineNumber('old', line.oldLine)}
                  {lineNumber('new', line.newLine)}
                  <span class="mk">{MARKER[line.kind]}</span>
                  <Code line={line} tokens={tokensOf(line, target().side)} />
                </div>
                <Notes review={props.review} at={[[target().side, target().n]]} />
              </>
            );
          }}
        </For>
      }
    >
      <For each={pairRows(props.lines)}>
        {(row) => (
          <>
            <div class="diff-pair">
              <Half
                line={row.left}
                side="old"
                tokens={row.left && tokensOf(row.left, 'old')}
                review={props.review}
                open={row.left && opener(row.left)}
              />
              <Half
                line={row.right}
                side="new"
                tokens={row.right && tokensOf(row.right, 'new')}
                review={props.review}
                open={row.right && opener(row.right)}
              />
            </div>
            <Notes
              review={props.review}
              at={[
                ['old', row.left?.oldLine ?? null],
                ['new', row.right?.newLine ?? null],
              ]}
            />
          </>
        )}
      </For>
    </Show>
  );
}

/** One side of a side-by-side row: its line's number, marker and code, or an empty stretch where that side has none. */
function Half(props: {
  line: DiffLine | null;
  side: Side;
  tokens: Token[] | null | undefined;
  review: FileReview | null;
  open: LineOpen | null;
}) {
  return (
    <Show when={props.line} fallback={<div class="diff-line" data-kind="empty" aria-hidden="true" />}>
      {(line) => (
        <div class="diff-line" data-kind={line().kind}>
          <LineNumber
            side={props.side}
            shown={numberOn(line(), props.side)}
            at={commentTarget(line())}
            review={props.review}
            open={props.open}
          />
          <span class="mk">{MARKER[line().kind]}</span>
          <Code line={line()} tokens={props.tokens ?? undefined} />
        </div>
      )}
    </Show>
  );
}

/** A line's code, in its tokens' colours once they are read. */
function Code(props: { line: DiffLine; tokens: Token[] | undefined }) {
  return (
    // A blank line holds a newline: an empty span between unselectable ones copies as nothing.
    <span class="code">
      <Show when={props.line.text ? props.tokens : undefined} fallback={props.line.text || '\n'}>
        {(lineTokens) => <For each={lineTokens()}>{(t) => <span style={{ color: t.color }}>{t.text}</span>}</For>}
      </Show>
    </span>
  );
}

/**
 * Where a comment on the line goes, in either layout and whichever number is clicked: its number on the old side for
 * a removed line, on the new for any other, so an unchanged line's comment shows in one column and side by side alike.
 */
function commentTarget(line: DiffLine): { side: Side; n: number } {
  const side = line.kind === 'remove' ? 'old' : 'new';
  return { side, n: numberOn(line, side)! };
}

/** Whether a comment, saved or being written, takes in the line. */
const covers = (c: { side: Side; from: number; to: number }, side: Side, line: number) =>
  c.side === side && c.from <= line && line <= c.to;

/**
 * A line's number on `side`, `shown` (none on the side a line doesn't have); while Line comments is on, a click comments
 * on the line `at` (its comment target), and it is marked while a comment takes the line in. With `open`, an Alt-click
 * or the right-click menu opens the file there. From the keyboard, the target side's number is a button: Enter or Space
 * comments (with Shift, takes in more), and the Menu key or Shift+F10 shows the open menu.
 */
function LineNumber(props: {
  side: Side;
  shown: number | null;
  at: { side: Side; n: number };
  review: FileReview | null;
  open: LineOpen | null;
}) {
  const mark = () => {
    const review = props.review;
    if (!review) return undefined;
    const { side, n } = props.at;
    if (review.box && covers(review.box, side, n)) return 'writing';
    return review.drafts.some((d) => covers(d, side, n)) ? 'saved' : undefined;
  };
  const title = () =>
    [
      props.review && 'Comment on this line; Shift-click to take in more',
      props.open && `${ALT_KEY}-click or right-click to open it in your editor`,
    ]
      .filter(Boolean)
      .join('\n') || undefined;
  const onClick = (e: MouseEvent) => {
    if (!e.altKey) props.review?.pick(props.at.side, props.at.n, e.shiftKey);
    else props.open?.open();
  };
  // One stop per line: the number its comment goes on.
  const focusable = () => props.review !== null && props.shown !== null && props.side === props.at.side;
  const onKey = (e: KeyboardEvent) => {
    // As a button takes them; Space would otherwise scroll the page.
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      props.review?.pick(props.at.side, props.at.n, e.shiftKey);
    } else if (props.open && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
      e.preventDefault();
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      props.open.menu({ x: rect.left, y: rect.bottom });
    }
  };
  return (
    <span
      class="ln"
      data-comment={mark()}
      title={title()}
      role={focusable() ? 'button' : undefined}
      tabindex={focusable() ? 0 : undefined}
      aria-label={focusable() ? `Comment on line ${props.at.n} (${props.at.side})` : undefined}
      onClick={onClick}
      onKeyDown={(e) => focusable() && onKey(e)}
      onContextMenu={(e) => {
        if (!props.open) return;
        e.preventDefault();
        props.open.menu({ x: e.clientX, y: e.clientY });
      }}
    >
      {props.shown}
    </span>
  );
}

/** A saved comment's Delete, naming the lines it is on for a screen reader. */
function DeleteComment(props: { draft: DraftComment; review: FileReview }) {
  return (
    <button
      type="button"
      class="diff-comment-delete"
      data-testid="diff-comment-delete"
      aria-label={`Delete the comment on ${placeOf(props.draft)}`}
      onClick={() => props.review.remove(props.draft.id)}
    >
      Delete
    </button>
  );
}

/** Under a row: the saved comments, and the one being written, that end on one of its lines (`at`, a side's number). */
function Notes(props: { review: FileReview | null; at: [Side, number | null][] }) {
  const endsHere = (c: { side: Side; to: number }) => props.at.some(([side, n]) => c.side === side && c.to === n);
  return (
    <Show when={props.review}>
      {(review) => (
        <>
          <For each={review().drafts.filter(endsHere)}>
            {(draft) => (
              <div class="diff-comment" data-testid="diff-comment">
                <div class="diff-comment-head">
                  <span>{`${placeOf(draft)} (${draft.side})`}</span>
                  <DeleteComment draft={draft} review={review()} />
                </div>
                <p class="diff-comment-text">{draft.text}</p>
              </div>
            )}
          </For>
          <Show when={review().box && endsHere(review().box!) ? review().box : null}>
            {(box) => <Box box={box()} review={review()} />}
          </Show>
        </>
      )}
    </Show>
  );
}

/** The comment being written: its text, Save and Cancel. Esc in it cancels it without closing the window; Cmd/Ctrl+Enter saves. */
function Box(props: { box: CommentBox; review: FileReview }) {
  let area!: HTMLTextAreaElement;
  const heading = createUniqueId();
  // Held from the start: the props may be gone by the time the box is.
  const review = props.review;
  onMount(() => {
    review.boxShown(true);
    // Registered once counted, so a box gone before it was mounted takes nothing off.
    onCleanup(() => review.boxShown(false));
    area.focus();
  });
  const empty = () => props.review.text.trim() === '';
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      // The window's own Esc closes it.
      e.stopPropagation();
      props.review.cancel();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !empty()) {
      e.preventDefault();
      props.review.save();
    }
  };
  return (
    <div class="diff-comment diff-comment-box" data-testid="diff-comment-box" on:keydown={onKey}>
      <div class="diff-comment-head">
        <span id={heading}>{`Comment on ${placeOf(props.box)} (${props.box.side})`}</span>
        <span class="diff-comment-hint">Shift-click a number to take in more lines</span>
      </div>
      <textarea
        ref={area}
        class="diff-comment-field"
        aria-labelledby={heading}
        rows={2}
        placeholder="What should the agent change here?"
        value={props.review.text}
        onInput={(e) => props.review.setText(e.currentTarget.value)}
      />
      <div class="diff-comment-actions">
        <button type="button" class="btn" onClick={() => props.review.cancel()}>
          Cancel
        </button>
        <button type="button" class="btn primary" data-testid="diff-comment-save" disabled={empty()} onClick={() => props.review.save()}>
          Save
        </button>
      </div>
    </div>
  );
}
