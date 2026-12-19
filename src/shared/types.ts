import type { ThemeName } from './theme';

// OSC 7501 program status (https://superlogical.com/rex/docs/build/program-status).
export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error';
export type ProgramKind = 'permission' | 'question' | 'auth';

export interface ProgramReport {
  state: ProgramState | 'clear';
  /** `/`-separated record path; '' is the root record. */
  id: string;
  kind?: ProgramKind;
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
}

export interface ProgramStatus extends Omit<ProgramReport, 'state'> {
  state: ProgramState;
  updatedAt: number;
}

/** A file attached at New Task: where it is, and the name the session sees it under. */
export interface TaskAttachment {
  path: string;
  name: string;
}

export type ClipboardPaste =
  | { kind: 'file' | 'image'; path: string }
  | { kind: 'text'; text: string }
  | { kind: 'empty' }
  | { kind: 'failed' };

export interface RendererConfig {
  inputBatchMs: number;
  e2e: boolean;
  /** The Windows build Mainframe runs on, for xterm's ConPTY handling; null on other systems. */
  windowsBuild: number | null;
}

/** An open project. Its folder is its id in every call and event that concerns it. */
export interface ProjectView {
  dir: string;
  /** The folder's basename. */
  name: string;
}

export interface PtyDataEvent {
  sessionId: string;
  data: Uint8Array;
}

export interface PtyExitEvent {
  sessionId: string;
  exitCode: number;
  signal: number | null;
}

export interface StatusEvent {
  sessionId: string;
  status: ProgramStatus | null;
}

/** The oldest Claude Code Mainframe works with: it needs OSC 7501 status reports and hook `onFailure`. */
export const MIN_CLAUDE_VERSION = '2.1.295';

/** The oldest OpenCode Mainframe works with. */
export const MIN_OPENCODE_VERSION = '2.1.0';

/** The oldest Codex CLI Mainframe works with. */
export const MIN_CODEX_VERSION = '0.169.0';

/** The agent CLIs a task can run on. */
export type AgentName = 'claude' | 'opencode' | 'codex';

export const AGENT_NAMES: Record<AgentName, string> = { claude: 'Claude Code', opencode: 'OpenCode', codex: 'Codex' };

/** The order agents are listed and tried in. */
export const AGENT_ORDER = ['claude', 'opencode', 'codex'] as const satisfies readonly AgentName[];

export const isAgentName = (value: unknown): value is AgentName => AGENT_ORDER.includes(value as AgentName);

export const MIN_AGENT_VERSION: Record<AgentName, string> = { claude: MIN_CLAUDE_VERSION, opencode: MIN_OPENCODE_VERSION, codex: MIN_CODEX_VERSION };

/** What looking for a program Mainframe needs (git, an agent) found. */
type CheckState = 'found' | 'missing' | 'too-old' | 'broken';

export type ProgramCheck = {
  /** The file looked at; not set when nothing was found anywhere. */
  path?: string;
  /** What the program says it is, when it said so. */
  version?: string;
} & ({ state: 'found'; path: string } | { state: Exclude<CheckState, 'found'> });

/** What this computer offers to install git: a button that runs its installer, a command to run in a terminal, or only the download page. */
export type GitInstall = { kind: 'run' } | { kind: 'command'; command: string } | { kind: 'link' };

/** The installer was started and git doesn't work yet; or why it couldn't run. */
export type GitInstalling = 'running' | 'no-winget' | { failed: string } | null;

/** The name and email git puts on commits. */
export interface GitIdentity {
  name: string;
  email: string;
}

/** Both filled in, and the email has an @. */
export const isGitIdentity = (id: GitIdentity | undefined): id is GitIdentity =>
  id !== undefined && id.name.trim() !== '' && id.email.trim().includes('@');

/** Which agents Mainframe uses, and the one the manager, the Todo sync and new tasks run on. */
export interface AgentChoice {
  ticked: AgentName[];
  defaultAgent: AgentName;
}

export interface AgentStatus { check: ProgramCheck; fromEnv: boolean; ticked: boolean }

