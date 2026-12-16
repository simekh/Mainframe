import { isDeepStrictEqual } from 'node:util';
import { test, expect } from '@playwright/test';
import { cleanUp, launchApp } from './launch';
import { card, fitSize, startTask, termSize } from './tasks';

test.afterEach(cleanUp);

const shownTheme = () => document.documentElement.dataset.theme;

test('a window opens in the saved theme, before Settings loads', async () => {
  for (const [settings, theme] of [
    [{ welcomeSeen: true, theme: 'classic' as const }, 'classic'],
    [{ welcomeSeen: true }, 'ink'],
  ] as const) {
    const { app, page } = await launchApp({}, undefined, { settings });
    // Loaded again, and read as soon as the page's scripts have run: the theme comes with the page, not from Settings.
    await page.reload({ waitUntil: 'domcontentloaded' });
    expect(await page.evaluate(shownTheme)).toBe(theme);
    await app.close();
  }
});

test('a theme change reaches the window, and one that is no theme is refused', async () => {
  const { app, page } = await launchApp();
  await page.evaluate(() => window.mainframe.setTheme('classic'));
  await expect.poll(() => page.evaluate(shownTheme)).toBe('classic');
  await expect(page.evaluate(() => window.mainframe.setTheme('sepia' as never))).rejects.toThrow('Unknown theme');
  await app.close();
});

test('a theme switched from code reaches every terminal, the one off screen too', async () => {
  const { app, page } = await launchApp();
  // B is off screen while the theme changes.
  const b = await startTask(page, 'B');
  const a = await startTask(page, 'A');
  const background = (id: string) => page.evaluate((taskId) => window.__mainframeE2E.termTheme(taskId), id);
  expect(await background(b)).toBe('#0b0b0c');
  await page.evaluate(() => window.mainframe.setTheme('classic'));
  await expect.poll(() => background(a)).toBe('#13191f');
  await expect.poll(() => background(b)).toBe('#13191f');
  // Shown again, B fills its well.
  await card(page, b).click();
  await expect.poll(async () => isDeepStrictEqual(await termSize(page, b), await fitSize(page, b))).toBe(true);
  await app.close();
});
