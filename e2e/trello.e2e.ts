import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { closeFakeTrellos, FAKE_USERNAME, fakeCardId, fakeId, startFakeTrello, type FakeBoard, type FakeCard, type FakeTrello } from './fakeTrello';
import { cleanUp, launchApp, removeAfterTest } from './launch';
import { card, cardIn, closeTask, dragRow, ids, launches, mcpCall, openedLinks, projectPane as pane, railRow, repo, syncLaunches } from './tasks';

test.afterEach(async () => {
  await cleanUp();
  await closeFakeTrellos();
});

/** A project folder of its own, removed after the test. */
const folder = () => removeAfterTest(mkdtempSync(join(tmpdir(), 'mainframe-trello-')));

const SEARCH = {
  number: 12,
  name: 'Search ignores accents',
  desc: 'Searching for "creme" finds nothing.',
  labels: ['UI'],
  checklists: [
    {
      name: 'Done when',
      items: [
        { name: 'Accents fold in search', done: true },
        { name: 'A test covers it', done: false },
      ],
    },
  ],
};
const EXPORT = { number: 15, name: 'Export drops the last row', labels: ['red'] };
const REFUND = { number: 19, name: 'Decide on the refund window', labels: ['Owner'] };
const INVOICE = { number: 21, name: 'Invoices show the wrong date' };

/** A board with two lists to read from; its third label has no name, so it goes by its colour. */
const shop = (todo: FakeCard[] = [SEARCH, EXPORT, REFUND]): FakeBoard => ({
  name: 'Shop',
  labels: [
    { name: 'UI', color: 'green' },
    { name: 'Owner', color: 'yellow' },
    { name: '', color: 'red' },
  ],
  lists: [
    { name: 'To do', cards: todo },
    { name: 'Doing', cards: [INVOICE] },
  ],
});

/** The same board without its To do list: deleted, or no longer shared. */
const shopWithoutTodo = (): FakeBoard => ({ ...shop(), lists: shop().lists.filter((l) => l.name !== 'To do') });

const launch = (fake: FakeTrello, projects: string | string[] = folder()) => launchApp({ MAINFRAME_E2E_TRELLO_URL: fake.url }, projects);

/**
 * Plays the browser for a Connect just pressed: opens the authorize link the app asked to open, which the fake sends
 * straight back to the app's loopback with a code. Resolves once the app has read the username, so that request
 * can't take an answer a test sets up next.
 */
async function signIn(app: ElectronApplication, fake: FakeTrello): Promise<URL> {
  const authorize = async () => (await openedLinks(app)).filter((link) => link.startsWith(`${fake.url}/authorize`)).at(-1);
  await expect.poll(authorize).toBeTruthy();
  const link = (await authorize())!;
  const answer = await fetch(link);
  // The tab's text; the loopback may close the connection as it answers.
  await answer.text().catch(() => '');
  await expect.poll(() => fake.requests).toContain('GET /1/members/me?fields=username');
  return new URL(link);
}

const openSettings = async (page: Page) => {
  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
};

const closeSettings = async (page: Page) => {
  await page.getByTestId('settings-close').click();
  await expect(page.getByTestId('settings-dialog')).toBeHidden();
};

/**
 * Sets the project in `scope` up on a Trello list from its Todo panel: Trello in the choice, Connect there unless
 * `signedIn`, then the board, the list and the labels that mark the owner's cards.
 */
async function setUpTrello(
  scope: Page | Locator,
  app: ElectronApplication,
  fake: FakeTrello,
  o: { list: string; inProgress?: string; mine?: string[]; signedIn?: boolean },
): Promise<void> {
  await scope.getByTestId('todo-toggle').click();
  await scope.getByTestId('todo-source-choice-trello').click();
  if (!o.signedIn) {
    await scope.getByTestId('todo-connect-trello').click();
    await signIn(app, fake);
  }
  const setup = scope.getByTestId('trello-setup');
  await setup.getByTestId('trello-board').selectOption({ label: 'Shop' });
  await setup.getByTestId('trello-list').selectOption({ label: o.list });
  if (o.inProgress) await setup.getByTestId('trello-in-progress').selectOption({ label: o.inProgress });
  for (const label of o.mine ?? []) await setup.getByTestId('trello-mine').getByRole('button', { name: label, exact: true }).click();
  await setup.getByTestId('trello-use').click();
  await expect(setup).toHaveCount(0);
  await expect(scope.getByTestId('todo-source')).toHaveText(`Trello ↗ · Shop · ${o.list}`);
}

/** The row of the card with this number on the Shop board. */
const cardRow = (scope: Page | Locator, number: number) =>
  scope.locator(`[data-testid=todo-item][data-key="card:${fakeCardId('Shop', number)}"]`);

