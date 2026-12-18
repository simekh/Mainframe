import type { AgentName, ModelChoices, ProgramCheck, SyncModel } from '../../shared/types';
import type { ExecutableFiles } from '../pty/findExecutable';
import type { FindOptions, VersionRunner } from '../setup/programChecks';
import type { SyncStep } from '../todo/syncRun';
import type { SyncAnswer } from '../todo/todoSchema';

/** How a prompt names the repo's instructions: the first mention in full, later ones short. */
export interface Instructions { first: string; again: string; requires: string; integrates: string }

/**
 * What a launch adds to the session host's own environment. `answerStatusEarly`: the agent's OSC 7501 query may get out
 * after it has stopped waiting for the reply, so the session host answers before it asks (SessionHost.spawn says when).
 */
export interface LaunchArgs { argv: string[]; env?: Record<string, string>; answerStatusEarly?: boolean }

/** The model and effort a task was started on; one left out runs on the agent's own default. */
export interface ModelPick { model?: string; effort?: string }

/**
 * What a task launch is laid over: `env`, the session host's own environment (the launch's env wins key by key), and
 * `warn`, for what the adapter leaves out of the launch. Only OpenCode's adapter uses them.
 */
export interface LaunchBase { env?: Record<string, string>; warn?: (msg: string) => void }

/** Mainframe's MCP server for one task, with that task's own token: given to a task of a Trello card, for its card tools. */
export interface TaskMcp { url: string; token: string }

/** `nodeBin` is null when no node was found: Claude Code's adapter then throws, and OpenCode's needs none. */
export interface TaskStart extends ModelPick, LaunchBase { bin: string; nodeBin: string | null; taskDir: string; projectDir: string; slug: string; name: string; sessionId: string; prompt: string; addDir?: string; mcp?: TaskMcp }

export interface TaskReopen extends ModelPick, LaunchBase { bin: string; nodeBin: string | null; taskDir: string; projectDir: string; slug: string; sessionId: string; prompt?: string; addDir?: string; mcp?: TaskMcp }

/**
 * A launch, in the project folder, that shows the agent's own question about trusting the folder, and `accepted`, read
 * once it has ended: whether the owner said yes.
 */
export interface TrustStep { launch: LaunchArgs; accepted(): boolean }

/** What a trust step is made from: the agent, node for its hook, and the folder it keeps its files in. */
export interface TrustStepOptions { bin: string; nodeBin: string | null; dir: string }

/** What settings.json keeps of one agent. */
export interface AgentSetting { enabled?: boolean; bin?: string; managerAgent?: string; syncModel?: string }

/** The agent a service runs now, where it is, and its settings. */
export interface AgentInUse { adapter: AgentAdapter; bin: string; setting: AgentSetting }

export interface ManagerLaunch {
  bin: string;
  nodeBin: string | null;
  env: Record<string, string>;
  /** The manager's folder in the data folder: the adapter writes what the launch reads there. */
  dir: string;
  projectDir: string;
  name: string;
  mcp: { url: string; token: string };
  rolePrompt: string;
  chat: string;
  resume: boolean;
  prompt?: string;
  setting: AgentSetting;
}

/** The words the sync prompts use for this agent. */
export interface SyncWords {
  /** "Claude Code sessions" or "coding agent sessions". */ sessions: string;
  instructions: Instructions;
  /** How discover asks for tool names: "(mcp__…)" for Claude Code. */ toolNames: string;
  /** Added to discover's "none": where to set the tracker up; '' adds nothing. */ noConnector: string;
}

export interface SyncRunSpec { argv: string[]; cwd: string; env: Record<string, string> }

/** How one agent runs the Todo sync: the headless run that reads the owner's tracker. */
export interface SyncAdapter {
  readonly words: SyncWords;
  /**
   * Writes what the run reads into `dir` (the project's Todo folder) and returns the run. Throws when it can't. A
   * promise is for a run that must ask the agent something first; it rejects with an Error whose message is for the panel.
   */
  prepare(o: { bin: string; nodeBin: string | null; dir: string; projectDir: string; env: Record<string, string>; step: SyncStep; tools: string[]; setting: AgentSetting }): SyncRunSpec | Promise<SyncRunSpec>;
  prompt(step: SyncStep): string;
  /** The run's answer from what it printed; throws an Error whose message is for the panel. */
  readAnswer(stdout: string, tools: string[]): SyncAnswer;
  isToolName(name: string): boolean;
  /** Tidies up after a run, from what it printed. Never throws. */
  afterRun(o: { bin: string; dir: string; env: Record<string, string>; stdout: string }): void;
  /** The models the sync may run on, cheapest first; only an agent whose sync needs one picked has it. */
  models?(o: { bin: string; dir: string; env: Record<string, string> }): Promise<SyncModel[]>;
}

