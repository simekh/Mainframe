import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { DiffLine, FileDiff } from '../../../shared/types';
import { theme } from '../theme/currentTheme';
import { noteText } from './diffText';
import { gitSettings } from './diffSettings';
import { cachedHunk, highlightHunk, languageOf, type HunkTokens, type LangId, type Token } from './highlight';
import LineCounts from './LineCounts';
import { pairRows } from './sideBySide';

const MARKER: Record<DiffLine['kind'], string> = { add: '+', remove: '−', context: ' ' };

/**
 * One file's heading and its hunks, in one column or side by side, or the note that stands in for them. With a `mark`
 * (All changes only) the heading has a Viewed box, and a viewed file shows only its heading.
 */
export default function DiffFile(props: {
  file: FileDiff;
  split: boolean;
  mark: 'viewed' | 'changed' | 'none' | null;
  onViewed: (viewed: boolean) => void;
}) {
  return (
    <section class="diff-file" data-testid="diff-file" data-path={props.file.path} data-mark={props.mark ?? undefined}>
      <h2 class="diff-file-head">
        <span class="path">{props.file.path}</span>
        <Show when={props.mark === 'changed'}>
          <span class="diff-changed">Changed since you viewed it</span>
        </Show>
        <LineCounts added={props.file.added} removed={props.file.removed} />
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
                      <Hunk lines={hunk} lang={languageOf(props.file.path)} split={props.split} />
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
    </section>
  );
}

/**
 * A hunk's lines: plain at once, then in colour once Shiki has read them, while Colours is on and the language known.
 * Side by side, old lines sit on the left and new on the right, each in its own side's colours.
 */
function Hunk(props: { lines: DiffLine[]; lang: LangId | null; split: boolean }) {
  const [tokens, setTokens] = createSignal<HunkTokens | null>(null);
  createEffect(() => {
    const { lines, lang } = props;
    const colours = gitSettings().colours && lang;
    // A hunk read again with the same lines keeps its colours instead of showing plain until Shiki is done.
    const known = colours ? cachedHunk(lines, lang, theme()) : undefined;
    setTokens(known ?? null);
    if (!colours || known) return;
    let current = true;
    onCleanup(() => (current = false));
    highlightHunk(lines, lang, theme())
      .then((t) => current && setTokens(t))
      .catch((err: unknown) => console.warn('[diff] could not colour the code', err));
  });
  const place = createMemo(() => new Map(props.lines.map((line, i) => [line, i])));
  const tokensOf = (line: DiffLine, side: keyof HunkTokens) => tokens()?.[side][place().get(line)!];
  return (
    <Show
      when={props.split}
      fallback={
        <For each={props.lines}>
          {(line) => (
            <div class="diff-line" data-kind={line.kind}>
              <span class="ln">{line.oldLine}</span>
              <span class="ln">{line.newLine}</span>
              <span class="mk">{MARKER[line.kind]}</span>
              <Code line={line} tokens={tokensOf(line, line.kind === 'remove' ? 'old' : 'new')} />
            </div>
          )}
        </For>
      }
    >
      <For each={pairRows(props.lines)}>
        {(row) => (
          <div class="diff-pair">
            <Half line={row.left} number={row.left?.oldLine} tokens={row.left && tokensOf(row.left, 'old')} />
            <Half line={row.right} number={row.right?.newLine} tokens={row.right && tokensOf(row.right, 'new')} />
          </div>
        )}
      </For>
    </Show>
  );
}

/** One side of a side-by-side row: its line's number, marker and code, or an empty stretch where that side has none. */
function Half(props: { line: DiffLine | null; number: number | null | undefined; tokens: Token[] | null | undefined }) {
  return (
    <Show when={props.line} fallback={<div class="diff-line" data-kind="empty" aria-hidden="true" />}>
      {(line) => (
        <div class="diff-line" data-kind={line().kind}>
          <span class="ln">{props.number}</span>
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
