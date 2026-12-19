// Records the README's demo video: `npm run demo:record` writes docs/demo.mp4 and docs/demo-poster.png.
//
// It starts Mainframe as the e2e tests do (e2e/launch.ts: a data folder of its own, a window that stays hidden on the
// Mac) on two throwaway projects, with the real Claude Code, so the sessions' output is real, and plays the story
// below while Playwright records the window. It needs Claude Code installed and logged in, and ffmpeg and ffprobe on
// PATH. The sessions run with the user's own Claude Code settings, and leave their chats in Claude Code's own folder.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { cleanUp, launchApp, removeAfterTest, setWindowWidth } from '../../e2e/launch';
import { card, cardIn, git, ids, managerScreen, projectPane, railRow, rowButton } from '../../e2e/tasks';
import { cut, type Take } from './cut';

const SIZE = { width: 1440, height: 900 };
const repoRoot = join(__dirname, '..', '..');

// Not os.tmpdir(): on a Mac that is a per-user folder with a long random name, which the sessions' paths would show.
const DEMO_DIR = join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'mainframe-demo');

/** Claude Code's own switches for a recording: no email or organisation in its header, no folder in its logo, no survey. */
const SESSION_ENV = {
  IS_DEMO: '1',
  CLAUDE_CODE_HIDE_CWD: '1',
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
  DISABLE_AUTOUPDATER: '1',
};

/** What the viewer sees typed into the New Task box, one task each. The last one asks, so its card moves to Needs you. */
const BRIEFS = [
  'Add a `stats` command: the total distance and the longest trail. With tests.',
  'Refuse a trail name that is already saved, with a clear error. Test it.',
  'Add an `export` command. Before you write any code, ask me which format I want: CSV or JSON.',
];

/** The second project's task, started off screen, so its board has a session on it when it comes on screen. */
const RECIPES_TASK = {
  title: 'Scale a recipe to any number of servings',
  description: 'Add a `scale` function that gives a recipe for another number of servings, with tests.',
  noQuestions: false,
};

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A copy of scripts/demo/projects/<name> in the demo folder, as a git repository with a first commit; its path. */
function demoProject(name: string): string {
  const dir = join(DEMO_DIR, name);
  cpSync(join(__dirname, 'projects', name), dir, { recursive: true });
  git('init', '-q', dir);
  // Its own committer, so no commit a session makes shows the user's name.
  for (const [key, value] of [['user.name', 'Demo'], ['user.email', 'demo@example.com'], ['commit.gpgsign', 'false']]) {
    git('-C', dir, 'config', key, value);
  }
  // Forced: a global gitignore may leave CLAUDE.md out.
  git('-C', dir, 'add', '--force', '.');
  git('-C', dir, 'commit', '-q', '-m', 'First commit');
  return realpathSync(dir);
}

/**
 * What must never be on screen: the home folder, this computer's name, the user's name on it, and the name and email
 * git signs commits with.
 */
