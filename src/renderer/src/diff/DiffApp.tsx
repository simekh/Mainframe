import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { pressed, SHORTCUTS, systemOf } from '../../../shared/shortcuts';
import type { ChangedFile, DiffContext, DiffRequest, DiffScope, DiffView, FileDiff } from '../../../shared/types';
import { errorMessage } from '../bridgeError';
import { shortcutLetter } from '../keys';
import { takesRead } from './applyView';
import { resultMessage } from './diffText';
import DiffFile, { type FileReview } from './DiffFile';
import { gitSettings } from './diffSettings';
import FileRowContent from './FileRowContent';
import { linesOn, reviewMessage, type CommentBox, type DraftComment } from './review';
import { diffHash, markState, readMarks, sameListing, writeMarks, type Marks } from './viewed';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/jetbrains-mono/400.css';
// The file list's status letters are bold, as in the panel.
import '@fontsource/jetbrains-mono/700.css';
import '../app.css';
import './diff.css';

/** The picker's value for a scope: its kind, or a commit's sha. */
const scopeValue = (scope: DiffScope) => (scope.kind === 'commit' ? scope.sha : scope.kind);
const scopeOf = (value: string): DiffScope =>
  value === 'all' || value === 'uncommitted' ? { kind: value } : { kind: 'commit', sha: value };

const CONTEXTS: { value: DiffContext; label: string }[] = [
  { value: 3, label: '3 lines' },
  { value: 25, label: '25 lines' },
  { value: 'file', label: 'Whole file' },
];

type Layout = 'one' | 'split';
const LAYOUTS: { value: Layout; label: string }[] = [
  { value: 'one', label: 'One column' },
  { value: 'split', label: 'Side by side' },
];
const LAYOUT_KEY = 'mainframe.diffLayout';
/** Side by side needs this much window; a narrower one shows one column whatever the choice. */
const SPLIT_WIDTH = '(min-width: 900px)';
/** How often the window asks git whether the task's files changed, while Live refresh is on. */
const POLL_MS = 5000;

/**
 * The shown files as git lists them, an untracked file without counts. Only the first poll after a view compares with
 * this, so a file written while the view was on its way isn't missed; later polls compare with the poll before.
 */
const listingOf = (files: FileDiff[]): ChangedFile[] =>
  files.map(({ path, status, added, removed, stamp }) =>
    status === '?' ? { path, status, added: null, removed: null, stamp } : { path, status, added, removed, stamp },
  );

/**
 * The diff window's page: a bar with the scope picker, the Context choice and the layout over the task's changed files
 * on the left, and every file's changes in one scroll on the right.
 */
