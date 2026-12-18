import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { test, expect } from '@playwright/test';
import { cleanUp, fakeClaude, launchApp, removeAfterTest } from './launch';
import {
  card, cardIn, closeTask, firstSpawn, fitSize, git, ids, launches, namingLaunches, namingReply, report, repo, run, screen,
  sendAfterResize, sendLine, sessionIdOf, startTask, termSize, UUID,
} from './tasks';

test.afterEach(cleanUp);

const settingsFile = (dataDir: string, taskId: string) => join(dataDir, 'tasks', taskId, 'settings.json');

/**
 * Launches with a copy of the stand-in as `claude`, which the start check accepts, and takes the copy
 * away once the board shows: a claude that can't start. Resolves with the copy's path as well.
 * (`copyFileSync` keeps the executable bit.) Windows won't delete a program that is running, and the
 * project's manager is running this copy, but it lets one be renamed (the folder goes with the test).
 */
async function launchWithClaudeGone(projects?: string) {
  const claude = join(removeAfterTest(mkdtempSync(join(os.tmpdir(), 'mainframe-e2e-claude-'))), basename(fakeClaude));
  copyFileSync(fakeClaude, claude);
  const launched = await launchApp({ MAINFRAME_CLAUDE_BIN: claude }, projects);
  await expect(launched.page.getByTestId('new-task')).toBeVisible();
  if (process.platform === 'win32') renameSync(claude, `${claude}.gone`);
  else rmSync(claude);
  return { ...launched, claude };
}

test('New task launches claude -w in the main checkout with a fresh session id, the hooks file and the opening prompt', async () => {
  const main = repo();
  const { app, page, dataDir } = await launchApp({}, main);
  const id = await startTask(page, 'Fix login');

  const [first, ...rest] = launches(dataDir);
  expect(rest).toEqual([]);
  expect(realpathSync(first.cwd)).toBe(realpathSync(main));
  expect(first.args.slice(0, 5)).toEqual(['-w', 'fix-login', '-n', 'main-fix-login', '--session-id']);
  expect(first.args[5]).toMatch(UUID);
  expect(first.args[5]).not.toBe(id);
  expect(first.args.slice(6, 8)).toEqual(['--settings', settingsFile(dataDir, id)]);
  expect(first.args).toHaveLength(9);
  const prompt = first.args[8];
  expect(prompt.startsWith('This task is your brief')).toBe(true);
  expect(prompt).toContain('Task: Fix login');
  expect(prompt).not.toContain('No questions on this task');

  await page.getByTestId('new-task').click();
  await page.getByTestId('new-task-text').fill('Tidy up');
  await page.getByTestId('new-task-no-questions').check();
  await page.getByTestId('new-task-start').click();
  // On the content: fake-claude creates its file before it writes the arguments.
  await expect.poll(() => launches(dataDir)[1]?.args.at(-1)).toContain('No questions on this task');
  const second = launches(dataDir)[1];
  expect(second.args.slice(0, 2)).toEqual(['-w', 'tidy-up']);
  expect(sessionIdOf(second.args)).not.toBe(first.args[5]);
  await app.close();
});

test("the New task box's hint names the system's key, and that key with Enter starts the task, titled by its first line", async () => {
  const { app, page, dataDir } = await launchApp({}, repo());
  await page.getByTestId('new-task').click();
  await expect(page.getByTestId('new-task-shortcut')).toHaveText(`${process.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Enter starts it`);
  await page.getByTestId('new-task-text').fill('Fix login\nKeep the old form');
  await page.keyboard.press('ControlOrMeta+Enter');

  // On the content: fake-claude creates its file before it writes the arguments.
  await expect.poll(() => launches(dataDir)[0]?.args.at(-1)).toContain('Keep the old form');
  // The box's first line is the task's title, and its whole text the brief.
  expect(launches(dataDir)[0].args.at(-1)).toContain('Task: Fix login\n\nFix login\nKeep the old form');
  expect(launches(dataDir)[0].args.slice(0, 2)).toEqual(['-w', 'fix-login']);
  // No model or effort was picked, so Default passes neither.
  expect(launches(dataDir)[0].args).not.toContain('--model');
  expect(launches(dataDir)[0].args).not.toContain('--effort');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await app.close();
});