function privateWords(): string[] {
  const gitGlobal = (key: string) => {
    try {
      return execFileSync('git', ['config', '--global', key], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };
  const words = [
    os.homedir(),
    os.hostname().split('.')[0],
    os.userInfo().username,
    gitGlobal('user.email'),
    ...gitGlobal('user.name').split(/\s+/),
  ];
  return [...new Set(words.filter((word) => word.length > 2).map((word) => word.toLowerCase()))];
}

/** The window's text and every terminal's, the projects' managers' too, with the lines that have scrolled off. */
const shownText = (page: Page, projects: string[]) =>
  page.evaluate((dirs) => {
    const hooks = window.__mainframeE2E;
    const terminals = [...dirs.map((dir) => hooks.managerScreen(dir)), ...hooks.taskIds().map((id) => hooks.screenText(id))];
    return [document.body.innerText, ...terminals].join('\n');
  }, projects);

/**
 * Waits until the project's manager is ready. In a folder Claude Code hasn't seen, the manager first asks whether to
 * trust it: this answers yes, wherever the question's arrow starts.
 */
async function trustFolder(page: Page, dir: string): Promise<void> {
  const pane = projectPane(page, dir);
  const state = pane.getByTestId('manager-state');
  await expect(state).toHaveText(/Needs input|Waiting for you/, { timeout: 90_000 });
  if ((await state.textContent()) === 'Needs input') {
    await expect
      .poll(() => managerScreen(page, dir), { message: 'the manager asks something other than whether to trust the folder' })
      .toContain('Yes, I trust');
    const lines = (await managerScreen(page, dir)).split('\n');
    const row = (mark: string) => lines.findIndex((line) => line.includes(mark));
    const down = row('Yes, I trust') - row('❯');
    await pane.getByTestId('manager-column').click();
    for (let i = 0; i < Math.abs(down); i++) await page.keyboard.press(down > 0 ? 'ArrowDown' : 'ArrowUp');
    await page.keyboard.press('Enter');
  }
  await expect(state).toHaveText('Waiting for you', { timeout: 90_000 });
}

/** Starts a task from the New Task box, typed at a pace a viewer can read; its id. */
async function newTask(page: Page, pane: Locator, brief: string): Promise<string> {
  const before = await ids(page);
  await pane.getByTestId('new-task').click();
  await pane.getByTestId('new-task-text').pressSequentially(brief, { delay: 20 });
  await pause(600);
  await pane.getByTestId('new-task-start').click();
  let added: string[] = [];
  await expect
    .poll(async () => (added = (await ids(page)).filter((id) => !before.includes(id))), { timeout: 30_000 })
    .toHaveLength(1);
  await pause(1000);
  return added[0];
}

test.afterEach(cleanUp);

test('records the demo', async () => {
  const out = test.info().outputDir;
  mkdirSync(out, { recursive: true });
  rmSync(DEMO_DIR, { recursive: true, force: true });
  removeAfterTest(DEMO_DIR);
  const [trails, recipes] = ['trail-notes', 'pocket-recipes'].map(demoProject);

  const { app, page } = await launchApp({ MAINFRAME_CLAUDE_BIN: undefined, ...SESSION_ENV }, [trails, recipes], {
    // The pointer shows where each click lands; the action's name does not.
    recordVideo: { dir: out, size: SIZE, showActions: { cursor: 'pointer', style: { title: 'display: none' } } },
  });
  await setWindowWidth(app, page, SIZE.width);
  expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([SIZE.width, SIZE.height]);

  // Before the story, and cut from the film: both folders are new to Claude Code, and the first project's manager
  // folds away, so the board has the room.
  for (const dir of [recipes, trails]) {
    await railRow(page, dir).getByTestId('rail-show').click();
    await trustFolder(page, dir);
  }
  const pane = projectPane(page, trails);
  await pane.getByTestId('manager-fold').click();
  await pause(1500);

  const take: Take = { start: Date.now(), end: 0, waits: [], poster: 0 };
  /** A wait of unknown length, which the film plays in `fit` ms. */
  const wait = async (fit: number, until: () => Promise<unknown>) => {
    const from = Date.now();
    await until();
    take.waits.push({ from, to: Date.now(), fit });
  };
  const forbidden = privateWords();
  const leaks = new Set<string>();
  let lastText = '';
  const scan = async () => {
    lastText = await shownText(page, [trails, recipes]);
    for (const word of forbidden) if (lastText.toLowerCase().includes(word)) leaks.add(word);
  };
  const watch = setInterval(() => void scan().catch(() => {}), 500);

  // 1. The project, open, with nothing running.
  await pause(1500);

  // 2. Three tasks from the New Task box.
  const tasks: string[] = [];
  for (const brief of BRIEFS) tasks.push(await newTask(page, pane, brief));
  await page.evaluate(([dir, req]) => window.mainframe.startTask(dir, req), [recipes, RECIPES_TASK] as const);

  // 3. They work side by side on the board.
  const started = async (id: string) =>
    (await card(page, id).getByTestId('task-activity').textContent()) !== 'Starting…';
  await wait(1500, () =>
    expect.poll(async () => (await Promise.all(tasks.map(started))).every(Boolean), { timeout: 180_000 }).toBe(true),
  );
  await pause(2000);

  // 4. One of them, opened: its live session.
  await card(page, tasks[1]).click();
  await pause(5000);

  // 5. The one that asks is in Needs you.
  const asker = cardIn(page, 'needs-you', tasks[2]);
  await wait(2000, () => expect(asker).toBeVisible({ timeout: 300_000 }));
  await pause(1500);
  await asker.click();
  await pause(2000);
  take.poster = Date.now();
  await pause(2000);

  // 6. A second project beside the first, both boards in view: the session folds away first.
  await pane.getByTestId('panel-fold').click();
  await pause(800);
  await (await rowButton(page, recipes, 'rail-beside')).click();
  await expect(projectPane(page, recipes)).toHaveAttribute('data-shown', 'true');
  await pause(4500);
  take.end = Date.now();

  clearInterval(watch);
  await scan();
  writeFileSync(join(out, 'screen.txt'), lastText);
  const video = page.video()!;
  await app.close();

  const [mp4, poster] = [join(out, 'demo.mp4'), join(out, 'demo-poster.png')];
  expect([...leaks], 'private words that were on screen').toEqual([]);
  const film = cut({ raw: await video.path(), take, mp4, poster });
  console.log(`The film runs ${film.seconds.toFixed(1)} s and is ${(film.bytes / 1e6).toFixed(1)} MB.`);
  expect(film.seconds).toBeGreaterThanOrEqual(30);
  expect(film.seconds).toBeLessThanOrEqual(45);
  mkdirSync(join(repoRoot, 'docs'), { recursive: true });
  copyFileSync(mp4, join(repoRoot, 'docs', 'demo.mp4'));
  copyFileSync(poster, join(repoRoot, 'docs', 'demo-poster.png'));
});
