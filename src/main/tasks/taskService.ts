import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { AGENT_NAMES, isEnded, MIN_AGENT_VERSION, type AgentName, type CardGitStatus, type ChangedFile, type DiffRequest, type DiffResult, type DiffScope, type ModelChoice, type DiscardPreview, type GitActions, type ProgramState, type ProgramStatus, type StartCheck, type TaskAttachment, type TaskCardRef, type TaskCommit, type TaskGitState, type TaskPlace, type TaskView } from '../../shared/types';
import { sameCard } from '../../shared/cardKey';
import { ADAPTERS } from '../agents/adapters';
import type { LaunchArgs, ModelPick, TaskMcp, TrustStep } from '../agents/agent';
import { FolderLeftError, type GitQueries } from '../git';
import { clearImages } from '../images/imageLog';
import type { AgentsInUse } from '../setup/agentsInUse';
import type { SessionExit } from '../pty/sessionHost';
import { fitsWindowsCommandLine } from '../pty/windowsCommandLine';
import { reviewPaste } from './reviewPaste';
import { continuePrompt, inTurn, putBackPrompt, resumePromptFor, TurnTracker } from './carryOn';
import { MANAGER_SLUG, sessionName, slugify, uniqueSlug, WINDOWS_RESERVED_NAMES } from './naming';
import { runSync } from '../todo/syncRun';
import { cardBrief, openingPrompt } from './openingPrompt';
import { cleanName, NAMING_DIR, NAMING_TIMEOUT_MS, namingPrompt } from './taskNaming';
import type { TaskRecord, TaskRecords } from './taskStore';

/** How a card's problem line starts when git left a worktree's folder half removed. */
const FOLDER_LEFT = 'Delete the folder git left behind, then Discard:';

/** How often each open project checks its tasks for ones with nothing to lose, besides at each session's end. */
export const FINISH_CHECK_MS = 3 * 60_000;

/** How long a paused task with no work of its own stays on the board, for a Reopen or a Put back, before a round discards it. */
export const EMPTY_DISCARD_MS = 60 * 60_000;

/** Where a task with no session is, as the manager is told it. */
const WHERE: Record<TaskPlace | 'board', string> = { board: 'paused', putBack: 'put back', finished: 'finished', discarded: 'discarded' };

/** What a session in a turn is doing, as the manager is told it; any other session whose turn is not over is starting. */
const IN_TURN: Partial<Record<ProgramState, string>> = { working: 'working', blocked: "waiting for the owner's answer" };

/** How long a review's Enter follows its paste: Claude Code can take a CR read with the paste as part of it. */
export const REVIEW_ENTER_MS = 100;

/** How long a reopen, a Continue or a put back waits for the agent's model list before it runs on the task's pick. */
const MODEL_CHECK_MS = 5000;
/** How many tasks' git the cards' status reads at once. */
const CARD_GIT_READS = 4;

/** The model and effort the task was started on. */
const pickOf = (task: TaskRecord): ModelPick => ({ model: task.model, effort: task.effort });

export interface TaskServiceDeps {
  projectDir: string;
  dataDir: string;
  /** Every project's tasks, shared with the other open projects' services. */
  records: TaskRecords;
  /** The agents found at start, shared with the other open projects' services: asked at each start and reopen. */
  agents: Pick<AgentsInUse, 'bin' | 'defaultAgent' | 'ticked' | 'codexClaudeMdNote' | 'taskModelChoices' | 'setting' | 'gitSettings'>;
  /** What Claude Code's SessionStart hook runs: a real program path; null when no node was found. */
  nodeBin: string | null;
  /** The environment sessions start in, which a launch's own is laid over. */
  env: Record<string, string>;
  /**
   * Windows caps a command line, so a task's long description goes to a file there; and it reserves
   * names a task's folder can't take.
   */
  platform: NodeJS.Platform;
  git: GitQueries;
  kill(sessionId: string): void;
  /** Types into a running session's terminal, as the owner's keys do. */
  write(sessionId: string, data: string): void;
  /** What a running session last reported, as the session host keeps it. */
  status(sessionId: string): ProgramStatus | null;
  /** Opens a file of a worktree in the owner's editor at `line`; rejects with a sentence the diff window shows. */
  openFile(worktree: string, path: string, line: number | null): Promise<void>;
  onChange(tasks: TaskView[]): void;
  /** A task has moved to Discarded, by hand or by a round. */
  onDiscarded(task: TaskView): void;
  /** Mainframe's server for a task's card tools, with the task's own token; null for a task that has none (no Trello card). Asked at each launch. */
  cardTools?(task: { id: string; card: TaskCardRef | null }): TaskMcp | null;
  newId?: () => string;
  now?: () => number;
  warn?: (msg: string) => void;
  /** Runs a naming run; tests hand a fake. */
  runSync?: typeof runSync;
}

/** A task as the manager sees it: the raw OSC 7501 state of its session, not the board's lane. */
export interface SessionReport {
  taskId: string;
  title: string;
  branch: string;
  worktreePath: string;
  claudeSessionId: string;
  createdAt: number;
  closedAt: number | null;
  /** Where the task is; null on the board. */
  place: TaskPlace | null;
  /** When it went to its place; null on the board. */
  endedAt: number | null;
  running: boolean;
  /** What its running session last reported; null before the first report, after a clear, and when none runs. */
  state: ProgramState | null;
  /** The `msg` of that report; null when it had none. */
  msg: string | null;
  /** A running task the last round found had nothing to lose. */
  merged: boolean;
  /** As TaskView's. */
  asks: boolean | null;
  /** The card the task was started from; null for a task that has none. */
  card: Pick<TaskCardRef, 'number' | 'url'> | null;
  /** What kind of id `claudeSessionId` is. */
  agent: AgentName;
}

/** How a session is launched; `env` is laid over the session host's own. */
interface LaunchSpec extends LaunchArgs {
  cwd: string;
}

/** One agent process of a task, held with its launch spec until it exits. */
interface Session {
  id: string;
  taskId: string;
  launch: LaunchSpec;
  startedWithPrompt: boolean;
  /** It was launched with a carry-on prompt still owed. */
  resumePending: boolean;
  turn: TurnTracker;
  /** It has reported a state. */
  reported?: boolean;
  /** The agent's trust step, run after `retry` ended at once, perhaps refused in a folder the agent hasn't trusted yet; `retry` runs again after a yes. */
  trust?: { retry: SessionStart; accepted(): boolean };
  /** It runs again after a trust step's yes, so no second step follows it. */
  trustAsked?: boolean;
  /** A Continue's, whose agent makes the fresh worktree as it starts. */
  continued?: boolean;
  /** Its task's worktree folder was there at one of its reports or at its end: the session got as far as making it. */
  worktreeSeen?: boolean;
  /**
   * Put back's session: closed once its turn ends, on done, or on idle once it has worked. A question or a permission
   * prompt waits for the owner's answer; an error gives Put back up, and it goes on as any task's session.
   */
  putBack?: {
    /** It has reported working: an idle from before its turn began does not end it. */
    worked: boolean;
    /** Settles Put back's wait: true once the session exits, false when an error gave it up. */
    settle(done: boolean): void;
  };
}

/** What a session is started from. */
type SessionStart = Pick<Session, 'taskId' | 'launch' | 'startedWithPrompt' | 'resumePending' | 'continued' | 'trust' | 'trustAsked' | 'putBack'>;

/** Why a task whose trust step was not answered yes is paused. */
const trustRefused = (agent: AgentName) => `${AGENT_NAMES[agent]} wasn't allowed to work in this folder, so the task didn't start. Reopen asks again.`;

/** What a task starts from: New Task's fields, or a card. */
type StartRequest = {
  title: string;
  description: string;
  noQuestions: boolean;
  card?: TaskCardRef;
  agent?: AgentName;
  model?: string;
  effort?: string;
  attachments?: TaskAttachment[];
  /** Started from New Task's one box: a naming run gives it a short title. */
  nameIt?: boolean;
};

