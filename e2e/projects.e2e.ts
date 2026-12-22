import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { cleanUp, launchApp, setWindowWidth } from './launch';
import {
  box, closePaneKey, dragRow, launches, managerLaunches, projectPane as pane, railRow as row, report, repo, rowButton, screen, sendLine,
  startIn,
} from './tasks';

test.afterEach(cleanUp);

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const openProjects = (dataDir: string) => JSON.parse(readFileSync(join(dataDir, 'projects.json'), 'utf8')).open;

test('each open project has its own board and manager; the list shows one in place of another or puts one beside it', async () => {
  const [acme, globex] = [repo(), repo()];
  const { app, page, dataDir } = await launchApp({}, [acme, globex]);
  await expect(page.getByTestId('rail-project')).toHaveCount(2);
  await expect(pane(page, acme)).toHaveAttribute('data-shown', 'true');
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'false');

  const id = await startIn(page, globex, 'Globex work');
  await expect(pane(page, globex).locator(`[data-testid=task-card][data-task-id="${id}"]`)).toHaveCount(1);
  await expect(pane(page, acme).getByTestId('task-card')).toHaveCount(0);
  await expect.poll(() => managerLaunches(dataDir).map((l) => realpathSync(l.cwd)).sort()).toEqual(
    [acme, globex].map((dir) => realpathSync(dir)).sort(),
  );

  await row(page, globex).getByTestId('rail-show').click();
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'true');
  await expect(pane(page, acme)).toHaveAttribute('data-shown', 'false');

  await (await rowButton(page, acme, 'rail-beside')).click();
  await expect(pane(page, acme)).toHaveAttribute('data-shown', 'true');
  const before = { globex: await boxOf(pane(page, globex)), acme: await boxOf(pane(page, acme)) };
  // Side by side in the order they came on screen, sharing the width.
  expect(before.globex.x + before.globex.width).toBeLessThanOrEqual(before.acme.x + 1);
  expect(Math.abs(before.globex.width - before.acme.width)).toBeLessThanOrEqual(2);
  // For room, each leaves its manager out and floats its panel over its board; the Manager button brings one back.
  for (const dir of [acme, globex]) {
    await expect(pane(page, dir).getByTestId('manager-column')).toBeHidden();
    await expect(pane(page, dir).getByTestId('side-panel')).toHaveAttribute('data-pinned', 'false');
  }
  await pane(page, acme).getByTestId('manager-toggle').click();
  await expect(pane(page, acme).getByTestId('manager-column')).toBeVisible();
  await expect(pane(page, globex).getByTestId('manager-column')).toBeHidden();

  const divider = await boxOf(page.getByTestId('pane-divider'));
  const [x, y] = [divider.x + divider.width / 2, divider.y + divider.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 100, y, { steps: 8 });
  await page.mouse.up();
  const dragged = (await boxOf(pane(page, globex))).width;
  expect(Math.abs(dragged - (before.globex.width + 100))).toBeLessThanOrEqual(2);
  await app.close();

  // A restart opens both again, on screen as they were, with the divider where it was left.
  const again = await launchApp({ MAINFRAME_DATA_DIR: dataDir }, openProjects(dataDir));
  await expect(pane(again.page, acme)).toHaveAttribute('data-shown', 'true');
  await expect(pane(again.page, globex)).toHaveAttribute('data-shown', 'true');
  expect(Math.abs((await boxOf(pane(again.page, globex))).width - dragged)).toBeLessThanOrEqual(2);
  await again.app.close();
});

test('a project a divider drag made narrower still fills the window once it is alone on screen', async () => {
  const [acme, globex] = [repo(), repo()];
  const { app, page } = await launchApp({}, [acme, globex]);
  await (await rowButton(page, globex, 'rail-beside')).click();
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'true');

  // Acme, on the left, gives up 100 px: its weight drops under 1.
  const before = (await boxOf(pane(page, acme))).width;
  const divider = await box(page, 'pane-divider');
  const [x, y] = [divider.x + divider.width / 2, divider.y + divider.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 100, y, { steps: 8 });
  await page.mouse.up();
  expect(Math.abs((await boxOf(pane(page, acme))).width - (before - 100))).toBeLessThanOrEqual(2);

  await (await rowButton(page, globex, 'rail-beside')).click();
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'false');
  const panes = await box(page, 'panes');
  await expect.poll(async () => Math.abs((await boxOf(pane(page, acme))).width - panes.width)).toBeLessThanOrEqual(2);
  await app.close();
});