test("a task started from New Task's box takes the name its naming run answers, and keeps its branch", async () => {
  const { app, page, dataDir } = await launchApp({}, repo());
  namingReply(dataDir, 'Keep the old login form');
  const id = await startTask(page, 'Fix login', 'Keep the old form');

  await expect(card(page, id)).toContainText('Keep the old login form');
  expect(launches(dataDir)[0].args.slice(0, 2)).toEqual(['-w', 'fix-login']);
  // The whole text stays the task's brief: a prompt made again after the name came (a Continue) still has its first line.
  const [saved] = JSON.parse(readFileSync(join(dataDir, 'state.json'), 'utf8')).tasks;
  expect(saved.description).toBe('Fix login\nKeep the old form');
  const [naming, ...more] = namingLaunches(dataDir);
  expect(more).toEqual([]);
  expect(naming.stdin).toContain('<task>\nFix login\nKeep the old form\n</task>');
  await app.close();
});

test('a task starts on the model and effort picked in New Task', async () => {
  const { app, page, dataDir } = await launchApp({}, repo());
  await page.getByTestId('new-task').click();
  await page.getByTestId('new-task-text').fill('Fix login');
  await page.getByTestId('new-task-model').selectOption('opus');
  await page.getByTestId('new-task-effort').selectOption('high');
  await page.getByTestId('new-task-start').click();

  await expect.poll(() => launches(dataDir)[0]?.args.at(-1)).toContain('Task: Fix login');
  const { args } = launches(dataDir)[0];
  expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 4)).toEqual(['--model', 'opus', '--effort', 'high']);
  await app.close();
});

test('files picked, copied or pasted in New Task reach the task, less one removed; text copied with a picture pastes as text', async () => {
  const { app, page, dataDir } = await launchApp({}, repo());
  const folder = removeAfterTest(mkdtempSync(join(os.tmpdir(), 'mainframe-e2e-attach-')));
  const [shot, notes, log, crash] = ['shot.png', 'notes.txt', 'app.log', 'crash.txt'].map((name) => join(folder, name));
  for (const file of [shot, notes, log, crash]) writeFileSync(file, 'x');
  /** Puts these on the clipboard, by type, as an app that copies them does. */
  const copy = (items: Record<string, string>) =>
    app.evaluate(async ({ clipboard, ClipboardItem }, items) => {
      const blob = (type: string, data: string) => new Blob([type === 'image/png' ? Buffer.from(data, 'base64') : data], { type });
      await clipboard.write([new ClipboardItem(Object.fromEntries(Object.entries(items).map(([type, data]) => [type, blob(type, data)])))]);
    }, items);
  const onePixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const original = await app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await page.getByTestId('new-task').click();
    await page.getByTestId('new-task-attach-input').setInputFiles([shot, notes]);
    await page.getByRole('button', { name: 'Remove notes.txt' }).click();
    const paste = async (items: Record<string, string>) => {
      await copy(items);
      await page.getByTestId('new-task-text').press('ControlOrMeta+V');
    };
    // Two files copied in the Finder or Explorer.
    await paste({ 'text/uri-list': [log, crash].map((f) => pathToFileURL(f).toString()).join('\r\n') });
    await paste({ 'image/png': onePixel });
    // Cells from a spreadsheet come with a picture of them.
    await paste({ 'image/png': onePixel, 'text/plain': 'A1 B1' });
    await expect(page.getByTestId('new-task-attachment')).toHaveText(['shot.png', 'app.log', 'crash.txt', 'Pasted image 1.png']);
    await expect(page.getByTestId('new-task-text')).toHaveValue('A1 B1');
    await page.getByTestId('new-task-text').fill('Fix login');
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), original).catch(() => {});
  }
  await page.getByTestId('new-task-start').click();

  await expect.poll(() => launches(dataDir)[0]?.args.at(-1)).toContain('Task: Fix login');
  const [id] = await ids(page);
  expect(launches(dataDir)[0].args.at(-1)).toContain(
    `${join(dataDir, 'tasks', id, 'brief', 'files')}: shot.png, app.log, crash.txt, Pasted image 1.png.`,
  );
  await app.close();
});