export class TaskService {
  private readonly newId: () => string;
  private readonly now: () => number;
  private readonly warn: (msg: string) => void;
  private readonly sessions = new Map<string, Session>();
  /** The task of every session this run has started, kept past its exit: a stopped terminal still shows its images. */
  private readonly sessionTasks = new Map<string, string>();
  /** Tasks a reopen or Continue is adding the worktree of: a reopen meanwhile would start a second session. */
  private readonly launching = new Set<string>();
  /** Tasks start has recorded but not yet given a session: off the board and the manager's list until then. */
  private readonly starting = new Set<string>();
  /** The stop of each naming run under way, by task. */
  private readonly naming = new Map<string, () => void>();
  /** Running tasks the last round found had nothing to lose, each with TaskView's `asks`. */
  private readonly merged = new Map<string, boolean | null>();
  /** Why Put back, or a removal of the worktree, failed for a task, until a reopen or a move clears it. */
  private readonly problems = new Map<string, string>();
  /** Tasks whose worktree and branch a round is removing: a reopen meanwhile would start a session in what goes. */
  private readonly removing = new Set<string>();
  /** Tasks a Put back is under way for, from its session to the sync after it. */
  private readonly puttingBack = new Set<string>();
  /**
   * Continued tasks whose session ended before their worktree was made: the old record says the conversation began and
   * branch and folder are missing, which is not finished work. The round leaves them until a session's end finds the
   * worktree.
   */
  private readonly unmade = new Set<string>();
  /** The check round running, and the one queued after it. */
  private round: Promise<void> | null = null;
  private nextRound: Promise<void> | null = null;
  private quitting = false;

  constructor(private readonly deps: TaskServiceDeps) {
    this.newId = deps.newId ?? randomUUID;
    this.now = deps.now ?? Date.now;
    this.warn = deps.warn ?? console.warn;
  }

  list(): TaskView[] {
    return this.shown().map((task) => this.view(task));
  }

  /** Every task of the project, oldest first, with what its session last reported. */
  reports(): SessionReport[] {
    return this.shown().map((task) => {
      const running = this.sessionOf(task.id);
      const status = running ? this.deps.status(running.id) : null;
      return {
        taskId: task.id,
        title: task.title,
        branch: task.branch,
        worktreePath: task.worktreePath,
        claudeSessionId: task.claudeSessionId,
        createdAt: task.createdAt,
        closedAt: task.closedAt,
        place: task.place ?? null,
        endedAt: task.endedAt ?? null,
        running: running !== undefined,
        state: status?.state ?? null,
        msg: status?.msg ?? null,
        merged: this.merged.has(task.id),
        asks: this.merged.get(task.id) ?? null,
        card: task.card ? { number: task.card.number, url: task.card.url } : null,
        agent: agentOf(task),
      };
    });
  }

  startCheck(): Promise<StartCheck | null> {
    return this.deps.git.startCheck(this.deps.projectDir);
  }

  codexClaudeMdNote(): Promise<string | null> {
    return this.deps.agents.codexClaudeMdNote(this.deps.projectDir);
  }

  /** `attachments`: files to hand the session with its brief, each copied into the task's folder under its `name`. */
  async start(req: StartRequest): Promise<TaskView> {
    const id = this.newId();
    try {
      return await this.begin(id, req);
    } catch (err) {
      // A start that failed before its task was recorded leaves no folder, nor the files copied into it. The error
      // shown is still the start's, whether that folder goes or not.
      if (!this.deps.records.all.some((t) => t.id === id)) {
        await rm(this.taskDir(id), { recursive: true, force: true }).catch((rmErr: unknown) =>
          this.warn(`Could not remove ${this.taskDir(id)} (${message(rmErr)})`),
        );
      }
      throw err;
    }
  }

  private async begin(id: string, req: StartRequest): Promise<TaskView> {
    const title = req.title.trim();
    if (!title) throw new Error('A task needs a title');
    // Without one, the default: that covers the tasks the manager starts and those started from a Todo card.
    const agent = req.agent ?? this.deps.agents.defaultAgent();
    const adapter = ADAPTERS[agent];
    const bin = this.binOf(agent);
    if (!this.deps.agents.ticked().includes(agent)) throw new Error(`${AGENT_NAMES[agent]} is turned off in Settings`);
    // Asked before the files are copied too, so a start that can't go ahead doesn't wait for them first.
    this.refuseTakenCard(req.card, title);
    // Copied before the slug is picked, as a big file takes a while and what follows the pick must stay synchronous.
    const attachments = req.attachments?.length ? await this.attach(id, req.attachments) : undefined;

    // Everything after this await is synchronous, so two starts at once cannot pick the same slug, or both take the same card.
    const branchSlugs = await this.deps.git.worktreeBranchNames(this.deps.projectDir);
    // Quit (or the project's close) has saved and ended the sessions; one started now would outlive them.
    if (this.quitting) throw new Error('Mainframe is quitting, so the task was not started');
    this.refuseTakenCard(req.card, title);
    // Lowercased, as slugs are: the Mac's file system and git's loose refs ignore case.
    const taken = new Set(
      [MANAGER_SLUG, ...this.mine().map((t) => t.slug), ...branchSlugs, ...this.worktreeFolders()].map((s) => s.toLowerCase()),
    );
    // The slug names the task's folder, which can't take a name Windows reserves.
    if (this.deps.platform === 'win32') for (const name of WINDOWS_RESERVED_NAMES) taken.add(name);
    const slug = uniqueSlug(slugify(title), taken);

    const task: TaskRecord = {
      id,
      projectDir: this.deps.projectDir,
      title,
      description: req.description,
      slug,
      name: sessionName(this.deps.projectDir, slug),
      claudeSessionId: adapter.newSessionId(this.newId),
      worktreePath: join(this.deps.projectDir, adapter.worktreesDir, slug),
      branch: `worktree-${slug}`,
      createdAt: this.now(),
      closedAt: null,
      open: true,
      noQuestions: req.noQuestions,
      ...(req.card && { card: req.card }),
      agent,
      // A blank pick is none: the agent's default.
      ...(req.model?.trim() && { model: req.model.trim() }),
      ...(req.effort?.trim() && { effort: req.effort.trim() }),
      ...(attachments && { attachments }),
    };

    if (!adapter.mainframeAddsWorktree) {
      // The agent makes the task's worktree as it starts.
      const launch = this.startLaunch(task, bin);
      this.deps.records.all.push(task);
      this.addSession({ taskId: task.id, launch: { ...launch, cwd: this.deps.projectDir }, startedWithPrompt: true, resumePending: false });
    } else {
      // Recorded before git runs, so a start meanwhile takes another slug; shown and saved only once the worktree is there.
      this.deps.records.all.push(task);
      this.starting.add(task.id);
      try {
        await this.addWorktree(task, true);
      } catch (err) {
        this.deps.records.all.splice(this.deps.records.all.indexOf(task), 1);
        // Another project may have saved it meanwhile.
        this.commit();
        throw err;
      } finally {
        this.starting.delete(task.id);
      }
      // The project closed, or the app began to quit, while git ran: the task is kept, open, and begins at the next open.
      if (!this.quitting) {
        const launch = this.startLaunch(task, bin);
        this.addSession({ taskId: task.id, launch: { ...launch, cwd: task.worktreePath }, startedWithPrompt: true, resumePending: false });
      }
    }
    this.commit();
    if (req.nameIt && !this.quitting) void this.nameTask(task);
    return this.view(task);
  }

