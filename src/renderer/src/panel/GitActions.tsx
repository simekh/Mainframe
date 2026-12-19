import { createEffect, createSignal, on, onMount, Show } from 'solid-js';
import type { GitActions as Actions, TaskView } from '../../../shared/types';
import { inTurn } from '../board/lanes';
import { errorMessage } from '../bridgeError';
import { useProject } from '../projects/projectContext';
import { sessionOf } from '../tasksStore';
import { gitButtonsOf, setGitButtons } from './gitButtonsStore';

type Kind = 'commit' | 'push' | 'merge' | 'update';

/** Each button's git call, the question its dialog asks, and what it says once done; `a` is what was read before it. */
const ACTIONS: Record<
  Kind,
  {
    call: (dir: string, taskId: string, message: string) => Promise<void>;
    ask: (branch: string, a: Actions | null) => { heading: string; action: string };
    done: (branch: string, a: Actions | null) => string;
  }
> = {
  commit: {
    call: (dir, taskId, message) => window.mainframe.gitCommit(dir, taskId, message),
    ask: (branch) => ({ heading: `Commit the changes on ${branch}`, action: 'Commit' }),
    done: () => 'Committed.',
  },
  push: {
    call: (dir, taskId) => window.mainframe.gitPush(dir, taskId),
    ask: (branch, a) => ({ heading: `Push ${branch} to ${a?.remote}?`, action: 'Push' }),
    done: (branch, a) => `Pushed ${branch} to ${a?.remote}.`,
  },
  merge: {
    call: (dir, taskId) => window.mainframe.gitMerge(dir, taskId),
    ask: (branch, a) => ({ heading: `Fast-forward ${a?.base} to ${branch}?`, action: 'Merge' }),
    // The board judges merged against the remote's copy of the base.
    done: (branch, a) =>
      a?.remote ? `${a.base} is now at ${branch}. The task moves to Done once ${a.base} is pushed.` : `${a?.base} is now at ${branch}.`,
  },
  update: {
    call: (dir, taskId) => window.mainframe.gitUpdate(dir, taskId),
    ask: (branch, a) => ({ heading: `Merge ${a?.base} into ${branch}?`, action: 'Update' }),
    done: (branch, a) => `Merged ${a?.base} into ${branch}.`,
  },
};

// Buttons don't take focus on click, so typing stays in the terminal.
const keepFocus = (e: MouseEvent) => e.preventDefault();

/**
 * Commit…, Push and Merge into the base (Update from it when the branch is behind) for the selected task's worktree.
 * Each but Commit asks first in a dialog; git's own words show here when one fails. Read afresh on selection and
 * after each action.
 */
