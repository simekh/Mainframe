import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  safeStorage,
  session,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type OpenDialogOptions,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import { IPC } from '../shared/ipc';
import { THEME_DEFAULT, WINDOW_BACKGROUND, type ThemeName } from '../shared/theme';
import { AGENT_NAMES, TRELLO_PORTS, type AgentName, type ImageEntry, type ProgramCheck, type UpdateView } from '../shared/types';
import { clearPasteFolder } from './clipboard';
import { loadConfig, type AppConfig } from './config';
import { linuxRestriction, sandboxOff } from './linuxSandbox';
import { loginShell, loginShellPath, runShell } from './loginShellPath';
import { copyMenuItems, editMenuItems } from './contextMenu';
import { DiffWindow } from './diff/diffWindow';
import { openInEditor } from './editor';
import { gitQueries } from './git';
import { registerImageProtocol } from './images/imageProtocol';
import { imagesOf, registerIpc, registerNotifyIpc, registerSettingsIpc, registerSetupIpc, registerTrelloIpc, registerUpdateIpc, type Project } from './ipc';
import { ManagerService } from './manager/managerService';
import type { TaskMcp } from './agents/agent';
import { registerManagerCardTools, registerTaskCardTools } from './mcp/cardTools';
import { registerManagerTools } from './mcp/managerTools';
import { startMcpServer } from './mcp/mcpServer';
import { buildMenu } from './menu';
import { Notifier } from './notify/notifier';
import { recordingOutlets, systemOutlets } from './notify/outlets';
import { ensureRepository, setUpQuestion, type SetUpAnswer } from './projectFolder';
import { ProjectRegistry } from './projectRegistry';
import { findExecutable, type ExecutableLookup } from './pty/findExecutable';
import { spawnNodePty } from './pty/nodePty';
import { buildSpawnEnv, putOnPath } from './pty/spawnEnv';
import { localFiles, SessionHost } from './pty/sessionHost';
import { AgentsInUse } from './setup/agentsInUse';
import { gitIdentityStore } from './setup/gitIdentity';
import { execInstall, gitInstaller } from './setup/gitInstall';
import { nodePath, runVersion } from './setup/programChecks';
import { readSettings, type AppSettings } from './setup/settings';
import { SetupFlow } from './setup/setupFlow';
import { FINISH_CHECK_MS, TaskService } from './tasks/taskService';
import { TaskRecords } from './tasks/taskStore';
import { TodoService, type TrelloAccess } from './todo/todoService';
import { TrelloApi } from './todo/trello/trelloApi';
import { TrelloAuth, type TokenCrypt } from './todo/trello/trelloAuth';
import { cardToList, cardToProgress, createCard, editCard, readCard } from './todo/trello/trelloCards';
import { readList } from './todo/trello/trelloSource';
import { InstalledUpdates } from './updates/installedUpdates';
import { UpdateService } from './updates/updateService';
import type { Updates } from './updates/updates';
import { isDevToolsKey, isSettingsKey, zoomKey } from './windowKeys';
import { ICON_PNG, WINDOW_ICON, webPreferences } from './windowOptions';
import { nextZoomLevel, readZoomLevel, writeZoomLevel, zoomFactorOf, type ZoomStep } from './zoom';

const onMac = process.platform === 'darwin';
/** How long a quit waits for the sessions it has hung up on to end. */
const QUIT_WAIT_MS = 2000;

// Windows ties notifications and the taskbar to the Start Menu shortcut with this id, which only the installer makes: a clone keeps Electron's default.
// The same id as MAC_BUNDLE_ID in scripts/macElectron.mjs, the app id the installers are built with.
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('dev.mainframe.app');

// Every on-screen terminal holds a WebGL context; Chromium's default limit (16) is too low.
app.commandLine.appendSwitch('max-active-webgl-contexts', '64');

// An AppImage on an Ubuntu that blocks the sandbox's user namespaces starts without it (the .deb has an AppArmor profile).
if (sandboxOff({ platform: process.platform, packaged: app.isPackaged, appImage: process.env.APPIMAGE, restriction: linuxRestriction })) {
  app.commandLine.appendSwitch('no-sandbox');
  console.log("Mainframe starts without Chromium's sandbox, because this Linux blocks it. The README says how to keep it.");
}

/**
 * Read before `ready`: the data folder becomes `userData`, so Chromium's storage lives there too.
 * An error is shown once the app is ready.
 */