test('a restart whose start-up check is slow still opens the projects on screen as they were left', async () => {
  const [acme, globex] = [repo(), repo()];
  const first = await launchApp({}, [acme, globex]);
  await (await rowButton(first.page, globex, 'rail-beside')).click();
  await expect(pane(first.page, globex)).toHaveAttribute('data-shown', 'true');
  await first.app.close();

  // The window is up while the check waits for claude, and the projects then open one at a time:
  // the page must not take the list so far, with one project in it, for the whole list.
  const env = { MAINFRAME_DATA_DIR: first.dataDir, FAKE_CLAUDE_VERSION_DELAY_MS: '1500' };
  const again = await launchApp(env, openProjects(first.dataDir));
  await expect(pane(again.page, acme)).toHaveAttribute('data-shown', 'true');
  await expect(pane(again.page, globex)).toHaveAttribute('data-shown', 'true');
  await again.app.close();
});

test('a project off screen shows how many of its sessions need you, and Ctrl+Tab brings it on screen', async () => {
  const [acme, globex] = [repo(), repo()];
  const { app, page } = await launchApp({}, [acme, globex]);
  const id = await startIn(page, globex, 'Question');
  await sendLine(page, id, report('blocked:kind=question'));

  await expect(row(page, globex).getByTestId('rail-count')).toHaveText('1');
  await expect(row(page, acme).getByTestId('rail-count')).toHaveCount(0);
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'false');

  await page.keyboard.press('Control+Tab');
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'true');
  await expect(row(page, globex)).toHaveAttribute('data-focused', 'true');
  await expect(pane(page, globex).getByTestId('panel-title')).toHaveText('Question');
  await expect(pane(page, globex).locator(`[data-testid=task-card][data-task-id="${id}"]`)).toHaveAttribute('data-selected', 'true');
  await app.close();
});

test("a muted project's card bells show only while it is on screen", async () => {
  const [acme, globex] = [repo(), repo()];
  const { app, page } = await launchApp({}, [acme, globex]);
  const id = await startIn(page, globex, 'Question');
  await sendLine(page, id, report('blocked:kind=question'));
  await expect(row(page, globex).getByTestId('rail-count')).toHaveText('1');

  await (await rowButton(page, globex, 'rail-bell')).click();
  const bell = pane(page, globex).getByTestId('card-bell');
  await expect(bell).toHaveAttribute('aria-pressed', 'true');
  await expect(bell).toBeHidden();

  await row(page, globex).locator('.rail-label').click();
  await expect(bell).toBeVisible();
  await app.close();
});

test('beside others, each manager starts off and leaves no strip', async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page } = await launchApp({}, [a, b, c]);
  await (await rowButton(page, b, 'rail-beside')).click();
  await expect(pane(page, b)).toHaveAttribute('data-shown', 'true');
  await expect(pane(page, c)).toHaveAttribute('data-shown', 'false');
  // The one off screen too.
  for (const dir of [a, b, c]) {
    await expect(pane(page, dir).getByTestId('manager-strip')).toHaveCount(0);
    await expect(pane(page, dir).getByTestId('manager-column')).toBeHidden();
  }
  await expect(pane(page, a).getByTestId('manager-toggle')).toHaveAttribute('aria-pressed', 'false');
  await app.close();
});

/** The project of the element with the focus, and whether that is a task's terminal. */
const cursor = (page: Page) =>
  page.evaluate(() => ({
    project: document.activeElement?.closest('[data-testid=project-pane]')?.getAttribute('data-project') ?? null,
    inTask: document.activeElement?.closest('.well') != null,
  }));