test('Connect in Settings signs in through the browser and shows the username', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await openSettings(page);
  const connect = page.getByTestId('trello-connect');
  await expect(connect).toHaveText('Connect Trello');
  await connect.click();

  // The sign-in is the browser's: Mainframe opens Trello's page there, and waits for it to come back.
  const link = await signIn(app, fake);
  expect(link.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  expect(link.searchParams.get('code_challenge_method')).toBe('S256');
  expect(link.searchParams.get('code_challenge')).toBeTruthy();
  expect(link.searchParams.get('state')).toBeTruthy();
  expect(fake.requests).toContain('POST /oauth/token');

  await expect(page.getByTestId('trello-user')).toHaveText(`Connected as @${FAKE_USERNAME}`);
  await expect(page.getByTestId('trello-disconnect')).toBeVisible();
  await expect(connect).toHaveCount(0);
  await expect(page.getByTestId('trello-error')).toHaveCount(0);
  await app.close();
});

test('a project set up on Trello shows its list with numbers, labels and checklists, without a sync run', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page, dataDir } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do', mine: ['Owner'] });

  // In the list's order, which the app takes from each card's place, not from the order Trello sends them in.
  const items = page.getByTestId('todo-item');
  await expect(items).toHaveCount(3);
  await expect(items.first()).toHaveAttribute('data-key', `card:${fakeCardId('Shop', 12)}`);
  await expect(items.first()).toContainText('#12');
  await expect(items.first()).toContainText('Search ignores accents');
  await expect(items.first()).toContainText('UI');
  // The label with no name shows its colour.
  await expect(cardRow(page, 15)).toContainText('#15');
  await expect(cardRow(page, 15)).toContainText('red');
  // The Mine label makes the card the owner's: it has no Start.
  await expect(cardRow(page, 19)).toHaveAttribute('data-for-owner', 'true');
  await expect(cardRow(page, 19).getByTestId('todo-start')).toHaveCount(0);
  await expect(cardRow(page, 12)).toHaveAttribute('data-for-owner', 'false');
  await expect(page.getByText('Synced just now')).toBeVisible();

  // A Trello list reads in a moment: Refresh, with nothing to stop.
  await expect(page.getByTestId('todo-refresh')).toBeVisible();
  await expect(page.getByTestId('todo-sync')).toHaveCount(0);

  // The ticket shows the card's description and checklist.
  await cardRow(page, 12).click();
  const ticket = page.getByTestId('ticket-panel');
  await expect(ticket.getByRole('heading', { level: 3 })).toHaveText('#12 Search ignores accents');
  await expect(ticket.getByText('Searching for "creme" finds nothing.')).toBeVisible();
  const checklist = ticket.getByRole('list', { name: 'Done when' });
  await expect(checklist.getByRole('checkbox', { name: 'Accents fold in search' })).toBeChecked();
  await expect(checklist.getByRole('checkbox', { name: 'A test covers it' })).not.toBeChecked();

  // Read from Trello itself: the list's cards, and no run of the agent.
  expect(fake.requests.some((r) => r.startsWith(`GET /1/lists/${fakeId('Shop', 'list', 'To do')}/cards?`))).toBe(true);
  expect(syncLaunches(dataDir)).toEqual([]);
  await app.close();
});

test('Refresh shows a card changed in Trello, in place', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const items = page.getByTestId('todo-item');
  await expect(items).toHaveCount(3);
  // Marks the rows as they are: a row built anew would drop the mark.
  await items.evaluateAll((rows) => rows.forEach((row) => row.setAttribute('data-first-read', '')));

  fake.set([shop([{ ...SEARCH, name: 'Search ignores accents and case' }, EXPORT, REFUND])]);
  await page.getByTestId('todo-refresh').click();
  await expect(cardRow(page, 12)).toContainText('Search ignores accents and case');
  await expect(page.locator('[data-testid=todo-item][data-first-read]')).toHaveCount(3);
  await app.close();
});

test('window focus refreshes too', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  await expect(page.getByTestId('todo-item')).toHaveCount(3);

  // A card added in Trello while the owner was in another app shows on coming back to Mainframe.
  fake.set([shop([SEARCH, EXPORT, REFUND, { number: 23, name: 'Receipts lose their logo' }])]);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByTestId('todo-item')).toHaveCount(4);
  await expect(cardRow(page, 23)).toContainText('Receipts lose their logo');
  await app.close();
});

