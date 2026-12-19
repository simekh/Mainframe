import { existsSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import { ipcMain, shell } from 'electron';
import { IPC } from '../shared/ipc';
import { isImageFile } from '../shared/imageLabels';
import { isThemeName } from '../shared/theme';
import { isAgentName, type AgentChoice, type AgentName, type DiffRequest, type DiffScope, type DiffView, isDiffContext, type GitIdentity, type GitSettings, type ImageEntry, type Ping, type RendererConfig, type TaskAttachment, type TodoItemRef, type TerminalFont, type TerminalText, type TodoNoteDraft } from '../shared/types';
import { resolveClipboardPaste, type ClipboardReader } from './clipboard';
import { readImages, recordImages, unchanged } from './images/imageLog';
import { openLink } from './links';
import type { ManagerService } from './manager/managerService';
import type { Notifier } from './notify/notifier';
import type { ProjectRegistry, RegisteredProject } from './projectRegistry';
import type { SessionExit, SessionHost } from './pty/sessionHost';
import type { AgentSettingPatch, AgentsInUse } from './setup/agentsInUse';
import type { SetupFlow } from './setup/setupFlow';
import type { TaskService } from './tasks/taskService';
import { CARD_EDIT, NEW_CARD, TRELLO_PICK } from './todo/todoSchema';
import type { TodoService } from './todo/todoService';
import type { TrelloApi } from './todo/trello/trelloApi';
import type { TrelloAuth } from './todo/trello/trelloAuth';
import { boardChoices, listBoards } from './todo/trello/trelloSource';
import type { Updates } from './updates/updates';

/** Settings → Git's switches: the page may send only these, each a boolean. */
const GIT_FLAGS = ['colours', 'liveDiff', 'comments', 'commits', 'cardStatus', 'buttons'] as const;

/** A scope the page sent: All, Uncommitted, or a commit named by a string; anything else is refused. git.ts checks the commit. */
function diffScopeOf(raw: unknown): DiffScope {
  const { kind, sha } = (raw ?? {}) as Record<string, unknown>;
  if (kind === 'all' || kind === 'uncommitted') return { kind };
  if (kind === 'commit' && typeof sha === 'string') return { kind, sha };
  throw new Error("That diff can't be read");
}

/** A diff window's request: one of the scopes and one of the contexts; anything else is refused. */
export function diffRequestOf(raw: unknown): DiffRequest {
  const { scope, context } = (raw ?? {}) as Record<string, unknown>;
  if (!isDiffContext(context)) throw new Error("That diff can't be read");
  return { scope: diffScopeOf(scope), context };
}

/** The page's choice of agents, with only names in AGENT_ORDER; anything else is refused. */
function agentChoice(raw: unknown): AgentChoice {
  const { ticked, defaultAgent } = (raw ?? {}) as Record<string, unknown>;
  if (!Array.isArray(ticked) || !ticked.every(isAgentName) || !isAgentName(defaultAgent)) throw new Error("That choice of agents can't be used");
  return { ticked, defaultAgent };
}

/** The name and email sent with the first project, or undefined when the page sent none. */
function gitIdentity(raw: unknown): GitIdentity | undefined {
  const { name, email } = (raw ?? {}) as Record<string, unknown>;
  return typeof name === 'string' && typeof email === 'string' ? { name, email } : undefined;
}

export interface ClipboardDeps {
  /** Electron's clipboard: a paste reads it, and a terminal's copy keys write it. */
  clipboard: ClipboardReader & { writeText(text: string): Promise<void> };
  writeFile: (path: string, data: Buffer) => Promise<void>;
  newImagePath: () => string;
  /** The folder pasted images are saved to; one the agent took is copied from it into its conversation's folder. */
  pasteDir: string;
}

/** The one diff window, which shows a task of any open project. */
export interface DiffWindowControl {
  /** Taken at the click, so a slower read for an earlier one can be told apart. */
  nextSeq(): number;
  /** Taken at a re-read, so a slower one for the same open can be told apart. */
  nextRev(): number;
  show(view: DiffView): void;
  /** Holds a re-read's view as the current one, when it is still the latest; sends and focuses nothing. */
  keep(view: DiffView): void;
  current(): DiffView | null;
  close(): void;
}

/** An open project: its tasks, its manager and its to-do list. */
export interface Project extends RegisteredProject {
  service: TaskService;
  manager: ManagerService;
  todo: TodoService;
}

/**
 * The folder of the session's conversation, running or ended, asked of each open project's tasks and manager; each
 * answers only for its own sessions. Null for a session of no open project.
 */
function imagesDirOf(projects: ProjectRegistry<Project>, sessionId: string): string | null {
  for (const { dir } of projects.list()) {
    const project = projects.get(dir);
    const found = project && (project.service.imagesDir(sessionId) ?? project.manager.imagesDir(sessionId));
    if (found) return found;
  }
  return null;
}

/** The session's list of images; null for a session of no open project. */
export function imagesOf(projects: ProjectRegistry<Project>, sessionId: string): ImageEntry[] | null {
  const dir = imagesDirOf(projects, sessionId);
  return dir ? readImages(dir) : null;
}

/** A file New Task attaches: its absolute path, and a name to give its copy. */
const isAttachment = (a: unknown): a is TaskAttachment => {
  const { path, name } = (a ?? {}) as Record<string, unknown>;
  return typeof path === 'string' && isAbsolute(path) && typeof name === 'string';
};

/** The images the page says the agent took, each as its type and an image file by its name; anything else is refused. */
function addedImages(raw: unknown): { path: string; number: number }[] {
  const entries = Array.isArray(raw) ? raw.map((e) => (e ?? {}) as Record<string, unknown>) : null;
  const usable = (e: Record<string, unknown>) =>
    typeof e.path === 'string' && isAbsolute(e.path) && isImageFile(e.path) && Number.isInteger(e.number) && (e.number as number) > 0;
  if (!entries || !entries.every(usable)) throw new Error("Those images can't be recorded");
  return entries.map((e) => ({ path: e.path as string, number: e.number as number }));
}

/**
 * The calls that work before any project has started: the page's config, the setup screen's, and
 * opening a link (its How to install buttons). `begun` is the flow's `begin`, so the page's first
 * answer is never a screen it doesn't need.
 */
export function registerSetupIpc(
  rendererConfig: RendererConfig,
  flow: SetupFlow,
  begun: Promise<void>,
  /** Told why the projects couldn't start; it ends the app. */
  startFailed: (err: unknown) => void,
  openExternal: (url: string) => Promise<void>,
  /** Electron's clipboard, there from the setup screen on (it copies the command that installs git). */
  writeText: (text: string) => Promise<void>,
): void {
  ipcMain.handle(IPC.getConfig, () => rendererConfig);
  ipcMain.handle(IPC.openLink, (_e, url: unknown) => openLink(url, openExternal));
  ipcMain.handle(IPC.getSetup, async () => {
    await begun;
    return flow.view();
  });
  // The screen would wait for an answer that never comes, so a failure is told and ends the app; the page's invoke still rejects.
  const action = async (run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      startFailed(err);
      throw err;
    }
  };
  ipcMain.handle(IPC.setupLookAgain, () => action(() => flow.lookAgain()));
  ipcMain.handle(IPC.setupFindAgent, (_e, name: unknown) => (isAgentName(name) ? action(() => flow.findAgent(name)) : undefined));
  ipcMain.handle(IPC.setupUseAgent, (_e, name: unknown) => (isAgentName(name) ? action(() => flow.useAgent(name)) : undefined));
  ipcMain.handle(IPC.setupChooseProject, (_e, choice: unknown, identity: unknown) =>
    action(() => flow.chooseProject(agentChoice(choice), gitIdentity(identity))),
  );
  // A failed install is shown on the screen; only a start that fails once git is found ends the app.
  ipcMain.handle(IPC.setupInstallGit, () => action(() => flow.installGit()));
  ipcMain.on(IPC.copyText, (_e, text: unknown) => {
    if (typeof text === 'string') writeText(text).catch((err: unknown) => console.error('[clipboard] copy failed', err));
  });
}

