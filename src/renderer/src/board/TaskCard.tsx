// Adapted from Parallel Code (MIT): src/components/TaskBoardCard.tsx at 97c3558. See THIRD_PARTY_NOTICES.md.
import { Match, onCleanup, Show, Switch } from 'solid-js';
import { AGENT_NAMES, type TaskView } from '../../../shared/types';
import { errorMessage } from '../bridgeError';
import { focusFirstItem, moveInMenu } from '../menu';
import BellIcon from '../notify/BellIcon';
import { isQuiet, projectQuiet, setTaskQuiet } from '../notify/bells';
import type { SessionState } from '../taskModel';
import { useProject } from '../projects/projectContext';
import { closeTask, isSuggesting, putBackTask, reopenErrorOf, reopenTask, select, tasksOf } from '../tasksStore';
import { cardGitLine, cardGitWords, overlapNote } from './cardGit';
import { cardGitOf } from './cardGitStore';
import { focusCardWhenShown } from './cardMoves';
import { cardActivity, cardAge, cardAsk, glyphOf, problemBeside, stateLabel, type Lane } from './lanes';
import StatusGlyph from './StatusGlyph';

// Cards and their buttons don't take focus on click, so typing stays in the terminal.
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** One task on the board. Its title button stretches over the card, so a click anywhere selects it. */
export default function TaskCard(props: {
  task: TaskView;
  session: SessionState | undefined;
  /** The lane it is shown in. */
  lane: Lane;
  now: number;
  /** Asks the owner to confirm a Discard of this paused task. */
  onDiscard: (task: TaskView) => void;
}) {
  const glyph = () => glyphOf(props.task, props.session);
  const label = () => stateLabel(props.task, props.session);
  const activity = () => cardActivity(props.task, props.session);
  const ask = () => cardAsk(props.task, props.session, props.lane);
  const project = useProject();
  const selected = () => props.task.id === tasksOf(project.dir).selectedId;
  const suggesting = () => isSuggesting(props.task);
  const reopenError = () => reopenErrorOf(project.dir, props.task.id, 'card');
  const git = () => cardGitOf(project.dir, props.task.id);
  // Only a card in Needs you has a bell: elsewhere it neither counts nor comes up at Ctrl+Tab.
  const quiet = () => props.lane === 'needs-you' && isQuiet(project.dir, props.task.id);
  // Not awaited: a card's task runs its agent a whole turn first, and shows in Working meanwhile.
  const putBack = () => {
    menu.hidePopover();
    putBackTask(project.dir, props.task.id).catch((err: unknown) =>
      console.error(`[tasks] could not put back task ${props.task.id}: ${errorMessage(err)}`),
    );
  };
  const discard = () => {
    menu.hidePopover();
    props.onDiscard(props.task);
  };

  // The Paused card's Put back and Discard, in a menu in the top layer: the lane's list would clip it. Named by the
  // task's id, which no two cards in any project share.
  let menu!: HTMLDivElement;
  const menuId = () => `card-menu-${props.task.id}`;
  const anchor = () => `--card-more-${props.task.id}`;
  let cardEl!: HTMLLIElement;
  // A card that changes lanes is rebuilt in its new one, and the focus on the old card falls to
  // the body: hand it to the new card once that is in place.
  onCleanup(() => {
    if (!cardEl.contains(document.activeElement)) return;
    const taskId = props.task.id;
    queueMicrotask(() => focusCardWhenShown(taskId));
  });

  return (
    <li
      ref={cardEl}
      class={glyph() === 'error' ? 'card state-error' : 'card'}
      data-testid="task-card"
      data-task-id={props.task.id}
      data-lane={props.lane}
      data-selected={String(selected())}
      data-suggestion={suggesting() ? 'true' : undefined}
      data-quiet={quiet() ? 'true' : undefined}
    >
      <button
        class="card-title"
        aria-current={selected() ? 'true' : undefined}
        aria-description={suggesting() ? 'Claude Code has a suggestion for you' : undefined}
        onMouseDown={keepFocus}
        onClick={() => select(project.dir, props.task.id)}
      >
        <StatusGlyph glyph={glyph()} label={label().text} />
        <span class="card-name">
          <Show when={props.task.card?.number}>
            {(number) => (
              <span class="card-number" data-testid="task-card-number">
                {number()}{' '}
              </span>
            )}
          </Show>
          {props.task.title}
        </span>
      </button>
      <p class="card-meta">
        <span class="card-project">
          <i aria-hidden="true" />
          <span>{project.name}</span>
        </span>
        <Show when={props.task.agent !== 'claude'}>
          <span class="agent-mark" data-testid="task-agent">
            {AGENT_NAMES[props.task.agent]}
          </span>
        </Show>
        <Show when={git() && cardGitLine(git()!)}>
          {(line) => (
            <span class="card-git" data-testid="card-git" role="img" title={cardGitWords(git()!)} aria-label={cardGitWords(git()!)}>
              {line()}
            </span>
          )}
        </Show>
        <Show when={git() && overlapNote(git()!)}>
          {(note) => (
            <span class="card-overlap" data-testid="card-overlap" title={note()} role="img" aria-label={note()}>
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true">
                <path d="M6 1.5 11 10.5H1Z" />
                <path d="M6 5v2.4" stroke-linecap="round" />
                <circle cx="6" cy="8.9" r=".2" fill="currentColor" />
              </svg>
            </span>
          )}
        </Show>
        <span class="card-age" data-testid="task-age">
          {cardAge(props.task, props.session, props.now)}
        </span>
      </p>
      {/* A problem is cut to one line: the whole of it shows on hover. */}
      <p
        class={`card-activity ${activity().kind}`}
        data-testid="task-activity"
        title={activity().kind === 'problem' ? activity().text : undefined}
      >
        {activity().text}
      </p>
      <Show when={problemBeside(props.task, props.session)}>
        {(problem) => (
          <p class="card-activity problem" data-testid="task-problem" title={problem()}>
            {problem()}
          </p>
        )}
      </Show>
      <Show when={reopenError()}>
        {(why) => (
          <p class="card-activity problem" data-testid="reopen-error" role="alert" title={why()}>
            {why()}
          </p>
        )}
      </Show>
      <Show when={ask()}>
        {(row) => (
          <div class="card-ask">
            <span class={`card-ask-label tone-${row().tone}`} data-testid="task-ask">
              {row().text}
            </span>
            <Switch>
              <Match when={row().act === 'answer'}>
                <button
                  class="card-act"
                  data-testid="answer"
                  aria-label={`Answer ${props.task.title}`}
                  onMouseDown={keepFocus}
                  onClick={() => select(project.dir, props.task.id)}
                >
                  Answer
                </button>
              </Match>
              <Match when={row().act === 'finish'}>
                <button
                  class="card-act"
                  data-testid="finish"
                  aria-label={`Finish ${props.task.title}`}
                  onMouseDown={keepFocus}
                  onClick={() => closeTask(project.dir, props.task.id)}
                >
                  Finish
                </button>
              </Match>
              <Match when={row().act === 'paused'}>
                <button
                  class="card-act"
                  data-testid="reopen"
                  aria-label={`Reopen ${props.task.title}`}
                  onMouseDown={keepFocus}
                  onClick={() => void reopenTask(project.dir, props.task.id, 'card')}
                >
                  Reopen
                </button>
                <button
                  class="card-more"
                  data-testid="card-more"
                  aria-label={`More for ${props.task.title}`}
                  aria-haspopup="menu"
                  popovertarget={menuId()}
                  style={{ 'anchor-name': anchor() }}
                  onMouseDown={keepFocus}
                >
                  <svg viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
                    <circle cx="3" cy="7" r="1.25" />
                    <circle cx="7" cy="7" r="1.25" />
                    <circle cx="11" cy="7" r="1.25" />
                  </svg>
                </button>
              </Match>
            </Switch>
            <Show when={props.lane === 'needs-you'}>
              <button
                class="card-bell"
                data-testid="card-bell"
                aria-label={`Mute ${props.task.title}`}
                aria-pressed={quiet() ? 'true' : 'false'}
                title={
                  projectQuiet(project.dir)
                    ? `Notifications are off for ${project.name}`
                    : quiet()
                      ? 'Notifications off until it works again'
                      : 'Turn off notifications until it works again'
                }
                disabled={projectQuiet(project.dir)}
                onMouseDown={keepFocus}
                onClick={() => setTaskQuiet(project.dir, props.task.id, !quiet())}
              >
                <BellIcon off={quiet()} />
              </button>
            </Show>
          </div>
        )}
      </Show>
      {/* No menu while a Put back runs: its card offers nothing until that is over. */}
      <Show when={props.lane === 'paused' && !props.task.puttingBack}>
        <div
          ref={menu}
          id={menuId()}
          popover="auto"
          role="menu"
          class="card-menu"
          aria-label={`More for ${props.task.title}`}
          style={{ 'position-anchor': anchor() }}
          on:toggle={focusFirstItem}
          onKeyDown={moveInMenu}
        >
          <button role="menuitem" class="card-menu-item" data-testid="put-back" onMouseDown={keepFocus} onClick={putBack}>
            Put back
            <span class="card-menu-hint">On the to-do list, for later</span>
          </button>
          <button role="menuitem" class="card-menu-item danger" data-testid="discard" onMouseDown={keepFocus} onClick={discard}>
            Discard
            <span class="card-menu-hint">Remove its worktree and branch</span>
          </button>
        </div>
      </Show>
    </li>
  );
}