test('two projects on one board keep their own lists', async () => {
  const fake = await startFakeTrello([shop()]);
  const [acme, globex] = [folder(), folder()];
  const { app, page } = await launch(fake, [acme, globex]);
  const row = railRow(page, globex);
  await row.hover();
  await row.getByTestId('rail-beside').click();
  await expect(pane(page, globex)).toHaveAttribute('data-shown', 'true');

  // One sign-in serves both.
  await setUpTrello(pane(page, acme), app, fake, { list: 'To do' });
  await setUpTrello(pane(page, globex), app, fake, { list: 'Doing', signedIn: true });

  await expect(pane(page, acme).getByTestId('todo-item')).toHaveCount(3);
  await expect(pane(page, globex).getByTestId('todo-item')).toHaveCount(1);
  await expect(cardRow(pane(page, globex), 21)).toContainText('Invoices show the wrong date');
  await expect(cardRow(pane(page, acme), 21)).toHaveCount(0);

  // A refresh in one reads its own list, and leaves the other's as it was.
  fake.set([shop([{ ...SEARCH, name: 'Search ignores accents and case' }, EXPORT, REFUND])]);
  await pane(page, globex).getByTestId('todo-refresh').click();
  await expect(pane(page, globex).getByTestId('todo-source')).toHaveText('Trello ↗ · Shop · Doing');
  await pane(page, acme).getByTestId('todo-refresh').click();
  await expect(cardRow(pane(page, acme), 12)).toContainText('Search ignores accents and case');
  await expect(pane(page, globex).getByTestId('todo-item')).toHaveCount(1);
  await expect(pane(page, acme).getByTestId('todo-source')).toHaveText('Trello ↗ · Shop · To do');
  await app.close();
});

test('a 429 shows "Trello is busy; retrying" and the list stays', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const items = page.getByTestId('todo-item');
  await expect(items).toHaveCount(3);

  // Trello asks to wait no time at all, so the next Refresh reads again.
  fake.respondNext(429, { 'retry-after': '0' });
  await page.getByTestId('todo-refresh').click();
  await expect(page.getByTestId('todo-notice')).toHaveText('Trello is busy; retrying');
  await expect(items).toHaveCount(3);
  await expect(page.getByTestId('todo-error')).toHaveCount(0);

  // The next read that goes through clears it.
  await page.getByTestId('todo-refresh').click();
  await expect(page.getByTestId('todo-notice')).toHaveCount(0);
  await expect(items).toHaveCount(3);
  await app.close();
});

test('a gone list says so; Set up again picks another', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const items = page.getByTestId('todo-item');
  await expect(items).toHaveCount(3);

  fake.set([shopWithoutTodo()]);
  await page.getByTestId('todo-refresh').click();
  await expect(page.getByTestId('todo-error')).toHaveText(
    'This list is gone or you no longer have access. Set up again to pick another.',
  );
  // The last copy stays meanwhile.
  await expect(items).toHaveCount(3);

  // Set up again asks where the list lives, and Trello's side needs no new sign-in.
  await page.getByTestId('todo-reset').click();
  await page.getByTestId('todo-source-choice-trello').click();
  const setup = page.getByTestId('trello-setup');
  await setup.getByTestId('trello-board').selectOption({ label: 'Shop' });
  await expect(setup.getByTestId('trello-list').locator('option')).toHaveText(['Pick a list', 'Doing']);
  await setup.getByTestId('trello-list').selectOption({ label: 'Doing' });
  await setup.getByTestId('trello-use').click();

  await expect(page.getByTestId('todo-source')).toHaveText('Trello ↗ · Shop · Doing');
  await expect(items).toHaveCount(1);
  await expect(cardRow(page, 21)).toContainText('Invoices show the wrong date');
  await expect(page.getByTestId('todo-error')).toHaveCount(0);
  await app.close();
});

test('Disconnect shows Connect again, and the list stays on screen', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  await expect(page.getByTestId('todo-item')).toHaveCount(3);

  await openSettings(page);
  await expect(page.getByTestId('trello-user')).toHaveText(`Connected as @${FAKE_USERNAME}`);
  await page.getByTestId('trello-disconnect').click();
  await expect(page.getByTestId('trello-connect')).toHaveText('Connect Trello');
  await expect(page.getByTestId('trello-user')).toHaveCount(0);
  await closeSettings(page);

  // The last copy stays, from where it was read, and the panel offers Connect: the list can't be read until then.
  await expect(page.getByTestId('todo-item')).toHaveCount(3);
  await expect(page.getByTestId('todo-source')).toHaveText('Trello ↗ · Shop · To do');
  await expect(page.getByTestId('todo-reconnect')).toHaveText('Connect Trello');
  await expect(page.getByText('Not connected to Trello. The list shows the last copy.')).toBeVisible();
  await expect(page.getByTestId('todo-error')).toHaveCount(0);
  await app.close();
});