test('a click in the list focuses a project and leaves the others on screen; Cmd+1 to Cmd+9 (Ctrl+1 to Ctrl+9 on Windows and Linux) focus by place', async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page } = await launchApp({}, [a, b, c]);
  await (await rowButton(page, b, 'rail-beside')).click();
  await expect(row(page, b)).toHaveAttribute('data-focused', 'true');
  await expect(pane(page, b)).toHaveAttribute('data-focused', 'true');
  await expect(pane(page, a)).toHaveAttribute('data-focused', 'false');

  // One on screen is focused where it is, and the other stays.
  await row(page, a).getByTestId('rail-show').click();
  await expect(pane(page, a)).toHaveAttribute('data-focused', 'true');
  await expect(row(page, b)).toHaveAttribute('data-focused', 'false');
  await expect(pane(page, b)).toHaveAttribute('data-shown', 'true');

  // One off screen takes the focused one's place.
  await row(page, c).getByTestId('rail-show').click();
  await expect(pane(page, c)).toHaveAttribute('data-focused', 'true');
  await expect(pane(page, a)).toHaveAttribute('data-shown', 'false');
  expect((await boxOf(pane(page, c))).x).toBeLessThan((await boxOf(pane(page, b))).x);

  // A click in a pane focuses its project.
  const id = await startIn(page, b, 'Selected');
  await pane(page, b).locator(`[data-testid=task-card][data-task-id="${id}"]`).click();
  await expect(pane(page, b)).toHaveAttribute('data-focused', 'true');

  // Cmd+1 (Ctrl+1) brings the list's first in place of b. Nothing selected there and no manager beside
  // others: the cursor leaves b, so no typing lands there unseen.
  await page.keyboard.press('ControlOrMeta+1');
  await expect(pane(page, a)).toHaveAttribute('data-focused', 'true');
  await expect(pane(page, b)).toHaveAttribute('data-shown', 'false');
  expect((await boxOf(pane(page, c))).x).toBeLessThan((await boxOf(pane(page, a))).x);
  await expect.poll(() => cursor(page)).toEqual({ project: null, inTask: false });

  // Cmd+2 (Ctrl+2) brings b back, with the cursor in its selected task's terminal.
  await page.keyboard.press('ControlOrMeta+2');
  await expect(pane(page, b)).toHaveAttribute('data-focused', 'true');
  await expect.poll(() => cursor(page)).toEqual({ project: b, inTask: true });

  await pane(page, c).getByTestId('board').click();
  await expect(row(page, c)).toHaveAttribute('data-focused', 'true');
  await app.close();
});

/** The open projects, top to bottom, as the list shows them. */
const listOrder = (page: Page) =>
  page.getByTestId('rail-project').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-project')));

test('Alt+Up and Alt+Down on a row move its project in the list, Cmd+1 follows, and a restart keeps the order', async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page, dataDir } = await launchApp({}, [a, b, c]);
  await row(page, a).getByTestId('rail-show').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => listOrder(page)).toEqual([b, a, c]);
  await expect(row(page, a).getByTestId('rail-show')).toBeFocused();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => listOrder(page)).toEqual([b, c, a]);
  // Already last: nothing moves.
  await page.keyboard.press('Alt+ArrowDown');
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => listOrder(page)).toEqual([b, a, c]);
  await expect.poll(() => openProjects(dataDir)).toEqual([b, a, c]);
  await page.keyboard.press('ControlOrMeta+1');
  await expect(row(page, b)).toHaveAttribute('data-focused', 'true');
  await expect(pane(page, b)).toHaveAttribute('data-shown', 'true');
  await app.close();

  const again = await launchApp({ MAINFRAME_DATA_DIR: dataDir }, openProjects(dataDir));
  await expect.poll(() => listOrder(again.page)).toEqual([b, a, c]);
  await again.app.close();
});

test('dragging a row moves its project in the list; a short press is still a click, and a drag focuses nothing', async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page, dataDir } = await launchApp({}, [a, b, c]);
  const drag = (dir: string, dy: number) => dragRow(page, row(page, dir).getByTestId('rail-show'), dy);
  await expect(row(page, a)).toHaveAttribute('data-focused', 'true');

  // c to the top: the focus stays on a.
  const rowStep = (await boxOf(row(page, b))).y - (await boxOf(row(page, a))).y;
  await drag(c, -2 * rowStep);
  await expect.poll(() => listOrder(page)).toEqual([c, a, b]);
  await expect(row(page, a)).toHaveAttribute('data-focused', 'true');
  await expect.poll(() => openProjects(dataDir)).toEqual([c, a, b]);

  // A 2 px wobble is a click: it focuses b and moves nothing.
  await drag(b, 2);
  await expect(row(page, b)).toHaveAttribute('data-focused', 'true');
  await expect.poll(() => listOrder(page)).toEqual([c, a, b]);

  // The row's own buttons still work, and don't start a drag.
  await (await rowButton(page, c, 'rail-beside')).click();
  await expect(pane(page, c)).toHaveAttribute('data-shown', 'true');
  await expect.poll(() => listOrder(page)).toEqual([c, a, b]);
  await app.close();
});