/** What the setup screen shows. The main process publishes a new one at every step, and `null` once the board can appear. */
export interface SetupView {
  /** The welcome at a true first start; "something moved" at any later start. */
  intro: 'welcome' | 'moved';
  git: ProgramCheck;
  /**
   * `fromEnv`: the agent's env var (MAINFRAME_CLAUDE_BIN, MAINFRAME_OPENCODE_BIN) names it, so it is the only place looked
   * at and nothing is saved. `ticked`: the settings use it (with nothing saved, when it is found). An agent works for
   * Mainframe when it is ticked and found.
   */
  agents: Record<AgentName, AgentStatus>;
  /** The user asked to look again and something is still missing: a fresh install may need a new terminal. */
  lookedAgain: boolean;
  /** Everything needed is found at a first start: the agents step and the project question, starting from this choice. */
  ask: AgentChoice | null;
  /** What this computer offers to install git. */
  gitInstall: GitInstall;
  gitInstalling: GitInstalling;
  /** Git has no name or email at a first start: what it has, to be completed before a project is chosen. */
  identity: GitIdentity | null;
}

/** One agent in Settings: as the setup screen shows it, with its saved options. */
export interface AgentView extends AgentStatus { managerAgent?: string; syncModel?: string }

/** A card that has just entered Needs you, for a notification: `dir` and `taskId` are what a click on it reveals. */
export interface Ping {
  dir: string;
  taskId: string;
  title: string;
  body: string;
}

/** The fonts a terminal can show, each bundled with the app. */
export const TERMINAL_FONTS = ['jetbrains-mono', 'intel-one-mono', 'atkinson-hyperlegible-mono'] as const;
export type TerminalFont = (typeof TERMINAL_FONTS)[number];
export const isTerminalFont = (value: unknown): value is TerminalFont => TERMINAL_FONTS.includes(value as TerminalFont);
/** The text size, line height and font of the terminal panes. */
export interface TerminalText { fontSize: number; lineHeight: number; font: TerminalFont }
export const TERMINAL_TEXT_DEFAULT: TerminalText = { fontSize: 13, lineHeight: 1.5, font: 'jetbrains-mono' };
export const TERMINAL_TEXT_LIMITS = { fontSize: { min: 10, max: 20, step: 1 }, lineHeight: { min: 1, max: 1.6, step: 0.1 } } as const;

/** Settings → Git's switches, in the order Settings lists them. */
export const GIT_FLAGS = ['colours', 'liveDiff', 'comments', 'commits', 'cardStatus', 'buttons'] as const;
export type GitFlag = (typeof GIT_FLAGS)[number];

/**
 * Settings → Git: each code-review and git feature's switch (`buttons` off by default: they run git outside the agent),
 * and `editor`, the command files open in: empty for the system's default app, otherwise one with `{file}` and `{line}`.
 */
export type GitSettings = Record<GitFlag, boolean> & { editor: string };

export const GIT_SETTINGS_DEFAULT: GitSettings = { colours: true, liveDiff: true, comments: true, commits: true, cardStatus: true, buttons: false, editor: '' };

/** What the Settings dialog shows, for the whole app. */
export interface SettingsView {
  agents: Record<AgentName, AgentView>;
  /** The saved default, which the choice shows. */ defaultAgent: AgentName;
  /** The default this run uses: another ticked agent when the saved one didn't work at start. */ runDefault: AgentName;
  /** Always filled: the defaults when nothing is saved. */ terminalText: TerminalText;
  /** Whether a card that needs the user pings them. */ notify: boolean;
  /** Ember while none is saved. */ theme: ThemeName;
  /** Always filled: the saved values over the defaults. */ git: GitSettings;
}

/** OpenCode's lists for Settings: only each agent's id, the first primary one marked as OpenCode's default. */
export interface OpencodeChoices { agents: { id: string; isDefault: boolean }[]; models: SyncModel[] }

/** A model a task can start on: `id` is what the agent takes, `efforts` the levels it offers (none: no Effort choice). */
export interface ModelChoice { id: string; name: string; efforts: string[] }
/** `defaultEfforts`: what Effort offers while Model is Default. */
export interface ModelChoices { models: ModelChoice[]; defaultEfforts: string[] }

export interface TaskGitState {
  /** gone: no local branch. no-commits: no commit was made on the branch, and its tip is in the base (it may have moved up to a newer one). merged: merging it into the base changes nothing. */
  branch: 'gone' | 'no-commits' | 'merged' | 'unmerged';
  /** The commit the branch pointed at when it was judged; null when it is gone. */
  tip: string | null;
  /** Paths with uncommitted changes or untracked (not ignored) files in the worktree; [] when the folder is gone or is not a worktree's top. */
  uncommitted: string[];
  /** The worktree has something other than the task's branch checked out: another branch, or a detached HEAD. False when the folder is gone or is not a worktree's top. */
  elsewhere: boolean;
  /** Subjects of the commits on the branch, or on the worktree's HEAD, that are on neither the base nor any remote branch (as last fetched, unless the remotes were asked), newest first. */
  unsaved: string[];
}