test("the card follows its task: in progress on Start and Continue, and back to its place on Put back and Discard", async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page, dataDir } = await launch(fake, repo());
  await setUpTrello(page, app, fake, { list: 'To do', inProgress: 'Doing' });

  await cardRow(page, 15).getByTestId('todo-start').click();
  await expect.poll(() => launches(dataDir).length).toBe(1);
  expect(fake.list('Doing')).toEqual([15, 21]);
  expect(fake.list('To do')).toEqual([12, 19]);
  expect(launches(dataDir)[0].args.join(' ')).toContain('Mainframe has moved the card to the in-progress list.');
  await expect(cardRow(page, 15)).toHaveCount(0);

  // The session reaches its own card through Mainframe's server, with the token in its own mcp.json.
  const { args } = launches(dataDir)[0];
  const server = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.mainframe;
  const commented = await mcpCall(dataDir, 'tools/call', { name: 'card_comment', arguments: { text: 'Started here' } }, { server });
  expect(commented.body?.result?.isError).toBeFalsy();
  expect(fake.card(15).comments[0]).toBe('Started here');
  const [id] = await ids(page);

  // Put back runs no session: Mainframe moves the card itself.
  await closeTask(page, id);
  const paused = cardIn(page, 'paused', id);
  await paused.getByTestId('card-more').click();
  await page.getByTestId('put-back').click();
  await expect(card(page, id)).toHaveCount(0);
  expect(fake.list('To do')).toEqual([12, 15, 19]);
  expect(launches(dataDir)).toHaveLength(1);

  await cardRow(page, 15).getByTestId('todo-continue').click();
  await expect.poll(() => fake.list('Doing')).toEqual([15, 21]);
  await expect(cardIn(page, 'working', id)).toHaveCount(1);

  await closeTask(page, id);
  await paused.getByTestId('card-more').click();
  await page.getByTestId('discard').click();
  await page.getByTestId('discard-dialog').getByRole('button', { name: 'Discard', exact: true }).click();
  await expect.poll(() => fake.list('To do')).toEqual([12, 15, 19]);
  await expect(cardRow(page, 15).getByTestId('todo-start')).toHaveCount(1);
  await app.close();
});

test("a move Trello refuses shows on the task's card, and the task runs", async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page, dataDir } = await launch(fake, repo());
  await setUpTrello(page, app, fake, { list: 'To do', inProgress: 'Doing' });
  fake.refuseNext('PUT', 400, 'invalid value for idList');
  await cardRow(page, 15).getByTestId('todo-start').click();

  await expect.poll(() => launches(dataDir).length).toBe(1);
  const [id] = await ids(page);
  await expect(cardIn(page, 'working', id).getByTestId('task-problem')).toHaveText(
    "Couldn't move the card in Trello: Trello answered 400: invalid value for idList",
  );
  expect(fake.list('To do')).toEqual([12, 15, 19]);
  await app.close();
});

/** Opens a card's ticket, once what it shows is live: it can then be changed. */
async function openLive(page: Page, number: number): Promise<Locator> {
  await cardRow(page, number).locator('.todo-open').click();
  const ticket = page.getByTestId('ticket-panel');
  await expect(ticket.getByTestId('card-labels')).toBeVisible();
  return ticket;
}