test("the dialog warns when the main checkout has commits that new worktrees won't have", async () => {
  const ahead = repo();
  writeFileSync(join(ahead, 'local.txt'), 'local\n');
  git('-C', ahead, 'add', 'local.txt');
  git('-C', ahead, 'commit', '-m', 'local');
  const first = await launchApp({}, ahead);
  await first.page.getByTestId('new-task').click();
  await expect(first.page.getByTestId('start-check-warning')).toHaveText(
    "stage has 1 commit that isn't on origin/stage. New worktrees start from origin/stage, so this task won't have it. Push stage first, or start anyway.",
  );
  await expect(first.page.getByTestId('new-task-start')).toHaveText('Start anyway');
  await first.page.keyboard.press('Escape');
  writeFileSync(join(ahead, 'local2.txt'), 'local\n');
  git('-C', ahead, 'add', 'local2.txt');
  git('-C', ahead, 'commit', '-m', 'local 2');
  await first.page.getByTestId('new-task').click();
  await expect(first.page.getByTestId('start-check-warning')).toHaveText(
    "stage has 2 commits that aren't on origin/stage. New worktrees start from origin/stage, so this task won't have them. Push stage first, or start anyway.",
  );
  await first.app.close();

  const second = await launchApp({}, repo());
  await second.page.getByTestId('new-task').click();
  // The check has answered once the dialog names the base.
  await expect(second.page.getByTestId('new-task-base')).toHaveText('origin/stage');
  await expect(second.page.getByTestId('start-check-warning')).toHaveCount(0);
  await expect(second.page.getByTestId('new-task-start')).toHaveText('Start');
  await second.app.close();
});

test('quitting with tasks running reopens them at the next start in their worktrees, and finishes one whose session removed its own', async () => {
  const main = repo();
  const first = await launchApp({}, main);
  const alpha = await startTask(first.page, 'Alpha');
  const beta = await startTask(first.page, 'Beta');
  // fake-claude made both worktrees, as `claude -w` does: Beta's session removes its own, branch and all.
  git('-C', main, 'worktree', 'remove', '--force', join(main, '.claude', 'worktrees', 'beta'));
  git('-C', main, 'branch', '-D', 'worktree-beta');
  await first.app.close();
  const [alphaStart] = launches(first.dataDir);

  const { app, page, dataDir } = await launchApp({ MAINFRAME_DATA_DIR: first.dataDir }, main);
  await expect(cardIn(page, 'working', alpha).getByTestId('task-activity')).toHaveText('Starting…');
  await expect.poll(() => screen(page, alpha)).toContain('$');
  await expect(card(page, beta)).toHaveCount(0);

  await expect.poll(() => launches(dataDir).length).toBe(3);
  expect(launches(dataDir)[2].args).toEqual(['--worktree', 'alpha', '--resume', sessionIdOf(alphaStart.args), '--settings', settingsFile(dataDir, alpha)]);
  // Beta's worktree is not made again, empty.
  expect(existsSync(join(main, '.claude', 'worktrees', 'beta'))).toBe(false);
  await app.close();
});