  /**
   * Names a task started from New Task with a short headless run of its agent, in the background. The answer becomes
   * its title, unless it was discarded or Mainframe began to quit meanwhile; a run that fails leaves the title.
   */
  private async nameTask(task: TaskRecord): Promise<void> {
    const agent = agentOf(task);
    const { naming } = ADAPTERS[agent];
    const bin = this.binOf(agent);
    const dir = join(this.taskDir(task.id), NAMING_DIR);
    const { env } = this.deps;
    try {
      mkdirSync(dir, { recursive: true });
      const spec = await naming.prepare({ bin, dir, env, setting: this.deps.agents.setting(agent) });
      if (!spec || this.quitting) return;
      // The box's whole text is the description.
      const input = namingPrompt(task.description);
      const run = (this.deps.runSync ?? runSync)({ ...spec, input, timeoutMs: NAMING_TIMEOUT_MS, platform: this.deps.platform });
      this.naming.set(task.id, run.cancel);
      let stdout: string;
      try {
        stdout = await run.done;
      } catch (err) {
        // A stopped run may have saved something already (OpenCode's session), which what it printed names.
        const printed = (err as { stdout?: unknown }).stdout;
        if (typeof printed === 'string') naming.afterRun?.({ bin, dir, env, stdout: printed });
        throw err;
      } finally {
        this.naming.delete(task.id);
      }
      naming.afterRun?.({ bin, dir, env, stdout });
      if (this.quitting || task.place === 'discarded') return;
      const name = cleanName(naming.readAnswer(stdout));
      if (name === null) throw new Error('it answered no name');
      task.title = name;
      this.commit();
    } catch (err) {
      // Quit stopped it.
      if (!this.quitting) this.warn(`Could not name the task ${task.title} (${message(err)})`);
    }
  }

  /** A card has one task for good, a discarded one aside: a closed one is reopened, never started again. */
  private refuseTakenCard(card: TaskCardRef | undefined, title: string): void {
    if (!card) return;
    const other = this.taskOfCard(card.id);
    const name = card.number ?? title;
    if (other?.open) throw new Error(`${name} is already open as the task "${other.title}"`);
    if (other) throw new Error(`${name} already has the task "${other.title}"; reopen it instead`);
  }

  async reopen(taskId: string): Promise<TaskView> {
    const task = this.find(taskId);
    if (!this.reopenable(task)) return this.view(task);
    const removed = await this.removedItsOwn(task);
    // Asked again: the task may have moved, or the project closed or the app begun to quit, while git ran.
    if (!this.reopenable(task)) return this.view(task);
    if (removed) {
      task.open = false;
      task.closedAt = this.now();
      this.moveOff(task, 'finished');
      return this.view(task);
    }
    let pick = pickOf(task);
    if (this.checksModel(task)) {
      pick = await this.listedPick(task);
      // Asked again: the task may have moved, or another reopen started it, while the agent listed its models.
      if (!this.reopenable(task)) return this.view(task);
    }
    const agent = agentOf(task);
    const adapter = ADAPTERS[agent];
    if (adapter.mainframeAddsWorktree) return this.reopenInWorktree(task, pick);

    const bin = this.binOf(agent);
    const recorded = adapter.recordedSession(this.taskDir(task.id));
    const prompt = recorded === null ? undefined : resumePromptFor(task);
    const carryOn = prompt !== undefined;
    let launch: LaunchArgs;
    if (recorded) {
      task.claudeSessionId = recorded;
      launch = this.reopenLaunch(task, bin, prompt, pick);
    } else {
      // The agent never recorded the conversation: it was missing, or quit before the conversation began, so
      // there is none to resume. This starts it as the first launch would have.
      task.claudeSessionId = adapter.newSessionId(this.newId);
      launch = this.startLaunch(task, bin, { pick });
    }
    return this.relaunch(task, { ...launch, cwd: this.deps.projectDir }, { startedWithPrompt: !recorded || carryOn, resumePending: carryOn });
  }

  /**
   * Brings a finished or discarded task back to the board, in a fresh worktree on its branch name made from the base,
   * which has any of its work that was merged. Its chat is resumed with a word on where it now runs; one the agent
   * no longer has is started again with the opening prompt. A put-back task is reopened.
   */
  async continueTask(taskId: string): Promise<TaskView> {
    const task = this.find(taskId);
    if (task.place === undefined) throw new Error(`Task ${task.title} is on the board; reopen it instead`);
    if (task.place === 'putBack') return this.reopen(taskId);
    if (!this.continuable(task)) return this.view(task);
    let pick = pickOf(task);
    if (this.checksModel(task)) {
      pick = await this.listedPick(task);
      // Asked again: another Continue, or a task started afresh on its card, may have come while the agent listed its models.
      if (!this.continuable(task)) return this.view(task);
    }
    const agent = agentOf(task);
    const adapter = ADAPTERS[agent];
    const prompt = continuePrompt(task.branch);
    if (adapter.mainframeAddsWorktree) return this.reopenInWorktree(task, pick, prompt);

    const bin = this.binOf(agent);
    const dir = this.taskDir(task.id);
    if (adapter.chatKept(dir)) {
      // A kept chat is a recorded one.
      task.claudeSessionId = adapter.recordedSession(dir)!;
      return this.relaunch(task, { ...this.reopenLaunch(task, bin, prompt, pick), cwd: this.deps.projectDir }, { startedWithPrompt: true, resumePending: true, continued: true });
    }
    // The agent deleted the chat: a new one, which the agent's own flag starts in the fresh worktree. The old record
    // goes, or an exit before the new one is recorded would bring back the id of the chat that is gone.
    adapter.forgetChat(dir);
    task.claudeSessionId = adapter.newSessionId(this.newId);
    const launch = this.startLaunch(task, bin, { continuing: true, pick });
    return this.relaunch(task, { ...launch, cwd: this.deps.projectDir }, { startedWithPrompt: true, resumePending: false, continued: true });
  }

  /**
   * Has a paused task's own agent move its card back to the to-do list: its chat is resumed with the put-back prompt,
   * and closed once that turn is over; a question or a permission prompt on the way waits for the owner's answer.
   * Resolves true when the session exits, and at once when no session starts, as for a task whose conversation never
   * began, which never took its card. Resolves false when the session errs: it then stays on the board as any task
   * does, and Put back is given up.
   */
  async putBackCard(taskId: string): Promise<boolean> {
    const task = this.find(taskId);
    if (task.place !== undefined) throw new Error(`Task ${task.title} is not paused on the board, so it cannot be put back`);
    if (!this.pausedOnBoard(task)) throw new Error(`Close ${task.title} before putting it back`);
    if (!this.began(task)) return true;
    let pick = pickOf(task);
    if (this.checksModel(task)) {
      pick = await this.listedPick(task);
      // Asked again: the task may have started, or the app begun to quit, while the agent listed its models.
      if (!this.pausedOnBoard(task)) throw new Error(`Close ${task.title} before putting it back`);
    }
    const agent = agentOf(task);
    const adapter = ADAPTERS[agent];
    const prompt = putBackPrompt(adapter.instructions);
    let view: TaskView;
    if (adapter.mainframeAddsWorktree) {
      view = await this.reopenInWorktree(task, pick, prompt, { owed: false });
    } else {
      // A conversation that began is a recorded one.
      task.claudeSessionId = adapter.recordedSession(this.taskDir(task.id))!;
      const launch = this.reopenLaunch(task, this.binOf(agent), prompt, pick);
      // The put-back prompt is not owed: a launch that dies before it works leaves no carry-on prompt for a Reopen.
      view = this.relaunch(task, { ...launch, cwd: this.deps.projectDir }, { startedWithPrompt: true, resumePending: false });
    }
    const session = view.session && this.sessions.get(view.session.id);
    if (!session) return true;
    return new Promise((resolve) => (session.putBack = { worked: false, settle: resolve }));
  }

  /**
   * Runs Put back's `run` with the task marked as being put back: the view shows it, and Reopen, Discard, a second Put
   * back and the round leave the task alone until the run ends, however it ends.
   */
  async whilePuttingBack<T>(taskId: string, run: () => Promise<T>): Promise<T> {
    const task = this.find(taskId);
    this.refuseWhilePuttingBack(task);
    this.puttingBack.add(task.id);
    this.deps.onChange(this.list());
    try {
      return await run();
    } finally {
      this.puttingBack.delete(task.id);
      this.deps.onChange(this.list());
    }
  }