test('the ticket edits the card in Trello, and the list follows', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);

  await ticket.getByRole('button', { name: 'Edit title' }).click();
  await ticket.getByLabel('Title').fill('Search folds accents');
  await ticket.getByLabel('Title').press('Enter');
  await expect(ticket.getByRole('heading', { level: 3 })).toHaveText('#12 Search folds accents');
  await expect(cardRow(page, 12)).toContainText('Search folds accents');

  await ticket.getByRole('button', { name: 'Edit description' }).click();
  await ticket.getByRole('textbox', { name: 'Description' }).fill('Fold **both** sides.');
  await ticket.getByTestId('text-save').click();
  await expect(ticket.locator('.md strong')).toHaveText('both');

  await ticket.getByTestId('card-labels').click();
  await page.getByRole('menuitemcheckbox', { name: 'red' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'UI' }).click();
  await page.keyboard.press('Escape');
  await expect(ticket).toBeVisible();

  const steps = ticket.getByRole('list', { name: 'Done when' });
  await steps.getByRole('checkbox', { name: 'A test covers it' }).check();
  await ticket.getByRole('textbox', { name: 'Add an item to Done when' }).fill('Ship it');
  await page.keyboard.press('Enter');
  await steps.getByRole('button', { name: 'Accents fold in search', exact: true }).click();
  await steps.getByRole('textbox').fill('Accents fold everywhere');
  await page.keyboard.press('Enter');
  await steps.getByRole('button', { name: 'Remove A test covers it' }).click();
  await ticket.getByRole('textbox', { name: 'Add a checklist' }).fill('Later');
  await page.keyboard.press('Enter');
  await ticket.getByRole('textbox', { name: 'Comment' }).fill('Looks good');
  await ticket.getByTestId('comment-send').click();
  await expect(ticket.getByTestId('card-comment')).toContainText('Looks good');

  await expect.poll(() => fake.card(12).comments).toEqual(['Looks good']);
  expect(fake.card(12)).toMatchObject({
    name: 'Search folds accents',
    desc: 'Fold **both** sides.',
    labels: ['red'],
    checklists: [
      { name: 'Done when', items: [{ name: 'Accents fold everywhere', done: true }, { name: 'Ship it', done: false }] },
      { name: 'Later', items: [] },
    ],
  });
  // What Trello answered with takes the place of what was typed: the new item can be ticked too.
  await steps.getByRole('checkbox', { name: 'Ship it' }).check();
  await expect.poll(() => fake.card(12).checklists![0].items[1].done).toBe(true);
  await expect(page.getByTestId('ticket-edit-error')).toHaveCount(0);
  await app.close();
});

test('an edit Trello refuses rolls back and says why, and what was typed stays', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);

  fake.refuseNext('PUT', 400, 'invalid value');
  const box = ticket.getByRole('checkbox', { name: 'A test covers it' });
  await box.click();
  await expect(ticket.getByTestId('ticket-edit-error')).toHaveText("Couldn't change the checklists of #12: Trello answered 400: invalid value");
  await expect(box).not.toBeChecked();
  // Seen, the reason goes with the ticket.
  await page.keyboard.press('Escape');
  await expect(ticket).toHaveCount(0);
  await openLive(page, 12);
  await expect(ticket.getByTestId('ticket-edit-error')).toHaveCount(0);
  await expect(page.getByTestId('todo-toast')).toHaveCount(0);

  await ticket.getByRole('button', { name: 'Edit description' }).click();
  fake.refuseNext('PUT', 400, 'invalid value for desc');
  await ticket.getByRole('textbox', { name: 'Description' }).fill('Too long to keep');
  await ticket.getByTestId('text-save').click();
  await expect(ticket.getByTestId('ticket-edit-error')).toContainText("Couldn't save the description of #12");
  await expect(ticket.getByRole('textbox', { name: 'Description' })).toHaveValue('Too long to keep');
  // The next save goes through, and the reason goes.
  await ticket.getByTestId('text-save').click();
  await expect(ticket.getByTestId('ticket-edit-error')).toHaveCount(0);
  await expect.poll(() => fake.card(12).desc).toBe('Too long to keep');
  await app.close();
});

test('a description changed in Trello since asks to overwrite it or reload', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);
  const edit = ticket.getByRole('button', { name: 'Edit description' });
  const field = ticket.getByRole('textbox', { name: 'Description' });

  await edit.click();
  await field.fill('Mine');
  fake.set([shop([{ ...SEARCH, desc: 'Theirs' }, EXPORT, REFUND])]);
  await ticket.getByTestId('text-save').click();
  await expect(ticket.getByTestId('text-conflict')).toContainText('Changed in Trello since you opened it');
  expect(fake.card(12).desc).toBe('Theirs');
  await ticket.getByRole('button', { name: 'Reload' }).click();
  await expect(field).toHaveCount(0);
  await expect(ticket.locator('.md')).toHaveText('Theirs');

  await edit.click();
  await field.fill('Mine');
  fake.set([shop([{ ...SEARCH, desc: 'Theirs again' }, EXPORT, REFUND])]);
  await ticket.getByTestId('text-save').click();
  await ticket.getByRole('button', { name: 'Overwrite' }).click();
  await expect.poll(() => fake.card(12).desc).toBe('Mine');
  await expect(ticket.locator('.md')).toHaveText('Mine');
  await app.close();
});

test('a description typed on while its save is under way saves next, over what that save wrote', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);
  const field = ticket.getByRole('textbox', { name: 'Description' });
  await ticket.getByRole('button', { name: 'Edit description' }).click();
  await field.fill('First');
  const release = fake.holdNext();
  await ticket.getByTestId('text-save').click();
  await ticket.getByRole('button', { name: 'Edit description' }).click();
  await field.fill('First and second');
  release();
  await expect.poll(() => fake.card(12).desc).toBe('First');
  // Its answer is in once the list has been read again.
  await expect(cardRow(page, 12)).toContainText('First');
  await ticket.getByTestId('text-save').click();
  await expect.poll(() => fake.card(12).desc).toBe('First and second');
  await expect(ticket.getByTestId('text-conflict')).toHaveCount(0);
  await app.close();
});