/** The Settings calls: the whole app's, naming no project. Each saves through `agents`, which tells the page. */
export function registerSettingsIpc(agents: AgentsInUse, pickAgent: (name: AgentName) => Promise<string | undefined>): void {
  const agentOf = (name: unknown): AgentName => {
    if (!isAgentName(name)) throw new Error(`There is no agent ${String(name)}`);
    return name;
  };
  ipcMain.handle(IPC.getSettings, () => agents.view());
  ipcMain.handle(IPC.setAgentTicked, (_e, name: unknown, ticked: unknown) => agents.setTicked(agentOf(name), ticked === true));
  ipcMain.handle(IPC.setDefaultAgent, (_e, name: unknown) => agents.setDefault(agentOf(name)));
  // Not offered while the agent's env var names it: that path wins. One picker at a time: a call while one is open joins it.
  let finding: Promise<void> | null = null;
  ipcMain.handle(IPC.settingsFindAgent, (_e, name: unknown) => {
    const agent = agentOf(name);
    if (agents.view().agents[agent].fromEnv) return;
    finding ??= (async () => {
      const path = await pickAgent(agent);
      if (path !== undefined) await agents.find(agent, path);
    })().finally(() => (finding = null));
    return finding;
  });
  ipcMain.handle(IPC.setAgentOptions, (_e, name: unknown, raw: unknown) => {
    // Only these two, each as its type: anything else the page sends is left out.
    const { managerAgent, syncModel } = (raw ?? {}) as Record<string, unknown>;
    const patch: AgentSettingPatch = {};
    if (managerAgent === null || typeof managerAgent === 'string') patch.managerAgent = managerAgent;
    if (typeof syncModel === 'string') patch.syncModel = syncModel;
    agents.saveAgentSetting(agentOf(name), patch);
  });
  ipcMain.handle(IPC.setTerminalText, (_e, raw: unknown) => {
    const { fontSize, lineHeight, font } = (raw ?? {}) as Record<string, unknown>;
    const patch: Partial<TerminalText> = {};
    if (typeof fontSize === 'number') patch.fontSize = fontSize;
    if (typeof lineHeight === 'number') patch.lineHeight = lineHeight;
    // AgentsInUse refuses a font it doesn't know.
    if (typeof font === 'string') patch.font = font as TerminalFont;
    agents.setTerminalText(patch);
  });
  ipcMain.handle(IPC.setNotify, (_e, on: unknown) => agents.setNotify(on === true));
  ipcMain.handle(IPC.setTheme, (_e, name: unknown) => {
    if (!isThemeName(name)) throw new Error('Unknown theme');
    agents.setTheme(name);
  });
  ipcMain.handle(IPC.setGit, (_e, raw: unknown) => {
    const fields = (raw ?? {}) as Record<string, unknown>;
    const patch: Partial<GitSettings> = {};
    for (const key of GIT_FLAGS) if (typeof fields[key] === 'boolean') patch[key] = fields[key];
    if (typeof fields.editor === 'string') patch.editor = fields.editor;
    agents.setGit(patch);
  });
  ipcMain.handle(IPC.opencodeChoices, () => agents.opencodeChoices());
  ipcMain.handle(IPC.taskModelChoices, (_e, agent: unknown) => agents.taskModelChoices(agentOf(agent)));
}

