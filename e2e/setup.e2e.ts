import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { MIN_CLAUDE_VERSION } from '../src/shared/types';
import { cleanUp, fakeClaude, launchApp, removeAfterTest } from './launch';
import { answerDialogs, answerMessageBoxes, claudeFile, computer, openedLinks, projectPane, repo, savedSettings, systemGit } from './tasks';

test.afterEach(cleanUp);

const dialogCalls = (app: ElectronApplication) => app.evaluate(() => (globalThis as { dialogCalls?: number }).dialogCalls);

/** One of the setup screen's parts: a check or a button. */
const setupItem = (page: Page, name: string) => page.getByTestId(`setup-${name}`);
const welcome = (page: Page) => page.getByText("Hi, I'm Mainframe.");

/** The Mac's File ▸ Open Project… as it is now, or null where there is no such menu (Windows and Linux have none). */
const openProjectMenuItem = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('open-project');
    return item ? { enabled: item.enabled } : null;
  });

/** The project's pane is the one on show: the board has opened it. */
const boardShows = (page: Page, project: string) =>
  expect(projectPane(page, project)).toHaveAttribute('data-shown', 'true');

test('a first start welcomes you, finds everything and asks for the first project', async () => {
  const pc = computer();
  const claude = pc.installClaude();
  const project = repo();
  const { app, page, dataDir } = await launchApp(pc.env, undefined, { firstStart: true });

  await expect(page.getByTestId('setup')).toBeVisible();
  // Room for the Mac's window buttons above the island; on Windows and Linux the system's title bar is above the page.
  await expect(page.locator('.setup-titlebar')).toHaveCSS('height', process.platform === 'darwin' ? '46px' : '8px');
  await expect(welcome(page)).toBeVisible();
  await expect(setupItem(page, 'git')).toHaveAttribute('data-state', 'found');
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'found');
  await expect(setupItem(page, 'claude')).toContainText(`${claude} · v2.1.999`);
  await expect(page.getByTestId('new-task')).toHaveCount(0);
  // The welcome counts as seen only once a project is chosen.
  expect(savedSettings(dataDir)).toEqual({});
  // The Mac has its own menu from the first moment, not Electron's default one (Cmd+R reloads, Cmd+W
  // closes the window); its Open Project… waits for the projects to start.
  expect(await openProjectMenuItem(app)).toEqual(process.platform === 'darwin' ? { enabled: false } : null);

  await answerDialogs(app, project);
  await setupItem(page, 'choose-project').click();

  await boardShows(page, project);
  await expect(page.getByTestId('new-task')).toBeVisible();
  await expect(page.getByTestId('setup')).toHaveCount(0);
  expect(savedSettings(dataDir)).toEqual({ welcomeSeen: true, defaultAgent: 'claude', agents: { claude: { enabled: true, bin: claude } } });
  expect(await openProjectMenuItem(app)).toEqual(process.platform === 'darwin' ? { enabled: true } : null);
  await app.close();
});

test('no agent works: Find claude… checks the file and saves it', async () => {
  const pc = computer();
  const project = repo();
  const { app, page, dataDir } = await launchApp(pc.env, undefined, { firstStart: true });

  await expect(setupItem(page, 'git')).toHaveAttribute('data-state', 'found');
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'missing');
  await expect(setupItem(page, 'claude')).toContainText('not found');
  await expect(setupItem(page, 'find-claude')).toBeVisible();
  await expect(setupItem(page, 'install-claude')).toBeVisible();
  await expect(setupItem(page, 'install-opencode')).toBeVisible();
  await expect(setupItem(page, 'look-again')).toBeVisible();
  await expect(setupItem(page, 'choose-project')).toHaveCount(0);

  await setupItem(page, 'install-claude').click();
  await expect.poll(() => openedLinks(app)).toEqual(['https://code.claude.com/docs/en/setup']);

  await answerDialogs(app, fakeClaude);
  await setupItem(page, 'find-claude').click();

  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'found');
  await expect(setupItem(page, 'claude')).toContainText(`${fakeClaude} · v2.1.999`);
  expect(savedSettings(dataDir)).toEqual({ agents: { claude: { bin: fakeClaude } } });

  await answerDialogs(app, project);
  await setupItem(page, 'choose-project').click();

  await boardShows(page, project);
  expect(savedSettings(dataDir)).toEqual({ welcomeSeen: true, defaultAgent: 'claude', agents: { claude: { enabled: true, bin: fakeClaude } } });
  await app.close();
});