test('a description being typed comes back when the ticket opens again', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);
  const field = ticket.getByRole('textbox', { name: 'Description' });
  await ticket.getByRole('button', { name: 'Edit description' }).click();
  await field.fill('Half a thought');

  // Esc leaves the editor, and a second one the ticket.
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(ticket).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ticket).toHaveCount(0);
  await openLive(page, 12);
  await expect(field).toHaveValue('Half a thought');

  await openLive(page, 15);
  await expect(field).toHaveCount(0);
  await openLive(page, 12);
  await expect(field).toHaveValue('Half a thought');
  await ticket.getByTestId('text-cancel').click();
  await expect(ticket.locator('.md')).toContainText('finds nothing');
  expect(fake.card(12).desc).toBe(SEARCH.desc);

  // One nothing was typed in doesn't.
  await ticket.getByRole('button', { name: 'Edit description' }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await openLive(page, 12);
  await expect(field).toHaveCount(0);
  await app.close();
});

test('a save that finds the text changed in Trello says so when its ticket has closed', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);
  await ticket.getByRole('button', { name: 'Edit title' }).click();
  await ticket.getByLabel('Title').fill('Mine');
  fake.set([shop([{ ...SEARCH, name: 'Theirs' }, EXPORT, REFUND])]);
  // An edit ahead of it keeps the save waiting while the ticket closes.
  const release = fake.holdNext();
  await ticket.getByRole('checkbox', { name: 'A test covers it' }).click();
  await ticket.getByLabel('Title').press('Enter');
  await ticket.getByTestId('ticket-close').click();
  await expect(ticket).toHaveCount(0);
  release();
  await expect(page.getByTestId('todo-toast')).toContainText("Couldn't save the title of #12: it has changed in Trello");
  await openLive(page, 12);
  await expect(ticket.getByLabel('Title')).toHaveValue('Mine');
  await app.close();
});

test('a ticket opened while its card is being moved can be changed', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const release = fake.holdNext();
  await cardRow(page, 12).locator('.todo-open').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await openLive(page, 12);
  release();
  await expect.poll(() => fake.list('To do')).toEqual([15, 12, 19]);
  await app.close();
});

test("Start saves what is typed in the card's ticket first, and one Trello doesn't take starts nothing", async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page, dataDir } = await launch(fake, repo());
  await setUpTrello(page, app, fake, { list: 'To do' });
  const type = async (number: number, text: string) => {
    const ticket = await openLive(page, number);
    await ticket.getByRole('button', { name: 'Edit description' }).click();
    await ticket.getByRole('textbox', { name: 'Description' }).fill(text);
    return ticket;
  };
  const prompt = (i: number) => launches(dataDir)[i].args.join(' ');

  const ticket = await type(12, 'Typed and not saved');
  await ticket.getByTestId('ticket-start').click();
  await expect.poll(() => launches(dataDir).length).toBe(1);
  expect(prompt(0)).toContain('Typed and not saved');
  expect(fake.card(12).desc).toBe('Typed and not saved');

  // A save still under way is waited for.
  await type(15, 'On its way');
  const release = fake.holdNext();
  await ticket.getByTestId('text-save').click();
  await ticket.getByTestId('ticket-start').click();
  release();
  await expect.poll(() => launches(dataDir).length).toBe(2);
  expect(prompt(1)).toContain('On its way');

  await type(19, 'Refused');
  fake.refuseNext('PUT', 400, 'invalid value for desc');
  await ticket.getByTestId('ticket-start').click();
  await expect(ticket.getByTestId('ticket-edit-error')).toContainText("Couldn't save the description of #19");
  await expect(ticket.getByRole('textbox', { name: 'Description' })).toHaveValue('Refused');
  await expect(ticket.getByTestId('ticket-start')).toBeEnabled();
  expect(launches(dataDir)).toHaveLength(2);
  await app.close();
});

