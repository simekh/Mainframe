import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import type { AppSettings } from '../src/main/setup/settings';
import { cleanUp, launchApp, pressWindowKey } from './launch';
import { card, git, ids, report, repo, screen, sendLine, startTask } from './tasks';

test.afterEach(cleanUp);

/**
 * Mainframe on a repo with one task, Fix login, whose worktree has a committed `a.txt` of 200 lines
 * and an untracked `b.txt` with blank lines in it, once the panel lists both.
 */
async function withTask(settings?: AppSettings) {
  const main = repo();
  const launched = await launchApp({}, main, { settings });
  const { page } = launched;
  await startTask(page, 'Fix login');
  // A commit and an untracked file in the worktree fake-claude made, as `claude -w fix-login` does.
  const worktree = join(main, '.claude', 'worktrees', 'fix-login');
  writeFileSync(join(worktree, 'a.txt'), Array.from({ length: 200 }, (_, i) => `line ${i + 1}\n`).join(''));
  git('-C', worktree, 'add', 'a.txt');
  git('-C', worktree, 'commit', '-m', 'a');
  writeFileSync(join(worktree, 'b.txt'), 'first\n\n\nfourth\n  indented\n');
  const rows = page.getByTestId('changed-file');
  await expect(rows).toHaveCount(2, { timeout: 12_000 });
  return { ...launched, main, worktree, rows };
}

/** Clicks the row and resolves with the diff window it opens. */
async function openFrom(app: ElectronApplication, row: Locator): Promise<Page> {
  const opened = app.waitForEvent('window');
  await row.click();
  return opened;
}

/**
 * Presses the keys down in the diff window, in order, and resolves once its page has closed and the window
 * itself has gone, which comes after (on Windows a quit in between never ends), leaving Mainframe's. Only
 * their downs: the page closes on the last one, whose reply can be lost with it (Linux rejects it, Windows
 * never answers).
 */
async function closeWith(app: ElectronApplication, diff: Page, ...keys: string[]): Promise<void> {
  const closed = diff.waitForEvent('close');
  for (const key of keys.slice(0, -1)) await diff.keyboard.down(key);
  void diff.keyboard.down(keys.at(-1)!).catch(() => {});
  await closed;
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
}

/** Every window's title, and whether its parent is Mainframe's window, the one without a parent. */
const windowsOf = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows();
    const mainframe = all.find((w) => w.getParentWindow() === null)!;
    return all.filter((w) => w !== mainframe).map((w) => ({ title: w.getTitle(), aboveMainframe: w.getParentWindow() === mainframe }));
  });

test("clicking a changed file opens the diff window above Mainframe's, titled for the task and project, at that file", async () => {
  const { app, main, rows } = await withTask();
  const diff = await openFrom(app, rows.nth(1));

  const sections = diff.getByTestId('diff-file');
  await expect(sections).toHaveCount(2);
  await expect(diff.locator('[data-testid=diff-file][data-path="a.txt"] .diff-line[data-kind=add]')).toHaveCount(200);
  await expect(diff.locator('[data-testid=diff-list-row][data-path="b.txt"]')).toHaveAttribute('aria-current', 'true');
  await expect(diff.locator('[data-testid=diff-file][data-path="b.txt"]')).toBeInViewport();
  expect(await windowsOf(app)).toEqual([{ title: `Changes · Fix login · ${basename(main)}`, aboveMainframe: true }]);
  await app.close();
});

