import { describe, it, expect } from 'vitest';
import type { ProgramStatus, TaskView } from '../../../shared/types';
import type { SessionState } from '../taskModel';
import { cardActivity, cardAge, cardAsk, glyphOf, laneOf, laneOrder, nextNeedsYou, stateLabel } from './lanes';

const task = (over: Partial<TaskView> = {}): TaskView => ({
  id: 'a',
  title: 'Fix login',
  description: '',
  slug: 'fix-login',
  branch: 'worktree-fix-login',
  worktreePath: '/p/.claude/worktrees/fix-login',
  createdAt: 0,
  closedAt: null,
  place: null,
  endedAt: null,
  merged: false,
  asks: null,
  puttingBack: false,
  problem: null,
  card: null,
  agent: 'claude',
  session: { id: 's1', startedWithPrompt: true },
  ...over,
});

const closedTask = (over: Partial<TaskView> = {}) => task({ session: null, closedAt: 5, ...over });

const state = (
  s: ProgramStatus['state'],
  over: Partial<ProgramStatus> = {},
  rest: Partial<SessionState> = {},
): SessionState => ({ status: { state: s, id: '', updatedAt: 0, ...over }, started: true, since: 0, ...rest });

const branch = { text: 'worktree-fix-login', kind: 'branch' };
const starting = { text: 'Starting…', kind: 'busy' };
const trustAsk = { text: 'Answer the folder trust question to start', kind: 'busy' };

describe('the lane table', () => {
  it.each([
    ['session null', closedTask(), undefined, 'paused', 'dot', 'Paused', 'subtle', branch],
    [
      'asking whether the folder is trusted, none reported',
      task({ session: { id: 's1', startedWithPrompt: false, asksTrust: true } }),
      undefined,
      'needs-you',
      'ask',
      'Asks to trust folder',
      'warn',
      trustAsk,
    ],
    [
      'asking whether the folder is trusted, idle reported after a yes',
      task({ session: { id: 's1', startedWithPrompt: false, asksTrust: true } }),
      state('idle'),
      'needs-you',
      'ask',
      'Asks to trust folder',
      'warn',
      trustAsk,
    ],
    ['no report yet', task(), undefined, 'working', 'start', 'Starting…', 'muted', starting],
    [
      'idle, startedWithPrompt and not started',
      task(),
      state('idle', {}, { started: false }),
      'working',
      'start',
      'Starting…',
      'muted',
      starting,
    ],
    ['idle otherwise', task(), state('idle'), 'needs-you', 'wait', 'Waiting for you', 'muted', branch],
    ['working', task(), state('working'), 'working', 'spin', 'Working', 'accent', branch],
    [
      'blocked, permission',
      task(),
      state('blocked', { kind: 'permission' }),
      'needs-you',
      'ask',
      'Needs input',
      'warn',
      { text: 'Waiting for your permission', kind: 'busy' },
    ],
    [
      'blocked, question',
      task(),
      state('blocked', { kind: 'question' }),
      'needs-you',
      'ask',
      'Needs input',
      'warn',
      { text: 'Asking you a question', kind: 'busy' },
    ],
    [
      'blocked, auth',
      task(),
      state('blocked', { kind: 'auth' }),
      'needs-you',
      'ask',
      'Needs input',
      'warn',
      { text: 'Needs you to sign in', kind: 'busy' },
    ],
    [
      'blocked, no kind',
      task(),
      state('blocked'),
      'needs-you',
      'ask',
      'Needs input',
      'warn',
      { text: 'Blocked', kind: 'busy' },
    ],
    ['done', task(), state('done'), 'needs-you', 'ready', 'Finished its turn', 'strong', branch],
    [
      'error',
      task(),
      state('error'),
      'needs-you',
      'error',
      'Stopped',
      'error',
      { text: 'Stopped with an error', kind: 'busy' },
    ],
  ])('%s', (_name, t, s, lane, glyph, label, tone, activity) => {
    expect(laneOf(t, s)).toBe(lane);
    expect(glyphOf(t, s)).toBe(glyph);
    expect(stateLabel(t, s)).toEqual({ text: label, tone });
    expect(cardActivity(t, s)).toEqual(activity);
  });

  it("blocked with a msg shows the msg as its activity", () => {
    const s = state('blocked', { kind: 'permission', msg: 'approve Bash: git status' });
    expect(cardActivity(task(), s)).toEqual({ text: 'approve Bash: git status', kind: 'msg' });
    expect(stateLabel(task(), s).text).toBe('Needs input');
  });

  it('a reopened session at idle needs you, without counting as starting', () => {
    const reopened = task({ session: { id: 's2', startedWithPrompt: false } });
    const s = state('idle', {}, { started: false });
    expect(laneOf(reopened, s)).toBe('needs-you');
    expect(glyphOf(reopened, s)).toBe('wait');
  });

  it('a closed task whose last state had a msg shows its branch, and a starting one says so', () => {
    expect(cardActivity(closedTask(), state('done', { msg: 'All tests pass' }))).toEqual(branch);
    expect(cardActivity(task(), state('idle', { msg: 'Reading the brief' }, { started: false }))).toEqual(starting);
  });

  it("a paused task's problem is its activity line, in place of its branch", () => {
    const problem = 'Put back: the card is not on the to-do list';
    expect(cardActivity(closedTask({ problem }), undefined)).toEqual({ text: problem, kind: 'problem' });
  });

  it('a task being put back says so, while its session runs and in the sync after it', () => {
    const putting = { text: 'Putting back…', kind: 'busy' };
    expect(cardActivity(task({ puttingBack: true }), state('working', { msg: 'Moving the card' }))).toEqual(putting);
    expect(cardActivity(closedTask({ puttingBack: true }), undefined)).toEqual(putting);
  });
});