test("a session closed mid-turn carries on when reopened; one that was waiting doesn't", async () => {
  const main = repo();
  const first = await launchApp({}, main);
  const { page, dataDir } = first;
  const a = await startTask(page, 'Alpha');
  const b = await startTask(page, 'Beta');
  /** The launches of one task, oldest first: its start, its Reopen, then its restore after a quit. */
  const launchesOf = (id: string) =>
    launches(dataDir).filter((l) => l.args.includes(settingsFile(dataDir, id))).map((l) => l.args);

  // Alpha is mid-turn; Beta has finished its turn and waits for the owner.
  await sendLine(page, a, report('working'));
  await sendLine(page, b, `${report('working')}; ${report('idle')}`);
  await expect(cardIn(page, 'working', a).getByTestId('task-glyph')).toHaveAttribute('data-glyph', 'spin');
  await expect(cardIn(page, 'needs-you', b)).toHaveCount(1);

  for (const id of [a, b]) await closeTask(page, id);
  for (const id of [a, b]) await expect(cardIn(page, 'paused', id)).toHaveCount(1);
  for (const id of [a, b]) await cardIn(page, 'paused', id).getByTestId('reopen').click();

  // On the content: fake-claude creates its file before it writes the arguments.
  await expect.poll(() => launchesOf(a).length).toBe(2);
  await expect.poll(() => launchesOf(b).length).toBe(2);
  const alpha = sessionIdOf(launchesOf(a)[0]);
  const beta = sessionIdOf(launchesOf(b)[0]);
  // fake-claude made each task's worktree and branch, as `claude -w` does, so each reopen runs in it.
  expect(launchesOf(a)[1]).toEqual(['--worktree', 'alpha', '--resume', alpha, '--settings', settingsFile(dataDir, a), 'Continue where you left off.']);
  expect(launchesOf(b)[1]).toEqual(['--worktree', 'beta', '--resume', beta, '--settings', settingsFile(dataDir, b)]);

  // Both sessions say they are idle before they have worked. Alpha was given a prompt, so its card
  // keeps to Working until it does; Beta was not, so it is waiting for the owner. The echo comes
  // after the report on the same stream, so its output shows only once the report has been handled.
  const idleAndEcho = `${report('idle')}; echo idle-$((1+1))`;
  await sendLine(page, a, idleAndEcho);
  await sendLine(page, b, idleAndEcho);
  for (const id of [a, b]) await expect.poll(() => screen(page, id)).toContain('idle-2');
  await expect(cardIn(page, 'needs-you', b)).toHaveCount(1);
  await expect(cardIn(page, 'working', a).getByTestId('task-activity')).toHaveText('Starting…');

  // Alpha is mid-turn again as the app quits; Beta is waiting.
  await sendLine(page, a, report('working'));
  await expect(cardIn(page, 'working', a).getByTestId('task-glyph')).toHaveAttribute('data-glyph', 'spin');
  await first.app.close();

  const second = await launchApp({ MAINFRAME_DATA_DIR: dataDir }, main);
  await expect.poll(() => launchesOf(a).length).toBe(3);
  await expect.poll(() => launchesOf(b).length).toBe(3);
  expect(launchesOf(a)[2]).toEqual(['--worktree', 'alpha', '--resume', alpha, '--settings', settingsFile(dataDir, a), 'Continue where you left off.']);
  expect(launchesOf(b)[2]).toEqual(['--worktree', 'beta', '--resume', beta, '--settings', settingsFile(dataDir, b)]);
  await second.app.close();
});

test('tasks reopened at startup start at the size their terminal shows', async () => {
  const first = await launchApp();
  const id = await startTask(first.page);
  await first.app.close();

  const { app, page } = await launchApp({ MAINFRAME_DATA_DIR: first.dataDir });
  await expect.poll(() => screen(page, id)).toContain('$');
  await expect(card(page, id)).toHaveAttribute('data-selected', 'false');
  expect(await firstSpawn(page, id)).toEqual(await termSize(page, id));
  // Its first time on screen puts it in WebGL, which can fit fewer columns: it fits again, so it
  // fills the well, and its session takes that size.
  await card(page, id).click();
  await expect.poll(async () => isDeepStrictEqual(await termSize(page, id), await fitSize(page, id))).toBe(true);
  const size = (await termSize(page, id))!;
  await sendAfterResize((line) => run(page, line), 'stty size');
  await expect.poll(() => screen(page, id)).toMatch(new RegExp(`^${size.rows} ${size.cols}$`, 'm'));
  expect(await termSize(page, id)).toEqual(size);
  await app.close();
});

test("a task whose claude can't start lands in Paused and stays paused after a restart", async () => {
  const first = await launchWithClaudeGone();
  await first.page.getByTestId('new-task').click();
  await first.page.getByTestId('new-task-text').fill('Fix login');
  await first.page.getByTestId('new-task-start').click();
  await expect(first.page.getByTestId('task-card')).toHaveCount(1);
  const [id] = await ids(first.page);
  await expect(cardIn(first.page, 'paused', id).getByTestId('task-ask')).toHaveText('Paused');
  // The terminal says why, without the bridge's wrapping. White space is ignored: it wraps the long path.
  const compact = (text: string) => text.replace(/\s+/g, '');
  await expect
    .poll(async () => compact(await screen(first.page, id)))
    .toContain(compact(`${first.claude} was not found, or is not an executable file`));
  expect(await screen(first.page, id)).not.toContain('invoking remote method');
  await first.app.close();
  const saved = JSON.parse(readFileSync(join(first.dataDir, 'state.json'), 'utf8')).tasks;
  expect(saved).toEqual([expect.objectContaining({ id, open: false })]);

  const { app, page, dataDir } = await launchApp({ MAINFRAME_DATA_DIR: first.dataDir });
  await expect(cardIn(page, 'paused', id).getByTestId('task-ask')).toHaveText('Paused');
  expect(launches(dataDir)).toEqual([]);
  await app.close();
});