/** A ping from the page, with its four strings; anything else is dropped. */
function pingOf(raw: unknown): Ping | null {
  const { dir, taskId, title, body } = (raw ?? {}) as Record<string, unknown>;
  return [dir, taskId, title, body].every((v) => typeof v === 'string') ? ({ dir, taskId, title, body } as Ping) : null;
}

/** The notifications: the page's pings, and the count for the app's icon with Windows' overlay mark for it. */
export function registerNotifyIpc(notifier: Notifier, showCount: (count: number, overlay: string | null) => void): void {
  ipcMain.on(IPC.ping, (_e, raw: unknown) => {
    const p = pingOf(raw);
    if (p) notifier.ping(p);
  });
  ipcMain.on(IPC.setAttention, (_e, count: unknown, overlay: unknown) => {
    if (!Number.isInteger(count) || (count as number) < 0) return;
    showCount(count as number, typeof overlay === 'string' && overlay.startsWith('data:image/png;base64,') ? overlay : null);
  });
}

/** The update calls take nothing from the page. */
export function registerUpdateIpc(updates: Updates): void {
  ipcMain.handle(IPC.getUpdate, () => updates.view());
  ipcMain.handle(IPC.checkForUpdates, () => updates.check());
  ipcMain.handle(IPC.installUpdate, () => updates.install());
}

/** The Trello calls: the whole app's, naming no project. A change to the sign-in reaches the page through `auth`'s onChange. */
export function registerTrelloIpc(auth: TrelloAuth, api: TrelloApi): void {
  ipcMain.handle(IPC.getTrello, () => auth.view());
  ipcMain.handle(IPC.connectTrello, () => auth.connect());
  ipcMain.handle(IPC.disconnectTrello, () => auth.disconnect());
  ipcMain.handle(IPC.setTrelloClientId, (_e, id: unknown) => {
    if (id !== null && typeof id !== 'string') throw new Error("That client id can't be used");
    return auth.setOwnClientId(id);
  });
  ipcMain.handle(IPC.trelloBoards, () => listBoards(api));
  ipcMain.handle(IPC.trelloBoardChoices, (_e, boardId: unknown) => {
    if (typeof boardId !== 'string' || !boardId) throw new Error("That Trello board can't be used");
    return boardChoices(api, boardId);
  });
}