/** How one agent runs the headless run that names a task started from New Task: no tools, no connectors, one short answer. */
export interface NamingAdapter {
  /**
   * The run in `dir` (made by the caller), writing there what it reads; null when this agent can't name tasks with
   * `setting`. A promise is for a run that must ask the agent something first.
   */
  prepare(o: { bin: string; dir: string; env: Record<string, string>; setting: AgentSetting }): SyncRunSpec | null | Promise<SyncRunSpec | null>;
  /** The answer's text from what the run printed; throws an Error that says why there is none. */
  readAnswer(stdout: string): string;
  /** Tidies up after a run, from what it printed. Never throws. */
  afterRun?(o: { bin: string; dir: string; env: Record<string, string>; stdout: string }): void;
}

/** The first model with a price: the cheapest known, as `models` sorts them. */
export const cheapestKnown = (models: SyncModel[]): string | null => models.find((m) => m.price !== null)?.id ?? null;

/** Everything Mainframe knows about one agent CLI. */
export interface AgentAdapter {
  readonly name: AgentName;
  /** MAINFRAME_CLAUDE_BIN, MAINFRAME_OPENCODE_BIN or MAINFRAME_CODEX_BIN. */
  readonly envVar: string;
  find(o: FindOptions): Promise<ProgramCheck>;
  check(path: string, run: VersionRunner, files: ExecutableFiles): Promise<ProgramCheck>;
  /** Keys this agent sets in the shells it runs, which a session must not inherit. */
  readonly droppedEnv: readonly string[];
  readonly instructions: Instructions;
  /** The opening prompt's note on where the session runs. */
  worktreeNote(o: { branch: string; worktreePath: string; projectDir: string }): string;
  /** True: Mainframe adds the task's worktree and runs the agent in it. False: the agent's own flag makes it, from the project folder. */
  readonly mainframeAddsWorktree: boolean;
  /** Where this agent's task worktrees live, relative to the project folder, with `/` between the names. */
  readonly worktreesDir: string;
  /** Mainframe marks the task began at its first in-turn report, as the agent records no session itself. */
  readonly tracksBegan: boolean;
  /** Its launches run node (Claude Code's hooks), so it can't be used while no node was found. */
  readonly needsNode: boolean;
  /** A new conversation id; Claude Code's comes from `uuid`, so tests can name it. */
  newSessionId(uuid: () => string): string;
  taskStart(o: TaskStart): LaunchArgs;
  taskReopen(o: TaskReopen): LaunchArgs;
  /**
   * For an agent whose task launch refuses a folder it hasn't trusted yet (Claude Code's `-w`). `refused`: whether the
   * end of a launch's output says so. `step`: the launch that asks, with what it writes kept in `dir`. A task session
   * that ends by itself, non-zero, before reporting anything, with a refusal, is followed by the step, and launched again
   * after a yes.
   */
  readonly trust?: { refused(output: string): boolean; step(o: TrustStepOptions): TrustStep };
  /** Whether a task's launch in `env` can carry Mainframe's server; always, unless the agent says. */
  takesMcp?(env: Record<string, string>): boolean;
  /** The models and efforts a new task can pick; rejects with an Error that names the agent when it can't list them. */
  taskModels(o: { bin: string; dataDir: string; env: Record<string, string> }): Promise<ModelChoices>;
  /** The conversation the agent last recorded in the task's folder (Claude Code's SessionStart hook); null when there is none, and always for an agent that records no session (OpenCode, Codex). */
  recordedSession(taskDir: string): string | null;
  /** Whether the agent still has the task's conversation to resume: Claude Code deletes old chats; the others keep theirs. */
  chatKept(taskDir: string): boolean;
  /**
   * Whether the task's conversation began: Claude Code recorded it in the task's folder; an agent that records no session
   * (OpenCode, Codex) took the brief, which the task's own `began` says.
   */
  began(taskDir: string, task: { began?: boolean }): boolean;
  /** TaskView's `asks`, from the chat's last message; only an agent that hands that over has it (Claude Code). */
  asks?(taskDir: string): boolean | null;
  /** Forgets the conversation recorded in the task's folder, as one the agent no longer has; nothing for an agent that records none. */
  forgetChat(taskDir: string): void;
  /**
   * The chat to carry on: Claude Code's from its SessionStart record, OpenCode's the id manager.json saved, Codex's from
   * its own record in the manager's folder (it ignores `saved`). Null starts a new one.
   */
  managerChat(dir: string, saved: string | undefined): string | null;
  managerLaunch(o: ManagerLaunch): Promise<LaunchArgs>;
  /** An id the agent sent with a Mainframe tool call, kept as the manager chat to resume; only Codex has it. */
  noteManagerChat?(dir: string, sessionId: string): void;
  /** Forgets the chat `noteManagerChat` kept. */
  forgetManagerChat?(dir: string): void;
  readonly sync: SyncAdapter;
  readonly naming: NamingAdapter;
}