test("selecting a file's lines copies only the code, blank lines kept", async () => {
  const { app, rows } = await withTask();
  const diff = await openFrom(app, rows.nth(1));
  const code = diff.locator('[data-testid=diff-file][data-path="b.txt"] .code');
  await expect(code).toHaveCount(5);
  const selected = await code.evaluateAll((spans) => {
    const range = document.createRange();
    range.setStart(spans[0].firstChild!, 0);
    range.setEnd(spans[4].firstChild!, spans[4].textContent!.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    return getSelection()!.toString();
  });
  expect(selected).toBe('first\n\n\nfourth\n  indented');
  await app.close();
});

test('a second click reuses the window, reads the changes again, and loads another task into it', async () => {
  const { app, page, main, worktree, rows } = await withTask();
  const diff = await openFrom(app, rows.nth(1));
  await expect(diff.getByTestId('diff-file')).toHaveCount(2);

  writeFileSync(join(worktree, 'c.txt'), 'c\n');
  await rows.nth(1).click();
  await expect(diff.getByTestId('diff-file')).toHaveCount(3);
  expect(app.windows()).toHaveLength(2);

  const other = await startTask(page, 'Other');
  const otherTree = join(main, '.claude', 'worktrees', 'other');
  writeFileSync(join(otherTree, 'o.txt'), 'o\n');
  await card(page, other).click();
  await expect(rows).toHaveCount(1, { timeout: 12_000 });
  await rows.nth(0).click();

  await expect(diff.getByTestId('diff-file')).toHaveCount(1);
  await expect(diff.getByTestId('diff-file')).toHaveAttribute('data-path', 'o.txt');
  expect(app.windows()).toHaveLength(2);
  expect(await windowsOf(app)).toEqual([{ title: `Changes · Other · ${basename(main)}`, aboveMainframe: true }]);
  await app.close();
});

test("the picker shows all changes, only uncommitted ones, or one commit, and a panel click shows all again", async () => {
  const { app, rows } = await withTask();
  const diff = await openFrom(app, rows.nth(1));
  const files = diff.getByTestId('diff-file');
  await expect(files).toHaveCount(2);
  const picker = diff.getByTestId('diff-scope');
  await expect(picker.locator('option')).toHaveText(['All changes', 'Uncommitted', /^[0-9a-f]{7} a$/]);

  await picker.selectOption('uncommitted');
  await expect(files).toHaveCount(1);
  await expect(files).toHaveAttribute('data-path', 'b.txt');

  await picker.selectOption({ index: 2 });
  await expect(files).toHaveCount(1);
  await expect(files).toHaveAttribute('data-path', 'a.txt');

  await rows.nth(0).click();
  await expect(files).toHaveCount(2);
  await expect(picker).toHaveValue('all');
  await app.close();
});

test('two quick opens end on the later one', async () => {
  const { app, page, main } = await withTask();
  const [id] = await ids(page);
  const opened = app.waitForEvent('window');
  const first = page.evaluate(([dir, task]) => window.mainframe.openDiff(dir, task, 'a.txt'), [main, id] as const);
  await page.evaluate(([dir, task]) => window.mainframe.openDiff(dir, task, 'b.txt'), [main, id] as const);
  await first;
  const diff = await opened;
  await expect(diff.locator('[data-testid=diff-list-row][data-path="b.txt"]')).toHaveAttribute('aria-current', 'true');
  await app.close();
});

test('Esc and Cmd+W (Ctrl+W off the Mac) close the diff window, and a click opens it again', async () => {
  const { app, rows } = await withTask();
  const diff = await openFrom(app, rows.nth(1));
  await expect(diff.getByTestId('diff-file')).toHaveCount(2);

  await closeWith(app, diff, 'Escape');

  const again = await openFrom(app, rows.nth(0));
  await expect(again.getByTestId('diff-file')).toHaveCount(2);
  expect(app.windows()).toHaveLength(2);

  await closeWith(app, again, process.platform === 'darwin' ? 'Meta' : 'Control', 'w');
  await app.close();
});

test('the diff window opens at the size it was left', async () => {
  const { app, dataDir, rows } = await withTask();
  const diff = await openFrom(app, rows.nth(1));
  await expect(diff.getByTestId('diff-file')).toHaveCount(2);
  const diffWindow = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getParentWindow() !== null)!.getSize());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getParentWindow() !== null)!.setSize(900, 600));

  await closeWith(app, diff, 'Escape');
  expect(existsSync(join(dataDir, 'diff-window.json'))).toBe(true);

  const again = await openFrom(app, rows.nth(1));
  await expect(again.getByTestId('diff-file')).toHaveCount(2);
  expect(await diffWindow()).toEqual([900, 600]);
  await app.close();
});

test("the diff window opens at Mainframe's zoom, and a zoom key in it zooms both windows", async () => {
  const { app, rows } = await withTask();
  await pressWindowKey(app, '=');
  const diff = await openFrom(app, rows.nth(1));
  await expect(diff.getByTestId('diff-file')).toHaveCount(2);
  const levels = () =>
    app.evaluate(({ BrowserWindow }) => {
      const all = BrowserWindow.getAllWindows();
      const mainframe = all.find((w) => w.getParentWindow() === null)!;
      // Mainframe's first; rounded, as a window opened at a zoom reads it back a hair off.
      return [mainframe, all.find((w) => w !== mainframe)!].map((w) => Math.round(w.webContents.getZoomLevel() * 100) / 100);
    });
  expect(await levels()).toEqual([0.5, 0.5]);

  await pressWindowKey(app, '=', true);
  await expect.poll(levels).toEqual([1, 1]);
  await app.close();
});