export default function GitActions(props: { task: TaskView }) {
  const project = useProject();
  const [actions, setActions] = createSignal<Actions | null>(null);
  const [asking, setAsking] = createSignal<Kind | null>(null);
  // By task, outliving the panel: a push for one task leaves another's buttons free, and its result waits for it.
  const running = () => gitButtonsOf(project.dir, props.task.id)?.running ?? false;
  // Why the buttons couldn't be read: only while the task is selected.
  const [readError, setReadError] = createSignal<string | null>(null);
  const outcome = () => {
    const error = readError();
    return error === null ? (gitButtonsOf(project.dir, props.task.id)?.outcome ?? null) : { ok: false, text: error };
  };
  // The task the last read was for: an answer for one no longer selected is dropped.
  let readFor = '';

  const read = (taskId: string) => {
    readFor = taskId;
    window.mainframe
      .gitActions(project.dir, taskId)
      .then((a) => readFor === taskId && setActions(a))
      .catch((err: unknown) => readFor === taskId && setReadError(errorMessage(err)));
  };

  createEffect(
    on(
      () => props.task.id,
      (taskId) => {
        setActions(null);
        setReadError(null);
        setAsking(null);
        read(taskId);
      },
    ),
  );

  const working = () => inTurn(props.task, sessionOf(props.task));
  const base = () => actions()?.base ?? null;
  const noRemote = () => actions()?.remote === null;
  const updates = () => (actions()?.behind ?? 0) > 0;

  async function run(kind: Kind, message: string): Promise<void> {
    const taskId = props.task.id;
    const branch = props.task.branch;
    const dir = project.dir;
    const a = actions();
    setGitButtons(dir, taskId, { running: true, outcome: null });
    setReadError(null);
    try {
      await ACTIONS[kind].call(dir, taskId, message);
      setGitButtons(dir, taskId, { outcome: { ok: true, text: ACTIONS[kind].done(branch, a) } });
    } catch (err) {
      console.warn(`[git] ${kind} of task ${taskId} failed: ${errorMessage(err)}`);
      setGitButtons(dir, taskId, { outcome: { ok: false, text: errorMessage(err) } });
    } finally {
      setGitButtons(dir, taskId, { running: false });
      if (readFor === taskId) read(taskId);
    }
  }

  return (
    <section class="p-gitbar" data-testid="panel-git" aria-label="Git">
      <div class="p-gitbar-row">
        <button
          class="btn"
          data-testid="panel-git-commit"
          disabled={running() || working()}
          title={working() ? 'The session is working; commit when it stops' : undefined}
          onMouseDown={keepFocus}
          onClick={() => setAsking('commit')}
        >
          Commit…
        </button>
        <button
          class="btn"
          data-testid="panel-git-push"
          disabled={running() || !actions()?.remote}
          title={noRemote() ? "Push goes to the branch's upstream remote, else the only remote, else origin; this repository has none of those" : undefined}
          onMouseDown={keepFocus}
          onClick={() => setAsking('push')}
        >
          {noRemote() ? 'No push remote' : 'Push'}
        </button>
        <Show when={base()}>
          {(name) => (
            <button
              class="btn"
              data-testid="panel-git-merge"
              disabled={running() || (updates() && working())}
              onMouseDown={keepFocus}
              onClick={() => setAsking(updates() ? 'update' : 'merge')}
            >
              {updates() ? `Update from ${name()}` : `Merge into ${name()}`}
            </button>
          )}
        </Show>
      </div>
      <Show when={outcome()}>
        {(o) => (
          <p class={o().ok ? 'p-git-done' : 'p-git-error'} data-testid="panel-git-outcome" role={o().ok ? 'status' : 'alert'}>
            {o().text}
          </p>
        )}
      </Show>
      <p class="p-git-note">Runs git directly: the agent's own hooks don't run.</p>
      <Show when={asking()}>
        {(kind) => (
          <GitDialog
            {...ACTIONS[kind()].ask(props.task.branch, actions())}
            withMessage={kind() === 'commit'}
            onConfirm={(message) => void run(kind(), message)}
            onClose={() => setAsking(null)}
          />
        )}
      </Show>
    </section>
  );
}

/** The confirm before a git button runs, with a box for the message when it commits. Confirming closes it. */
function GitDialog(props: {
  heading: string;
  action: string;
  withMessage: boolean;
  onConfirm: (message: string) => void;
  onClose: () => void;
}) {
  let dialog!: HTMLDialogElement;
  let box: HTMLTextAreaElement | undefined;
  const [message, setMessage] = createSignal('');

  onMount(() => {
    dialog.showModal();
    box?.focus();
  });

  const confirm = () => {
    if (props.withMessage && message().trim() === '') return;
    dialog.close();
    props.onConfirm(message());
  };

  return (
    <dialog
      ref={dialog}
      class="nt-dialog git-dialog"
      data-testid="panel-git-dialog"
      aria-labelledby="git-dialog-heading"
      // A press here is not one on the board, which would fold the panels over it.
      onMouseDown={(e) => e.stopPropagation()}
      onClose={() => props.onClose()}
    >
      <form
        class="nt"
        onSubmit={(e) => {
          e.preventDefault();
          confirm();
        }}
      >
        <h2 id="git-dialog-heading">{props.heading}</h2>
        <Show when={props.withMessage}>
          <textarea
            ref={box}
            class="git-message"
            data-testid="panel-git-message"
            aria-label="Commit message"
            placeholder="What these changes do"
            value={message()}
            onInput={(e) => setMessage(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                confirm();
              }
            }}
          />
        </Show>
        <div class="nt-actions">
          <button class="btn" type="button" onClick={() => dialog.close()}>
            Cancel
          </button>
          <button
            class="btn primary"
            type="submit"
            data-testid="panel-git-confirm"
            disabled={props.withMessage && message().trim() === ''}
          >
            {props.action}
          </button>
        </div>
      </form>
    </dialog>
  );
}