test('Reopen of a task whose claude never started begins its conversation, and the next Reopen resumes it', async () => {
  const main = repo();
  const first = await launchWithClaudeGone(main);
  await first.page.getByTestId('new-task').click();
  await first.page.getByTestId('new-task-text').fill('Fix login');
  await first.page.getByTestId('new-task-no-questions').check();
  await first.page.getByTestId('new-task-start').click();
  await expect(first.page.getByTestId('task-card')).toHaveCount(1);
  const [id] = await ids(first.page);
  await expect(cardIn(first.page, 'paused', id)).toHaveCount(1);
  await first.app.close();
  const before = JSON.parse(readFileSync(join(first.dataDir, 'state.json'), 'utf8')).tasks[0].claudeSessionId;

  const { app, page, dataDir } = await launchApp({ MAINFRAME_DATA_DIR: first.dataDir }, main);
  await cardIn(page, 'paused', id).getByTestId('reopen').click();
  // On the content: fake-claude creates its file before it writes the arguments.
  await expect.poll(() => launches(dataDir)[0]?.args.at(-1)).toContain('No questions on this task');
  const [started, ...rest] = launches(dataDir);
  expect(rest).toEqual([]);
  expect(started.args.slice(0, 5)).toEqual(['-w', 'fix-login', '-n', 'main-fix-login', '--session-id']);
  expect(started.args[5]).toMatch(UUID);
  expect(started.args[5]).not.toBe(before);
  expect(started.args.slice(6, 8)).toEqual(['--settings', settingsFile(dataDir, id)]);
  expect(started.args[8].startsWith('This task is your brief')).toBe(true);
  await expect.poll(() => screen(page, id)).toContain('$');

  // That launch began the conversation, so the next Reopen continues it, in the worktree it made.
  await page.getByTestId('close-session').click();
  await cardIn(page, 'paused', id).getByTestId('reopen').click();
  await expect
    .poll(() => launches(dataDir)[1]?.args)
    .toEqual(['--worktree', 'fix-login', '--resume', started.args[5], '--settings', settingsFile(dataDir, id)]);
  await app.close();
});

test('a start that fails shows why and keeps the dialog open', async () => {
  const dataDir = removeAfterTest(mkdtempSync(join(os.tmpdir(), 'mainframe-e2e-')));
  // A file where the tasks folder goes: main can't make the new task's folder.
  writeFileSync(join(dataDir, 'tasks'), '');
  const { app, page } = await launchApp({ MAINFRAME_DATA_DIR: dataDir });
  await page.getByTestId('new-task').click();
  await page.getByTestId('new-task-text').fill('Fix login');
  await page.getByTestId('new-task-start').click();
  await expect(page.getByRole('alert')).toHaveText(/^ENOTDIR: not a directory, mkdir /);
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByTestId('new-task-start')).toBeEnabled();
  expect(await ids(page)).toEqual([]);
  await app.close();
});

test('reloading the window keeps running tasks running, in the state they last reported', async () => {
  const { app, page, dataDir } = await launchApp();
  const id = await startTask(page);
  await sendLine(page, id, "printf '\\033]7501;state=blocked:kind=question\\033\\\\'");
  await expect(cardIn(page, 'needs-you', id)).toHaveCount(1);
  await page.reload();
  await page.waitForFunction(() => window.__mainframeE2E !== undefined);
  await expect(cardIn(page, 'needs-you', id).getByTestId('task-ask')).toHaveText('Needs input');
  await expect(card(page, id).getByTestId('task-activity')).toHaveText('Asking you a question');
  await card(page, id).click();
  // The card brings the task's terminal on screen, resized to its place there: so, as after the
  // other resizes, Git Bash on Windows may lose the first key of the line (run 4: `cho` for `echo`).
  await sendAfterResize((line) => run(page, line), 'echo still-$((2+2))');
  await expect.poll(() => screen(page, id)).toContain('still-4');
  expect(launches(dataDir)).toHaveLength(1);
  await app.close();
});

