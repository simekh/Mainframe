import { test, expect, type ElectronApplication } from '@playwright/test';
import { cleanUp, launchApp } from './launch';
import { card, cardIn, repo, report, sendLine, startIn } from './tasks';

test.afterEach(cleanUp);

/** What main recorded in place of the system's notifications (MAINFRAME_E2E=1). */
const notified = (app: ElectronApplication) =>
  app.evaluate(() => {
    const r = (globalThis as { __mainframeNotify?: { pings: { title: string; body: string }[]; counts: number[] } }).__mainframeNotify!;
    return { pings: r.pings.map(({ title, body }) => ({ title, body })), count: r.counts.at(-1) };
  });

test('a card entering Needs you pings, the icon counts every project, and a click shows the card', async () => {
  test.skip(process.platform === 'win32', 'Windows flashes the taskbar button in place of a banner, until banners come there');
  const [acme, globex] = [repo(), repo()];
  const { app, page } = await launchApp({}, [acme, globex]);
  const a = await startIn(page, acme, 'Fix the login');
  await startIn(page, acme, 'Other work');

  await sendLine(page, a, report('working'));
  await sendLine(page, a, report('blocked:kind=question'));
  await expect(cardIn(page, 'needs-you', a)).toHaveCount(1);
  await expect.poll(() => notified(app)).toEqual({ pings: [{ title: 'Fix the login', body: expect.stringMatching(/ · Needs input$/) }], count: 1 });

  await app.evaluate(() => (globalThis as { __mainframeNotify?: { pings: { click(): void }[] } }).__mainframeNotify!.pings[0].click());
  await expect(card(page, a)).toHaveAttribute('data-selected', 'true');

  const c = await startIn(page, globex, 'Globex work');
  await sendLine(page, c, report('working'));
  await sendLine(page, c, report('blocked:kind=question'));
  await expect.poll(async () => (await notified(app)).count).toBe(2);
  await page.evaluate((dir) => window.mainframe.closeProject(dir), globex);
  await expect.poll(async () => (await notified(app)).count).toBe(1);

  // Off in Settings: the icon still counts down and up, and no ping (it would go to main before the count).
  await page.getByTestId('settings-open').first().click();
  await page.getByTestId('settings-notify').uncheck();
  await expect(page.getByTestId('settings-notify')).not.toBeChecked();
  await sendLine(page, a, report('working'));
  await expect.poll(async () => (await notified(app)).count).toBe(0);
  await sendLine(page, a, report('blocked:kind=question'));
  await expect.poll(async () => (await notified(app)).count).toBe(1);
  expect((await notified(app)).pings).toHaveLength(2);
  await app.close();
});

test("a card's bell keeps it out of the count and Ctrl+Tab until it works again; a project's silences the project", async () => {
  test.skip(process.platform === 'win32', 'Windows flashes the taskbar button in place of a banner, until banners come there');
  const acme = repo();
  const { app, page } = await launchApp({}, [acme]);
  const a = await startIn(page, acme, 'Fix the login');
  const b = await startIn(page, acme, 'Other work');
  for (const id of [a, b]) {
    await sendLine(page, id, report('working'));
    await sendLine(page, id, report('blocked:kind=question'));
  }
  await expect.poll(async () => (await notified(app)).count).toBe(2);

  // Shown on the card under the pointer, and at rest once off.
  await card(page, a).hover();
  await card(page, a).getByTestId('card-bell').click();
  await expect(card(page, a)).toHaveAttribute('data-quiet', 'true');
  await expect.poll(async () => (await notified(app)).count).toBe(1);
  await card(page, a).click();
  await page.keyboard.press('Control+Tab');
  await expect(card(page, b)).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Control+Tab');
  await expect(card(page, b)).toHaveAttribute('data-selected', 'true');

  // A new turn: it is heard again.
  await sendLine(page, a, report('working'));
  await expect(card(page, a)).not.toHaveAttribute('data-quiet');
  const pings = (await notified(app)).pings.length;

  await page.getByTestId('rail-project').hover();
  await page.getByTestId('rail-bell').click();
  await expect.poll(async () => (await notified(app)).count).toBe(0);
  await sendLine(page, a, report('blocked:kind=question'));
  await expect(cardIn(page, 'needs-you', a)).toHaveCount(1);
  await expect(card(page, a).getByTestId('card-bell')).toBeDisabled();
  // Turned on again, the project counts both; a ping for A would have reached main before that count.
  await page.getByTestId('rail-bell').click();
  await expect.poll(async () => (await notified(app)).count).toBe(2);
  expect((await notified(app)).pings).toHaveLength(pings);
  await app.close();
});
