import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { test, expect } from '@playwright/test';
import { readSettings } from '../src/main/setup/settings';
import { cleanUp, launchApp } from './launch';
import { card, fitSize, repo, startTask, termSize, termText } from './tasks';

test.afterEach(cleanUp);

const shownTheme = () => document.documentElement.dataset.theme;

for (const [saved, theme] of [
  [{ theme: 'midnight' as const }, 'midnight'],
  [{}, 'ember'],
] as const) {
  test(`a window opens in the saved theme, before Settings loads: ${theme}`, async () => {
    const { app, page } = await launchApp({}, undefined, { settings: { welcomeSeen: true, ...saved } });
    // Loaded again, and read as soon as the page's scripts have run: the theme comes with the page, not from Settings.
    await page.reload({ waitUntil: 'domcontentloaded' });
    expect(await page.evaluate(shownTheme)).toBe(theme);
    await app.close();
  });
}

test('a reloaded window shows the current theme, not the one it launched with', async () => {
  const { app, page } = await launchApp();
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-theme-midnight').click();
  await expect(page.getByTestId('settings-theme-midnight')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect.poll(() => page.evaluate(shownTheme)).toBe('midnight');
  await app.close();
});

test('a theme that is no theme is refused', async () => {
  const { app, page } = await launchApp();
  await expect(page.evaluate(() => window.mainframe.setTheme('sepia' as never))).rejects.toThrow('Unknown theme');
  await app.close();
});

test('a theme picked in Settings reaches every terminal, the one off screen too', async () => {
  const { app, page } = await launchApp();
  // B is off screen while the theme changes.
  const b = await startTask(page, 'B');
  const a = await startTask(page, 'A');
  const background = (id: string) => page.evaluate((taskId) => window.__mainframeE2E.termTheme(taskId), id);
  expect(await background(b)).toBe('#0b0b0c');
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings-theme-ember')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('settings-theme-midnight').click();
  await expect(page.getByTestId('settings-theme-midnight')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('settings-close').click();
  await expect.poll(() => background(a)).toBe('#13191f');
  await expect.poll(() => background(b)).toBe('#13191f');
  // Shown again, B fills its well.
  await card(page, b).click();
  await expect.poll(async () => isDeepStrictEqual(await termSize(page, b), await fitSize(page, b))).toBe(true);
  await app.close();
});

test('the terminal font changes from Settings without a restart, and is kept', async () => {
  const { app, page, dataDir } = await launchApp();
  // B is off screen while the font changes.
  const b = await startTask(page, 'B');
  const a = await startTask(page, 'A');
  expect((await termText(page, a))?.font).toContain('JetBrains Mono');
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-terminal-font').selectOption('intel-one-mono');
  await expect.poll(async () => (await termText(page, a))?.font).toContain('Intel One Mono');
  await expect.poll(async () => (await termText(page, b))?.font).toContain('Intel One Mono');
  await page.getByTestId('settings-close').click();
  // Shown again, B fills its well in the new font.
  await card(page, b).click();
  await expect.poll(async () => isDeepStrictEqual(await termSize(page, b), await fitSize(page, b))).toBe(true);
  await app.close();

  const again = await launchApp({ MAINFRAME_DATA_DIR: dataDir }, undefined, { settings: readSettings(dataDir, () => {}) });
  await expect.poll(async () => (await termText(again.page, a))?.font).toContain('Intel One Mono');
  await again.page.getByTestId('settings-open').click();
  await expect(again.page.getByTestId('settings-terminal-font')).toHaveValue('intel-one-mono');
  await again.app.close();
});

test('a theme picked while the diff window is open reaches it too', async () => {
  const main = repo();
  const { app, page } = await launchApp({}, main);
  await startTask(page, 'Fix login');
  const worktree = join(main, '.claude', 'worktrees', 'fix-login');
  writeFileSync(join(worktree, 'b.txt'), 'first\n');
  const row = page.getByTestId('changed-file');
  await expect(row).toHaveCount(1, { timeout: 12_000 });
  const opened = app.waitForEvent('window');
  await row.click();
  const diff = await opened;
  await expect(diff.getByTestId('diff-file')).toHaveCount(1);
  expect(await diff.evaluate(shownTheme)).toBe('ember');
  await page.getByTestId('settings-open').click();
  await page.getByTestId('settings-theme-midnight').click();
  await expect.poll(() => diff.evaluate(shownTheme)).toBe('midnight');
  await app.close();
});