export type ByHandWhy = 'not-launcher' | 'one-click-failed' | 'uncommitted' | 'own-commits';

/**
 * How an update gets applied: by one click (which asks for the system password when it installs a .deb), by commands
 * the user runs themselves, or by downloading it from the release page by hand.
 */
export type UpdateHow =
  | { kind: 'one-click'; asksPassword?: true }
  | { kind: 'by-hand'; why: ByHandWhy; commands: string[] }
  | { kind: 'download'; url: string };

/** A newer release than the one running: its version ('0.5.0'), the notes for every release missed, and how to take it. */
export interface UpdateAvailable {
  latest: string;
  notes: string;
  how: UpdateHow;
}

/**
 * The app's update state. `current` is the running release, null when the clone has none (shown as unreleased);
 * `failure` is why the last one-click update did not happen; `downloading` is how far the installed app's download
 * has got, in whole percent, and null when none is under way (always null for a clone).
 */
export interface UpdateView {
  current: string | null;
  available: UpdateAvailable | null;
  failure: string | null;
  downloading: number | null;
  /** An installed app, which takes its updates from its release feed; false for a clone, which runs commands from git. */
  installed: boolean;
}

/** What a Check for Updates… found. */
export type CheckResult = { kind: 'available' } | { kind: 'up-to-date' } | { kind: 'failed'; why: string };

export interface StartCheck {
  /** Commits on the main checkout's branch that origin/HEAD does not have. */
  ahead: number;
  /** The main checkout's current branch. */
  branch: string;
  /** What origin/HEAD points at: the remote's default branch, as `origin/<branch>`. */
  base: string;
}

/** Where a task is off the board: put back on the to-do list, finished, or discarded. */
export type TaskPlace = 'putBack' | 'finished' | 'discarded';

/** Finished or discarded: its worktree and branch are gone, and only Continue brings it back. */
export const isEnded = (place: TaskPlace | null | undefined): boolean => place === 'finished' || place === 'discarded';

/** What a Discard would lose: files in the worktree and commits that exist nowhere else. */
export interface DiscardPreview {
  uncommitted: string[];
  unsaved: string[];
}

export interface TaskView {
  id: string;
  title: string;
  description: string;
  slug: string;
  /** `worktree-<slug>`. */
  branch: string;
  /** `<projectDir>/<the agent's worktrees folder>/<slug>`. */
  worktreePath: string;
  createdAt: number;
  /** When its last session ended; null while one runs. Closed cards show their age from it. */
  closedAt: number | null;
  /** Where the task is; null on the board. */
  place: TaskPlace | null;
  /** When it went to its place; null on the board. */
  endedAt: number | null;
  /** A running task the last round found had nothing to lose. */
  merged: boolean;
  /** Whether a merged task's last message asks the owner something; null when that isn't known, and while it isn't merged. */
  asks: boolean | null;
  /** A Put back is under way for it, from its session to the sync after it: Reopen, Put back and Discard wait for it. */
  puttingBack: boolean;
  /** Why Put back, a move of its card, or a removal of its worktree, failed, kept in memory until a reopen or a move clears it; null for none. */
  problem: string | null;
  /** The to-do card the task was started from; null for a task that wasn't. */
  card: TaskCardRef | null;
  /** The agent CLI its sessions run on. */
  agent: AgentName;
  /** The running agent process; null when the task is closed. `asksTrust`: it is the agent's question about trusting the project folder, which the task's launch waits on. */
  session: { id: string; startedWithPrompt: boolean; asksTrust?: true } | null;
}

export interface ManagerView {
  /** The running agent process, and the agent it runs; null before it starts and after it ends. */
  session: { id: string; startedWithPrompt: boolean; agent: AgentName } | null;
  /** Its last session ended by itself before it began, as at a No to the agent's question about trusting the folder. */
  stoppedEarly?: true;
}

/**
 * One image a conversation received through Mainframe. `number`: the agent's label number. `size` and `mtimeMs`: its file's when it was recorded (a pasted one's copy); missing from older lists.
 */
export interface ImageEntry {
  number: number;
  path: string;
  name: string;
  size?: number;
  mtimeMs?: number;
}

export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D' | 'T' | 'U' | '?';
  /** Null where git gives no count: untracked and binary files. */
  added: number | null;
  removed: number | null;
  /**
   * The file's size and modified time in the worktree, so a poll sees an edit that keeps the counts. Null for a file
   * that is gone, and in a commit's listing, which never changes.
   */
  stamp: string | null;
}