  /**
   * Whether a reopen would launch: a finished or discarded task has no worktree or branch (Continue brings it back), and
   * a busy one is left as it is. Throws while the task is being put back.
   */
  private reopenable(task: TaskRecord): boolean {
    this.refuseWhilePuttingBack(task);
    return !isEnded(task.place) && !this.busy(task);
  }

  private refuseWhilePuttingBack(task: TaskRecord): void {
    if (this.puttingBack.has(task.id)) throw new Error(`${task.title} is being put back`);
  }

  /**
   * Takes a paused task off the board, onto the to-do list; true when it moved. One that moved meanwhile, or runs again,
   * stays where it is.
   */
  markPutBack(taskId: string): boolean {
    const task = this.find(taskId);
    if (!this.pausedOnBoard(task)) return false;
    task.place = 'putBack';
    this.problems.delete(task.id);
    this.commit();
    return true;
  }

  /**
   * Brings a put-back task back to Paused on the board, or keeps one there, with Put back's failure line or none. A
   * finished or discarded task, or one a round is removing (it is about to finish), stays where it is.
   */
  returnToBoard(taskId: string, problem?: string): void {
    const task = this.mine().find((t) => t.id === taskId);
    if (!task || isEnded(task.place) || this.removing.has(task.id)) return;
    delete task.place;
    if (problem === undefined) this.problems.delete(task.id);
    else this.problems.set(task.id, problem);
    this.commit();
  }

  /** Says on a task's card, wherever it is, what went wrong outside its session. A task that is gone has none. */
  noteProblem(taskId: string, problem: string): void {
    if (!this.mine().some((t) => t.id === taskId)) return;
    this.problems.set(taskId, problem);
    this.deps.onChange(this.list());
  }

  /**
   * A session runs, or is on its way, for the task, or a round is removing its worktree, or the project is closing or
   * the app quitting: a reopen then leaves the task as recorded, to carry on when the project next opens.
   */
  private busy(task: TaskRecord): boolean {
    return this.sessionOf(task.id) !== undefined || this.worktreeChanging(task) || this.quitting;
  }

  /** Git is adding the task's worktree for a start, a reopen or a Continue, or a round or a Discard is removing it. */
  private worktreeChanging(task: TaskRecord): boolean {
    return this.starting.has(task.id) || this.launching.has(task.id) || this.removing.has(task.id);
  }

  /**
   * On the board and closed, with nothing under way for it. An open task with no session is one restore has yet to bring
   * back: still running, as far as the owner is concerned.
   */
  private pausedOnBoard(task: TaskRecord): boolean {
    return task.place === undefined && !task.open && !this.busy(task);
  }

  /**
   * Whether the finished or discarded task can be continued now: not while something is under way for it (it stays
   * finished until its session starts, so no round checks it while git adds its worktree). Throws when its card has
   * another task: a card has at most one that isn't discarded, and one started afresh since keeps the card.
   */
  private continuable(task: TaskRecord): boolean {
    const card = task.card;
    const other = task.place === 'discarded' && card ? this.taskOfCard(card.id) : undefined;
    if (other) throw new Error(`${card!.number ?? task.title} already has the task "${other.title}"; continue that one instead`);
    return task.place !== undefined && !this.busy(task);
  }

  /** Whether a task has the card, discarded ones aside; also one whose start is still adding its worktree, which `list` leaves out. */
  hasTaskFor(cardId: string): boolean {
    return this.taskOfCard(cardId) !== undefined;
  }

  /** The project's task for the card: a card has at most one that isn't discarded. */
  private taskOfCard(cardId: string): TaskRecord | undefined {
    return this.mine().find((t) => t.card && sameCard(t.card.id, cardId) && t.place !== 'discarded');
  }

  /**
   * Its session removed its worktree and branch, done with them: a launch would only make them again, empty. Marked as
   * launching while git runs, so no second reopen starts it and no round checks it meanwhile. A git that fails proves
   * nothing, and the task launches as before.
   */
  private async removedItsOwn(task: TaskRecord): Promise<boolean> {
    // One whose conversation never began, or whose session ended before making its worktree, had none to remove.
    if (!this.began(task) || existsSync(task.worktreePath) || this.unmade.has(task.id)) return false;
    this.launching.add(task.id);
    try {
      return (await this.nothingToLose(task).catch(() => null))?.branch === 'gone';
    } finally {
      this.launching.delete(task.id);
    }
  }

  /** Its conversation began, as its agent knows it. */
  private began(task: TaskRecord): boolean {
    return ADAPTERS[agentOf(task)].began(this.taskDir(task.id), task);
  }

  /** Moves a task that ended off the board, to `place`. */
  private moveOff(task: TaskRecord, place: 'finished' | 'discarded'): void {
    task.place = place;
    task.endedAt = this.now();
    this.problems.delete(task.id);
    this.commit();
    if (place === 'discarded') this.deps.onDiscarded(this.view(task));
  }

  private async addWorktree(task: TaskRecord, create: boolean): Promise<void> {
    this.hideWorktreesFolder(task);
    await this.deps.git.addWorktree(this.deps.projectDir, task.worktreePath, task.branch, { create });
  }

  /** Removes the worktree a reopen just added, unforced, and its branch when the reopen made it; a failure only warns. */
  private async removeAdded(task: TaskRecord, branchMade: boolean): Promise<void> {
    try {
      await this.deps.git.removeWorktree(this.deps.projectDir, task.worktreePath, { force: false });
      if (branchMade) await this.deps.git.deleteBranch(this.deps.projectDir, task.branch);
    } catch (err) {
      this.warn(`Could not remove the worktree just added for task ${task.id} (${task.slug}): ${message(err)}`);
    }
  }