function readConfig(): AppConfig | Error {
  try {
    // Not userData: that is named after the app, and the installed app's name (Mainframe) would be another folder on Linux.
    const config = loadConfig(process.env, join(app.getPath('appData'), 'mainframe'));
    // Read once: an installer this app starts, and the release it then starts, must not inherit an old failure.
    delete process.env.MAINFRAME_UPDATE_FAILED;
    // setPath refuses a folder that doesn't exist.
    mkdirSync(config.dataDir, { recursive: true });
    app.setPath('userData', config.dataDir);
    return config;
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/** The windows' zoom: one level for them all, kept in the data folder for the next launch. */
function windowZoom(dataDir: string) {
  let level = readZoomLevel(dataDir, console.warn);
  return {
    level: () => level,
    factor: () => zoomFactorOf(level),
    step: (step: ZoomStep) => {
      // A held key repeats: at a limit, or 0 on a reset, there is nothing to set or save.
      const next = nextZoomLevel(level, step);
      if (next === level) return;
      level = next;
      // Each window is set: the built app's pages are files, and a file page's zoom stays its own window's.
      for (const w of BrowserWindow.getAllWindows()) w.webContents.setZoomLevel(level);
      try {
        writeZoomLevel(dataDir, level);
      } catch (err) {
        console.warn(`Could not save the zoom level (${String(err)})`);
      }
    },
  };
}
type WindowZoom = ReturnType<typeof windowZoom>;

function createWindow(e2e: boolean, zoom: WindowZoom, theme: () => ThemeName): BrowserWindow {
  const win = new BrowserWindow({
    title: 'Mainframe',
    width: 1400,
    height: 900,
    // On the Mac an e2e run's window stays hidden (MAINFRAME_E2E=1): shown, each test's launch would come to the front
    // and take the focus from whatever the user is doing. On Windows and Linux the keys Playwright types never reach
    // a hidden window, so there it shows.
    show: !(e2e && onMac),
    // macOS only: in an e2e run the window may be larger than the runner's screen (MAINFRAME_E2E=1).
    enableLargerThanScreen: e2e,
    backgroundColor: WINDOW_BACKGROUND[theme()],
    icon: WINDOW_ICON,
    // On the Mac the window buttons sit at the left of the page's top row, which is the window's title bar.
    // Windows and Linux keep the system's own title bar, with its buttons.
    titleBarStyle: onMac ? 'hiddenInset' : 'default',
    webPreferences: webPreferences(zoom.factor()),
  });
  prepareWebContents(win, editMenuItems, zoom, theme);
  loadPage(win, theme());
  return win;
}

/** What a window's page may do, alike in both windows; `menuItems` is its right-click menu off the Mac. */
function prepareWebContents(
  win: BrowserWindow,
  menuItems: (params: ContextMenuParams) => MenuItemConstructorOptions[] | null,
  zoom: WindowZoom,
  theme: () => ThemeName,
): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  // The window opened at the zoom of its making; a zoom key pressed while its page loaded did not hold.
  win.webContents.on('did-finish-load', () => win.webContents.setZoomLevel(zoom.level()));
  // The page's query holds the theme of the window's making; a reload after a switch takes the current one.
  win.webContents.on('did-finish-load', () => sendTo(win, IPC.themeChanged, theme()));
  // Caught here, before a focused terminal gets the key. Zoom on every platform: + is Shift+= on many layouts,
  // which a menu's Cmd+Plus misses, and the catch keeps the Mac's View menu from zooming a second time.
  // With no menu off the Mac, DevTools are Ctrl+Shift+I there and Settings Ctrl+,; the Mac keeps its menus'
  // View ▸ DevTools and Mainframe ▸ Settings… (Cmd+,).
  win.webContents.on('before-input-event', (event, input) => {
    const step = zoomKey(input, onMac);
    if (step) {
      event.preventDefault();
      zoom.step(step);
    } else if (!onMac && isDevToolsKey(input)) {
      event.preventDefault();
      win.webContents.toggleDevTools();
    } else if (!onMac && isSettingsKey(input)) {
      event.preventDefault();
      // Settings show in Mainframe's window, also when the key comes from the diff window above it.
      sendTo(win.getParentWindow() ?? win, IPC.showSettings, null);
    }
  });
  if (!onMac) {
    // A right-click gets the window's menu there; the Mac gets none. In Mainframe's, a right-click on
    // something editable gets Copy and Paste. In a terminal xterm has already focused its textarea and
    // filled it with the selection, so the roles' DOM copy and paste reach the terminal's own handlers,
    // as the Mac's Edit menu does.
    win.webContents.on('context-menu', (_e, params) => {
      const items = menuItems(params);
      if (items) Menu.buildFromTemplate(items).popup({ window: win });
    });
  }
}

/**
 * The renderer's page; `view` picks the diff window's instead of Mainframe's. `theme` rides in the query, so the page
 * has it before its first paint.
 */
function loadPage(win: BrowserWindow, theme: ThemeName, view?: 'diff'): void {
  const query: Record<string, string> = { ...(view && { view }), theme };
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) void win.loadURL(`${devUrl}?${new URLSearchParams(query)}`);
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { query });
}

