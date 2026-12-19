import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { pressed, SHORTCUTS, systemOf } from '../../../shared/shortcuts';
import type { DiffContext, DiffRequest, DiffScope, DiffView, FileDiff } from '../../../shared/types';
import { errorMessage } from '../bridgeError';
import { pollWhileVisible } from '../polling';
import { shortcutLetter } from '../keys';
import { rereadRequests, takesRead } from './applyView';
import { resultMessage } from './diffText';
import DiffFile, { type FileReview } from './DiffFile';
import { gitSettings } from './diffSettings';
import FileRowContent from './FileRowContent';
import { taskKey } from './perTask';
import { draftPlace, linesOn, readDrafts, reviewMessage, sameScope, writeDrafts, type CommentBox, type DraftComment } from './review';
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
 * The diff window's page: a bar with the scope picker, the Context choice and the layout over the task's changed files
 * on the left, and every file's changes in one scroll on the right.
 */
export default function DiffApp() {
  const [view, setView] = createSignal<DiffView | null>(null);
  // The files shown, apart from the view: a re-read updates them in place, so a file or hunk that didn't change keeps
  // its rows, its colours and its own state.
  const [shownFiles, setShownFiles] = createStore<{ list: FileDiff[] }>({ list: [] });
  const [selected, setSelected] = createSignal<string | null>(null);
  const [layout, setLayout] = createSignal<Layout>(localStorage.getItem(LAYOUT_KEY) === 'split' ? 'split' : 'one');
  const wideQuery = matchMedia(SPLIT_WIDTH);
  const [wide, setWide] = createSignal(wideQuery.matches);
  const onWidth = () => setWide(wideQuery.matches);
  wideQuery.addEventListener('change', onWidth);
  onCleanup(() => wideQuery.removeEventListener('change', onWidth));
  const split = () => layout() === 'split' && wide();
  let scroller: HTMLDivElement | undefined;
  let scopeSelect: HTMLSelectElement | undefined;
  // What the next re-read asks for: a pick on its way outranks the view a poll started from.
  const requests = rereadRequests();

  const files = () => (view()?.result.kind === 'files' ? shownFiles.list : []);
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
    // Another open: its files start afresh, keeping nothing of the last task's.
    requests.reset();
    const shown = view();
    // A box's lines are numbered in the scope it was started in.
    if (shown && !sameScope(shown.scope, next.scope)) closeBox();
    batch(() => {
      setShownFiles('list', next.result.kind === 'files' ? next.result.files : []);
      setView(next);
      setSelected(next.focus);
    });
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
        batch(() => {
          if (next.result.kind === 'files') setShownFiles('list', reconcile(next.result.files, { key: 'path' }));
          setView(next);
        });
        scrollBack(place);
        return true;
      })
      .catch((err: unknown) => {
        console.warn('[diff] could not read the changes again', err);
        return false;
      })
      .finally(() => requests.done(req));
  };

  const pick = (value: string) => {
    const shown = view();
    if (!shown) return;
    // Its lines are numbered in the scope it was opened in.
    closeBox();
    const req = requests.ask({ scope: scopeOf(value), context: requests.of(shown).context });
    // The picker follows what shows: a pick that was dropped or failed goes back.
    void reread(req, true).then(() => {
      const now = view();
      if (scopeSelect && now) scopeSelect.value = scopeValue(now.scope);
    });
  };

  const showContext = (context: DiffContext) => {
    const shown = view();
    if (!shown) return;
    const now = requests.of(shown);
    if (now.context !== context) void reread(requests.ask({ scope: now.scope, context }));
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
      const { dir, taskId, scope, result } = shown;
      // The first poll compares with the listing the view was read with, so a file written while the view was on its
      // way isn't missed; later polls compare with the poll before.
      let last = result.kind === 'files' ? result.listed : null;
      pollWhileVisible(POLL_MS, async (current) => {
        try {
          const listing = await window.mainframe.changedFiles(dir, taskId, scope);
          // Null: no listing this time (the worktree may be gone); the window keeps what it shows.
          if (!current() || !listing || (last && sameListing(last, listing))) return;
          // Not while a comment is being written: a re-read could move its line, or take it away with the box.
          if (writing()) return;
          const now = view();
          // Taken as seen only once its read shows, so a failed or dropped read is tried again at the next poll.
          if (now && (await reread(requests.of(now)))) last = listing;
        } catch (err) {
          console.warn('[diff] could not list the changes', err);
        }
      });
    }),
  );

  // Viewed marks, in All changes only (the branch's whole review), while Live refresh is on. A file whose changes differ
  // from when it was ticked loses its mark, and says so until it is ticked again.
  const [marks, setMarks] = createSignal<Marks>({});
  const [changedSince, setChangedSince] = createSignal<ReadonlySet<string>>(new Set());
  let marksTask = '';
  const reviewing = () => gitSettings().liveDiff && view()?.scope.kind === 'all';
  createEffect(() => {
    const shown = view();
    if (!shown || !reviewing() || shown.result.kind !== 'files') return;
    const task = taskKey(shown.dir, shown.taskId);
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

  // Line comments: saved ones per task, kept until sent or discarded (in the page's storage, so a close keeps them), and
  // the one being written. Here, not in the files' rows, which a new open makes again.
  const keyOf = (shown: DiffView) => taskKey(shown.dir, shown.taskId);
  const [drafts, setDrafts] = createSignal<Record<string, DraftComment[]>>({});
  const putDrafts = (dir: string, taskId: string, list: DraftComment[]) => {
    writeDrafts(localStorage, dir, taskId, list, Date.now());
    setDrafts((all) => ({ ...all, [taskKey(dir, taskId)]: list }));
  };
  // Where the comment being written is, the same until it moves, and apart from it its text: a keystroke re-marks no line.
  const [box, setBox] = createSignal<(CommentBox & { task: string }) | null>(null, {
    equals: (a, b) =>
      a === b || (!!a && !!b && a.task === b.task && a.path === b.path && a.side === b.side && a.from === b.from && a.to === b.to),
  });
  const [boxText, setBoxText] = createSignal('');
  const closeBox = () => {
    setBox(null);
    setBoxText('');
  };
  // How many comment boxes are on screen: one folded away, or whose line a re-read took, lets Live refresh go on.
  const [boxesShown, setBoxesShown] = createSignal(0);
  const [sendError, setSendError] = createSignal<string | null>(null);
  const [sending, setSending] = createSignal(false);
  /** The shown task's comments, every scope's: the bar counts and sends them all. */
  const taskDrafts = () => {
    const shown = view();
    return shown ? (drafts()[keyOf(shown)] ?? []) : [];
  };
  /** Those written in the scope shown, whose lines are numbered as the files show them. */
  const shownDrafts = createMemo(() => {
    const scope = view()?.scope;
    return scope ? taskDrafts().filter((d) => sameScope(d.scope, scope)) : [];
  });
  const setTaskDrafts = (next: DraftComment[]) => {
    const shown = view();
    if (shown) putDrafts(shown.dir, shown.taskId, next);
  };
  const shownBox = () => {
    const shown = view();
    const current = box();
    return shown && current?.task === keyOf(shown) ? current : null;
  };
  const writing = () => gitSettings().comments && boxesShown() > 0;
  /** A file's comments; called once per file row, so its saved ones and its box are each worked out once per change. */
  const reviewOf = (file: FileDiff): FileReview => {
    const mine = createMemo(() =>
      shownDrafts()
        .filter((d) => d.path === file.path)
        .map((draft) => ({ draft, place: draftPlace(draft, file.hunks) })),
    );
    const placed = createMemo(() => mine().flatMap((d) => (d.place === 'placed' ? [d.draft] : [])));
    const aside = createMemo(() => mine().flatMap((d) => (d.place === 'placed' ? [] : [{ draft: d.draft, outdated: d.place === 'outdated' }])));
    const myBox = createMemo(() => {
      const current = shownBox();
      return current?.path === file.path ? current : null;
    });
    return {
      get drafts() {
        return placed();
      },
      get aside() {
        return aside();
      },
      get box() {
        return myBox();
      },
      get text() {
        return boxText();
      },
      pick(side, line, extend) {
        const shown = view();
        if (!shown) return;
        const current = shownBox();
        if (extend && current && current.path === file.path && current.side === side)
          setBox({ ...current, from: Math.min(current.from, line), to: Math.max(current.to, line) });
        else {
          // A box moved to another line keeps what was written in it.
          if (!current) setBoxText('');
          setBox({ task: keyOf(shown), path: file.path, side, from: line, to: line });
        }
      },
      setText: setBoxText,
      boxShown: (on) => setBoxesShown((n) => n + (on ? 1 : -1)),
      save() {
        const shown = view();
        const current = shownBox();
        const text = boxText().trim();
        if (!shown || !current || text === '') return;
        const { path, side, from, to } = current;
        // The file's lines as shown now: a re-read updates `file` in place.
        const quote = linesOn(file.hunks, side, from, to);
        setTaskDrafts([...taskDrafts(), { id: crypto.randomUUID(), path, scope: shown.scope, side, from, to, quote, text }]);
        closeBox();
      },
      cancel: closeBox,
      remove(id) {
        setTaskDrafts(taskDrafts().filter((d) => d.id !== id));
      },
    };
  };
  const sendDrafts = async () => {
    const shown = view();
    const sent = taskDrafts();
    if (!shown || sent.length === 0 || sending()) return;
    setSending(true);
    setSendError(null);
    try {
      await window.mainframe.sendReview(shown.dir, shown.taskId, reviewMessage(sent));
      // Only those sent: one saved while it went stays.
      putDrafts(shown.dir, shown.taskId, (drafts()[keyOf(shown)] ?? []).filter((d) => !sent.includes(d)));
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
    setTaskDrafts([]);
    setSendError(null);
  };
  const shownTask = createMemo(() => {
    const shown = view();
    return shown && keyOf(shown);
  });
  // A task's stored comments, read once it shows.
  createEffect(
    on(shownTask, (key) => {
      const shown = view();
      if (key && shown && !(key in drafts())) setDrafts((all) => ({ ...all, [key]: readDrafts(localStorage, shown.dir, shown.taskId) }));
    }),
  );
  // A refusal is about the task it was sent for.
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
                <select ref={scopeSelect} class="diff-bar-select" data-testid="diff-scope" onChange={(e) => pick(e.currentTarget.value)}>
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
                    aria-checked={(choice.value === 'split') === split() ? 'true' : 'false'}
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
              <div class="diff-list">
                <Show when={reviewing()}>
                  <div class="diff-progress" data-testid="diff-viewed-count">
                    {`${viewedCount()} of ${files().length} viewed`}
                    <span
                      class="diff-progress-bar"
                      style={{ '--done': `${(viewedCount() / Math.max(files().length, 1)) * 100}%` }}
                      aria-hidden="true"
                    />
                  </div>
                </Show>
                <ul class="file-list" aria-label="Changed files">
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
              </div>
              <div class="diff-files" ref={scroller}>
                <For each={files()}>
                  {(file) => {
                    const review = createMemo(() => (gitSettings().comments ? reviewOf(file) : null));
                    return (
                      <DiffFile
                        file={file}
                        split={split()}
                        mark={markOf(file)}
                        onViewed={(on) => markViewed(file, on)}
                        review={review()}
                        onOpen={(line) => openFile(file.path, line)}
                      />
                    );
                  }}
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
      <Show when={gitSettings().comments && taskDrafts().length > 0}>
        <footer class="diff-review-bar" data-testid="diff-review-bar">
          <span class="diff-review-count">{`Comments (${taskDrafts().length})`}</span>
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