describe('cardAsk', () => {
  it('a Paused card offers its paused actions under the label Paused', () => {
    expect(cardAsk(closedTask(), undefined, 'paused')).toEqual({ text: 'Paused', tone: 'subtle', act: 'paused' });
  });

  it('a card in Needs you offers Answer under its label, merged or not', () => {
    expect(cardAsk(task(), state('done'), 'needs-you')).toEqual({ text: 'Finished its turn', tone: 'strong', act: 'answer' });
    expect(cardAsk(task({ merged: true }), state('blocked'), 'needs-you')).toEqual({ text: 'Needs input', tone: 'warn', act: 'answer' });
  });

  it.each([
    ['a Done card', false, 'done', { text: 'Merged', tone: 'success', act: 'finish' }],
    ["a merged card whose agent can't say whether it asks", null, 'needs-you', { text: 'Merged', tone: 'success', act: 'finish' }],
    ['a merged card that asks', true, 'needs-you', { text: 'Finished its turn', tone: 'strong', act: 'answer' }],
  ] as const)('%s offers what its last message leaves to do', (_what, asks, lane, ask) => {
    expect(cardAsk(task({ merged: true, asks }), state('done'), lane)).toEqual(ask);
  });

  it('a Working card offers nothing, merged or not', () => {
    expect(cardAsk(task(), state('working'), 'working')).toBeNull();
    expect(cardAsk(task({ merged: true }), state('working'), 'working')).toBeNull();
  });

  it('a card being put back offers no Reopen, Put back or Discard, and no Finish, but Answer while it asks', () => {
    expect(cardAsk(closedTask({ puttingBack: true }), undefined, 'paused')).toBeNull();
    const asking = { text: 'Needs input', tone: 'warn', act: 'answer' };
    expect(cardAsk(task({ puttingBack: true }), state('blocked', { kind: 'permission' }), 'needs-you')).toEqual(asking);
    expect(cardAsk(task({ puttingBack: true, merged: true }), state('blocked'), 'needs-you')).toEqual(asking);
    expect(cardAsk(task({ puttingBack: true, merged: true }), state('done'), 'needs-you')?.act).toBe('answer');
  });
});

describe('cardAge', () => {
  it('cardAge reads closedAt for closed tasks and since otherwise', () => {
    const now = 10_000_000;
    expect(cardAge(task(), state('working', {}, { since: now - 30_000 }), now)).toBe('just now');
    expect(cardAge(task(), state('working', {}, { since: now - 12 * 60_000 }), now)).toBe('12 min');
    expect(cardAge(closedTask({ closedAt: now - 140 * 60_000 }), state('done', {}, { since: now }), now)).toBe('2 h');
    expect(cardAge(task(), undefined, now)).toBe('');
  });

  it('a closed task without closedAt has no age', () => {
    expect(cardAge(closedTask({ closedAt: null }), state('done', {}, { since: 0 }), 10_000_000)).toBe('');
  });
});