/** One path from a dialog on the window; undefined when the user cancels. Looked up at each call, so an e2e run can answer it. */
async function pickPath(win: BrowserWindow, options: OpenDialogOptions): Promise<string | undefined> {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, options);
  return canceled ? undefined : filePaths[0];
}

/** `message` shows on macOS only, `title` everywhere. */
const pickProjectFolder = (win: BrowserWindow) =>
  pickPath(win, {
    title: 'Choose a project folder',
    message: 'Choose the folder of the project Mainframe should run on',
    buttonLabel: 'Open',
    properties: ['openDirectory'],
  });

/** The set-up box's buttons, in order; the last is its cancel. */
const SET_UP_BUTTONS: [label: string, answer: SetUpAnswer][] = [
  ['Set it up', 'set-up'],
  ['Choose another folder…', 'other'],
  ['Cancel', 'cancel'],
];

/**
 * A project folder from the dialog, made a git repository with a first commit when the user says so; undefined when
 * they give up. The boxes are looked up at each call, so an e2e run can answer them.
 */
const pickProject = (win: BrowserWindow) =>
  ensureRepository({
    pick: () => pickProjectFolder(win),
    ask: async (dir, state) => {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: SET_UP_BUTTONS.map(([label]) => label),
        defaultId: 0,
        cancelId: SET_UP_BUTTONS.length - 1,
        ...setUpQuestion(dir, state),
      });
      return SET_UP_BUTTONS[response]?.[1] ?? 'cancel';
    },
    failed: (dir, err) => dialog.showErrorBox(`Mainframe could not open ${basename(dir)}`, messageOf(err)),
  });

/**
 * On Windows only `.exe` files are offered: Mainframe runs nothing else there. A symlink is kept as
 * picked (macOS would give its target, and the target of a Homebrew one changes at every upgrade),
 * and hidden folders, where a package manager may have put the agent, are shown (macOS and Windows).
 */
const pickAgent = (win: BrowserWindow, name: AgentName) =>
  pickPath(win, {
    title: `Find ${AGENT_NAMES[name]}`,
    buttonLabel: 'Use this',
    properties: ['openFile', 'noResolveAliases', 'showHiddenFiles'],
    filters: process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe'] }] : undefined,
  });

const lookupIn = (env: Record<string, string>): ExecutableLookup => ({
  env,
  cwd: process.cwd(),
  platform: process.platform,
  files: localFiles,
});

/**
 * The environment every session and sync run gets, and where node is (`nodePath`: null when it isn't), looked up once
 * at start. The agents are the setup's to find; the projects start with what it settles on.
 */
function findPrograms(): { env: Record<string, string>; nodeBin: string | null } {
  const env = buildSpawnEnv(process.env, process.platform);
  return { env, nodeBin: nodePath(lookupIn(env)) };
}

/** A file the installer put beside the app, or undefined when there is none. */
function resourceFile(name: string): string | undefined {
  try {
    return readFileSync(join(process.resourcesPath, name), 'utf8');
  } catch {
    return undefined;
  }
}

/** The release page of the installed app's update feed, from the app-update.yml its build wrote; null unless the feed is GitHub's. */
function releasePage(yml = ''): string | null {
  const field = (key: string) => new RegExp(`^${key}:\\s*['"]?([^'"\\s]+)`, 'm').exec(yml)?.[1];
  const [provider, owner, repo] = [field('provider'), field('owner'), field('repo')];
  return provider === 'github' && owner && repo ? `https://github.com/${owner}/${repo}/releases/latest` : null;
}

/** An unsigned Mac build, as scripts/dist.mjs stamps it in package.json: Squirrel.Mac refuses to install its updates. */
function unsignedMac(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    return JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).unsigned === true;
  } catch {
    return false;
  }
}