test('Archive and Move to take a card off the list, and Undo brings an archived one back to its place', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const toast = page.getByTestId('todo-toast');
  const ticket = await openLive(page, 15);
  await ticket.getByTestId('card-archive').click();
  await expect(ticket).toHaveCount(0);
  await expect(toast).toContainText('Archived #15');
  await expect.poll(() => fake.list('To do')).toEqual([12, 19]);
  await page.getByTestId('todo-undo').click();
  await expect(toast).toHaveCount(0);
  await expect.poll(() => fake.list('To do')).toEqual([12, 15, 19]);
  await expect(page.getByTestId('todo-item').nth(1)).toContainText('#15');

  // One that fails is back, with the reason at the panel's foot, as its ticket is gone.
  fake.refuseNext('PUT', 403, 'unauthorized card permission requested');
  await openLive(page, 15);
  await ticket.getByTestId('card-archive').click();
  await expect(toast).toHaveText(/Couldn't archive #15: .*unauthorized card permission requested/);
  await expect(cardRow(page, 15)).toHaveCount(1);

  await openLive(page, 15);
  await ticket.getByTestId('card-move').click();
  await page.getByRole('menuitem', { name: 'Doing' }).click();
  await expect(cardRow(page, 15)).toHaveCount(0);
  await expect.poll(() => fake.list('Doing')).toEqual([15, 21]);
  await app.close();
});

test('a ticket menu whose board cannot be read says why, and its Esc leaves the ticket open', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);
  await fake.close();
  await ticket.getByTestId('card-labels').click();
  const menu = page.getByRole('menu', { name: 'Labels' });
  await expect(menu).toContainText("Can't reach Trello");
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(ticket).toBeVisible();
  await app.close();
});

test('a ticket Trello cannot be reached for shows the last copy and says so, with nothing to change', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  await expect(page.getByTestId('todo-item')).toHaveCount(3);
  await fake.close();
  await cardRow(page, 12).locator('.todo-open').click();
  const ticket = page.getByTestId('ticket-panel');
  await expect(ticket.getByTestId('ticket-copy')).toContainText("Can't reach Trello");
  await expect(ticket.getByText('Searching for "creme" finds nothing.')).toBeVisible();
  await expect(ticket.getByRole('checkbox', { name: 'A test covers it' })).toBeDisabled();
  await expect(ticket.getByTestId('card-labels')).toHaveCount(0);
  await app.close();
});

test('Quick Add puts a card at the top or the bottom of the Trello list, or keeps a todo in Mainframe', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = page.getByTestId('ticket-panel');
  const title = ticket.getByRole('textbox', { name: 'Title' });
  const add = ticket.getByTestId('card-add');

  await page.getByTestId('todo-add-note').click();
  await title.fill('Sort by price');
  await ticket.getByRole('textbox', { name: 'Text' }).fill('Cheapest first.');
  // A card is started from its row, once it is on the list.
  await expect(ticket.getByTestId('ticket-start')).toHaveCount(0);
  await add.click();
  await expect(ticket).toHaveCount(0);
  await expect.poll(() => fake.list('To do')).toEqual([22, 12, 15, 19]);
  expect(fake.card(22)).toMatchObject({ name: 'Sort by price', desc: 'Cheapest first.' });
  await expect(page.getByTestId('todo-item').first()).toContainText('#22 Sort by price');

  await page.getByTestId('todo-add-note').click();
  await expect(title).toHaveValue('');
  await title.fill('Sort by name');
  await ticket.getByRole('radio', { name: 'Bottom' }).check();
  await add.click();
  await expect.poll(() => fake.list('To do')).toEqual([22, 12, 15, 19, 23]);

  await page.getByTestId('todo-add-note').click();
  await title.fill('Ask about sorting');
  await ticket.getByRole('radio', { name: 'Keep in Mainframe' }).check();
  await expect(ticket.getByTestId('ticket-start')).toBeVisible();
  await ticket.getByTestId('note-save').click();
  await expect(page.getByTestId('todo-item').filter({ hasText: 'Ask about sorting' })).toBeVisible();
  expect(fake.list('To do')).toEqual([22, 12, 15, 19, 23]);
  await app.close();
});

test('a card Trello refuses keeps what was typed and says why', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = page.getByTestId('ticket-panel');
  await page.getByTestId('todo-add-note').click();
  await ticket.getByRole('textbox', { name: 'Title' }).fill('Sort by price');
  fake.refuseNext('POST', 400, 'invalid value for desc');
  await ticket.getByTestId('card-add').click();
  await expect(ticket.getByRole('alert')).toHaveText('Couldn\'t add “Sort by price”: Trello answered 400: invalid value for desc');
  await expect(ticket.getByRole('textbox', { name: 'Title' })).toHaveValue('Sort by price');
  expect(fake.list('To do')).toEqual([12, 15, 19]);
  await ticket.getByTestId('card-add').click();
  await expect(ticket).toHaveCount(0);
  await expect.poll(() => fake.list('To do')).toEqual([22, 12, 15, 19]);
  await app.close();
});