describe('the Done lane', () => {
  const merged = task({ merged: true, asks: false });

  it('holds a merged running task whose turn is over', () => {
    expect(laneOf(merged, state('done'))).toBe('done');
    expect(laneOf(merged, state('idle'))).toBe('done');
  });

  it.each([
    ['asks', true],
    ["may ask, as its agent can't say", null],
  ])('leaves a merged task whose last message %s in Needs you', (_what, asks) => {
    expect(laneOf(task({ merged: true, asks }), state('done'))).toBe('needs-you');
  });

  it('gives a merged task back when it works again, asks, stops, starts, or is being put back', () => {
    expect(laneOf(merged, state('working'))).toBe('working');
    expect(laneOf(merged, state('idle', {}, { started: false }))).toBe('working');
    expect(laneOf(merged, state('blocked', { kind: 'question' }))).toBe('needs-you');
    expect(laneOf(merged, state('blocked', { kind: 'permission' }))).toBe('needs-you');
    expect(laneOf(merged, state('error'))).toBe('needs-you');
    expect(laneOf(task({ merged: true, asks: false, puttingBack: true }), state('done'))).toBe('needs-you');
  });

  it('laneOrder puts Done cards in done, oldest first, and out of needs-you', () => {
    const open = (id: string, createdAt: number, isMerged: boolean) =>
      task({ id, createdAt, merged: isMerged, asks: isMerged ? false : null, session: { id: `s-${id}`, startedWithPrompt: true } });
    const tasks = [open('newer', 2, true), open('unmerged', 3, false), open('older', 1, true)];
    const sessions = { 's-newer': state('done'), 's-unmerged': state('done'), 's-older': state('done') };
    const order = laneOrder(tasks, sessions);
    expect(order.done.map((t) => t.id)).toEqual(['older', 'newer']);
    expect(order['needs-you'].map((t) => t.id)).toEqual(['unmerged']);
  });
});