export function registerIpc(
  /** Sends to the window, unless it has gone. */
  send: (channel: string, payload: unknown) => void,
  projects: ProjectRegistry<Project>,
  /** Asks for a folder and opens it; says why itself when it can't. */
  openPicked: () => Promise<void>,
  host: SessionHost,
  clipboardDeps: ClipboardDeps,
  diff: DiffWindowControl,
): void {
  ipcMain.handle(IPC.listProjects, () => projects.list());
  ipcMain.handle(IPC.openProject, () => openPicked());
  ipcMain.handle(IPC.closeProject, (_e, dir: string) => projects.close(dir));
  ipcMain.handle(IPC.moveProject, (_e, dir: string, to: number) => projects.move(dir, to));

  const projectOf = (dir: string): Project => {
    const project = projects.get(dir);
    if (!project) throw new Error(`The project ${dir} is not open`);
    return project;
  };
  const tasksOf = (dir: string) => projectOf(dir).service;
  const managerOf = (dir: string) => projectOf(dir).manager;
  const todoOf = (dir: string) => projectOf(dir).todo;

  // Rejections reach the renderer's invoke, which shows them.
  ipcMain.handle(IPC.listTasks, (_e, dir: string) => tasksOf(dir).list());
  ipcMain.handle(IPC.startCheck, (_e, dir: string) => tasksOf(dir).startCheck());
  ipcMain.handle(IPC.codexClaudeMdNote, (_e, dir: string) => tasksOf(dir).codexClaudeMdNote());
  // Only these eight: a card reaches `start` through the Todo service alone, which checks it against the synced list.
  ipcMain.handle(
    IPC.startTask,
    (
      _e,
      dir: string,
      { title, description, noQuestions, nameIt, agent, model, effort, attachments }:
        { title: string; description: string; noQuestions: boolean; nameIt?: unknown; agent?: unknown; model?: unknown; effort?: unknown; attachments?: unknown },
    ) =>
      tasksOf(dir).start({
        title,
        description,
        noQuestions,
        nameIt: nameIt === true,
        ...(isAgentName(agent) && { agent }),
        ...(typeof model === 'string' && { model }),
        ...(typeof effort === 'string' && { effort }),
        ...(Array.isArray(attachments) && attachments.every(isAttachment) && { attachments }),
      }),
  );
  ipcMain.handle(IPC.reopenTask, (_e, dir: string, taskId: string) => todoOf(dir).reopenTask(taskId));
  ipcMain.handle(IPC.discardPreview, (_e, dir: string, taskId: string) => tasksOf(dir).discardPreview(taskId));
  ipcMain.handle(IPC.discardTask, (_e, dir: string, taskId: string) => tasksOf(dir).discard(taskId));
  ipcMain.handle(IPC.continueTask, (_e, dir: string, taskId: string) => todoOf(dir).continueTask(taskId));
  ipcMain.handle(IPC.changedFiles, (_e, dir: string, taskId: string, scope: unknown) =>
    tasksOf(dir).changedFiles(taskId, scope === undefined ? undefined : diffScopeOf(scope)),
  );
  ipcMain.handle(IPC.cardGitStatus, (_e, dir: string) => tasksOf(dir).cardGitStatus());
  ipcMain.handle(IPC.openDiff, async (_e, dir: string, taskId: string, path: string) => {
    const seq = diff.nextSeq();
    // A click keeps the context the window shows.
    const req: DiffRequest = { scope: { kind: 'all' }, context: diff.current()?.context ?? 3 };
    const { taskTitle, result, commits } = await tasksOf(dir).diff(taskId, path, req);
    diff.show({ seq, rev: 0, dir, taskId, projectName: basename(dir), taskTitle, focus: path, ...req, result, commits });
  });
  ipcMain.handle(IPC.getDiff, () => diff.current());
  ipcMain.handle(IPC.diffRead, async (_e, dir: string, taskId: string, raw: unknown, focus: string, seq: unknown) => {
    const rev = diff.nextRev();
    const req = diffRequestOf(raw);
    if (typeof seq !== 'number') throw new Error("That diff can't be read");
    const { taskTitle, result, commits } = await tasksOf(dir).diff(taskId, focus, req);
    const view: DiffView = { seq, rev, dir, taskId, projectName: basename(dir), taskTitle, focus, ...req, result, commits };
    diff.keep(view);
    return view;
  });
  ipcMain.on(IPC.closeDiff, () => diff.close());
  ipcMain.handle(IPC.sendReview, (_e, dir: string, taskId: string, text: unknown) => {
    if (typeof text !== 'string') throw new Error("Those comments can't be sent");
    tasksOf(dir).sendReview(taskId, text);
  });
  ipcMain.handle(IPC.openFile, (_e, dir: string, taskId: string, path: unknown, line: unknown) => {
    if (typeof path !== 'string' || !(line === null || (Number.isInteger(line) && (line as number) > 0)))
      throw new Error("That file can't be opened");
    return tasksOf(dir).openFile(taskId, path, line as number | null);
  });
  ipcMain.handle(IPC.gitActions, (_e, dir: string, taskId: string) => tasksOf(dir).gitActions(taskId));
  ipcMain.handle(IPC.gitCommit, (_e, dir: string, taskId: string, message: unknown) => {
    if (typeof message !== 'string') throw new Error('Write a commit message');
    return tasksOf(dir).commitTask(taskId, message);
  });
  ipcMain.handle(IPC.gitPush, (_e, dir: string, taskId: string) => tasksOf(dir).pushTask(taskId));
  ipcMain.handle(IPC.gitMerge, (_e, dir: string, taskId: string) => tasksOf(dir).mergeTask(taskId));
  ipcMain.handle(IPC.gitUpdate, (_e, dir: string, taskId: string) => tasksOf(dir).updateTask(taskId));
  ipcMain.on(IPC.closeTask, (_e, dir: string, taskId: string) => {
    try {
      tasksOf(dir).close(taskId);
    } catch (err) {
      console.error(`[tasks] could not close task ${taskId}`, err);
    }
  });

  ipcMain.handle(IPC.getManager, (_e, dir: string) => managerOf(dir).view());
  ipcMain.handle(IPC.restartManager, (_e, dir: string) => managerOf(dir).start());

  ipcMain.handle(IPC.getTodo, (_e, dir: string) => todoOf(dir).view());
  // What a sync, an allow or a pick found shows in the view, which `todoChanged` sends: the call itself resolves with nothing.
  ipcMain.handle(IPC.syncTodo, async (_e, dir: string) => {
    await todoOf(dir).sync();
  });
  // Not `close()`, which refuses every later sync.
  ipcMain.handle(IPC.cancelTodoSync, (_e, dir: string) => todoOf(dir).cancel());
  ipcMain.handle(IPC.keepTodoSync, (_e, dir: string) => todoOf(dir).keepSyncing());
  ipcMain.handle(IPC.confirmTodoTools, async (_e, dir: string) => {
    await todoOf(dir).confirmTools();
  });
  ipcMain.handle(IPC.pickTodoList, async (_e, dir: string, index: number) => {
    await todoOf(dir).pickList(index);
  });
  ipcMain.handle(IPC.pickTodoModel, async (_e, dir: string, id: string) => {
    await todoOf(dir).pickModel(id);
  });
  ipcMain.handle(IPC.resetTodoSource, (_e, dir: string) => todoOf(dir).resetSource());
  ipcMain.handle(IPC.saveTodoNote, (_e, dir: string, note: TodoNoteDraft) => todoOf(dir).saveNote(note));
  ipcMain.handle(IPC.deleteTodoNote, (_e, dir: string, id: string) => todoOf(dir).deleteNote(id));
  ipcMain.handle(
    IPC.startTodoItem,
    (_e, dir: string, { item, noQuestions, ownersCard }: { item: TodoItemRef; noQuestions: boolean; ownersCard?: boolean }) =>
      todoOf(dir).startItem(item, { noQuestions, ownersCard }),
  );
  ipcMain.handle(IPC.putBackTask, (_e, dir: string, taskId: string) => todoOf(dir).putBack(taskId));
  ipcMain.handle(IPC.useTrello, async (_e, dir: string, raw: unknown) => {
    const pick = TRELLO_PICK.safeParse(raw);
    if (!pick.success) throw new Error("That Trello list can't be used");
    await todoOf(dir).useTrello(pick.data);
  });
  ipcMain.handle(IPC.pollTodo, async (_e, dir: string) => {
    // Only a Trello list is polled: an agent's run costs the owner, so only their Sync starts one.
    const todo = todoOf(dir);
    if (todo.view().trello) await todo.sync({ quiet: true });
  });
  ipcMain.handle(IPC.openCard, (_e, dir: string, cardId: string) => todoOf(dir).openCard(cardId));
  ipcMain.handle(IPC.editCard, (_e, dir: string, cardId: string, raw: unknown) => {
    const edit = CARD_EDIT.safeParse(raw);
    if (!edit.success) throw new Error("That change can't be made");
    return todoOf(dir).editCard(cardId, edit.data);
  });
  ipcMain.handle(IPC.addCard, (_e, dir: string, raw: unknown) => {
    const card = NEW_CARD.safeParse(raw);
    if (!card.success) throw new Error("That card can't be added");
    return todoOf(dir).addCard(card.data);
  });

  // Logged, never thrown: it must not escape the PTY's exit callback or replace a spawn error.
  const sessionEnded = (
    owner: { onSessionExit(sessionId: string, exit?: SessionExit): void },
    sessionId: string,
    exit?: SessionExit,
  ) => {
    try {
      owner.onSessionExit(sessionId, exit);
    } catch (err) {
      console.error(`[sessions] could not record the end of session ${sessionId}`, err);
    }
  };

  ipcMain.handle(IPC.spawn, (_e, req: { sessionId: string; cols: number; rows: number }) => {
    const { sessionId, cols, rows } = req;
    // A reloaded window mounts the terminals of sessions that still run. Their PTY already sends
    // to this window; it takes the new terminal's size, and is resumed in case the old one had
    // paused it. The new page knows nothing of their state yet: it gets the last one again.
    if (host.has(sessionId)) {
      host.resize(sessionId, cols, rows);
      host.resume(sessionId);
      send(IPC.status, { sessionId, status: host.status(sessionId) });
      return;
    }
    const owner = projects.ownerOf(sessionId);
    if (!owner) throw new Error(`Unknown session ${sessionId}`);
    try {
      host.spawn(sessionId, { ...owner.launchSpec(sessionId), cols, rows }, {
        onData: (data) => send(IPC.data, { sessionId, data }),
        onStatus: (status) => {
          // The state first: a task list the report changes (a merged mark cleared) is never drawn with the old state.
          send(IPC.status, { sessionId, status });
          owner.noteStatus(sessionId, status?.state ?? null);
        },
        onExit: (exit) => {
          send(IPC.exit, { sessionId, exitCode: exit.exitCode, signal: exit.signal });
          sessionEnded(owner, sessionId, exit);
        },
      });
    } catch (err) {
      // The terminal shows the error; its task or the manager stops rather than wait for an exit that never comes.
      sessionEnded(owner, sessionId);
      throw err;
    }
  });
  ipcMain.handle(IPC.resolvePaste, () =>
    resolveClipboardPaste(clipboardDeps.clipboard, clipboardDeps.writeFile, clipboardDeps.newImagePath),
  );
  ipcMain.handle(IPC.getImages, (_e, sessionId: unknown) => (typeof sessionId === 'string' && imagesOf(projects, sessionId)) || []);
  ipcMain.handle(IPC.recordImages, (_e, sessionId: unknown, raw: unknown) => {
    const added = addedImages(raw);
    const dir = typeof sessionId === 'string' ? imagesDirOf(projects, sessionId) : null;
    if (!dir) throw new Error(`Unknown session ${String(sessionId)}`);
    send(IPC.images, { sessionId, images: recordImages(dir, added, clipboardDeps.pasteDir) });
  });
  ipcMain.handle(IPC.showImageInFolder, (_e, sessionId: unknown, index: unknown) => {
    if (typeof sessionId !== 'string' || !Number.isInteger(index)) return;
    const entry = imagesOf(projects, sessionId)?.[index as number];
    if (entry && existsSync(entry.path) && unchanged(entry)) shell.showItemInFolder(entry.path);
  });
  ipcMain.on(IPC.write, (_e, sessionId: string, data: string) => host.write(sessionId, data));
  ipcMain.on(IPC.resize, (_e, sessionId: string, cols: number, rows: number) => host.resize(sessionId, cols, rows));
  ipcMain.on(IPC.pause, (_e, sessionId: string) => host.pause(sessionId));
  ipcMain.on(IPC.resume, (_e, sessionId: string) => host.resume(sessionId));
}