test("a row's Show beside button, on, stays blue under the pointer", async () => {
  const [a, b] = [repo(), repo()];
  const { app, page } = await launchApp({}, [a, b]);
  const beside = await rowButton(page, b, 'rail-beside');
  await beside.click();
  await expect(beside).toHaveAttribute('aria-pressed', 'true');
  await beside.hover();
  const [color, accent] = await beside.evaluate((button) => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--accent)';
    document.body.append(probe);
    const colors = [getComputedStyle(button).color, getComputedStyle(probe).color];
    probe.remove();
    return colors;
  });
  expect(color).toBe(accent);
  await app.close();
});

test('a drag lets go of the row, moving nothing, when the list goes, a project closes, or the button is up', async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page, dataDir } = await launchApp({}, [a, b, c]);
  const dragging = page.locator('[data-testid=rail-project][data-dragging=true]');
  const press = (dir: string, dy: number) => dragRow(page, row(page, dir).getByTestId('rail-show'), dy, { hold: true });
  const rowStep = (await boxOf(row(page, b))).y - (await boxOf(row(page, a))).y;

  // Turned off mid-drag, from the keyboard: letting go afterwards moves nothing.
  await press(a, 2 * rowStep);
  await expect(dragging).toHaveCount(1);
  await page.getByTestId('projects-toggle').focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('project-rail')).toHaveCount(0);
  await page.mouse.up();
  await page.getByTestId('projects-toggle').click();
  await expect.poll(() => listOrder(page)).toEqual([a, b, c]);

  // A move reported with no button held (its pointerup went astray) ends the drag.
  const at = await press(b, 2);
  await page.evaluate(({ x, y }) => window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, buttons: 0 })), {
    x: at.x,
    y: at.y + rowStep,
  });
  await expect(dragging).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => listOrder(page)).toEqual([a, b, c]);

  // A project that closes mid-drag lets go of the row: c, on its way to the top, stays where it is.
  await press(c, -2 * rowStep);
  await expect(dragging).toHaveCount(1);
  await row(page, a).getByTestId('rail-show').focus();
  // Past the bell and Show beside.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(row(page, a).getByTestId('rail-close')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByTestId('rail-close-confirm').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rail-project')).toHaveCount(2);
  await expect(dragging).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => openProjects(dataDir)).toEqual([b, c]);
  await expect.poll(() => listOrder(page)).toEqual([b, c]);
  await app.close();
});

test('a new press on a row lets go of an earlier one whose pointerup went astray', async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page } = await launchApp({}, [a, b, c]);
  const centre = async (dir: string) => {
    const r = await boxOf(row(page, dir).getByTestId('rail-show'));
    return { x: r.x + 20, y: r.y + r.height / 2 };
  };
  const [onA, onB] = [await centre(a), await centre(b)];
  await page.mouse.move(onA.x, onA.y);
  await page.mouse.down();
  // The next press the window hears of is on b: a's pointerup never came.
  await row(page, b).getByTestId('rail-show').dispatchEvent('pointerdown', { button: 0, buttons: 1, clientX: onB.x, clientY: onB.y });
  // Back in the window, the pointer is on b at once.
  await page.mouse.move(onB.x, onB.y);
  // Only b's press is left, and it hasn't moved: a stays put.
  await expect(page.locator('[data-testid=rail-project][data-dragging=true]')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => listOrder(page)).toEqual([a, b, c]);
  await app.close();
});