export default function DiffApp() {
  const [view, setView] = createSignal<DiffView | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [layout, setLayout] = createSignal<Layout>(localStorage.getItem(LAYOUT_KEY) === 'split' ? 'split' : 'one');
  const wideQuery = matchMedia(SPLIT_WIDTH);
  const [wide, setWide] = createSignal(wideQuery.matches);
  const onWidth = () => setWide(wideQuery.matches);
  wideQuery.addEventListener('change', onWidth);
  onCleanup(() => wideQuery.removeEventListener('change', onWidth));
  const split = () => layout() === 'split' && wide();
  let scroller: HTMLDivElement | undefined;

  const files = () => {
    const result = view()?.result;
    return result?.kind === 'files' ? result.files : [];
  };
  const message = () => {
    const current = view();
    return current ? resultMessage(current.result) : null;
  };

  const sectionOf = (path: string) =>
    scroller?.querySelector<HTMLElement>(`[data-testid="diff-file"][data-path="${CSS.escape(path)}"]`);
  const scrollTo = (path: string) => sectionOf(path)?.scrollIntoView({ block: 'start' });

  /** Where the scroll is: the file at the top, and how far into it. The rows are rebuilt on a re-read, so a bare scrollTop would land in another file. */
  const scrollPlace = () => {
    if (!scroller) return null;
    const top = scroller.getBoundingClientRect().top;
    for (const section of scroller.querySelectorAll<HTMLElement>('[data-testid="diff-file"]')) {
      const rect = section.getBoundingClientRect();
      if (rect.bottom > top) return { path: section.dataset.path!, offset: top - rect.top };
    }
    return null;
  };
  const scrollBack = (place: { path: string; offset: number } | null) => {
    const section = place && sectionOf(place.path);
    if (!scroller) return;
    if (!section) {
      scroller.scrollTop = 0;
      return;
    }
    const rect = section.getBoundingClientRect();
    // Within the file, which may now be shorter.
    const offset = Math.min(place.offset, rect.height - 1);
    scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top + offset;
  };

  const select = (path: string) => {
    setSelected(path);
    scrollTo(path);
  };

  // A view that arrives after a later one (a slow read for an earlier click) is dropped.
  const apply = (next: DiffView) => {
    if (next.seq <= (view()?.seq ?? -Infinity)) return;
    setView(next);
    setSelected(next.focus);
    requestAnimationFrame(() => scrollTo(next.focus));
  };

  // Reads the open shown again, as `req` asks. Its answer keeps the selection, and the scroll unless `toTop`, and is
  // dropped when a later click loaded the window or a later re-read landed first. Resolves with whether it showed.
  const reread = async (req: DiffRequest, toTop = false): Promise<boolean> => {
    const shown = view();
    if (!shown) return false;
    return window.mainframe
      .diffRead(shown.dir, shown.taskId, req, selected() ?? shown.focus, shown.seq)
      .then((next) => {
        if (!takesRead(view(), next)) return false;
        const place = toTop ? null : scrollPlace();
        setView(next);
        scrollBack(place);
        return true;
      })
      .catch((err: unknown) => {
        console.warn('[diff] could not read the changes again', err);
        return false;
      });
  };

  const pick = (value: string) => {
    const shown = view();
    if (shown) reread({ scope: scopeOf(value), context: shown.context }, true);
  };

  const showContext = (context: DiffContext) => {
    const shown = view();
    if (shown && shown.context !== context) reread({ scope: shown.scope, context });
  };

  const showLayout = (next: Layout) => {
    const place = scrollPlace();
    setLayout(next);
    localStorage.setItem(LAYOUT_KEY, next);
    scrollBack(place);
  };

  // Live refresh: every few seconds while the window shows, ask git for the task's changed files, and read the changes
  // again when the answer differs from the last. Not for a commit, which doesn't change. Each open, and each scope,
  // starts again from the files it shows.
  const pollKey = createMemo(() => {
    const shown = view();
    return gitSettings().liveDiff && shown && shown.scope.kind !== 'commit'
      ? JSON.stringify([shown.dir, shown.taskId, shown.seq, shown.scope])
      : null;
  });
  createEffect(
    on(pollKey, (key) => {
      const shown = view();
      if (!key || !shown) return;
      let last = shown.result.kind === 'files' ? listingOf(shown.result.files) : null;
      let cancelled = false;
      let inFlight = false;
      const poll = async () => {
        const listing = await window.mainframe.changedFiles(shown.dir, shown.taskId, shown.scope);
        // Null: no listing this time (the worktree may be gone); the window keeps what it shows.
        if (cancelled || !listing || (last && sameListing(last, listing))) return;
        // Not while a comment is being written: the files' rows would be made again under it, taking its focus.
        if (writing()) return;
        const current = view();
        // Taken as seen only once its read shows, so a failed or dropped read is tried again at the next poll.
        if (current && (await reread({ scope: current.scope, context: current.context }))) last = listing;
      };
      const pollIfVisible = () => {
        if (inFlight || document.visibilityState !== 'visible') return;
        inFlight = true;
        poll()
          .catch((err: unknown) => console.warn('[diff] could not list the changes', err))
          .finally(() => (inFlight = false));
      };
      const timer = setInterval(pollIfVisible, POLL_MS);
      document.addEventListener('visibilitychange', pollIfVisible);
      pollIfVisible();
      onCleanup(() => {
        cancelled = true;
        clearInterval(timer);
        document.removeEventListener('visibilitychange', pollIfVisible);
      });
    }),
  );

  // Viewed marks, in All changes only (the branch's whole review). A file whose changes differ from when it was ticked
  // loses its mark, and says so until it is ticked again.
  const [marks, setMarks] = createSignal<Marks>({});
  const [changedSince, setChangedSince] = createSignal<ReadonlySet<string>>(new Set());
  let marksTask = '';
  const reviewing = () => view()?.scope.kind === 'all';
  createEffect(() => {
    const shown = view();
    if (!shown || shown.scope.kind !== 'all' || shown.result.kind !== 'files') return;
    const task = JSON.stringify([shown.dir, shown.taskId]);
    const stored = readMarks(localStorage, shown.dir, shown.taskId);
    const changed = shown.result.files.filter((f) => markState(stored, f) === 'changed').map((f) => f.path);
    for (const path of changed) delete stored[path];
    if (changed.length > 0) writeMarks(localStorage, shown.dir, shown.taskId, stored, Date.now());
    // Through the setter, so the effect doesn't depend on what it sets.
    const same = task === marksTask;
    setChangedSince((before) => new Set([...(same ? before : []), ...changed]));
    marksTask = task;
    setMarks(stored);
  });
  const markOf = (file: FileDiff) => {
    if (!reviewing()) return null;
    const state = markState(marks(), file);
    return state === 'none' && changedSince().has(file.path) ? 'changed' : state;
  };
  const viewedCount = () => files().filter((f) => markState(marks(), f) === 'viewed').length;
  const markViewed = (file: FileDiff, viewed: boolean) => {
    const shown = view();
    if (!shown) return;
    const next = { ...marks() };
    if (viewed) next[file.path] = diffHash(file);
    else delete next[file.path];
    writeMarks(localStorage, shown.dir, shown.taskId, next, Date.now());
    setMarks(next);
    if (viewed) setChangedSince((all) => new Set([...all].filter((path) => path !== file.path)));
    // A file folded from inside it keeps its heading in view.
    const section = sectionOf(file.path);
    if (viewed && section && scroller && section.getBoundingClientRect().top < scroller.getBoundingClientRect().top)
      section.scrollIntoView({ block: 'start' });
  };

  // Line comments: saved ones per task, kept until sent or discarded, and the one being written. Here, not in the
  // files' rows, which a re-read makes again.
  const taskKey = (shown: DiffView) => JSON.stringify([shown.dir, shown.taskId]);
  const [drafts, setDrafts] = createSignal<Record<string, DraftComment[]>>({});
  const [box, setBox] = createSignal<(CommentBox & { task: string }) | null>(null);
  const [sendError, setSendError] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);
  const shownDrafts = () => {
    const shown = view();
    return shown ? (drafts()[taskKey(shown)] ?? []) : [];
  };
  const setShownDrafts = (next: DraftComment[]) => {
    const shown = view();
    if (shown) setDrafts((all) => ({ ...all, [taskKey(shown)]: next }));
  };
  const shownBox = () => {
    const shown = view();
    const current = box();
    return shown && current?.task === taskKey(shown) ? current : null;
  };
  const writing = () => gitSettings().comments && shownBox() !== null;
  const reviewOf = (file: FileDiff): FileReview | null => {
    if (!gitSettings().comments) return null;
    return {
      get drafts() {
        return shownDrafts().filter((d) => d.path === file.path);
      },
      get box() {
        const current = shownBox();
        return current?.path === file.path ? current : null;
      },
      pick(side, line, extend) {
        const shown = view();
        if (!shown) return;
        const current = shownBox();
        if (extend && current && current.path === file.path && current.side === side)
          setBox({ ...current, from: Math.min(current.from, line), to: Math.max(current.to, line) });
        // A box moved to another line keeps what was written in it.
        else setBox({ task: taskKey(shown), path: file.path, side, from: line, to: line, text: current?.text ?? '' });
      },
      setText(text) {
        const current = box();
        if (current) setBox({ ...current, text });
      },
      save() {
        const current = shownBox();
        if (!current || current.text.trim() === '') return;
        const { path, side, from, to, text } = current;
        // Read from the file as shown now, the one this review was made for: a re-read may have replaced `file`.
        const shownFile = files().find((f) => f.path === path) ?? file;
        const quote = linesOn(shownFile.hunks, side, from, to);
        setShownDrafts([...shownDrafts(), { id: crypto.randomUUID(), path, side, from, to, quote, text: text.trim() }]);
        setBox(null);
      },
      cancel() {
        setBox(null);
      },
      remove(id) {
        setShownDrafts(shownDrafts().filter((d) => d.id !== id));
      },
    };
  };
  const sendDrafts = async () => {
    const shown = view();
    const sent = shownDrafts();
    if (!shown || sent.length === 0 || sending()) return;
    setSending(true);
    setSendError(null);
    try {
      await window.mainframe.sendReview(shown.dir, shown.taskId, reviewMessage(sent));
      // Only those sent: one saved while it went stays.
      setDrafts((all) => ({ ...all, [taskKey(shown)]: (all[taskKey(shown)] ?? []).filter((d) => !sent.includes(d)) }));
    } catch (err) {
      setSendError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };
  const openFile = async (path: string, line: number | null) => {
    const shown = view();
    if (shown) await window.mainframe.openFile(shown.dir, shown.taskId, path, line);
  };
  const discardDrafts = () => {
    setShownDrafts([]);
    setSendError(null);
  };
  // A refusal is about the task it was sent for.
  const shownTask = createMemo(() => {
    const shown = view();
    return shown && taskKey(shown);
  });
  createEffect(on(shownTask, () => setSendError(null), { defer: true }));

  // With the picker switched off, the window shows all changes.
  createEffect(() => {
    const shown = view();
    if (!gitSettings().commits && shown && shown.scope.kind !== 'all') pick('all');
  });

  onMount(() => {
    // Subscribed before asking, so a view sent in between isn't missed.
    const off = window.mainframe.onDiff(apply);
    window.mainframe
      .getDiff()
      .then((current) => current && apply(current))
      .catch((err: unknown) => console.warn('[diff] could not get the view', err));
    const system = systemOf(window.mainframe.platform);
    const onKey = (e: KeyboardEvent) => {
      // Esc, or Cmd+W (with Ctrl or Option too, as the Mac has always had it) or Ctrl+W off the Mac: no terminal here
      // takes it, as one does in Mainframe's window.
      const close =
        pressed(SHORTCUTS.closeDiff, e, e.key, system) ||
        pressed(SHORTCUTS.closeDiff, e, shortcutLetter(e), system, system === 'mac' ? ['ctrlKey', 'altKey'] : []);
      if (close) window.mainframe.closeDiff();
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => {
      off();
      window.removeEventListener('keydown', onKey);
    });
  });

  return (
    <main class="diff-page">
      <Show when={view()}>
        {(shown) => (
          <header class="diff-bar">
            <Show when={gitSettings().commits}>
              <label class="diff-bar-field">
                <span>Show</span>
                <select class="diff-bar-select" data-testid="diff-scope" onChange={(e) => pick(e.currentTarget.value)}>
                  <option value="all" selected={shown().scope.kind === 'all'}>
                    All changes
                  </option>
                  <option value="uncommitted" selected={shown().scope.kind === 'uncommitted'}>
                    Uncommitted
                  </option>
                  <For each={shown().commits}>
                    {(commit) => (
                      <option value={commit.sha} selected={scopeValue(shown().scope) === commit.sha}>
                        {`${commit.sha.slice(0, 7)} ${commit.subject}`}
                      </option>
                    )}
                  </For>
                </select>
              </label>
            </Show>
            <div class="diff-bar-field">
              <span id="diff-context-label">Context</span>
              <div class="diff-seg" role="radiogroup" aria-labelledby="diff-context-label" data-testid="diff-context">
                <For each={CONTEXTS}>
                  {(choice) => (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={shown().context === choice.value ? 'true' : 'false'}
                      onClick={() => showContext(choice.value)}
                    >
                      {choice.label}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div
              class="diff-seg diff-bar-end"
              role="radiogroup"
              aria-label="Layout"
              data-testid="diff-layout"
              title={wide() ? undefined : 'Side by side needs a wider window'}
            >
              <For each={LAYOUTS}>
                {(choice) => (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={layout() === choice.value ? 'true' : 'false'}
                    disabled={!wide()}
                    onClick={() => showLayout(choice.value)}
                  >
                    {choice.label}
                  </button>
                )}
              </For>
            </div>
          </header>
        )}
      </Show>
      <div class="diff-panes">
        <Show
          when={message()}
          fallback={
            <>
              <ul class="file-list diff-list" aria-label="Changed files">
                <Show when={reviewing()}>
                  <li class="diff-progress" data-testid="diff-viewed-count">
                    {`${viewedCount()} of ${files().length} viewed`}
                    <span
                      class="diff-progress-bar"
                      style={{ '--done': `${(viewedCount() / Math.max(files().length, 1)) * 100}%` }}
                      aria-hidden="true"
                    />
                  </li>
                </Show>
                <For each={files()}>
                  {(file) => (
                    <li>
                      <button
                        class="file-row"
                        data-testid="diff-list-row"
                        data-path={file.path}
                        data-viewed={markOf(file) === 'viewed' ? '' : undefined}
                        aria-current={selected() === file.path ? 'true' : undefined}
                        onClick={() => select(file.path)}
                      >
                        <FileRowContent file={file} />
                      </button>
                    </li>
                  )}
                </For>
              </ul>
              <div class="diff-files" ref={scroller}>
                <For each={files()}>
                  {(file) => (
                    <DiffFile
                      file={file}
                      split={split()}
                      mark={markOf(file)}
                      onViewed={(on) => markViewed(file, on)}
                      review={reviewOf(file)}
                      onOpen={(line) => openFile(file.path, line)}
                    />
                  )}
                </For>
              </div>
            </>
          }
        >
          {(text) => (
            <p class="diff-message" data-testid="diff-message">
              {text()}
            </p>
          )}
        </Show>
      </div>
      <Show when={gitSettings().comments && shownDrafts().length > 0}>
        <footer class="diff-review-bar" data-testid="diff-review-bar">
          <span class="diff-review-count">{`Comments (${shownDrafts().length})`}</span>
          <Show when={sendError()}>
            {(error) => (
              <span class="diff-review-error" role="alert" data-testid="diff-comments-error">
                {error()}
              </span>
            )}
          </Show>
          <div class="diff-review-actions">
            <button type="button" class="btn" data-testid="diff-comments-discard" onClick={discardDrafts}>
              Discard all
            </button>
            <button
              type="button"
              class="btn primary"
              data-testid="diff-comments-send"
              disabled={sending()}
              title="Paste them into the task's session as one message"
              onClick={() => void sendDrafts()}
            >
              Send to session
            </button>
          </div>
        </footer>
      </Show>
    </main>
  );
}
