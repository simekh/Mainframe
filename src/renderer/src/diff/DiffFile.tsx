import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import type { DiffLine, FileDiff } from '../../../shared/types';
import { theme } from '../theme/currentTheme';
import { noteText } from './diffText';
import { gitSettings } from './diffSettings';
import { highlightHunk, languageOf, type LangId, type Token } from './highlight';
import LineCounts from './LineCounts';

const MARKER: Record<DiffLine['kind'], string> = { add: '+', remove: '−', context: ' ' };

/** One file's heading and its hunks, or the note that stands in for them. */
export default function DiffFile(props: { file: FileDiff }) {
  return (
    <section class="diff-file" data-testid="diff-file" data-path={props.file.path}>
      <h2 class="diff-file-head">
        <span class="path">{props.file.path}</span>
        <LineCounts added={props.file.added} removed={props.file.removed} />
      </h2>
      <Show
        when={noteText(props.file)}
        fallback={
          // One scroller per file, so a long line moves only its own file sideways.
          <div class="diff-body">
            <div class="diff-rows">
              <For each={props.file.hunks}>
                {(hunk, i) => (
                  <>
                    <Show when={i() > 0}>
                      <div class="diff-sep" aria-hidden="true" />
                    </Show>
                    <Hunk lines={hunk} lang={languageOf(props.file.path)} />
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
    </section>
  );
}

/** A hunk's lines: plain at once, then in colour once Shiki has read them, while Colours is on and the language known. */
function Hunk(props: { lines: DiffLine[]; lang: LangId | null }) {
  const [tokens, setTokens] = createSignal<Token[][] | null>(null);
  createEffect(() => {
    setTokens(null);
    const { lines, lang } = props;
    if (!gitSettings().colours || !lang) return;
    let current = true;
    onCleanup(() => (current = false));
    highlightHunk(lines, lang, theme())
      .then((t) => current && setTokens(t))
      .catch((err: unknown) => console.warn('[diff] could not colour the code', err));
  });
  return (
    <For each={props.lines}>
      {(line, i) => (
        <div class="diff-line" data-kind={line.kind}>
          <span class="ln">{line.oldLine}</span>
          <span class="ln">{line.newLine}</span>
          <span class="mk">{MARKER[line.kind]}</span>
          {/* A blank line holds a newline: an empty span between unselectable ones copies as nothing. */}
          <span class="code">
            <Show when={line.text ? tokens()?.[i()] : undefined} fallback={line.text || '\n'}>
              {(lineTokens) => <For each={lineTokens()}>{(t) => <span style={{ color: t.color }}>{t.text}</span>}</For>}
            </Show>
          </span>
        </div>
      )}
    </For>
  );
}