test("Cmd+W (Ctrl+Shift+W on Windows and Linux) takes the focused project's pane off screen and leaves it open; the last one stays", async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page, dataDir } = await launchApp({}, [a, b, c]);
  await (await rowButton(page, b, 'rail-beside')).click();
  await (await rowButton(page, c, 'rail-beside')).click();
  await row(page, b).getByTestId('rail-show').click();

  // Not while a dialog in it is open: it would go off screen, still blocking the window.
  await pane(page, b).getByTestId('new-task').click();
  const text = pane(page, b).getByTestId('new-task-text');
  await expect(text).toBeFocused();
  await page.keyboard.press(closePaneKey);
  await expect(pane(page, b)).toHaveAttribute('data-shown', 'true');
  await expect(text).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pane(page, b).locator('dialog[open]')).toHaveCount(0);

  // The focus goes to the neighbour before it.
  await page.keyboard.press(closePaneKey);
  await expect(pane(page, b)).toHaveAttribute('data-shown', 'false');
  await expect(row(page, a)).toHaveAttribute('data-focused', 'true');
  await expect(page.getByTestId('rail-project')).toHaveCount(3);
  expect(openProjects(dataDir)).toEqual([a, b, c]);

  // Alone on screen, c shows its manager, and the cursor goes there.
  await page.keyboard.press(closePaneKey);
  await expect(pane(page, a)).toHaveAttribute('data-shown', 'false');
  await expect(row(page, c)).toHaveAttribute('data-focused', 'true');
  await expect.poll(() => cursor(page)).toEqual({ project: c, inTask: false });

  await page.keyboard.press(closePaneKey);
  await expect(pane(page, c)).toHaveAttribute('data-shown', 'true');
  await app.close();
});

test("each project's panel keeps its own pin", async () => {
  const [acme, globex] = [repo(), repo()];
  const { app, page } = await launchApp({}, [acme, globex]);
  await setWindowWidth(app, page, 1600);
  const pinned = (dir: string) => pane(page, dir).getByTestId('side-panel');

  await pane(page, acme).getByTestId('panel-pin').click();
  await expect(pinned(acme)).toHaveAttribute('data-pinned', 'false');
  await row(page, globex).getByTestId('rail-show').click();
  await expect(pinned(globex)).toHaveAttribute('data-pinned', 'true');
  await row(page, acme).getByTestId('rail-show').click();
  await expect(pinned(acme)).toHaveAttribute('data-pinned', 'false');
  await app.close();
});

test('closing a project stops its sessions, and opening it again carries them on', async () => {
  const [acme, globex] = [repo(), repo()];
  const { app, page, dataDir } = await launchApp({}, [acme, globex]);
  const id = await startIn(page, globex, 'Keep going');
  expect(launches(dataDir)).toHaveLength(1);

  await (await rowButton(page, globex, 'rail-close')).click();
  await row(page, globex).getByTestId('rail-close-confirm').click();
  await expect(page.getByTestId('rail-project')).toHaveCount(1);
  await expect(pane(page, globex)).toHaveCount(0);
  expect(openProjects(dataDir)).toEqual([acme]);
  // Still open in state.json, so it carries on when the project opens again.
  const task = () => JSON.parse(readFileSync(join(dataDir, 'state.json'), 'utf8')).tasks.find((t: { id: string }) => t.id === id);
  expect(task().open).toBe(true);

  // Main looks the dialog up at each call.
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, globex);
  await page.getByTestId('open-project').click();
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'true');
  await expect.poll(() => launches(dataDir)).toHaveLength(2);
  expect(launches(dataDir)[1].args).toContain('--resume');
  await expect.poll(() => screen(page, id)).toContain('$');
  await app.close();
});

test('the grid puts three projects on screen in two rows', async () => {
  const [a, b, c] = [repo(), repo(), repo()];
  const { app, page } = await launchApp({}, [a, b, c]);
  await (await rowButton(page, b, 'rail-beside')).click();
  await (await rowButton(page, c, 'rail-beside')).click();
  await page.getByTestId('arrange-grid').click();

  await expect(page.getByTestId('panes')).toHaveAttribute('data-arrangement', 'grid');
  await expect(page.getByTestId('pane-divider')).toHaveCount(0);
  const [boxA, boxB, boxC] = [await boxOf(pane(page, a)), await boxOf(pane(page, b)), await boxOf(pane(page, c))];
  expect(boxA.y).toBe(boxB.y);
  expect(boxA.x + boxA.width).toBeLessThanOrEqual(boxB.x);
  expect(boxC.y).toBeGreaterThanOrEqual(boxA.y + boxA.height);
  await app.close();
});