test('a claude too old says to update', async () => {
  const pc = computer();
  const claude = pc.installClaude();
  // The stand-in holds each answer back, so the screen is seen "looking…" while Look again runs.
  const env = { ...pc.env, FAKE_CLAUDE_VERSION: '2.1.200', FAKE_CLAUDE_VERSION_DELAY_MS: '500' };
  const { app, page } = await launchApp(env, undefined, { firstStart: true });

  const update = `This Claude Code is v2.1.200, and I need v${MIN_CLAUDE_VERSION} or newer. Run claude update in a terminal, then I'll look again.`;
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'too-old');
  await expect(setupItem(page, 'claude')).toContainText(`${claude} · v2.1.200, too old`);
  await expect(page.getByTestId('setup')).toContainText(update);
  await expect(setupItem(page, 'look-again')).toBeVisible();
  await expect(setupItem(page, 'find-claude')).toBeVisible();
  // With no agent working, the agents block offers every agent's link.
  await expect(setupItem(page, 'install-opencode')).toBeVisible();

  await setupItem(page, 'look-again').click();
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'looking');
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'too-old');
  await expect(setupItem(page, 'claude')).toContainText(`${claude} · v2.1.200, too old`);
  await expect(page.getByTestId('setup')).toContainText(update);
  // The new view changes the screen's lines in place, so the button pressed keeps the focus.
  await expect(setupItem(page, 'look-again')).toBeFocused();
  await app.close();
});

test('git missing offers its download page and Look again', async () => {
  // Windows sets ProgramFiles itself in every new process, whatever the app is given, so Mainframe finds the machine's
  // own Git for Windows there (CI's always has one). That lookup is unit-tested; this screen is the same on every system.
  test.skip(process.platform === 'win32', 'Git for Windows in Program Files is always found');
  const pc = computer({ git: false });
  pc.installClaude();
  const { app, page } = await launchApp(pc.env, undefined, { firstStart: true });

  await expect(setupItem(page, 'git')).toHaveAttribute('data-state', 'missing');
  await expect(setupItem(page, 'git')).toContainText('not found');
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'found');
  await expect(setupItem(page, 'git-download')).toBeVisible();
  await expect(setupItem(page, 'look-again')).toBeVisible();
  for (const other of ['find-claude', 'install-claude', 'choose-project']) await expect(setupItem(page, other)).toHaveCount(0);

  await setupItem(page, 'git-download').click();
  await expect.poll(() => openedLinks(app)).toEqual(['https://git-scm.com/downloads']);

  // Git is still not on PATH: the screen says so, and that a program installed since needs a new start.
  await setupItem(page, 'look-again').click();
  await expect(page.getByTestId('setup')).toContainText('Just installed it?');
  await expect(setupItem(page, 'git')).toHaveAttribute('data-state', 'missing');
  await app.close();
});

test('Install git starts the installer and carries on by itself once git works', async () => {
  test.skip(process.platform !== 'darwin', "Apple's installer is the Mac's; winget is checked by the unit tests");
  const pc = computer({ git: false });
  pc.installClaude();
  // A stand-in for xcode-select on the app's PATH: its install puts git beside it, as Apple's puts it in /usr/bin.
  // On a Mac the app's PATH is one folder of links.
  const bin = pc.env.PATH!;
  const installer = join(bin, 'xcode-select');
  writeFileSync(installer, `#!/bin/sh\n[ "$1" = --install ] && /bin/ln -s '${systemGit()}' '${join(bin, 'git')}'\nexit 0\n`);
  chmodSync(installer, 0o755);
  const { app, page } = await launchApp(pc.env, undefined, { firstStart: true });

  await expect(setupItem(page, 'git')).toHaveAttribute('data-state', 'missing');
  await setupItem(page, 'install-git').click();

  await expect(setupItem(page, 'git')).toHaveAttribute('data-state', 'found');
  await expect(setupItem(page, 'choose-project')).toBeEnabled();
  await app.close();
});

test("a first start asks for git's name and email, and sets up a plain folder with a first commit", async () => {
  const pc = computer({ identity: false });
  pc.installClaude();
  const folder = removeAfterTest(mkdtempSync(join(os.tmpdir(), 'mainframe-e2e-plain-')));
  writeFileSync(join(folder, 'notes.txt'), 'notes\n');
  const { app, page } = await launchApp(pc.env, undefined, { firstStart: true });

  await expect(setupItem(page, 'choose-project')).toBeDisabled();
  await setupItem(page, 'git-name').fill('Ada Lovelace');
  await setupItem(page, 'git-email').fill('ada@example.com');
  await expect(setupItem(page, 'choose-project')).toBeEnabled();

  await answerDialogs(app, folder);
  // Set it up, the first of the box's buttons.
  await answerMessageBoxes(app, [0]);
  await setupItem(page, 'choose-project').click();

  await boardShows(page, folder);
  expect(readFileSync(join(pc.home, '.gitconfig'), 'utf8')).toContain('name = Ada Lovelace');
  const gitIn = (...args: string[]) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8' }).trim();
  expect(gitIn('log', '--format=%an %s')).toBe('Ada Lovelace First commit');
  expect(gitIn('ls-files')).toBe('notes.txt');
  await app.close();
});

