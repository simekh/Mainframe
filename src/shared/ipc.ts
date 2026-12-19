import type { ThemeName } from './theme';
import type {
  AgentChoice,
  GitIdentity,
  GitSettings,
  AgentName,
  CardEdit,
  CardEditResult,
  CheckResult,
  CardGitStatus,
  ChangedFile,
  DiscardPreview,
  GitActions,
  ClipboardPaste,
  DiffRequest,
  DiffScope,
  DiffView,
  ImageEntry,
  LiveCard,
  ManagerView,
  ModelChoices,
  NewCard,
  OpencodeChoices,
  TaskAttachment,
  TerminalText,
  Ping,
  PtyDataEvent,
  ProjectView,
  PtyExitEvent,
  RendererConfig,
  SettingsView,
  SetupView,
  StartCheck,
  StatusEvent,
  TaskView,
  TodoItemRef,
  TodoNote,
  TodoNoteDraft,
  TodoView,
  TrelloBoardChoices,
  TrelloBoardRef,
  TrelloConnection,
  TrelloPick,
  UpdateView,
} from './types';

export const IPC = {
  getConfig: 'app:get-config',
  getSetup: 'setup:get',
  setupChanged: 'setup:changed',
  setupLookAgain: 'setup:look-again',
  setupFindAgent: 'setup:find-agent',
  setupUseAgent: 'setup:use-agent',
  setupChooseProject: 'setup:choose-project',
  setupInstallGit: 'setup:install-git',
  listProjects: 'projects:list',
  openProject: 'projects:open',
  closeProject: 'projects:close',
  moveProject: 'projects:move',
  projectsChanged: 'projects:changed',
  showProject: 'projects:show',
  listTasks: 'tasks:list',
  startCheck: 'tasks:start-check',
  codexClaudeMdNote: 'tasks:codex-claude-md-note',
  startTask: 'tasks:start',
  reopenTask: 'tasks:reopen',
  closeTask: 'tasks:close',
  discardPreview: 'tasks:discard-preview',
  discardTask: 'tasks:discard',
  continueTask: 'tasks:continue',
  changedFiles: 'tasks:changed-files',
  cardGitStatus: 'tasks:card-git-status',
  openDiff: 'diff:open',
  getDiff: 'diff:get',
  diffRead: 'diff:read',
  closeDiff: 'diff:close',
  sendReview: 'diff:send-review',
  openFile: 'diff:open-file',
  gitActions: 'git:actions',
  gitCommit: 'git:commit',
  gitPush: 'git:push',
  gitMerge: 'git:merge',
  gitUpdate: 'git:update',
  diffChanged: 'diff:changed',
  tasksChanged: 'tasks:changed',
  getManager: 'manager:get',
  restartManager: 'manager:restart',
  managerChanged: 'manager:changed',
  getTodo: 'todo:get',
  todoChanged: 'todo:changed',
  syncTodo: 'todo:sync',
  cancelTodoSync: 'todo:cancel-sync',
  keepTodoSync: 'todo:keep-sync',
  confirmTodoTools: 'todo:confirm-tools',
  pickTodoList: 'todo:pick-list',
  pickTodoModel: 'todo:pick-model',
  resetTodoSource: 'todo:reset-source',
  saveTodoNote: 'todo:save-note',
  deleteTodoNote: 'todo:delete-note',
  startTodoItem: 'todo:start-item',
  putBackTask: 'todo:put-back',
  useTrello: 'todo:use-trello',
  pollTodo: 'todo:poll',
  openCard: 'todo:open-card',
  editCard: 'todo:edit-card',
  addCard: 'todo:add-card',
  getTrello: 'trello:get',
  trelloChanged: 'trello:changed',
  connectTrello: 'trello:connect',
  disconnectTrello: 'trello:disconnect',
  setTrelloClientId: 'trello:set-client-id',
  trelloBoards: 'trello:boards',
  trelloBoardChoices: 'trello:board-choices',
  spawn: 'pty:spawn',
  write: 'pty:write',
  resize: 'pty:resize',
  pause: 'pty:pause',
  resume: 'pty:resume',
  data: 'pty:data',
  exit: 'pty:exit',
  status: 'session:status',
  resolvePaste: 'clipboard:resolve-paste',
  copyText: 'clipboard:copy-text',
  getImages: 'images:get',
  recordImages: 'images:record',
  images: 'images:changed',
  showImageInFolder: 'images:show-in-folder',
  openLink: 'shell:open-link',
  getSettings: 'settings:get',
  settingsChanged: 'settings:changed',
  setAgentTicked: 'settings:set-ticked',
  setDefaultAgent: 'settings:set-default',
  settingsFindAgent: 'settings:find-agent',
  setAgentOptions: 'settings:set-options',
  setTerminalText: 'settings:set-terminal-text',
  setNotify: 'settings:set-notify',
  setTheme: 'settings:set-theme',
  setGit: 'settings:set-git',
  themeChanged: 'theme:changed',
  opencodeChoices: 'settings:opencode-choices',
  taskModelChoices: 'tasks:model-choices',
  showSettings: 'settings:show',
  showShortcuts: 'shortcuts:show',
  getUpdate: 'updates:get',
  updateChanged: 'updates:changed',
  checkForUpdates: 'updates:check',
  installUpdate: 'updates:install',
  menuCheckForUpdates: 'updates:menu-check',
  ping: 'notify:ping',
  setAttention: 'notify:attention',
  showTask: 'notify:show-task',
  notifyProblem: 'notify:problem',
} as const;

