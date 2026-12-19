import { createSignal, For, Show } from 'solid-js';
import { httpUrl } from '../../../shared/httpUrl';
import { AGENT_NAMES, type RendererConfig, type TaskView } from '../../../shared/types';
import { now } from '../board/ageClock';
import { cardGitWords, overlapNote } from '../board/cardGit';
import { cardGitOf } from '../board/cardGitStore';
import { cardAge, glyphOf, stateLabel } from '../board/lanes';
import StatusGlyph from '../board/StatusGlyph';
import { openLinkLogged } from '../openLink';
import { useProject } from '../projects/projectContext';
import { closeTask, reopenErrorOf, reopenTask, sessionOf, tasksOf, terminalOf } from '../tasksStore';
import TerminalView from '../terminal/TerminalView';
import { settingsView } from '../settings/settingsStore';
import ChangedFiles from './ChangedFiles';
import GitActions from './GitActions';
import ResumeIcon from './ResumeIcon';

// Buttons don't take focus on click, so typing stays in the terminal.
const keepFocus = (e: MouseEvent) => e.preventDefault();

const labelOf = (task: TaskView) => stateLabel(task, sessionOf(task));

/**
 * The selected task in the side panel: its header, what it changed and its terminal. Laid out at
 * one size with a selection or without, so the terminals keep theirs.
 */
export default function SessionPanel(props: { task: TaskView | undefined; config: RendererConfig | undefined }) {
  const project = useProject();
  // None while the project's pane is off screen: its terminals keep their size and let go of WebGL.
  const shownTerminal = () => (props.task && project.shown() ? terminalOf(project.dir, props.task.id) : null);
  const reopenError = () => (props.task ? reopenErrorOf(project.dir, props.task.id, 'panel') : null);
  // The board reads it for the cards; the panel says the same in words.
  const git = () => (props.task ? cardGitOf(project.dir, props.task.id) : undefined);
  // The tasks whose changed-files listing found a worktree: the git buttons act only on one.
  const [hasWorktree, setHasWorktree] = createSignal<Record<string, boolean>>({});
  const gitTask = () => (settingsView()?.git.buttons && props.task && hasWorktree()[props.task.id] ? props.task : undefined);

  return (
    <div class="session" hidden={!props.task}>
      <header>
        <div class="p-title-bar">
          <Show when={props.task}>
            {(task) => (
              <>
                <StatusGlyph
                  glyph={glyphOf(task(), sessionOf(task()))}
                  label={labelOf(task()).text}
                  size="md"
                />
                <h2 class="p-title" data-testid="panel-title" title={task().title}>
                  {task().title}
                </h2>
                <div class="p-actions">
                  <Show
                    when={task().session}
                    fallback={
                      <button
                        class="btn"
                        data-testid="panel-reopen"
                        onMouseDown={keepFocus}
                        onClick={() => void reopenTask(project.dir, task().id, 'panel')}
                      >
                        <ResumeIcon />
                        Reopen
                      </button>
                    }
                  >
                    <button
                      class="btn"
                      data-testid="close-session"
                      onMouseDown={keepFocus}
                      onClick={() => closeTask(project.dir, task().id)}
                    >
                      <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                        <rect x="3" y="3" width="8" height="8" rx="1.5" />
                      </svg>
                      Close session
                    </button>
                  </Show>
                </div>
              </>
            )}
          </Show>
        </div>
        <div class="p-branch-bar">
          <Show when={props.task}>
            {(task) => (
              <>
                <span class="p-project" data-testid="panel-project">
                  <i aria-hidden="true" />
                  <span>{project.name}</span>
                </span>
                <Show when={task().agent !== 'claude'}>
                  <span class="agent-mark" data-testid="task-agent">
                    {AGENT_NAMES[task().agent]}
                  </span>
                </Show>
                <span class="p-branch">
                  <svg
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.3"
                    stroke-linecap="round"
                    aria-hidden="true"
                  >
                    <circle cx="3.5" cy="2.5" r="1.3" />
                    <circle cx="3.5" cy="9.5" r="1.3" />
                    <circle cx="8.5" cy="4" r="1.3" />
                    <path d="M3.5 3.8v4.4M8.5 5.3c0 2-5 1.4-5 2.9" />
                  </svg>
                  <span data-testid="panel-branch">{task().branch}</span>
                </span>
                <Show when={git() && cardGitWords(git()!)}>
                  {(words) => (
                    <span class="p-git" data-testid="panel-git-status">
                      {words()}
                    </span>
                  )}
                </Show>
                <Show when={task().card}>
                  {(card) => (
                    <Show when={httpUrl(card().url)}>
                      {(url) => (
                        <button
                          class="p-card-link"
                          data-testid="panel-card-link"
                          onMouseDown={keepFocus}
                          onClick={() => openLinkLogged(url(), 'tasks')}
                        >
                          Open in {card().sourceKind} ↗
                        </button>
                      )}
                    </Show>
                  )}
                </Show>
                <span class="p-state" data-testid="panel-state">
                  <span class={`label tone-${labelOf(task()).tone}`}>
                    {labelOf(task()).text}
                  </span>
                  <span class="age">{cardAge(task(), sessionOf(task()), now())}</span>
                </span>
              </>
            )}
          </Show>
        </div>
        <Show when={git() && overlapNote(git()!)}>
          {(note) => (
            <p class="p-overlap" data-testid="panel-overlap">
              {note()}
            </p>
          )}
        </Show>
        <Show when={reopenError()}>
          {(why) => (
            <p class="p-error" data-testid="panel-reopen-error" role="alert">
              {why()}
            </p>
          )}
        </Show>
        {/* The question's highlighted answer is No, which pauses the task: worth a word before the owner presses Enter. */}
        <Show when={props.task?.session?.asksTrust && props.task}>
          {(task) => (
            <p class="p-trust" data-testid="panel-trust-note">
              {AGENT_NAMES[task().agent]} asks once whether it may work in this project's folder. Choose “Yes, I trust this
              folder” to start the task; No pauses it.
            </p>
          )}
        </Show>
      </header>

      <ChangedFiles
        taskId={props.task?.id ?? null}
        running={!!props.task?.session}
        onListed={(taskId, found) => hasWorktree()[taskId] !== found && setHasWorktree((all) => ({ ...all, [taskId]: found }))}
      />
      <Show when={gitTask()}>
        {(task) => <GitActions task={task()} />}
      </Show>

      <div class="well">
        <Show when={props.config}>
          {(c) => (
            <For each={tasksOf(project.dir).terminals}>
              {(entry) => (
                <TerminalView
                  sessionId={entry.sessionId}
                  selected={entry.sessionId === shownTerminal()}
                  config={c()}
                  agent={tasksOf(project.dir).tasks.find((t) => t.id === entry.taskId)!.agent}
                />
              )}
            </For>
          )}
        </Show>
        {/* Paused before this start: no terminal holds its last output. */}
        <Show when={props.task && !props.task.session && !terminalOf(project.dir, props.task.id)}>
          <p class="paused-note">Paused. Reopen continues this chat.</p>
        </Show>
      </div>
    </div>
  );
}