test("a later start whose claude has moved comes back with 'Something moved'", async () => {
  const pc = computer();
  const project = repo();
  const gone = join(pc.home, 'elsewhere', claudeFile);
  const { app, page, dataDir } = await launchApp(pc.env, project, { settings: { welcomeSeen: true, agents: { claude: { bin: gone } } } });

  await expect(page.getByText('Something moved since last time, so I had another look around.')).toBeVisible();
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'missing');
  await expect(welcome(page)).toHaveCount(0);
  await expect(page.getByTestId('new-task')).toHaveCount(0);

  const claude = pc.installClaude();
  await setupItem(page, 'look-again').click();

  await boardShows(page, project);
  await expect(page.getByTestId('new-task')).toBeVisible();
  await expect(page.getByTestId('setup')).toHaveCount(0);
  expect(savedSettings(dataDir)).toEqual({ welcomeSeen: true, agents: { claude: { bin: claude } } });
  await app.close();
});

test('with MAINFRAME_CLAUDE_BIN set, its path is not saved', async () => {
  const pc = computer();
  const project = repo();
  const env = { ...pc.env, MAINFRAME_CLAUDE_BIN: fakeClaude };
  const { app, page, dataDir } = await launchApp(env, undefined, { firstStart: true });

  await expect(welcome(page)).toBeVisible();
  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'found');
  await expect(setupItem(page, 'claude')).toContainText(`${fakeClaude} · v2.1.999`);

  await answerDialogs(app, project);
  await setupItem(page, 'choose-project').click();

  await boardShows(page, project);
  expect(savedSettings(dataDir)).toEqual({ welcomeSeen: true, defaultAgent: 'claude', agents: { claude: { enabled: true } } });
  await app.close();
});

test('with MAINFRAME_CLAUDE_BIN naming nothing, Find claude… is not offered and nothing is saved', async () => {
  const pc = computer();
  pc.installClaude();
  // A claude is findable, but the variable names the only place looked at.
  const nowhere = join(pc.home, 'nowhere', claudeFile);
  const { app, page, dataDir } = await launchApp({ ...pc.env, MAINFRAME_CLAUDE_BIN: nowhere }, undefined, { firstStart: true });

  await expect(setupItem(page, 'claude')).toHaveAttribute('data-state', 'missing');
  await expect(page.getByTestId('setup')).toContainText(`MAINFRAME_CLAUDE_BIN is set to ${nowhere}`);
  await expect(setupItem(page, 'look-again')).toBeVisible();
  for (const other of ['find-claude', 'choose-project']) await expect(setupItem(page, other)).toHaveCount(0);
  expect(savedSettings(dataDir)).toEqual({});
  await app.close();
});

test('cancelling the folder dialog keeps the screen; quitting before choosing shows the welcome again', async () => {
  const pc = computer();
  pc.installClaude();
  const first = await launchApp(pc.env, undefined, { firstStart: true });
  const { dataDir } = first;

  await expect(setupItem(first.page, 'choose-project')).toBeVisible();
  await answerDialogs(first.app, null);
  await setupItem(first.page, 'choose-project').click();
  await expect.poll(() => dialogCalls(first.app)).toBe(1);

  // Asked again, so the cancel has been dealt with and the screen still takes the answer.
  await expect(setupItem(first.page, 'choose-project')).toBeVisible();
  await setupItem(first.page, 'choose-project').click();
  await expect.poll(() => dialogCalls(first.app)).toBe(2);
  await expect(first.page.getByTestId('new-task')).toHaveCount(0);
  expect(savedSettings(dataDir)).toEqual({});
  await first.app.close();

  const second = await launchApp({ ...pc.env, MAINFRAME_DATA_DIR: dataDir }, undefined, { firstStart: true });
  await expect(welcome(second.page)).toBeVisible();
  await expect(setupItem(second.page, 'choose-project')).toBeVisible();
  await second.app.close();
});

test('Ctrl+Shift+O on the setup screen, before any project has started, opens no dialog and raises no error', async () => {
  test.skip(process.platform === 'darwin', "a Windows and Linux key: the Mac's is the menu's Cmd+O, which keys pressed in the page never reach");
  const pc = computer();
  pc.installClaude();
  const { app, page } = await launchApp(pc.env, undefined, { firstStart: true });
  const errors: Error[] = [];
  page.on('pageerror', (err) => errors.push(err));
  await expect(setupItem(page, 'choose-project')).toBeVisible();
  await answerDialogs(app, null);

  await page.keyboard.press('Control+Shift+O');
  // A call the key made would reach main, and its answer the page, before this one's.
  await page.evaluate(() => window.mainframe.getSetup());
  expect(await dialogCalls(app)).toBe(0);
  expect(errors).toEqual([]);
  await expect(page.getByTestId('setup')).toBeVisible();
  await expect(setupItem(page, 'choose-project')).toBeVisible();
  await app.close();
});