  /**
   * Gives the folder that holds the task's worktree a `.gitignore` of `*`, so git ignores everything in it, the
   * file too, and the folder never shows in git status. One that is there is left as it is; a failure only warns.
   */
  private hideWorktreesFolder(task: TaskRecord): void {
    const folder = dirname(task.worktreePath);
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, '.gitignore'), '*\n', { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return;
      this.warn(`Could not hide ${folder} from git status: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Resumes the session Mainframe started, in the task's worktree, with `prompt`, or starts it again with the opening
   * prompt when its conversation never began. A missing worktree folder is added back from its branch, or on a new
   * branch from the base when the branch is gone too. Marked as launching while git runs, so no round removes the task
   * and no second reopen starts it meanwhile. `pick` is the model it runs on.
   */
  private async reopenInWorktree(task: TaskRecord, pick: ModelPick, prompt = resumePromptFor(task), { owed = true } = {}): Promise<TaskView> {
    const bin = this.binOf(agentOf(task));
    if (!existsSync(task.worktreePath)) {
      const place = task.place;
      this.launching.add(task.id);
      try {
        const create = !(await this.deps.git.branchExists(this.deps.projectDir, task.branch));
        // The task may have moved, or the project closed or the app begun to quit, while git ran.
        if (task.place !== place || this.quitting) return this.view(task);
        await this.addWorktree(task, create);
        if (task.place !== place || this.quitting) {
          // A task that moved, or a Continue's that stays finished, has no session to use it: what was made goes.
          await this.removeAdded(task, create);
          return this.view(task);
        }
      } finally {
        this.launching.delete(task.id);
      }
    }
    const cwd = task.worktreePath;
    if (!task.began) {
      // The agent never took the brief: it failed to start, was quit before its first turn, or Mainframe quit first.
      return this.relaunch(task, { ...this.startLaunch(task, bin, { pick }), cwd }, { startedWithPrompt: true, resumePending: false });
    }
    const carryOn = prompt !== undefined;
    const launch = this.reopenLaunch(task, bin, prompt, pick);
    return this.relaunch(task, { ...launch, cwd }, { startedWithPrompt: carryOn, resumePending: carryOn && owed });
  }

  /**
   * The task has a picked model or effort to check before a reopen, a Continue or a put back. Claude Code's picks are
   * aliases, which never retire. Checked first, so a task with nothing to check reopens without waiting.
   */
  private checksModel(task: TaskRecord): boolean {
    return (task.model !== undefined || task.effort !== undefined) && agentOf(task) !== 'claude';
  }

  /**
   * The pick this launch runs on: the task's, less a model its agent no longer lists (with its effort) or an effort the
   * model, or with no model the agent's default, no longer offers, each with a warning. The task keeps its pick, which applies again once it is listed again. A
   * list that fails, takes longer than MODEL_CHECK_MS, or lists nothing, keeps the pick.
   */
  private async listedPick(task: TaskRecord): Promise<ModelPick> {
    const agent = agentOf(task);
    const pick = pickOf(task);
    let timer: NodeJS.Timeout | undefined;
    let models: ModelChoice[];
    let defaultEfforts: string[];
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no list after ${MODEL_CHECK_MS / 1000} s`)), MODEL_CHECK_MS);
      });
      ({ models, defaultEfforts } = await Promise.race([this.deps.agents.taskModelChoices(agent), late]));
    } catch (err) {
      this.warn(`Could not check ${AGENT_NAMES[agent]}'s ${pick.model === undefined ? `effort ${pick.effort}` : `model ${pick.model}`} for the task ${task.title} (${message(err)}); it runs on it.`);
      return pick;
    } finally {
      clearTimeout(timer);
    }
    if (models.length === 0) return pick;
    if (pick.model === undefined) {
      if (pick.effort === undefined || defaultEfforts.includes(pick.effort)) return pick;
      this.warn(`${AGENT_NAMES[agent]}'s default model no longer offers the effort ${pick.effort}, so the task ${task.title} runs on its default effort.`);
      return {};
    }
    const listed = models.find((m) => m.id === pick.model);
    if (!listed) {
      this.warn(`${AGENT_NAMES[agent]} no longer lists the model ${pick.model}, so the task ${task.title} runs on its default model.`);
      return {};
    }
    if (pick.effort !== undefined && !listed.efforts.includes(pick.effort)) {
      this.warn(`${AGENT_NAMES[agent]}'s model ${pick.model} no longer offers the effort ${pick.effort}, so the task ${task.title} runs on its default effort.`);
      return { model: pick.model };
    }
    return pick;
  }

  /** Runs the task's session, which puts it on the board. */
  private relaunch(task: TaskRecord, launch: LaunchSpec, o: { startedWithPrompt: boolean; resumePending: boolean; continued?: boolean }): TaskView {
    delete task.place;
    delete task.endedAt;
    this.problems.delete(task.id);
    task.open = true;
    task.closedAt = null;
    // Cleared here; a session whose resume prompt never takes sets it again as it ends. askAgain is
    // kept, so the prompt owed again is the same one.
    task.midTurn = false;
    this.addSession({ taskId: task.id, launch, ...o });
    this.commit();
    return this.view(task);
  }

  async restore(): Promise<void> {
    for (const task of this.mine().filter((t) => t.open)) {
      try {
        await this.reopen(task.id);
      } catch (err) {
        this.warn(`Could not reopen task ${task.id} (${task.slug}): ${err instanceof Error ? err.message : String(err)}`);
        // Left open it would be retried, and fail, at every start.
        if (!this.sessionOf(task.id)) {
          task.open = false;
          task.closedAt = this.now();
          this.commit();
        }
      }
    }
    await this.checkRound();
  }

  close(taskId: string): void {
    const running = this.sessionOf(taskId);
    if (!running) return;
    // Both set before the kill so a crash before the exit arrives does not bring the task back, or
    // lose where its turn was.
    this.markEnding(running);
    this.find(taskId).open = false;
    this.commit();
    this.deps.kill(running.id);
  }

  /**
   * Closes the task's session as `close` does, for the manager: only once its turn is over, as Mainframe finds it now
   * and not as a list read a moment ago said. Says what it closed; throws, with a sentence the manager passes on, when
   * the task has no session, is being put back, or its session is ending, in a turn or still starting.
   */
  closeWhenTurnOver(taskId: string): { title: string; msg: string | null; merged: boolean } {
    const task = this.find(taskId);
    this.refuseWhilePuttingBack(task);
    const running = this.sessionOf(taskId);
    if (!running) throw new Error(`${task.title} has no session running: it is ${WHERE[task.place ?? 'board']}.`);
    if (running.turn.ending) throw new Error(`${task.title}'s session is already closing.`);
    if (!running.turn.over(running.startedWithPrompt))
      throw new Error(`${task.title}'s session is ${this.turnWord(running)}; it can be closed once its turn is over.`);
    const status = this.deps.status(running.id);
    const closed = { title: task.title, msg: status?.msg ?? null, merged: this.merged.has(task.id) };
    this.close(taskId);
    return closed;
  }

  /**
   * Pastes the diff window's review into the task's session and presses Enter, only once its turn is over, so it never
   * lands in the middle of the agent's work. Throws, writing nothing, with a sentence the window shows.
   */
  sendReview(taskId: string, text: string): void {
    const task = this.find(taskId);
    if (!this.deps.agents.gitSettings().comments) throw new Error('Line comments are off in Settings');
    const running = this.sessionOf(taskId);
    if (!running) throw new Error(task.place === undefined ? 'Reopen the task first' : 'Continue the task first');
    this.refuseWhileWorking(taskId, 'send again');
    this.deps.write(running.id, reviewPaste(text));
    setTimeout(() => {
      // Not into a session closed meanwhile; and off the IPC call's path, a failed write is only logged.
      if (this.sessions.get(running.id)?.turn.ending !== false) return;
      try {
        this.deps.write(running.id, '\r');
      } catch (err) {
        console.warn(`[tasks] could not press Enter after a review in session ${running.id}`, err);
      }
    }, REVIEW_ENTER_MS);
  }

  /** What a session whose turn is not over is doing, as the manager and the diff window are told it. */
  private turnWord(session: Session): string {
    const status = this.deps.status(session.id);
    return (status && IN_TURN[status.state]) ?? 'still starting';
  }

  /** The sessions it runs: one per open task. */
  sessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  /** Where the session's task keeps the images its conversation received, running or not; null for a session of no task of this project. */
  imagesDir(sessionId: string): string | null {
    const taskId = this.sessionTasks.get(sessionId);
    return taskId === undefined ? null : this.imagesFolder(taskId);
  }

  launchSpec(sessionId: string): LaunchSpec {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session ${sessionId}`);
    return session.launch;
  }

  /** What the session's OSC 7501 reports say now, as they arrive; null once they are cleared. */
  noteStatus(sessionId: string, state: ProgramState | null): void {
    const session = this.sessions.get(sessionId);
    // What a trust step reports is not the task's turn.
    if (!session || session.trust) return;
    if (state !== null) session.reported = true;
    const wasOver = session.turn.over(session.startedWithPrompt);
    session.turn.note(state);
    const task = this.find(session.taskId);
    this.lookForWorktree(session, task);
    // New work may land on a merged branch: the card leaves Done until a round proves it again.
    if (inTurn(state) && this.merged.delete(task.id)) this.deps.onChange(this.list());
    if (ADAPTERS[agentOf(task)].tracksBegan && !task.began && inTurn(state)) {
      task.began = true;
      // Saved, not sent: nothing the window shows has changed.
      this.deps.records.save();
    }
    if (session.putBack && !session.turn.ending) {
      if (state === 'working') session.putBack.worked = true;
      if (state === 'error') {
        session.putBack.settle(false);
        delete session.putBack;
      } else if (state === 'done' || (state === 'idle' && session.putBack.worked)) {
        this.close(task.id);
      }
    } else if (!wasOver && session.turn.over(session.startedWithPrompt)) {
      // A turn's end is when a running task may have been merged: its card goes to Done without waiting for the timer.
      void this.checkRound();
    }
  }

  /** `exit` is the PTY's; a spawn that failed has none. */
  onSessionExit(sessionId: string, exit?: SessionExit): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    // Ended by itself, not closed by the owner nor by a quit.
    const byItself = exit !== undefined && !exit.signal && !session.turn.ending && !this.quitting;
    const next = byItself ? this.trustFollowUp(session, exit) : undefined;
    if (next) {
      this.addSession(next);
      this.commit();
      return;
    }
    if (!session.turn.ending) this.markEnding(session);
    const task = this.find(session.taskId);

    // An agent that records no conversation keeps the session Mainframe started.
    task.claudeSessionId = ADAPTERS[agentOf(task)].recordedSession(this.taskDir(task.id)) ?? task.claudeSessionId;
    // While quitting, the SIGHUPs end sessions that should run again at the next start.
    if (!(this.quitting && task.open)) {
      task.open = false;
      task.closedAt = this.now();
    }
    // The mark is for a running task; once closed, the round decides.
    this.merged.delete(task.id);
    this.lookForWorktree(session, task);
    if (session.worktreeSeen) {
      this.unmade.delete(task.id);
    } else if (session.continued || this.unmade.has(task.id)) {
      this.unmade.add(task.id);
      this.problems.set(task.id, 'The session ended before its worktree was made');
    }
    const refused = byItself && session.trust !== undefined;
    if (refused) this.problems.set(task.id, trustRefused(agentOf(task)));
    this.commit();
    session.putBack?.settle(!refused);
    // A task's exit is when it may have finished: Finish is Close.
    void this.checkRound();
  }

  /**
   * What runs after a session that ended by itself: its launch again once its trust step got a yes; the agent's trust
   * step after a launch that ended at once, non-zero, before reporting anything, saying the agent hasn't trusted the
   * folder yet, as Claude Code's `-w` does. Nothing after a step that got no yes, nor after a launch that a step went before.
   */
  private trustFollowUp(session: Session, { exitCode, output }: SessionExit): SessionStart | undefined {
    if (session.trust) return session.trust.accepted() ? { ...session.trust.retry, trustAsked: true } : undefined;
    const trust = ADAPTERS[agentOf(this.find(session.taskId))].trust;
    if (!trust || session.trustAsked || session.reported || exitCode === 0 || !trust.refused(output)) return undefined;
    const { taskId, launch, startedWithPrompt, resumePending, continued, putBack } = session;
    // As the launch it stands in for, so a refusal leaves the same prompt owed.
    const retry = { taskId, launch, startedWithPrompt, resumePending, continued, putBack };
    let step: TrustStep;
    try {
      step = trust.step({ bin: launch.argv[0], nodeBin: this.deps.nodeBin, dir: join(this.taskDir(taskId), 'trust') });
    } catch (err) {
      this.warn(`Could not ask whether the folder is trusted for task ${taskId} (${message(err)})`);
      return undefined;
    }
    return { ...retry, launch: { ...step.launch, cwd: this.deps.projectDir }, startedWithPrompt: false, trust: { retry, accepted: step.accepted } };
  }

  /**
   * Checks the project's tasks on the board or put back: a running one with nothing to lose is marked merged, a
   * paused one has its worktree and branch removed and moves to Finished, or to Discarded when its branch has no commits
   * of its own. One round at a time; a call while one runs queues one more after it, so a task that ended after the
   * running round passed it is checked. Never rejects.
   */
  checkRound(): Promise<void> {
    if (this.nextRound) return this.nextRound;
    if (this.round) {
      this.nextRound = this.round.then(() => {
        this.nextRound = null;
        return this.runRound();
      });
      return this.nextRound;
    }
    return this.runRound();
  }

  private runRound(): Promise<void> {
    const round = this.roundOnce()
      .catch((err: unknown) => this.warn(`The check round failed: ${message(err)}`))
      .finally(() => {
        if (this.round === round) this.round = null;
      });
    this.round = round;
    return round;
  }

  private async roundOnce(): Promise<void> {
    if (this.quitting) return;
    await this.deps.git.fetchBase(this.deps.projectDir);
    for (const task of this.mine().filter((t) => t.place === undefined || t.place === 'putBack')) {
      if (this.quitting) return;
      if (this.worktreeChanging(task) || this.puttingBack.has(task.id) || this.unmade.has(task.id)) continue;
      try {
        await this.checkTask(task);
      } catch (err) {
        this.warn(`Could not check task ${task.id} (${task.slug}): ${message(err)}`);
      }
    }
  }

  private async checkTask(task: TaskRecord): Promise<void> {
    // Where the round found it: a move meanwhile (Discard, Put back) is not overwritten.
    const place = task.place;
    const passed = (await this.nothingToLose(task)) !== null;
    const running = this.sessionOf(task.id);
    if (running) {
      // A session that went back to work while git was read may be adding to the branch: the next turn's end proves it.
      const mark = passed && !inTurn(this.deps.status(running.id)?.state ?? null);
      if (mark === this.merged.has(task.id)) return;
      if (mark) this.merged.set(task.id, ADAPTERS[agentOf(task)].asks?.(this.taskDir(task.id)) ?? null);
      else this.merged.delete(task.id);
      this.deps.onChange(this.list());
      return;
    }
    if (!passed) return;
    // The proof, again, just before anything is deleted.
    const proof = await this.nothingToLose(task);
    if (!proof) return;
    // Nothing of a branch with no commits of its own was merged.
    const to = proof.branch === 'no-commits' ? 'discarded' : 'finished';
    // An open task with no session is one restore, or a quit, has yet to bring back.
    if (this.busy(task) || task.open || task.place !== place || this.puttingBack.has(task.id)) return;
    this.removing.add(task.id);
    try {
      await this.removeWorktreeOf(task, { force: false });
      if (this.quitting) return;
      // Only the commit the proof was made on: a branch that moved since, or was made again, stays.
      if (proof.tip !== null) await this.deps.git.deleteBranch(this.deps.projectDir, task.branch, proof.tip);
    } catch (err) {
      this.warn(`Could not remove the worktree or branch of task ${task.id} (${task.slug}), so it stays: ${message(err)}`);
      return;
    } finally {
      this.removing.delete(task.id);
    }
    if (task.place !== place) return;
    this.moveOff(task, to);
  }

  /**
   * What git found, when the task has nothing to lose: its conversation began, its worktree holds nothing uncommitted
   * and is on its branch, and its branch is merged or gone, or the task has been paused for EMPTY_DISCARD_MS and its
   * branch has no commits of its own. Null otherwise.
   */
  private async nothingToLose(task: TaskRecord): Promise<TaskGitState | null> {
    if (!this.began(task)) return null;
    const state = await this.deps.git.taskGitState(this.deps.projectDir, task.branch, task.worktreePath);
    if (state.uncommitted.length > 0 || state.elsewhere) return null;
    if (state.branch === 'gone' || state.branch === 'merged') return state;
    // A running task may be about to commit; a put-back one keeps its card for when it is picked up again; one just
    // closed may yet be reopened or put back.
    const pausedLong = task.place === undefined && !this.sessionOf(task.id) && task.closedAt !== null && this.now() - task.closedAt >= EMPTY_DISCARD_MS;
    return state.branch === 'no-commits' && pausedLong ? state : null;
  }

  /**
   * Removes the task's worktree; a failure says why on its card, where a folder left behind says what to do. Git's later
   * tries at that folder only find it is no worktree, so the advice stays until the folder is gone.
   */
  private async removeWorktreeOf(task: TaskRecord, o: { force: boolean }): Promise<void> {
    try {
      await this.deps.git.removeWorktree(this.deps.projectDir, task.worktreePath, o);
    } catch (err) {
      if (err instanceof FolderLeftError) {
        this.problems.set(task.id, `${FOLDER_LEFT} ${task.worktreePath} (${message(err)})`);
      } else if (!this.problems.get(task.id)?.startsWith(FOLDER_LEFT)) {
        this.problems.set(task.id, `Could not remove the worktree: ${message(err)}`);
      }
      this.commit();
      throw err;
    }
  }

  /** What a Discard would lose: the uncommitted and untracked files, and the commits on neither the base nor a branch its remote still has. */
  async discardPreview(taskId: string): Promise<DiscardPreview> {
    const task = this.find(taskId);
    const { uncommitted, unsaved } = await this.deps.git.taskGitState(this.deps.projectDir, task.branch, task.worktreePath, { askRemotes: true });
    return { uncommitted, unsaved };
  }

  /**
   * Throws away a paused task's worktree and branch, forced: the owner has seen the preview. A task a round is removing
   * is refused rather than waited for. Marked as removing meanwhile, so a reopen starts no session in what goes.
   */
  async discard(taskId: string): Promise<void> {
    const task = this.find(taskId);
    if (task.place !== undefined) throw new Error(`Task ${task.title} is not paused on the board, so it cannot be discarded`);
    if (!this.pausedOnBoard(task)) throw new Error(`Close ${task.title} before discarding it`);
    this.refuseWhilePuttingBack(task);
    this.removing.add(task.id);
    try {
      await this.removeWorktreeOf(task, { force: true });
      await this.deps.git.deleteBranch(this.deps.projectDir, task.branch);
    } finally {
      this.removing.delete(task.id);
    }
    this.moveOff(task, 'discarded');
  }

  beginQuit(): void {
    this.quitting = true;
    for (const stop of this.naming.values()) stop();
    // Now rather than at each exit: the app may be gone before they arrive.
    for (const session of this.sessions.values()) this.markEnding(session);
    // Saved, not sent: nothing the window shows has changed.
    this.deps.records.save();
  }

  async changedFiles(taskId: string, scope?: DiffScope): Promise<ChangedFile[] | null> {
    const task = this.mine().find((t) => t.id === taskId);
    return task ? this.deps.git.changedFiles(this.deps.projectDir, task.worktreePath, scope) : null;
  }

  /**
   * The git of this project's tasks on the board, by task; a task git can't read is left out. Nothing is asked while
   * the cards' git status is off.
   */
  async cardGitStatus(): Promise<Record<string, CardGitStatus>> {
    if (!this.deps.agents.gitSettings().cardStatus) return {};
    const tasks = this.shown().filter((t) => t.place === undefined);
    if (tasks.length === 0) return {};
    const from = await this.deps.git.cardBase(this.deps.projectDir).catch(() => null);
    if (from === null) return {};
    // A few at a time: each read starts several git processes.
    const facts: Awaited<ReturnType<GitQueries['cardGitFacts']>>[] = [];
    for (let i = 0; i < tasks.length; i += CARD_GIT_READS) {
      const batch = tasks.slice(i, i + CARD_GIT_READS);
      facts.push(...(await Promise.all(batch.map((t) => this.deps.git.cardGitFacts(t.worktreePath, from)))));
    }
    const status: Record<string, CardGitStatus> = {};
    tasks.forEach((task, i) => {
      const own = facts[i];
      if (!own) return;
      const mine = new Set(own.paths);
      const overlaps = tasks.flatMap((other, j) => {
        const paths = j === i ? [] : (facts[j]?.paths.filter((p) => mine.has(p)) ?? []);
        return paths.length > 0 ? [{ taskId: other.id, title: other.title, paths }] : [];
      });
      status[task.id] = { ahead: own.ahead, behind: own.behind, dirty: own.dirty, overlaps };
    });
    return status;
  }

  async diff(taskId: string, focus: string, req: DiffRequest): Promise<{ taskTitle: string; result: DiffResult; commits: TaskCommit[] }> {
    const task = this.find(taskId);
    // No commits listed for the picker while it is switched off.
    const withCommits = this.deps.agents.gitSettings().commits;
    try {
      const read = await this.deps.git.taskDiff(this.deps.projectDir, task.worktreePath, focus, req, withCommits);
      const result: DiffResult = read ? { kind: 'files', files: read.files, listed: read.listed } : { kind: 'noWorktree' };
      return { taskTitle: task.title, result, commits: read?.commits ?? [] };
    } catch (err) {
      // The picker still lists the commits, so another can be picked.
      const commits = withCommits ? await this.deps.git.taskCommits(this.deps.projectDir, task.worktreePath) : [];
      return { taskTitle: task.title, result: { kind: 'failed', message: err instanceof Error ? err.message : String(err) }, commits };
    }
  }

  /** What the side panel's git buttons would act on for the task. */
  async gitActions(taskId: string): Promise<GitActions> {
    const task = await this.buttonTask(taskId);
    const [remote, base] = await Promise.all([this.deps.git.pushRemote(this.deps.projectDir, task.branch), this.deps.git.baseBranch(this.deps.projectDir)]);
    const behind = base === null ? 0 : await this.deps.git.behindBase(this.deps.projectDir, task.branch, base);
    return { remote, base, behind };
  }

  /** Commits everything in the task's worktree, once its session's turn is over. */
  async commitTask(taskId: string, message: string): Promise<void> {
    const task = await this.buttonTask(taskId);
    this.refuseWhileWorking(taskId, 'commit');
    await this.deps.git.commitAll(task.worktreePath, message);
  }

  async pushTask(taskId: string): Promise<void> {
    const task = await this.buttonTask(taskId);
    const remote = await this.deps.git.pushRemote(this.deps.projectDir, task.branch);
    if (remote === null) throw new Error('This repository has no remote to push to');
    await this.deps.git.pushBranch(task.worktreePath, remote, task.branch);
  }

  /** Fast-forwards the base to the task's branch, then checks the round, which may find the task merged. */
  async mergeTask(taskId: string): Promise<void> {
    const task = await this.buttonTask(taskId);
    await this.deps.git.mergeIntoBase(this.deps.projectDir, task.branch, await this.baseOrThrow());
    void this.checkRound();
  }

  /** Merges the base into the task's worktree, once its session's turn is over. */
  async updateTask(taskId: string): Promise<void> {
    const task = await this.buttonTask(taskId);
    this.refuseWhileWorking(taskId, 'update');
    await this.deps.git.updateFromBase(task.worktreePath, await this.baseOrThrow());
  }

  /**
   * The task a git button acts on: only while the buttons are on, its worktree is there (not a folder left behind) and
   * on the task's branch, which Push and Merge name.
   */
  private async buttonTask(taskId: string): Promise<TaskRecord> {
    const task = this.find(taskId);
    if (!this.deps.agents.gitSettings().buttons) throw new Error('Git buttons are off in Settings');
    if (!(await this.deps.git.isWorktree(task.worktreePath))) throw new Error('This task has no worktree');
    if (!(await this.deps.git.onBranch(task.worktreePath, task.branch)))
      throw new Error(`The worktree is not on ${task.branch}; switch back to it first`);
    return task;
  }

  private refuseWhileWorking(taskId: string, verb: string): void {
    const running = this.sessionOf(taskId);
    if (running && !running.turn.over(running.startedWithPrompt))
      throw new Error(`The session is ${this.turnWord(running)}; ${verb} when it stops`);
  }

  private async baseOrThrow(): Promise<string> {
    const base = await this.deps.git.baseBranch(this.deps.projectDir);
    if (base === null) throw new Error("The main checkout is on no branch, so there's no base branch to use");
    return base;
  }

  /** Opens one of the task's files, by its path in the worktree, in the owner's editor at `line`. */
  async openFile(taskId: string, path: string, line: number | null): Promise<void> {
    return this.deps.openFile(this.find(taskId).worktreePath, path, line);
  }

  private mine(): TaskRecord[] {
    return this.deps.records.all.filter((t) => t.projectDir === this.deps.projectDir);
  }

  /** The tasks the board and the manager see: those a start is still adding the worktree of are left out. */
  private shown(): TaskRecord[] {
    return this.mine().filter((t) => !this.starting.has(t.id));
  }

  private find(taskId: string): TaskRecord {
    const task = this.mine().find((t) => t.id === taskId);
    if (!task) throw new Error(`Unknown task ${taskId}`);
    return task;
  }

  private addSession(session: SessionStart): void {
    const id = this.newId();
    // Claude Code counts its images from #1 again in each run, a resumed chat's too: the last run's list would name others.
    clearImages(this.imagesFolder(session.taskId));
    this.sessions.set(id, { id, ...session, turn: new TurnTracker(session.resumePending) });
    this.sessionTasks.set(id, session.taskId);
  }

  /**
   * Notes that a Continue's session, or one of a task whose earlier session ended before its worktree was made, has
   * seen the worktree folder. The agent makes it before the session's first report, so a worktree removed later (merged
   * and tidied away) still counts as made.
   */
  private lookForWorktree(session: Session, task: TaskRecord): void {
    if (session.worktreeSeen || !(session.continued || this.unmade.has(task.id))) return;
    if (existsSync(task.worktreePath)) session.worktreeSeen = true;
  }

  /** Records on the task where the session's turn was as its end was decided (`turnAtEnd` says how). */
  private markEnding(session: Session): void {
    Object.assign(this.find(session.taskId), session.turn.end());
  }

  private sessionOf(taskId: string): Session | undefined {
    return [...this.sessions.values()].find((session) => session.taskId === taskId);
  }

  private taskDir(taskId: string): string {
    return join(this.deps.dataDir, 'tasks', taskId);
  }

  /** What the session is handed besides its prompt: a long description's file on Windows, and the attached files. */
  private briefDir(taskId: string): string {
    return join(this.taskDir(taskId), 'brief');
  }

  private attachmentsDir(taskId: string): string {
    return join(this.briefDir(taskId), 'files');
  }

  /**
   * Copies the files into the new task's attachments folder, one at a time; returns their names there, a name already
   * taken getting a number. A file that can't be copied throws an error that names it.
   */
  private async attach(taskId: string, files: TaskAttachment[]): Promise<string[]> {
    const dir = this.attachmentsDir(taskId);
    await mkdir(dir, { recursive: true });
    // Lowercased: the Mac's and Windows' file systems ignore case.
    const taken = new Set<string>();
    const names: string[] = [];
    for (const file of files) {
      // Only a name: one with a folder in it would land outside the folder.
      const given = basename(file.name) || basename(file.path);
      const ext = extname(given);
      let name = given;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${basename(given, ext)} (${n})${ext}`;
      taken.add(name.toLowerCase());
      try {
        if (!(await stat(file.path)).isFile()) throw new Error('it is not a file');
        await copyFile(file.path, join(dir, name));
      } catch (err) {
        throw new Error(`Could not attach ${file.path}: ${message(err)}`);
      }
      names.push(name);
    }
    return names;
  }

  private imagesFolder(taskId: string): string {
    return join(this.taskDir(taskId), 'images');
  }

  private worktreeFolders(): string[] {
    return Object.values(ADAPTERS).flatMap((adapter) => {
      try {
        return readdirSync(join(this.deps.projectDir, adapter.worktreesDir));
      } catch {
        return [];
      }
    });
  }

  /** The program the agent's sessions run. A reopen needs only this: an agent unticked since keeps its tasks. */
  private binOf(agent: AgentName): string {
    const bin = this.deps.agents.bin(agent);
    if (bin === null) throw new Error(`${AGENT_NAMES[agent]} ${MIN_AGENT_VERSION[agent]} or later is not installed`);
    return bin;
  }

  /** The launch that resumes the task's conversation, `claudeSessionId`. */
  private reopenLaunch(task: TaskRecord, bin: string, prompt: string | undefined, { model, effort }: ModelPick): LaunchArgs {
    return ADAPTERS[agentOf(task)].taskReopen({
      mcp: this.mcpOf(task),
      bin,
      nodeBin: this.deps.nodeBin,
      taskDir: this.taskDir(task.id),
      projectDir: this.deps.projectDir,
      slug: task.slug,
      sessionId: task.claudeSessionId,
      model,
      effort,
      env: this.deps.env,
      warn: this.warn,
      prompt,
      // The attached files stay readable in the resumed chat.
      ...(task.attachments?.length && { addDir: this.briefDir(task.id) }),
    });
  }

  /**
   * The launch that begins the task's conversation, under its `claudeSessionId`, with its opening prompt. On Windows,
   * when it would overflow the command line, the description goes to a file in a folder the session may read (`addDir`),
   * and the prompt points at it. `continuing`: Continue starts it again, as its earlier conversation is gone. `pick`: the
   * model it runs on, the task's own unless a check left part of it off. The text of a card Mainframe read itself goes
   * where the description goes, before it. The attached files are in that folder too, and the prompt names them.
   */
  private startLaunch(
    task: TaskRecord,
    bin: string,
    { continuing = false, pick = pickOf(task) }: { continuing?: boolean; pick?: ModelPick } = {},
  ): LaunchArgs {
    const agent = agentOf(task);
    const cardText = task.card?.text;
    const mcp = this.mcpOf(task);
    const briefDir = this.briefDir(task.id);
    const attachments = task.attachments?.length ? { dir: this.attachmentsDir(task.id), names: task.attachments } : undefined;
    const build = (descriptionFile?: string) =>
      ADAPTERS[agent].taskStart({
        bin,
        nodeBin: this.deps.nodeBin,
        taskDir: this.taskDir(task.id),
        projectDir: this.deps.projectDir,
        slug: task.slug,
        name: task.name,
        sessionId: task.claudeSessionId,
        ...pick,
        mcp,
        env: this.deps.env,
        warn: this.warn,
        prompt: openingPrompt({
          title: task.title,
          description: task.description,
          branch: task.branch,
          noQuestions: task.noQuestions ?? false,
          card: task.card,
          cardText,
          cardTools: mcp !== undefined,
          descriptionFile,
          attachments,
          continuing,
          agent,
          projectDir: this.deps.projectDir,
          worktreePath: task.worktreePath,
        }),
        ...((descriptionFile !== undefined || attachments) && { addDir: briefDir }),
      });

    const launch = build();
    if (this.deps.platform !== 'win32' || fitsWindowsCommandLine(launch.argv)) return launch;
    const file = join(briefDir, 'description.md');
    mkdirSync(briefDir, { recursive: true });
    writeFileSync(file, cardText === undefined ? task.description : cardBrief(cardText, task.description), 'utf8');
    return build(file);
  }

  /** The task's server for its card tools, as a launch takes it: none for a task that has no Trello card, or whose agent can't take it. */
  private mcpOf(task: TaskRecord): TaskMcp | undefined {
    if (ADAPTERS[agentOf(task)].takesMcp?.(this.deps.env) === false) return undefined;
    return this.deps.cardTools?.({ id: task.id, card: task.card ?? null }) ?? undefined;
  }

  private view(task: TaskRecord): TaskView {
    const running = this.sessionOf(task.id);
    return {
      id: task.id,
      title: task.title,
      description: task.description,
      slug: task.slug,
      branch: task.branch,
      worktreePath: task.worktreePath,
      createdAt: task.createdAt,
      closedAt: task.closedAt,
      place: task.place ?? null,
      endedAt: task.endedAt ?? null,
      merged: this.merged.has(task.id),
      asks: this.merged.get(task.id) ?? null,
      puttingBack: this.puttingBack.has(task.id),
      problem: this.problems.get(task.id) ?? null,
      card: task.card ?? null,
      agent: agentOf(task),
      session: running ? { id: running.id, startedWithPrompt: running.startedWithPrompt, ...(running.trust && { asksTrust: true as const }) } : null,
    };
  }

  private commit(): void {
    this.deps.records.save();
    this.deps.onChange(this.list());
  }
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A task kept before tasks named their agent runs on Claude Code. */
const agentOf = (task: TaskRecord): AgentName => task.agent ?? 'claude';
