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

test('a card entering Needs you pings once, the icon counts every project, and a click shows the card', async () => {
  test.skip(process.platform === 'win32', 'Windows flashes the taskbar button in place of a banner, until banners come there');
  const [acme, globex] = [repo(), repo()];
  const { app, page } = await launchApp({}, [acme, globex]);
  const a = await startIn(page, acme, 'Fix the login');
  await startIn(page, acme, 'Other work');

  await sendLine(page, a, report('working'));
  await sendLine(page, a, report('blocked:kind=question'));
  await expect(cardIn(page, 'needs-you', a)).toHaveCount(1);
  await expect.poll(() => notified(app)).toEqual({ pings: [{ title: 'Fix the login', body: expect.stringMatching(/ · Needs input$/) }], count: 1 });

  // Still in Needs you: no second ping.
  await sendLine(page, a, report('blocked:kind=question'));
  await page.waitForTimeout(500);
  expect((await notified(app)).pings).toHaveLength(1);

  await app.evaluate(() => (globalThis as { __mainframeNotify?: { pings: { click(): void }[] } }).__mainframeNotify!.pings[0].click());
  await expect(card(page, a)).toHaveAttribute('data-selected', 'true');

  const c = await startIn(page, globex, 'Globex work');
  await sendLine(page, c, report('working'));
  await sendLine(page, c, report('blocked:kind=question'));
  await expect.poll(async () => (await notified(app)).count).toBe(2);
  await page.evaluate((dir) => window.mainframe.closeProject(dir), globex);
  await expect.poll(async () => (await notified(app)).count).toBe(1);

  // Off in Settings: no ping, and the icon still counts.
  await page.getByTestId('settings-open').first().click();
  await page.getByTestId('settings-notify').uncheck();
  await expect(page.getByTestId('settings-notify')).not.toBeChecked();
  await sendLine(page, a, report('working'));
  await sendLine(page, a, report('blocked:kind=question'));
  await expect.poll(async () => (await notified(app)).count).toBe(1);
  await page.waitForTimeout(500);
  expect((await notified(app)).pings).toHaveLength(2);
  await app.close();
});