test("closing Mainframe's window with the diff window open ends the app", async () => {
  const { app, rows } = await withTask();
  const diff = await openFrom(app, rows.nth(1));
  await expect(diff.getByTestId('diff-file')).toHaveCount(2);

  const ended = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getParentWindow() === null)!.close());
  await ended;
});

test('code shows in colour, and turning Colours off in Settings takes it away in the open window', async () => {
  const { app, page, worktree, rows } = await withTask();
  writeFileSync(join(worktree, 'c.ts'), 'const x = 1;\n');
  await expect(rows).toHaveCount(3, { timeout: 12_000 });
  const diff = await openFrom(app, rows.first());
  const coloured = diff.locator('[data-path="c.ts"] .code span[style*="color"]');
  await expect(coloured.first()).toBeVisible();

  await page.getByTestId('settings-open').first().click();
  await page.getByTestId('settings-git-colours').uncheck();
  await expect(page.getByTestId('settings-git-colours')).not.toBeChecked();
  await expect(coloured).toHaveCount(0);
  await expect(diff.locator('[data-path="c.ts"] .code')).toHaveText('const x = 1;');
  await app.close();
});

/** `a.txt`'s 200 lines, with every line whose number `changed` picks rewritten. */
const lines = (changed: (n: number) => boolean) =>
  Array.from({ length: 200 }, (_, i) => (changed(i + 1) ? `changed ${i + 1}\n` : `line ${i + 1}\n`)).join('');

/** The diff window's size, set from main. */
const sizeDiff = (app: ElectronApplication, width: number, height: number) =>
  app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((win) => win.getParentWindow() !== null)!.setSize(w, h),
    [width, height] as const,
  );

test('Context shows more lines around each change, and keeps the file being read in view', async () => {
  const { app, worktree, rows } = await withTask();
  writeFileSync(join(worktree, 'c.txt'), lines(() => false));
  git('-C', worktree, 'add', 'c.txt');
  git('-C', worktree, 'commit', '-m', 'c');
  writeFileSync(join(worktree, 'a.txt'), lines((n) => n % 20 === 0));
  writeFileSync(join(worktree, 'c.txt'), lines((n) => n === 100));
  writeFileSync(join(worktree, 'd.txt'), lines(() => false));
  await expect(rows).toHaveCount(4, { timeout: 12_000 });
  const diff = await openFrom(app, rows.first());
  await diff.getByTestId('diff-scope').selectOption('uncommitted');
  const aLines = diff.locator('[data-testid=diff-file][data-path="a.txt"] .diff-line');
  await expect(aLines).toHaveCount(10 * 8 - 3);

  const c = diff.locator('[data-testid=diff-file][data-path="c.txt"]');
  await c.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await diff.getByTestId('diff-context').getByRole('radio', { name: 'Whole file' }).click();

  await expect(aLines).toHaveCount(210);
  await expect(c.locator('.diff-file-head')).toBeInViewport();
  await expect(diff.getByTestId('diff-context').getByRole('radio', { name: 'Whole file' })).toHaveAttribute('aria-checked', 'true');
  await app.close();
});

test('Side by side shows old lines beside new ones, is remembered, and a narrow window shows one column', async () => {
  const { app, worktree, rows } = await withTask();
  writeFileSync(join(worktree, 'a.txt'), lines((n) => n === 5));
  const diff = await openFrom(app, rows.first());
  await sizeDiff(app, 1200, 700);
  await diff.getByTestId('diff-scope').selectOption('uncommitted');
  const a = diff.locator('[data-testid=diff-file][data-path="a.txt"]');
  await expect(a.locator('.diff-line')).toHaveCount(8);

  await diff.getByTestId('diff-layout').getByRole('radio', { name: 'Side by side' }).click();
  const changedRow = a.locator('.diff-pair').nth(3);
  await expect(a.locator('.diff-pair')).toHaveCount(7);
  await expect(changedRow.locator('.diff-line').first()).toHaveAttribute('data-kind', 'remove');
  await expect(changedRow.locator('.diff-line').first()).toContainText('line 5');
  await expect(changedRow.locator('.diff-line').last()).toHaveAttribute('data-kind', 'add');
  await expect(changedRow.locator('.diff-line').last()).toContainText('changed 5');

  await sizeDiff(app, 800, 700);
  await expect(a.locator('.diff-pair')).toHaveCount(0);
  await expect(a.locator('.diff-line')).toHaveCount(8);

  await sizeDiff(app, 1200, 700);
  await closeWith(app, diff, 'Escape');
  const again = await openFrom(app, rows.first());
  await expect(again.locator('[data-testid=diff-file][data-path="a.txt"] .diff-pair').first()).toBeVisible();
  await app.close();
});

