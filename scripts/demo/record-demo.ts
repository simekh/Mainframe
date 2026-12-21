// Records the README's demo video: `npm run demo:record` writes docs/demo.mp4 and docs/demo-poster.png.
//
// It starts Mainframe as the e2e tests do (e2e/launch.ts: a data folder of its own, a window that stays hidden on the
// Mac) on two throwaway projects, with the real Claude Code, so the sessions' output is real, and plays the story
// below while Playwright records the window. It needs a Mac, Claude Code installed and logged in, and ffmpeg and
// ffprobe on PATH. The sessions run with the user's own Claude Code settings; Claude Code keeps their chats, and that
// it trusts the two demo folders.
import { copyFileSync, cpSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { cleanUp, launchApp, removeAfterTest, setWindowWidth } from '../../e2e/launch';
import { card, cardIn, git, ids, managerScreen, projectPane, railRow, rowButton, screen } from '../../e2e/tasks';
import { cut, FLASH, type Take } from './cut';
import { leaksIn, privateWords } from './leaks';

const SIZE = { width: 1440, height: 900 };
const repoRoot = join(__dirname, '..', '..');

// Not os.tmpdir(): on a Mac that is a per-user folder with a long random name, which the sessions' paths would show.
const DEMO_DIR = '/tmp/mainframe-demo';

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

/** The window's text and every terminal's, the projects' managers' too, with the lines that have scrolled off. */
async function shownText(page: Page, projects: string[]): Promise<string> {
  const texts = await Promise.all([
    page.evaluate(() => document.body.innerText),
    ...projects.map((dir) => managerScreen(page, dir)),
    ...(await ids(page)).map((id) => screen(page, id)),
  ]);
  return texts.join('\n');
}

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
    expect(row('❯'), "the trust question's arrow").toBeGreaterThanOrEqual(0);
    const down = row('Yes, I trust') - row('❯');
    await pane.getByTestId('manager-column').click();
    for (let i = 0; i < Math.abs(down); i++) await page.keyboard.press(down > 0 ? 'ArrowDown' : 'ArrowUp');
    await page.keyboard.press('Enter');
  }
  await expect(state).toHaveText('Waiting for you', { timeout: 90_000 });
}

/** Turns the whole window FLASH for a moment, for the cut to find; resolves with when on the clock it turned. */
const flash = (page: Page) =>
  page.evaluate(async (colour) => {
    const sheet = document.createElement('div');
    sheet.style.cssText = `position: fixed; inset: 0; z-index: 2147483647; background: ${colour}`;
    document.body.append(sheet);
    // Two frames on, the window has drawn it.
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
    const turned = Date.now();
    await new Promise((done) => setTimeout(done, 400));
    sheet.remove();
    return turned;
  }, FLASH);

/** Starts a task from the New Task box, typed at a pace a viewer can read; its id. */
async function newTask(page: Page, pane: Locator, brief: string): Promise<string> {
  const before = await ids(page);
  await pane.getByTestId('new-task').click();
  await pane.getByTestId('new-task-text').pressSequentially(brief, { delay: 20 });
  await pause(600);
  await pane.getByTestId('new-task-start').click();
  const added = async () => (await ids(page)).filter((id) => !before.includes(id));
  await expect.poll(added, { timeout: 30_000 }).toHaveLength(1);
  await pause(1000);
  return (await added())[0];
}

test.afterEach(cleanUp);

test('records the demo', async () => {
  // Elsewhere the window's 900 px include its title bar, and Windows keeps its temp folder inside the home folder.
  expect(process.platform, 'npm run demo:record needs a Mac').toBe('darwin');
  const out = test.info().outputDir;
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
  const flashed = await flash(page);
  await pause(1500);

  const start = Date.now();
  const waits: Take['waits'] = [];
  /** A wait of unknown length, which the film plays in `fit` ms. */
  const wait = async (fit: number, until: () => Promise<unknown>) => {
    const from = Date.now();
    await until();
    waits.push({ from, to: Date.now(), fit });
  };
  const forbidden = privateWords();
  const leaks = new Set<string>();
  const scan = async () => {
    for (const word of leaksIn(await shownText(page, [trails, recipes]), forbidden)) leaks.add(word);
  };
  // Five times a second: what a session shows more briefly than that can pass unseen, so the film is looked through too.
  let missed = 0;
  const watch = setInterval(() => void scan().catch(() => missed++), 200);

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
  const poster = Date.now();
  await pause(2000);

  // 6. A second project beside the first, both boards in view: the session folds away first.
  await pane.getByTestId('panel-fold').click();
  await pause(800);
  await (await rowButton(page, recipes, 'rail-beside')).click();
  await expect(projectPane(page, recipes)).toHaveAttribute('data-shown', 'true');
  await pause(4500);
  const end = Date.now();

  clearInterval(watch);
  await scan();
  const video = page.video()!;
  await app.close();

  expect([...leaks], 'private words that were on screen').toEqual([]);
  expect(missed, 'checks of the screen for private words that failed').toBe(0);
  const [mp4, still] = [join(out, 'demo.mp4'), join(out, 'demo-poster.png')];
  const film = cut({ raw: await video.path(), take: { flash: flashed, start, end, waits, poster }, mp4, poster: still });
  console.log(`The film runs ${film.seconds.toFixed(1)} s and is ${(film.bytes / 1e6).toFixed(1)} MB.`);
  expect(film.seconds).toBeGreaterThanOrEqual(30);
  expect(film.seconds).toBeLessThanOrEqual(45);
  mkdirSync(join(repoRoot, 'docs'), { recursive: true });
  copyFileSync(mp4, join(repoRoot, 'docs', 'demo.mp4'));
  copyFileSync(still, join(repoRoot, 'docs', 'demo-poster.png'));
});