/** What the side panel's git buttons act on: the remote Push goes to and the base branch Merge moves; null when there is none. */
export interface GitActions {
  remote: string | null;
  base: string | null;
  /** Commits the base has that the task's branch lacks: Merge becomes Update from the base. */
  behind: number;
}

/** A board task's git, as its card shows it. */
export interface CardGitStatus {
  /** Commits on its branch the base lacks, and on the base it lacks. */
  ahead: number;
  behind: number;
  /** Whether its worktree has changes not committed. */
  dirty: boolean;
  /** Each other task on the board changing a file it changes too, with those files. */
  overlaps: { taskId: string; title: string; paths: string[] }[];
}

/** One line of a file's diff: a removed line has no new number, an added one no old number. */
export interface DiffLine {
  kind: 'add' | 'remove' | 'context';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

/** Why a file shows a note in place of its lines. */
export type DiffNote = 'binary' | 'tooLarge' | 'notShown' | 'modeOnly' | 'noLines' | 'empty' | 'repository';

export interface FileDiff {
  path: string;
  status: ChangedFile['status'];
  /** The panel's counts; for an untracked text file, its line count and 0. Null where unknown. */
  added: number | null;
  removed: number | null;
  /** The listing's stamp, from the listing this diff was read with. */
  stamp: string | null;
  /** Each hunk a run of lines; empty when `note` is set. */
  hunks: DiffLine[][];
  note: DiffNote | null;
}

export type DiffResult =
  /** `listed`: the files as the panel's listing has them, which a live refresh compares with. */
  | { kind: 'files'; files: FileDiff[]; listed: ChangedFile[] }
  | { kind: 'noWorktree' }
  | { kind: 'failed'; message: string };

/** Which of the task's changes the diff window shows: all since the base, the uncommitted ones, or one commit's. */
export type DiffScope = { kind: 'all' } | { kind: 'uncommitted' } | { kind: 'commit'; sha: string };
/** A commit of the task's branch, since the base. */
export interface TaskCommit {
  sha: string;
  subject: string;
}
/** The unchanged lines shown around each change: 3, 25, or the whole file. */
export const DIFF_CONTEXTS = [3, 25, 'file'] as const;
export type DiffContext = (typeof DIFF_CONTEXTS)[number];
export const isDiffContext = (v: unknown): v is DiffContext => DIFF_CONTEXTS.includes(v as DiffContext);
/** What the diff window asks git for. */
export interface DiffRequest {
  scope: DiffScope;
  context: DiffContext;
}

/**
 * What the diff window shows. `seq` numbers the opens (a panel click): a higher one is a later click. `rev` numbers
 * the re-reads of one open, 0 for the open itself; a re-read keeps its open's `seq`, so it never outranks a later click.
 */
export interface DiffView extends DiffRequest {
  seq: number;
  rev: number;
  /** The task's project folder and id, which a re-read names. */
  dir: string;
  taskId: string;
  projectName: string;
  taskTitle: string;
  focus: string;
  result: DiffResult;
  /** The branch's commits since the base, newest first. */
  commits: TaskCommit[];
}

/** Where a project's to-do list came from, as the sync run found it. */
export interface TodoSource {
  kind: string;
  board: string | null;
  list: string;
  url: string | null;
}

export interface TodoChecklist {
  name: string;
  items: { text: string; done: boolean }[];
}

export interface TodoCard {
  id: string;
  number: string | null;
  title: string;
  description: string;
  labels: string[];
  checklists: TodoChecklist[];
  url: string | null;
  forOwner: boolean;
  urgent: boolean;
}

export interface TodoNote {
  id: string;
  title: string;
  text: string;
  /** The task Put back took off the board: starting the note continues it. */
  taskId?: string;
}

/** A note as the owner saves it: without an `id` it is new. */
export type TodoNoteDraft = { id?: string; title: string; text: string; taskId?: string };

/** A card or a note on the list, by its id. */
export type TodoItemRef = { kind: 'card' | 'note'; id: string };

export interface TodoListRef {
  name: string;
  board: string | null;
  url: string | null;
}

/** A model the OpenCode sync can run on; `price` is USD per million tokens, null when OpenCode doesn't know it. */
export interface SyncModel { id: string; name: string; status: string; price: { input: number; output: number } | null }

/** What the sync run needs from the owner before it can go on. */
export type TodoAsk =
  | { kind: 'tools'; connector: string; tools: string[] }
  | { kind: 'lists'; lists: TodoListRef[] }
  | { kind: 'model'; models: SyncModel[]; suggested: string | null };

export interface TodoView {
  source: TodoSource | null;
  syncedAt: number | null;
  cards: TodoCard[];
  notes: TodoNote[];
  syncing: boolean;
  /** The running sync has gone on past two minutes and the owner has not said to keep going. */
  longSync: boolean;
  error: string | null;
  ask: TodoAsk | null;
  /** Whether tools are confirmed or a list picked, so "Set up again" has something to forget. */
  setUp: boolean;
  /** The Trello list the project reads; null for the agent source. */
  trello: TrelloPick | null;
  /** How often the panel polls a Trello list; null for the agent source. */
  pollMs: number | null;
  /** A quiet line under the source (offline, Trello busy); the list stays. */
  notice: string | null;
}

/** The loopback ports Trello's sign-in may call back on, first free one used: each is a callback URL on the Trello app. */
export const TRELLO_PORTS = [33333, 33334, 33335];

/** The state of the Trello connection, shared by every Trello project. */
export interface TrelloConnection {
  loaded: boolean; // the saved sign-in has been read: until then, not connected says nothing
  connected: boolean; // tokens held (in memory or on disk)
  username: string | null; // null until /members/me answered
  needsReconnect: boolean; // a refresh failed: every Trello project shows Reconnect
  connecting: boolean; // a Connect waits for the browser
  remembers: boolean; // tokens are kept on disk (false: Linux basic_text, or no encryption)
  ownClientId: string | null; // "Use my own Trello app"
  error: string | null; // why the last Connect failed
}

/** The board and list a project reads, with the labels that mark a card for the owner or as urgent. */
export interface TrelloPick {
  boardId: string;
  boardName: string;
  boardUrl: string;
  listId: string;
  listName: string;
  inProgressListId: string | null; // used from part 2
  mineLabelIds: string[]; // forOwner
  urgentLabelIds: string[]; // urgent
}

export interface TrelloBoardRef {
  id: string;
  name: string;
  url: string;
}

export interface TrelloLabel {
  id: string;
  name: string;
  color: string | null;
}

export interface TrelloBoardChoices {
  lists: { id: string; name: string }[];
  labels: TrelloLabel[];
}

/** A Trello card as its ticket reads it: live, with the ids its edits need. Never written to disk. */
export interface LiveCard {
  id: string;
  title: string;
  description: string;
  labels: TrelloLabel[];
  checklists: { id: string; name: string; items: { id: string; text: string; done: boolean }[] }[];
  /** The newest first, at most 50. */
  comments: { id: string; author: string; text: string; at: number }[];
  attachments: { id: string; name: string; url: string }[];
}

/** One change the owner makes to a Trello card. Nothing here deletes a card, a checklist or a comment. */
export type CardEdit =
  /** `base`: the text the edit started from. Changed in Trello since, the save asks, unless `overwrite`. */
  | { kind: 'text'; field: 'title' | 'description'; value: string; base: string; overwrite?: boolean }
  | { kind: 'label'; label: TrelloLabel; on: boolean }
  | { kind: 'tick'; itemId: string; done: boolean }
  | { kind: 'renameItem'; itemId: string; text: string }
  | { kind: 'removeItem'; itemId: string }
  | { kind: 'addItem'; checklistId: string; text: string }
  | { kind: 'addChecklist'; name: string }
  | { kind: 'comment'; text: string }
  | { kind: 'move'; listId: string }
  /** To just before another card of the list; null: last. */
  | { kind: 'rank'; beforeId: string | null }
  | { kind: 'archive'; on: boolean };

/** `card`: read again after an edit its ticket shows; null after one that only moves or archives it, and when it couldn't be read. */
export type CardEditResult = { kind: 'saved'; card: LiveCard | null } | { kind: 'conflict' };

/** A card Quick Add makes, at the top or the bottom of the project's to-do list. */
export interface NewCard {
  title: string;
  description: string;
  at: 'top' | 'bottom';
}

/** What a task started from a card keeps of it. */
export interface TaskCardRef {
  sourceKind: string;
  id: string;
  number: string | null;
  url: string | null;
  labels: string[];
  /** The card's place in the list when the task started, from 0. */
  position: number;
  urgent: boolean;
  /** The card's text, when Mainframe read the card itself: no connector the session may have holds it. */
  text?: string;
  /** Mainframe moved the card to the in-progress list as the task started. */
  inProgress?: boolean;
}