describe('laneOrder', () => {
  it('laneOrder sorts open lanes oldest first and Paused newest first', () => {
    const open = (id: string, createdAt: number, sessionId: string) =>
      task({ id, createdAt, session: { id: sessionId, startedWithPrompt: true } });
    const tasks = [
      open('w2', 20, 's-w2'),
      closedTask({ id: 'c1', createdAt: 10 }),
      open('n2', 40, 's-n2'),
      open('w1', 5, 's-w1'),
      closedTask({ id: 'c2', createdAt: 30 }),
      open('n1', 15, 's-n1'),
    ];
    const sessions = {
      's-w2': state('working'),
      's-n2': state('done'),
      's-n1': state('blocked', { kind: 'question' }),
    };
    const order = laneOrder(tasks, sessions);
    const ids = (lane: keyof typeof order) => order[lane].map((t) => t.id);
    expect(ids('needs-you')).toEqual(['n1', 'n2']);
    expect(ids('working')).toEqual(['w1', 'w2']);
    expect(ids('paused')).toEqual(['c2', 'c1']);
  });

  const cardAt = (position: number, urgent = false): TaskView['card'] => ({
    sourceKind: 'Tracker',
    id: `c${position}`,
    number: `#${position}`,
    url: null,
    labels: [],
    position,
    urgent,
  });

  /** An open task with its own session, from `card` when it has one. */
  const withSession = (id: string, createdAt: number, card: TaskView['card'] = null) =>
    task({ id, createdAt, card, session: { id: `s-${id}`, startedWithPrompt: true } });

  const idsOf = (tasks: TaskView[], sessions: Record<string, SessionState>, lane: keyof ReturnType<typeof laneOrder>) =>
    laneOrder(tasks, sessions)[lane].map((t) => t.id);

  it('Needs you puts urgent cards first, then other cards by their place in the list, then tasks without a card by age', () => {
    const tasks = [
      withSession('loose-new', 30),
      withSession('listed', 50, cardAt(1)),
      withSession('urgent-second', 10, cardAt(5, true)),
      withSession('loose-old', 10),
      withSession('urgent-first', 60, cardAt(2, true)),
    ];
    const sessions = Object.fromEntries(tasks.map((t) => [t.session!.id, state('blocked', { kind: 'question' })]));
    expect(idsOf(tasks, sessions, 'needs-you')).toEqual([
      'urgent-first',
      'urgent-second',
      'listed',
      'loose-old',
      'loose-new',
    ]);
  });

  it('Needs you follows the list as it is now, and a card no longer on it goes after, by where it was', () => {
    // Saved as each task started: a at 5, b at 0 and urgent, c at 1. Since then the list became c5, c0, c1, with c1
    // now urgent and c0 no longer; the last task's card has left the list.
    const tasks = [
      withSession('a', 10, cardAt(5)),
      withSession('b', 20, cardAt(0, true)),
      withSession('c', 30, cardAt(1)),
      withSession('gone', 5, { ...cardAt(0)!, id: 'gone-card' }),
    ];
    const sessions = Object.fromEntries(tasks.map((t) => [t.session!.id, state('done')]));
    const listed = [
      { id: 'c5', urgent: false },
      { id: 'c0', urgent: false },
      { id: 'c1', urgent: true },
    ];
    expect(laneOrder(tasks, sessions, listed)['needs-you'].map((t) => t.id)).toEqual(['c', 'a', 'b', 'gone']);
  });

  it('ranks a task by its card when the ids differ only by the ARI prefix', () => {
    const ari = (n: number) => ({ ...cardAt(9)!, id: `ari:cloud:trello::card/workspace/60c1/c${n}` });
    const tasks = [withSession('a', 10, ari(1)), withSession('b', 20, ari(0))];
    const sessions = Object.fromEntries(tasks.map((t) => [t.session!.id, state('done')]));
    const listed = [{ id: 'c0', urgent: false }, { id: 'c1', urgent: false }];
    expect(laneOrder(tasks, sessions, listed)['needs-you'].map((t) => t.id)).toEqual(['b', 'a']);
  });

  it('cards at the same place in the list go by age', () => {
    const tasks = [withSession('newer', 20, cardAt(3)), withSession('older', 5, cardAt(3))];
    const sessions = { 's-newer': state('done'), 's-older': state('done') };
    expect(idsOf(tasks, sessions, 'needs-you')).toEqual(['older', 'newer']);
  });

  it('Working and Paused keep their order whatever the cards', () => {
    const tasks = [
      withSession('w-urgent', 20, cardAt(0, true)),
      withSession('w-plain', 10, cardAt(9)),
      closedTask({ id: 'c-old', createdAt: 10, card: cardAt(0, true) }),
      closedTask({ id: 'c-new', createdAt: 30, card: cardAt(5) }),
    ];
    const sessions = { 's-w-urgent': state('working'), 's-w-plain': state('working') };
    expect(idsOf(tasks, sessions, 'working')).toEqual(['w-plain', 'w-urgent']);
    expect(idsOf(tasks, sessions, 'paused')).toEqual(['c-new', 'c-old']);
  });

  it('laneOrder puts closed tasks in paused and leaves out tasks that are put back, finished or discarded', () => {
    const tasks = [
      closedTask({ id: 'paused' }),
      closedTask({ id: 'put-back', place: 'putBack' }),
      closedTask({ id: 'finished', place: 'finished', endedAt: 9 }),
      closedTask({ id: 'discarded', place: 'discarded', endedAt: 9 }),
      // Off the board whatever its session says.
      { ...withSession('gone-running', 1), place: 'finished' as const },
    ];
    const order = laneOrder(tasks, { 's-gone-running': state('done') });
    expect(order.paused.map((t) => t.id)).toEqual(['paused']);
    expect(order['needs-you']).toEqual([]);
    expect(order.working).toEqual([]);
  });
});

describe('nextNeedsYou', () => {
  it('nextNeedsYou cycles the queue and starts at its end when nothing in it is selected', () => {
    const queue = ['a', 'b', 'c'];
    expect(nextNeedsYou(queue, 'a', 1)).toBe('b');
    expect(nextNeedsYou(queue, 'c', 1)).toBe('a');
    expect(nextNeedsYou(queue, 'a', -1)).toBe('c');
    expect(nextNeedsYou(queue, null, 1)).toBe('a');
    expect(nextNeedsYou(queue, 'x', 1)).toBe('a');
    expect(nextNeedsYou(queue, null, -1)).toBe('c');
    expect(nextNeedsYou(['a'], 'a', 1)).toBe('a');
    expect(nextNeedsYou([], null, 1)).toBeNull();
  });
});