/** Linux without a password store, where an encrypted text would be stored readable. Asks no Keychain. */
const plainTextOnly = (): boolean => process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';

/**
 * How the Trello sign-in is kept between launches; null keeps it in memory only. None in e2e, so a hidden test window
 * never asks for the Keychain, nor where only plain text could be stored.
 */
async function trelloCrypt(e2e: boolean): Promise<TokenCrypt | null> {
  if (e2e || plainTextOnly()) return null;
  const available = await safeStorage.isAsyncEncryptionAvailable().catch((err: unknown) => {
    console.warn('[trello] could not check for the Keychain; the sign-in is kept in memory only', err);
    return false;
  });
  if (!available) return null;
  return {
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (data) => {
      const r = await safeStorage.decryptStringAsync(data);
      return { text: r.result, stale: r.shouldReEncrypt };
    },
  };
}

/** Sends to the window, unless it has gone: exits and setup answers keep arriving while the app quits. */
function sendTo(win: BrowserWindow, channel: string, payload: unknown): void {
  if (!win.isDestroyed()) win.webContents.send(channel, payload);
}

/**
 * Calls `onBegin` when a quit begins: on `before-quit`, and on the window's `session-end`, which is all
 * a Windows shutdown, restart or log-off sends (no `before-quit`) and which never fires on macOS or
 * Linux. Once it fires the session ends whatever happens, so `onBegin` must finish its work
 * synchronously. Either event can come first, and both may come.
 */
function onQuitBegins(win: BrowserWindow, onBegin: () => void): void {
  app.on('before-quit', onBegin);
  win.on('session-end', onBegin);
}

/**
 * Starts the projects in the window, once the setup has an agent that works. `agents` is shared by every project.
 * Throws when Mainframe can't start; a project that can't open is said and left out.
 */