test('cards move between lanes as the session reports, and Reopen brings a closed one back', async () => {
  const { app, page, dataDir } = await launchApp();
  const a = await startTask(page, 'Alpha');
  await expect(cardIn(page, 'working', a)).toBeVisible();

  await run(page, "printf '\\033]7501;state=blocked:kind=permission:msg=YXBwcm92ZSBCYXNoOiBscw==\\033\\\\'");
  const needs = cardIn(page, 'needs-you', a);
  await expect(needs).toBeVisible();
  await expect(needs.getByTestId('task-glyph')).toHaveAttribute('data-glyph', 'ask');
  await expect(needs.getByTestId('task-activity')).toHaveText('approve Bash: ls');
  await expect(needs.getByTestId('task-ask')).toHaveText('Needs input');

  // A second task takes the selection, so Answer has something to change.
  const b = await startTask(page, 'Beta');
  await expect(card(page, a)).toHaveAttribute('data-selected', 'false');
  await expect(card(page, a).locator('.card-title')).not.toHaveAttribute('aria-current');
  await expect(needs.getByTestId('answer')).toHaveAttribute('aria-label', 'Answer Alpha');
  await needs.getByTestId('answer').click();
  await expect(card(page, a)).toHaveAttribute('data-selected', 'true');
  await expect(card(page, a).locator('.card-title')).toHaveAttribute('aria-current', 'true');

  await page.getByTestId('close-session').click();
  const closed = cardIn(page, 'paused', a);
  await expect(closed.getByTestId('task-ask')).toHaveText('Paused');
  await expect(closed.getByTestId('task-age')).toHaveText('just now');
  await expect(closed.getByTestId('reopen')).toHaveAttribute('aria-label', 'Reopen Alpha');

  // Reopened while another task is selected: the reopen selects it, and its new terminal mounts
  // on screen, so the session starts at the size that fills the well.
  await card(page, b).click();
  await closed.getByTestId('reopen').click();
  await expect(cardIn(page, 'working', a)).toBeVisible();
  await expect(card(page, a)).toHaveAttribute('data-selected', 'true');
  await expect.poll(() => launches(dataDir).filter((l) => l.args.includes('--resume')).length).toBe(1);
  await expect.poll(() => screen(page, a)).toContain('$');
  const size = (await termSize(page, a))!;
  expect(await firstSpawn(page, a)).toEqual(size);
  expect(await fitSize(page, a)).toEqual(size);
  await app.close();
});

test("a task in a folder Claude Code hasn't trusted asks in its own pane: a No pauses it, and after a Reopen a yes starts it", async () => {
  const { app, page, dataDir } = await launchApp({ FAKE_CLAUDE_UNTRUSTED: '1' }, repo());
  await page.getByTestId('new-task').click();
  await page.getByTestId('new-task-text').fill('Fix login');
  await page.getByTestId('new-task-start').click();
  await expect.poll(() => ids(page)).toHaveLength(1);
  const [id] = await ids(page);

  await expect.poll(() => screen(page, id)).toContain('Do you trust this folder?');
  await expect(cardIn(page, 'needs-you', id)).toContainText('Asks to trust folder');
  await expect(page.getByTestId('panel-trust-note')).toBeVisible();
  await sendLine(page, id, 'n');
  await expect(cardIn(page, 'paused', id)).toContainText("Claude Code wasn't allowed to work in this folder");
  expect(launches(dataDir)).toEqual([]);

  await page.evaluate(async (taskId) => window.mainframe.reopenTask((await window.mainframe.listProjects())[0].dir, taskId), id);
  await expect.poll(() => screen(page, id)).toContain('Do you trust this folder?');
  await sendLine(page, id, 'y');
  await expect.poll(() => launches(dataDir).length).toBe(1);
  expect(launches(dataDir)[0].args.slice(0, 2)).toEqual(['-w', 'fix-login']);
  await expect.poll(() => screen(page, id)).toContain('$');
  await expect(page.getByTestId('panel-trust-note')).toHaveCount(0);
  await expect(cardIn(page, 'needs-you', id)).toHaveCount(0);
  await app.close();
});