test('an edit that keeps the line counts shows in the open window too', async () => {
  const { app, worktree, rows } = await withTask();
  const diff = await openFrom(app, rows.first());
  const a = diff.locator('[data-testid=diff-file][data-path="a.txt"]');
  await expect(a.locator('.diff-line')).toHaveCount(200);
  writeFileSync(join(worktree, 'a.txt'), lines((n) => n === 5));
  await expect(a).toContainText('changed 5', { timeout: 12_000 });
  await expect(a.locator('.diff-line')).toHaveCount(200);
  await app.close();
});

test('a file ticked viewed folds and counts, and says so when it changes again', async () => {
  const { app, worktree, rows } = await withTask();
  const diff = await openFrom(app, rows.first());
  const b = diff.locator('[data-testid=diff-file][data-path="b.txt"]');
  await expect(b.locator('.diff-line')).toHaveCount(5);

  await b.getByTestId('diff-viewed').check();
  await expect(b.locator('.diff-line')).toHaveCount(0);
  await expect(diff.getByTestId('diff-viewed-count')).toHaveText('1 of 2 viewed');

  // Untracked: git lists it without counts, so only its stamp tells the poll it changed.
  writeFileSync(join(worktree, 'b.txt'), 'first\nsecond\n');
  await expect(b).toContainText('Changed since you viewed it', { timeout: 12_000 });
  await expect(b.getByTestId('diff-viewed')).not.toBeChecked();
  await expect(b.locator('.diff-line')).toHaveCount(2);
  await expect(diff.getByTestId('diff-viewed-count')).toHaveText('0 of 2 viewed');
  await app.close();
});

test('a line comment sent from the diff window reaches the session as one paste and an Enter', async () => {
  const { app, page, rows } = await withTask();
  const [id] = await ids(page);
  const diff = await openFrom(app, rows.first());
  const a = diff.locator('[data-testid=diff-file][data-path="a.txt"]');
  const lineNumber = (i: number) => a.locator('.diff-line').nth(i).locator('.ln').nth(1);

  // Esc in a box closes only the box.
  await lineNumber(5).click();
  await a.getByTestId('diff-comment-box').locator('textarea').press('Escape');
  await expect(a.getByTestId('diff-comment-box')).toHaveCount(0);
  expect(app.windows()).toHaveLength(2);

  await lineNumber(2).click();
  await a.getByTestId('diff-comment-box').locator('textarea').fill('Looks wrong');
  await a.getByTestId('diff-comment-save').click();
  // Refused before the session's turn is over, the comment kept.
  await diff.getByTestId('diff-comments-send').click();
  await expect(diff.getByTestId('diff-comments-error')).toHaveText('The session is still starting; send again when it stops');

  // Its turn over, then reading the terminal raw, as Claude Code does, showing an ESC as ^[ and a CR as ^M.
  await sendLine(page, id, `${report('working')}; ${report('done')}`);
  const [node, reader] = [process.execPath, join(__dirname, 'raw-reader.cjs')].map((p) => p.replace(/\\/g, '/'));
  await sendLine(page, id, `'${node}' '${reader}'`);
  await expect.poll(() => screen(page, id)).toMatch(/^raw-reader-ready$/m);
  await diff.getByTestId('diff-comments-send').click();

  // Rows wrap, and a row's end may lose a space: compared with all whitespace removed on both sides.
  const bare = (s: string) => s.replace(/\s/g, '');
  await expect
    .poll(async () => bare(await screen(page, id)))
    .toContain(bare('^[[200~Review comments on your changes:^M^Ma.txt line 3 (new):^M> line 3^MLooks wrong^[[201~^M'));
  await expect(diff.getByTestId('diff-comments-send')).toHaveCount(0);
  await app.close();
});