async function start(
  config: AppConfig,
  programs: ReturnType<typeof findPrograms>,
  agents: AgentsInUse,
  projectDirs: string[],
  win: BrowserWindow,
  zoom: WindowZoom,
  theme: () => ThemeName,
): Promise<void> {
  // Pasted images get one file each; empty the folder at start so they don't pile up. One the agent took has a copy in
  // its conversation's folder.
  const pasteDir = join(app.getPath('temp'), 'mainframe-paste');
  clearPasteFolder(pasteDir, console.warn);

  const host = new SessionHost({
    spawnPty: spawnNodePty(process.platform),
    outputBatchMs: config.outputBatchMs,
    env: programs.env,
    platform: process.platform,
    files: localFiles,
    log: config.logOsc ? console.log : undefined,
  });
  // A state.json it can't use stops the start here, before any project call is registered.
  const records = new TaskRecords(join(config.dataDir, 'state.json'), Date.now(), console.warn);
  const toWindow = (channel: string, payload: unknown) => sendTo(win, channel, payload);

  // The page is not told of the projects while they open, one after another: it would take the list so
  // far for the whole list and drop the projects still to open from its saved layout. It asks for the
  // whole list itself (`listProjects`) once the setup is over.
  let opening = true;
  const projects = new ProjectRegistry<Project>({
    dataDir: config.dataDir,
    open: makeProject,
    kill: (sessionId, signal) => host.kill(sessionId, signal),
    running: (sessionId) => host.has(sessionId),
    onChange: (list) => {
      if (!opening) toWindow(IPC.projectsChanged, list);
    },
  });

  // One for the app, not per project: updates are about Mainframe itself. The installed app takes them from its release
  // feed, a clone from git. An e2e run checks only a clone it names.
  let updating = false;
  const onChange = (view: UpdateView) => toWindow(IPC.updateChanged, view);
  const requestQuit = () => {
    updating = true;
    app.quit();
  };
  const feed = resourceFile('app-update.yml');
  const updates: Updates =
    app.isPackaged && !config.e2e
      ? new InstalledUpdates({
          updater: autoUpdater,
          version: app.getVersion(),
          releasePage: releasePage(feed),
          asksPassword: resourceFile('package-type')?.trim() === 'deb',
          failure: config.updateFailure ?? null,
          canInstall: !unsignedMac(),
          hasFeed: feed !== undefined,
          onChange,
          requestQuit,
          // The relaunched app inherits this process's environment, so it reads why as a clone does from start.mjs.
          relaunch: (why) => {
            process.env.MAINFRAME_UPDATE_FAILED = why;
            // Under an AppImage the running binary sits in a temporary mount that is gone after exit: start the image itself.
            app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : undefined);
            app.exit(0);
          },
        })
      : new UpdateService({
          dir: config.updateDir ?? app.getAppPath(),
          launcherFile: config.launcherFile,
          failure: config.updateFailure,
          onChange,
          requestQuit,
          exit: (code) => app.exit(code),
        });
  void updates.view().then((view) => app.setAboutPanelOptions({ applicationVersion: view.current ?? 'unreleased' }));

  // beginQuit can't be undone, so it runs here only, once quitting is under way, and at most once:
  // whichever of the two events below comes first does it, and the other changes nothing. It is set
  // up before the projects open: the window is up while they do, and a quit then must stop them.
  let quitting = false;
  const beginQuit = () => {
    if (quitting) return;
    quitting = true;
    updates.stop();
    // Chromium keeps the renderer's latest localStorage writes (layout, widths, pins) in memory for a
    // while; on Windows a quit lost them. Writing them out now keeps them on every system.
    session.defaultSession.flushStorageData();
    projects.beginQuit();
    host.killAll();
  };
  onQuitBegins(win, beginQuit);
  // Once the window has closed, the quit waits a moment for the sessions beginQuit hung up on: node-pty
  // aborts the app when a session's exit comes in as the app goes (node-pty issue 904). Held after the
  // window has gone, so it can't start a session meanwhile. It waits for the changes on their way to Trello too, whose
  // cards show them as made. A Windows shutdown can't be held up.
  let waited = false;
  app.on('will-quit', (event) => {
    if (waited) return;
    event.preventDefault();
    // Quit again once Electron is done with this will-quit: an app.quit() made while it runs does nothing,
    // and with no session running the wait is over at once. An update ends the way that takes it (start.mjs's exit
    // code, or the installer), after the same wait, so its sessions are recorded and ended as on Quit.
    const written = Promise.all(projects.list().map(({ dir }) => projects.get(dir)?.todo.settled()));
    const overdue = new Promise((resolve) => setTimeout(resolve, QUIT_WAIT_MS));
    void Promise.all([host.whenAllEnded(QUIT_WAIT_MS), Promise.race([written, overdue])]).then(() =>
      setImmediate(() => {
        waited = true;
        if (updating) updates.finishQuit();
        else app.quit();
      }),
    );
  });

  // One Trello sign-in and one API for the app: every project reads its list through them. The Keychain is asked only
  // once there is a sign-in to read or keep. An e2e run names a stand-in for both, on any free port.
  const apiBase = config.trelloUrl ?? 'https://api.trello.com';
  const trelloAuth = new TrelloAuth({
    file: join(config.dataDir, 'trello-auth.json'),
    crypt: () => trelloCrypt(config.e2e),
    authBase: config.trelloUrl ?? 'https://auth.atlassian.com',
    apiBase,
    ports: config.trelloUrl ? [0] : TRELLO_PORTS,
    // Looked up at each call, so an e2e run can stand in for the browser.
    openExternal: (url) => shell.openExternal(url),
    onChange: (view) => toWindow(IPC.trelloChanged, view),
    plainTextOnly,
  });
  const trelloApi = new TrelloApi({ tokens: trelloAuth, base: apiBase });
  const trello: TrelloAccess = {
    read: (pick) => readList(trelloApi, pick),
    pollMs: () => trelloApi.pollMs(),
    card: (id) => readCard(trelloApi, id),
    edit: (pick, id, edit) => editCard(trelloApi, pick, id, edit),
    create: (pick, card) => createCard(trelloApi, pick, card),
    toProgress: (pick, id) => cardToProgress(trelloApi, pick, id),
    toList: (pick, id, position, o) => cardToList(trelloApi, pick, id, position, o),
  };

  async function makeProject(dir: string): Promise<Project> {
    // Only while it is the project open on its folder: a closed one's last exits change nothing on screen.
    const send = (channel: string, payload: unknown) => {
      if (projects.get(dir) === project) toWindow(channel, payload);
    };
    const service = new TaskService({
      projectDir: dir,
      dataDir: config.dataDir,
      records,
      agents,
      nodeBin: programs.nodeBin,
      env: programs.env,
      platform: process.platform,
      git: gitQueries,
      kill: (sessionId) => host.kill(sessionId),
      write: (sessionId, data) => host.write(sessionId, data),
      status: (sessionId) => host.status(sessionId),
      openFile: (worktree, path, line) =>
        openInEditor({
          worktree,
          path,
          line,
          editor: agents.gitSettings().editor,
          lookup: lookupIn(programs.env),
          launch: (file, args, cwd) => {
            const child = spawn(file, args, { cwd, env: programs.env, detached: true, stdio: 'ignore' });
            // Without a listener, a program that can't be run would throw in main.
            child.on('error', (err) => console.warn('[editor] could not start the editor', err));
            child.unref();
          },
          openPath: (file) => shell.openPath(file),
          showInFolder: (file) => shell.showItemInFolder(file),
        }),
      onChange: (tasks) => {
        send(IPC.tasksChanged, { dir, tasks });
        // A put-back task's note goes once the task is anywhere else. No change comes before the project's to-do list is made.
        todo.tasksChanged(tasks);
      },
      onDiscarded: (task) => todo.returnDiscarded(task),
      // Asked at each launch, after the server below has started.
      cardTools: (task): TaskMcp | null => {
        const cardId = todo.trelloCardOf(task.card);
        return cardId ? { url: mcp.url, token: mcp.tokenFor(task.id, cardId) } : null;
      },
    });
    const todo = new TodoService({
      projectDir: dir,
      dataDir: config.dataDir,
      nodeBin: programs.nodeBin,
      // The sync run gets what sessions get: it must find the owner's connectors as they do.
      env: programs.env,
      agent: () => agents.inUse(),
      saveAgentSetting: (name, patch) => agents.saveAgentSetting(name, patch),
      tasks: service,
      onChange: (view) => send(IPC.todoChanged, { dir, view }),
      trello,
    });
    // The manager's tools, on this project's tasks and to-do list, and each Trello card task's tools, on its own card. Each
    // launch carries this run's port and its own token to it.
    const mcp = await startMcpServer((server, scope) => {
      if (scope.kind === 'manager') {
        registerManagerTools(server, service, todo, (id) => manager.noteToolCall(id));
        registerManagerCardTools(server, { api: trelloApi, todo });
        return;
      }
      registerTaskCardTools(server, { api: trelloApi, todo, cardId: scope.cardId });
    });
    const manager = new ManagerService({
      projectDir: dir,
      dataDir: config.dataDir,
      nodeBin: programs.nodeBin,
      env: programs.env,
      mcp: { url: mcp.url, token: mcp.token },
      agent: () => agents.inUse(),
      onChange: (view) => send(IPC.managerChanged, { dir, view }),
    });
    // This project's own check for finished tasks, stopped as it closes or the app quits.
    let finishCheck: ReturnType<typeof setInterval> | undefined;
    const project: Project = {
      service,
      manager,
      todo,
      start: () => {
        // A list asked for before this finishes gets the tasks as they are; the changes follow.
        service.restore().catch((err: unknown) => console.error(`[tasks] could not restore the tasks of ${dir}`, err));
        // Logged, never thrown: the tasks run on without the manager.
        manager.start().catch((err: unknown) => console.error(`[manager] could not start the manager of ${dir}`, err));
        finishCheck = setInterval(() => void service.checkRound(), FINISH_CHECK_MS);
      },
      cancelSync: () => {
        clearInterval(finishCheck);
        todo.close();
      },
      release: () => mcp.close(),
    };
    return project;
  }

  // The dialog may show at any time, but the folder picked opens only once the remembered projects
  // have: one opened while they open would not come on screen, as the page is told of no change until then.
  let allOpened!: () => void;
  const allOpen = new Promise<void>((resolve) => (allOpened = resolve));
  // The project picked is brought on screen, whether it opens now or was open already.
  const openPicked = async () => {
    try {
      const dir = await pickProject(win);
      if (dir === undefined) return;
      await allOpen;
      await projects.open(dir);
      toWindow(IPC.showProject, dir);
    } catch (err) {
      dialog.showErrorBox('Mainframe could not open the project', messageOf(err));
    }
  };
  // The menu `launch` set, with Open Project…, Settings… and Check for Updates… enabled now.
  if (onMac) {
    Menu.setApplicationMenu(
      buildMenu({
        zoom: zoom.step,
        openProject: () => void openPicked(),
        openSettings: () => toWindow(IPC.showSettings, null),
        openShortcuts: () => toWindow(IPC.showShortcuts, null),
        checkForUpdates: () => toWindow(IPC.menuCheckForUpdates, null),
      }),
    );
  }
  registerSettingsIpc(agents, (name) => pickAgent(win, name));
  registerUpdateIpc(updates);
  registerTrelloIpc(trelloAuth, trelloApi);
  const outlets = config.e2e ? recordingOutlets() : systemOutlets(win);
  const notifier = new Notifier({
    platform: process.platform,
    enabled: () => agents.notifyOn(),
    makeNotification: outlets.makeNotification,
    flash: outlets.flash,
    onClick: (dir, taskId) => {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      toWindow(IPC.showTask, { dir, taskId });
    },
    onProblem: (why) => toWindow(IPC.notifyProblem, why),
  });
  registerNotifyIpc(notifier, outlets.showCount);
  // The flash of a ping on Windows lasts until the user comes back to the window.
  win.on('focus', () => win.flashFrame(false));
  const diffWindow = new DiffWindow({
    parent: win,
    dataDir: config.dataDir,
    hidden: config.e2e && onMac,
    theme,
    prepare: (w) => {
      prepareWebContents(w, copyMenuItems, zoom, theme);
      loadPage(w, theme(), 'diff');
    },
    warn: console.warn,
  });
  // Closed first, so it never keeps the app running: `window-all-closed` ends it once both have gone.
  win.on('close', () => diffWindow.close());
  // Before the projects open, so no call the page makes about one finds no handler.
  registerIpc(
    toWindow,
    projects,
    openPicked,
    host,
    { clipboard, writeFile, newImagePath: () => join(pasteDir, `${randomUUID()}.png`), pasteDir },
    diffWindow,
  );
  // The page's <img> loads a conversation's images by session and index; only listed ones are served.
  imageLookup = (sessionId) => imagesOf(projects, sessionId);
  // Not waited for: the projects open meanwhile, and their Trello reads wait for it. Without it Mainframe runs on, not connected.
  void trelloAuth.load().catch((err: unknown) => console.error('[trello] could not load the sign-in', err));
  for (const dir of projectDirs) {
    await projects.open(dir).catch((err: unknown) => dialog.showErrorBox(`Mainframe could not open ${basename(dir)}`, messageOf(err)));
  }
  opening = false;
  allOpened();
  // Without automatic checks the calls still answer: Settings shows the version, and a check asked for runs. None
  // once a quit has begun.
  if (!quitting && config.autoCheck) updates.start();
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Mainframe can't start: says why and ends the app. */
function failStart(err: unknown): void {
  dialog.showErrorBox('Mainframe could not start', messageOf(err));
  app.quit();
}