test('a card still being added when Quick Add closes is added once, and says when Trello refuses it', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = page.getByTestId('ticket-panel');
  const open = page.getByTestId('todo-add-note');
  const add = ticket.getByTestId('card-add');
  const addAndClose = async () => {
    await open.click();
    await ticket.getByRole('textbox', { name: 'Title' }).fill('Sort by price');
    const release = fake.holdNext();
    await add.click();
    await page.keyboard.press('Escape');
    await expect(ticket).toHaveCount(0);
    return release;
  };

  const release = await addAndClose();
  await open.click();
  await expect(add).toHaveText('Adding…');
  await expect(add).toBeDisabled();
  release();
  await expect(ticket).toHaveCount(0);
  await expect.poll(() => fake.list('To do')).toEqual([22, 12, 15, 19]);

  fake.refuseNext('POST', 400, 'invalid value');
  (await addAndClose())();
  await expect(page.getByTestId('todo-toast')).toContainText('Couldn\'t add “Sort by price”: Trello answered 400: invalid value');
  await app.close();
});

test('a change still on its way to Trello when Mainframe quits gets there', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const ticket = await openLive(page, 12);
  const release = fake.holdNext();
  await ticket.getByRole('checkbox', { name: 'A test covers it' }).click();
  await ticket.getByRole('textbox', { name: 'Comment' }).fill('Last words');
  await ticket.getByTestId('comment-send').click();
  await expect(ticket.getByTestId('card-comment')).toContainText('Last words');
  const closed = app.close();
  // The window has gone and the quit is waiting.
  await new Promise((resolve) => setTimeout(resolve, 700));
  release();
  await closed;
  expect(fake.card(12).comments).toEqual(['Last words']);
});

const listed = (page: Page) => page.getByTestId('todo-item').evaluateAll((rows) => rows.map((row) => row.textContent!.match(/#(\d+)/)?.[1] ?? 'note'));

test('a card dragged, and one moved with Alt+Up and Alt+Down, take that place in Trello', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  await page.getByTestId('todo-add-note').click();
  await page.getByRole('textbox', { name: 'Title' }).fill('Mine');
  await page.getByRole('radio', { name: 'Keep in Mainframe' }).check();
  await page.getByTestId('note-save').click();
  await expect.poll(() => listed(page)).toEqual(['12', '15', '19', 'note']);

  // However far it is dragged, a card stays above the todos kept in Mainframe, and those don't drag.
  await dragRow(page, cardRow(page, 12), 600);
  await expect.poll(() => listed(page)).toEqual(['15', '19', '12', 'note']);
  await expect.poll(() => fake.list('To do')).toEqual([15, 19, 12]);
  // The drag's end is no click.
  await expect(page.getByTestId('ticket-panel')).toHaveCount(0);
  await dragRow(page, page.getByTestId('todo-item').last(), -300);
  expect(await listed(page)).toEqual(['15', '19', '12', 'note']);

  const open = cardRow(page, 12).locator('.todo-open');
  await open.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => listed(page)).toEqual(['15', '12', '19', 'note']);
  await expect(open).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => fake.list('To do')).toEqual([12, 15, 19]);
  await expect(open).toBeFocused();

  // A press that hardly moves is still a click.
  await dragRow(page, cardRow(page, 15), 2);
  await expect(page.getByTestId('ticket-panel')).toContainText('Export drops the last row');
  await app.close();
});

test('a rank Trello refuses goes back and says why', async () => {
  const fake = await startFakeTrello([shop()]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  const open = cardRow(page, 12).locator('.todo-open');
  fake.refuseNext('PUT', 400, 'invalid value for pos');
  await open.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.getByTestId('todo-toast')).toContainText("Couldn't move #12: Trello answered 400: invalid value for pos");
  await expect.poll(() => listed(page)).toEqual(['12', '15', '19']);
  await expect(open).toBeFocused();
  await app.close();
});

test('a card dragged to the edge of a long list scrolls it', async () => {
  const cards = Array.from({ length: 40 }, (_, i) => ({ number: i + 1, name: `Card ${i + 1}` }));
  const fake = await startFakeTrello([shop(cards)]);
  const { app, page } = await launch(fake);
  await setUpTrello(page, app, fake, { list: 'To do' });
  await expect(page.getByTestId('todo-item')).toHaveCount(40);
  const first = cardRow(page, 1);
  const list = (await page.locator('.todo-scroll').boundingBox())!;
  await dragRow(page, first, list.y + list.height - 4 - (await first.boundingBox())!.y - 14, { hold: true });
  await expect.poll(() => page.locator('.todo-scroll').evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1), { timeout: 15_000 }).toBe(true);
  await page.mouse.up();
  await expect.poll(() => fake.list('To do').at(-1)).toBe(1);
  await app.close();
});