test("a comment on an unchanged line's left number side by side still shows in one column", async () => {
  const { app, worktree, rows } = await withTask();
  writeFileSync(join(worktree, 'a.txt'), lines((n) => n === 5));
  const diff = await openFrom(app, rows.first());
  await sizeDiff(app, 1200, 700);
  await diff.getByTestId('diff-scope').selectOption('uncommitted');
  const a = diff.locator('[data-testid=diff-file][data-path="a.txt"]');
  await diff.getByTestId('diff-layout').getByRole('radio', { name: 'Side by side' }).click();
  await a.locator('.diff-pair').first().locator('.ln').first().click();
  await a.getByTestId('diff-comment-box').locator('textarea').fill('Keep this');
  await a.getByTestId('diff-comment-save').click();

  await diff.getByTestId('diff-layout').getByRole('radio', { name: 'One column' }).click();
  await expect(a.getByTestId('diff-comment')).toContainText('line 2 (new)');
  await app.close();
});

test("Open with an editor that can't be found says so on the file's heading", async () => {
  const { app, rows } = await withTask({ welcomeSeen: true, git: { editor: 'no-such-editor-here {file}' } });
  const diff = await openFrom(app, rows.nth(1));
  await diff.locator('[data-testid=diff-file][data-path="b.txt"] [data-testid=diff-open]').click();
  await expect(diff.locator('[data-testid=diff-file][data-path="b.txt"] [data-testid=diff-open-refused]')).toContainText(
    'no-such-editor-here was not found',
  );
  await app.close();
});

test('a line comment written from the keyboard is kept when the window closes and opens again', async () => {
  const { app, rows } = await withTask();
  const diff = await openFrom(app, rows.first());
  const a = diff.locator('[data-testid=diff-file][data-path="a.txt"]');
  const number = a.getByRole('button', { name: 'Comment on line 3 (new)' });

  await number.press('Shift+F10');
  await expect(a.getByTestId('diff-open-line')).toBeVisible();
  await a.getByTestId('diff-open-line').press('Escape');
  // Space opens a box as Enter does.
  await number.press('Space');
  await a.getByTestId('diff-comment-box').locator('textarea').press('Escape');
  await expect(a.getByTestId('diff-comment-box')).toHaveCount(0);
  await number.press('Enter');
  await a.getByTestId('diff-comment-box').locator('textarea').fill('Keep me');
  await a.getByTestId('diff-comment-box').locator('textarea').press('ControlOrMeta+Enter');
  await expect(a.getByTestId('diff-comment')).toContainText('Keep me');

  await closeWith(app, diff, 'Escape');
  const again = await openFrom(app, rows.first());
  await expect(again.locator('[data-testid=diff-file][data-path="a.txt"]').getByTestId('diff-comment')).toContainText('Keep me');
  await expect(again.getByTestId('diff-review-bar')).toContainText('Comments (1)');
  await app.close();
});

test('a comment box started in one scope closes when a panel click shows all changes', async () => {
  const { app, rows } = await withTask();
  const diff = await openFrom(app, rows.first());
  await diff.getByTestId('diff-scope').selectOption('uncommitted');
  const b = diff.locator('[data-testid=diff-file][data-path="b.txt"]');
  await b.locator('.diff-line').first().locator('.ln').nth(1).click();
  await expect(b.getByTestId('diff-comment-box')).toHaveCount(1);

  await rows.first().click();
  await expect(diff.getByTestId('diff-scope')).toHaveValue('all');
  await expect(diff.getByTestId('diff-file')).toHaveCount(2);
  await expect(diff.getByTestId('diff-comment-box')).toHaveCount(0);
  await app.close();
});

test('a comment box folded away with its file lets Live refresh go on', async () => {
  const { app, worktree, rows } = await withTask();
  const diff = await openFrom(app, rows.first());
  const b = diff.locator('[data-testid=diff-file][data-path="b.txt"]');
  await b.locator('.diff-line').first().locator('.ln').nth(1).click();
  await expect(b.getByTestId('diff-comment-box')).toHaveCount(1);
  await b.getByTestId('diff-viewed').check();
  await expect(b.getByTestId('diff-comment-box')).toHaveCount(0);

  writeFileSync(join(worktree, 'c.txt'), 'c\n');
  await expect(diff.getByTestId('diff-file')).toHaveCount(3, { timeout: 12_000 });
  await app.close();
});

test('with Live refresh off, files have no Viewed box and nothing counts them', async () => {
  const { app, rows } = await withTask({ welcomeSeen: true, git: { liveDiff: false } });
  const diff = await openFrom(app, rows.first());
  await expect(diff.getByTestId('diff-file')).toHaveCount(2);
  await expect(diff.getByTestId('diff-viewed')).toHaveCount(0);
  await expect(diff.getByTestId('diff-viewed-count')).toHaveCount(0);
  await app.close();
});