/** The lists the image protocol serves from: none until `start` has the projects. */
let imageLookup: (sessionId: string) => ImageEntry[] | null = () => null;

/**
 * Start-up, in order: the window opens first, so the setup can show in it; the setup then checks
 * git and the agents and starts the projects once git and an agent work, asking for what it can't find. A quit
 * before that starts no project. Throws when Mainframe can't start.
 */
async function launch(config: AppConfig): Promise<void> {
  // The logo in the Mac's Dock for a clone (there is no `app.dock` elsewhere): its Electron bundle has only an icns,
  // which macOS 26 puts on a grey tile. The installed app's bundle has the Icon Composer icon, which a picture set here
  // would cover. A picture that won't load is logged, never a failed start.
  try {
    if (!app.isPackaged) app.dock?.setIcon(ICON_PNG);
  } catch (err) {
    console.error('[icon] could not set the Dock icon', err);
  }
  // An installed app started from the Dock or a launcher has a minimal PATH: take the one the user's terminal has,
  // before anything reads it. The clone is started from a terminal already; Windows has no such shell.
  if (app.isPackaged && process.platform !== 'win32') {
    const path = await loginShellPath(loginShell(os.userInfo, process.env), runShell);
    if (path) process.env.PATH = path;
  }
  const programs = findPrograms();
  // Set before the window, which would get Electron's default menu: its Ctrl+W (Cmd+W on the Mac) would
  // close the window, which quits Mainframe and ends every session, and it would bring reload and its own
  // zoom, which forgets its level at quit. The Mac's own menu is there from the first moment, with Open
  // Project… disabled until `start` sets it again with the projects to open into. Windows and Linux get no
  // menu, so no menu bar: Open Project… is the project list's button there.
  const zoom = windowZoom(config.dataDir);
  Menu.setApplicationMenu(onMac ? buildMenu({ zoom: zoom.step }) : null);
  // Before the window: a page takes the schemes it can load from when it loads, so one handled later is unknown to it.
  registerImageProtocol((sessionId) => imageLookup(sessionId));
  // The theme the windows show: the saved one at first, then the last one sent. A diff window opened later takes it.
  let theme = readSettings(config.dataDir, console.warn).theme ?? THEME_DEFAULT;
  const win = createWindow(config.e2e, zoom, () => theme);
  // Mainframe was opened again on this data folder: that one has quit, and this one comes forward.
  app.on('second-instance', () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  // The checks and a pending dialog can outlast the start of a quit. Projects opened then would write
  // projects.json with only those open so far, with nothing to record or end their sessions: `start`
  // sets up its own quit handling, but only once it runs, so it can't cover a quit that began before.
  let quitting = false;
  const quitBegins = () => {
    quitting = true;
  };
  onQuitBegins(win, quitBegins);
  const envBins = { claude: config.claudeBin, opencode: config.opencodeBin, codex: config.codexBin };
  const lookup = lookupIn(programs.env);
  const run = runVersion(programs.env);
  // After start the settings are AgentsInUse's alone: the flow writes them no more.
  const agentsFrom = (found: { settings: AppSettings; checks: Record<AgentName, ProgramCheck> }) =>
    new AgentsInUse({
      dataDir: config.dataDir,
      ...found,
      envBins,
      run,
      lookup,
      nodeBin: programs.nodeBin,
      env: programs.env,
      onChange: (view) => {
        // The diff window reads the git settings too.
        for (const w of BrowserWindow.getAllWindows()) sendTo(w, IPC.settingsChanged, view);
        if (view.theme === theme) return;
        theme = view.theme;
        for (const w of BrowserWindow.getAllWindows()) {
          w.setBackgroundColor(WINDOW_BACKGROUND[theme]);
          sendTo(w, IPC.themeChanged, theme);
        }
      },
    });
  const flow = new SetupFlow({
    dataDir: config.dataDir,
    envBins,
    lookup,
    run,
    nodeBin: programs.nodeBin,
    pickAgent: (name) => pickAgent(win, name),
    pickFolder: () => pickProject(win),
    onChange: (view) => sendTo(win, IPC.setupChanged, view),
    start: async (found, dirs) => {
      if (!quitting) await start(config, programs, agentsFrom(found), dirs, win, zoom, () => theme);
    },
    warn: console.warn,
    installer: gitInstaller(lookup, execInstall(programs.env)),
    identity: gitIdentityStore(programs.env),
    pollMs: 3000,
    // Git installed while Mainframe runs may be in a folder its PATH doesn't name (Windows): the sessions and
    // Mainframe's own git calls get it too. Git on PATH leaves PATH as it is.
    gitFound: (path) => {
      if (findExecutable('git', lookup) === path) return;
      putOnPath(programs.env, dirname(path), process.platform);
      putOnPath(process.env as Record<string, string>, dirname(path), process.platform);
    },
    startFailed: failStart,
    showError: (title, message) => dialog.showErrorBox(title, message),
  });
  // The calls are registered in the same turn, before the page can make one.
  const begun = flow.begin();
  registerSetupIpc(
    {
      inputBatchMs: config.inputBatchMs,
      e2e: config.e2e,
      // os.release() is `10.0.<build>` on Windows.
      windowsBuild: process.platform === 'win32' ? Number(os.release().split('.')[2]) : null,
    },
    flow,
    begun,
    failStart,
    // Looked up at each call, so an e2e run can stand in for the browser.
    (url) => shell.openExternal(url),
    (text) => clipboard.writeText(text),
  );
  await begun;
}

const config = readConfig();

if (config instanceof Error && process.env.MAINFRAME_E2E === '1') {
  // A test app ends at once: before ready Chromium hasn't opened the default (the user's) data folder,
  // and the reason goes to the test's output, not to a dialog no test clicks.
  console.error(`Mainframe could not start: ${config.message}`);
  app.exit(1);
} else if (!(config instanceof Error) && !app.requestSingleInstanceLock()) {
  // One Mainframe per data folder: a second one would run every open task's session again, and two
  // would write one state.json. Electron keeps the lock in userData, which readConfig has just set.
  // The one that holds it has been told, and shows its window.
  app.quit();
} else {
  app.on('window-all-closed', () => app.quit());

  void app.whenReady().then(async () => {
    try {
      if (config instanceof Error) throw config;
      await launch(config);
    } catch (err) {
      failStart(err);
    }
  });
}