/**
 * What the preload exposes to the renderer as `window.mainframe`. The task, manager and Todo calls and
 * events name their project by its folder (`ProjectView.dir`); the PTY ones need only the session id,
 * which no two projects share.
 */
export interface MainframeApi {
  /** The system Mainframe runs on, there from the start: the page needn't wait for it. */
  platform: NodeJS.Platform;
  getConfig(): Promise<RendererConfig>;
  /**
   * The setup screen to show, once main has checked git and the agents: null when none is needed, which
   * also means the projects have started. The project calls below are answered only from then on.
   */
  getSetup(): Promise<SetupView | null>;
  /** Every change to the setup screen, with the whole view; null once the projects have started. */
  onSetup(cb: (view: SetupView | null) => void): () => void;
  /** Checks again what was not found. Rejects when Mainframe can't start, and main then says why and ends the app. */
  setupLookAgain(): Promise<void>;
  /** Asks for the agent's program file, and uses it if it works. Not offered while the agent's env var names it. */
  setupFindAgent(name: AgentName): Promise<void>;
  /** At a later start whose ticked agents don't work: ticks this found agent, makes it the default, and starts. */
  setupUseAgent(name: AgentName): Promise<void>;
  /**
   * Saves git's name and email when the view asks for them, then asks for the first project's folder and starts
   * Mainframe on it with this choice of agents; rejects a choice that can't be used.
   */
  setupChooseProject(choice: AgentChoice, identity?: GitIdentity): Promise<void>;
  /** Starts the platform's git installer; the view says how it goes. */
  setupInstallGit(): Promise<void>;
  /** The open projects, in the order the list shows them. */
  listProjects(): Promise<ProjectView[]>;
  /** Asks for a folder and opens it as a project; main says why when it can't. */
  openProject(): Promise<void>;
  /** Ends the project's sessions as Quit does, so they come back when it opens again. */
  closeProject(dir: string): Promise<void>;
  /** Puts the open project at `to` in the list; the new list comes back through `onProjects`. */
  moveProject(dir: string, to: number): Promise<void>;
  /** Every change to the open projects, with the whole list. */
  onProjects(cb: (projects: ProjectView[]) => void): () => void;
  /** A project the owner just opened, or picked again while it was open, to bring on screen. */
  onShowProject(cb: (dir: string) => void): () => void;
  listTasks(dir: string): Promise<TaskView[]>;
  startCheck(dir: string): Promise<StartCheck | null>;
  /** The Codex config file to list CLAUDE.md in, when Codex wouldn't read the project's; asked afresh each time. */
  codexClaudeMdNote(dir: string): Promise<string | null>;
  /** Without `agent`, the task runs on the default agent. */
  startTask(dir: string, req: { title: string; description: string; noQuestions: boolean; nameIt?: boolean; agent?: AgentName; model?: string; effort?: string; attachments?: TaskAttachment[] }): Promise<TaskView>;
  reopenTask(dir: string, taskId: string): Promise<TaskView>;
  closeTask(dir: string, taskId: string): void;
  /** What a Discard of the paused task would lose. */
  discardPreview(dir: string, taskId: string): Promise<DiscardPreview>;
  /** Removes a paused task's worktree and branch, forced, and moves it to Discarded; rejects with why it couldn't. */
  discardTask(dir: string, taskId: string): Promise<void>;
  /** Brings a put-back, finished or discarded task back to the board, on its branch. */
  continueTask(dir: string, taskId: string): Promise<TaskView>;
  /** What the task changed in its worktree in `scope` (all since it left the base by default); null without a worktree. */
  changedFiles(dir: string, taskId: string, scope?: DiffScope): Promise<ChangedFile[] | null>;
  /** The git of each of the project's tasks on the board, by task id; none while Git status on cards is off. */
  cardGitStatus(dir: string): Promise<Record<string, CardGitStatus>>;
  /** Opens the diff window on the task's changes, scrolled to `path`; reads them afresh each time. */
  openDiff(dir: string, taskId: string, path: string): Promise<void>;
  /** The diff window's current view; null before the first open. */
  getDiff(): Promise<DiffView | null>;
  /**
   * Reads the task's changes again for the open `seq` the window shows, as `req` asks: the window's next view of it,
   * held as its current one when still the latest. Never focuses or reloads the window.
   */
  diffRead(dir: string, taskId: string, req: DiffRequest, focus: string, seq: number): Promise<DiffView>;
  onDiff(cb: (view: DiffView) => void): () => void;
  closeDiff(): void;
  /** Sends the window's comments to the task's session as one paste and an Enter; rejects with why it can't now. */
  sendReview(dir: string, taskId: string, text: string): Promise<void>;
  /** Opens a task's file, by its path in the worktree, in the owner's editor at `line`; rejects with why it can't. */
  openFile(dir: string, taskId: string, path: string, line: number | null): Promise<void>;
  /** What the side panel's git buttons act on for the task; rejects while they are off or it has no worktree. */
  gitActions(dir: string, taskId: string): Promise<GitActions>;
  /** Each runs git on the task's branch from Mainframe, not the agent; rejects with git's words, or why it won't. */
  gitCommit(dir: string, taskId: string, message: string): Promise<void>;
  gitPush(dir: string, taskId: string): Promise<void>;
  /** Fast-forwards the base branch to the task's. */
  gitMerge(dir: string, taskId: string): Promise<void>;
  /** Merges the base branch into the task's worktree. */
  gitUpdate(dir: string, taskId: string): Promise<void>;
  /** Every change to a project's tasks, with its whole list. */
  onTasks(cb: (e: { dir: string; tasks: TaskView[] }) => void): () => void;
  getManager(dir: string): Promise<ManagerView>;
  /** Launches the manager again, carrying on its chat, unless it runs; rejects with why it couldn't. */
  restartManager(dir: string): Promise<ManagerView>;
  /** Every change to a project's manager session. */
  onManager(cb: (e: { dir: string; view: ManagerView }) => void): () => void;
  getTodo(dir: string): Promise<TodoView>;
  /** Every change to a project's Todo panel, with its whole view. */
  onTodo(cb: (e: { dir: string; view: TodoView }) => void): () => void;
  /** Reads the list with a background run; what it found, asked or failed with shows in the view. */
  syncTodo(dir: string): Promise<void>;
  /** Stops the project's running sync, which leaves the list and the view's error as they were; a later sync starts afresh. */
  cancelTodoSync(dir: string): Promise<void>;
  keepTodoSync(dir: string): Promise<void>;
  /** Allows the tools the sync asked about to read the list, and syncs again. */
  confirmTodoTools(dir: string): Promise<void>;
  /** Picks the list the sync asked about, by its index in the ask, and syncs again. */
  pickTodoList(dir: string, index: number): Promise<void>;
  /** Picks the model the sync asked about, by its id, saves it for every project, and syncs again. */
  pickTodoModel(dir: string, id: string): Promise<void>;
  /** Forgets the allowed tools and the picked list; the cards and notes stay. */
  resetTodoSource(dir: string): Promise<void>;
  /** Adds a note, or changes the one with `id`. */
  saveTodoNote(dir: string, note: TodoNoteDraft): Promise<TodoNote>;
  deleteTodoNote(dir: string, id: string): Promise<void>;
  /**
   * Starts a task from a card or a note. A note leaves the list once its task has started. A card marked for the owner
   * starts only with `ownersCard`, which only the ticket's Start anyway sets: the owner chose it.
   */
  startTodoItem(dir: string, req: { item: TodoItemRef; noQuestions: boolean; ownersCard?: boolean }): Promise<TaskView>;
  /**
   * Puts a paused task back on the to-do list. A card's task has its agent move the card first, so this resolves only
   * once that session has ended; rejects with why it couldn't.
   */
  putBackTask(dir: string, taskId: string): Promise<void>;
  /** Reads this Trello list from now on, in place of the agent sync, and syncs; a pick that isn't one is refused. */
  useTrello(dir: string, pick: TrelloPick): Promise<void>;
  /** The panel's timed read: a quiet sync, which shows no syncing. */
  pollTodo(dir: string): Promise<void>;
  /** A card of the project's Trello list as it is now. */
  openCard(dir: string, cardId: string): Promise<LiveCard>;
  /** Makes one change to a Trello card; resolves once the list shows it, or as a conflict, with nothing changed, when a save would overwrite a text changed in Trello since. */
  editCard(dir: string, cardId: string, edit: CardEdit): Promise<CardEditResult>;
  /** Adds a card to the project's Trello list; resolves once the list shows it. */
  addCard(dir: string, card: NewCard): Promise<void>;
  /** The Trello calls are the whole app's, like Settings: one sign-in for every project. */
  getTrello(): Promise<TrelloConnection>;
  /** Every change to the Trello sign-in, with the whole view. */
  onTrello(cb: (view: TrelloConnection) => void): () => void;
  /** Signs in through the browser; how it went shows in the view. */
  connectTrello(): Promise<void>;
  disconnectTrello(): Promise<void>;
  /** Signs in with the user's own OAuth app from now on, or Mainframe's with null; a change disconnects. */
  setTrelloClientId(id: string | null): Promise<void>;
  /** The open boards of the signed-in user. */
  trelloBoards(): Promise<TrelloBoardRef[]>;
  /** The board's lists and labels, to pick from. */
  trelloBoardChoices(boardId: string): Promise<TrelloBoardChoices>;
  /** The PTY calls and events below take a task's or the manager's `session.id`. */
  spawn(req: { sessionId: string; cols: number; rows: number }): Promise<void>;
  write(sessionId: string, data: string): void;
  resize(sessionId: string, cols: number, rows: number): void;
  pause(sessionId: string): void;
  resume(sessionId: string): void;
  resolvePaste(): Promise<ClipboardPaste>;
  /** Puts the text on the clipboard, through main: the page's `navigator.clipboard` refuses when the document isn't focused. */
  copyText(text: string): void;
  /** Opens a web page in the owner's browser; main passes on only http: and https: addresses. */
  openLink(url: string): Promise<void>;
  /** The images the session's conversation received, in order, also once it has ended; none for a session of no open project. Each loads from `imageUrl(sessionId, index)`. */
  getImages(sessionId: string): Promise<ImageEntry[]>;
  /** Adds images the agent took to the session's list; a pasted one is copied into the conversation's folder. The new list comes through `onImages`. */
  recordImages(sessionId: string, added: { path: string; number: number }[]): Promise<void>;
  /** Every change to a session's list of images, with the whole list. */
  onImages(cb: (e: { sessionId: string; images: ImageEntry[] }) => void): () => void;
  /** Shows the listed image in Finder, Explorer or the file manager; nothing when its file has gone or changed. */
  showImageInFolder(sessionId: string, index: number): Promise<void>;
  getPathForFile(file: File): string;
  onData(cb: (e: PtyDataEvent) => void): () => void;
  onExit(cb: (e: PtyExitEvent) => void): () => void;
  onStatus(cb: (e: StatusEvent) => void): () => void;
  /** The Settings calls are the whole app's, for every open project at once; each rejects with why when it can't. */
  getSettings(): Promise<SettingsView>;
  /** Every saved change to Settings, with the whole view. */
  onSettings(cb: (view: SettingsView) => void): () => void;
  setAgentTicked(name: AgentName, ticked: boolean): Promise<void>;
  setDefaultAgent(name: AgentName): Promise<void>;
  /** Asks for the agent's program file, and uses it if it works. Not offered while the agent's env var names it. */
  settingsFindAgent(name: AgentName): Promise<void>;
  /** `managerAgent: null` goes back to OpenCode's own default. */
  setAgentOptions(name: AgentName, patch: { managerAgent?: string | null; syncModel?: string }): Promise<void>;
  /** Only the values sent are changed; one outside the limits is refused. */
  setTerminalText(patch: Partial<TerminalText>): Promise<void>;
  /** Turns the pings for a card that needs the user on or off. */
  setNotify(on: boolean): Promise<void>;
  /** Saves the colour theme; every window follows it. */
  setTheme(name: ThemeName): Promise<void>;
  /** Only the values sent are changed; an editor command over more than one line, or with another control character than a tab, is refused. */
  setGit(patch: Partial<GitSettings>): Promise<void>;
  /** Each change of theme, sent to every window, the diff window's too. */
  onTheme(cb: (name: ThemeName) => void): () => void;
  opencodeChoices(): Promise<OpencodeChoices>;
  /** The models and efforts New Task offers for `agent`; the whole app's, like Settings. */
  taskModelChoices(agent: AgentName): Promise<ModelChoices>;
  /** Cmd+, or Ctrl+, from main: the page opens Settings unless the setup screen or another dialog shows. */
  onShowSettings(cb: () => void): () => void;
  /** From the Mac's menu: the page opens Keyboard Shortcuts unless the setup screen or another dialog shows. */
  onShowShortcuts(cb: () => void): () => void;
  /** The update calls are the whole app's, like Settings. Answers once the running version is known. */
  getUpdate(): Promise<UpdateView>;
  /** Every change to the update state, with the whole view. */
  onUpdate(cb: (view: UpdateView) => void): () => void;
  /** Checks the clone's remote now; never rejects, a failure comes back with why. */
  checkForUpdates(): Promise<CheckResult>;
  /** Quits and lets start.mjs update and start Mainframe again; rejects when the update must be made by hand. */
  installUpdate(): Promise<void>;
  /** Check for Updates… in the Mac menu: the page checks and says the result. */
  onCheckForUpdates(cb: () => void): () => void;
  /** A card that has just entered Needs you: main shows the notification, unless Settings has them off. */
  ping(p: Ping): void;
  /** How many cards wait in Needs you in every open project, for the app's icon; `overlay` is Windows' taskbar mark for it. */
  setAttention(count: number, overlay: string | null): void;
  /** A click on a notification: the card to bring on screen. */
  onShowTask(cb: (e: { dir: string; taskId: string }) => void): () => void;
  /** Why the last notification wasn't shown; null once one is. */
  onNotifyProblem(cb: (why: string | null) => void): () => void;
}
