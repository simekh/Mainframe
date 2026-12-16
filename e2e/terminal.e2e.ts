import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { test, expect, type Page } from '@playwright/test';
import { readSettings } from '../src/main/setup/settings';
import { isProcessRunning } from '../src/main/testing/isProcessRunning';
import { cleanUp, launchApp, launchWithCodex } from './launch';
import { card, cardIn, dropFile, firstSpawn, fitSize, ids, pngFile, repo, run, screen, sendLine, settled, startTask, styleOf, TASK_TERMINAL, termSize } from './tasks';

test.afterEach(cleanUp);

async function shellPid(page: Page, taskId: string, tag: string): Promise<number> {
  // In Git Bash, `$$` is an MSYS process id; process.kill takes the Windows one, which it keeps in /proc.
  await run(page, `echo ${tag}-pid-${process.platform === 'win32' ? '$(cat /proc/$$/winpid)' : '$$'}`);
  await expect.poll(() => screen(page, taskId)).toMatch(new RegExp(`${tag}-pid-\\d+`));
  return Number((await screen(page, taskId)).match(new RegExp(`${tag}-pid-(\\d+)`))![1]);
}

test('the terminal is measured in the bundled JetBrains Mono at medium weight, loaded before it opens', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page);
  const rows = (await screen(page, a)).split('\n').length; // a fresh shell's buffer is exactly one screen
  const { loaded, cellHeight, fontCellHeight } = await page.evaluate((r) => {
    const loaded = [...document.fonts].some(
      (f) => f.family.replace(/["']/g, '') === 'JetBrains Mono' && f.weight === '500' && f.status === 'loaded',
    );
    const screenEl = document.querySelector<HTMLElement>('.well > .terminal:not(.terminal--hidden) .xterm-screen')!;
    // xterm's own measurement: the font box's height in whole device pixels, times the line height of 1.5.
    const ctx = new OffscreenCanvas(10, 10).getContext('2d')!;
    ctx.font = "500 13px 'JetBrains Mono', monospace";
    const m = ctx.measureText('W');
    const dpr = window.devicePixelRatio;
    const fontCellHeight = Math.floor(Math.ceil((m.fontBoundingBoxAscent + m.fontBoundingBoxDescent) * dpr) * 1.5) / dpr;
    return { loaded, cellHeight: screenEl.getBoundingClientRect().height / r, fontCellHeight };
  }, rows);
  expect(loaded).toBe(true);
  expect(cellHeight).toBeCloseTo(fontCellHeight, 1);
  await app.close();
});

/** The task's terminal's font size, line height and font family, as xterm has them. */
const termText = (page: Page, taskId: string) => page.evaluate((id) => window.__mainframeE2E.termText(id), taskId);
const JETBRAINS = "'JetBrains Mono', monospace";

/** Clicks the stepper's button `times` times, each once the value shows the step before. */
async function step(page: Page, testId: string, label: 'Smaller' | 'Larger', values: string[]) {
  const stepper = page.getByTestId(testId);
  for (const value of values) {
    await stepper.getByRole('button', { name: label }).click();
    await expect(stepper).toContainText(value);
  }
}

test('terminal text size and line height change from Settings without a restart', async () => {
  const { app, page, dataDir } = await launchApp();
  // B is off screen while the text changes.
  const b = await startTask(page, 'B');
  const a = await startTask(page);
  const before = (await termSize(page, a))!;
  expect(await termText(page, a)).toEqual({ fontSize: 13, lineHeight: 1.5, font: JETBRAINS });

  await page.getByTestId('settings-open').click();
  await expect(page.getByTestId('settings-font-size')).toContainText('13 px');
  await expect(page.getByTestId('settings-line-height')).toContainText('1.5');
  await step(page, 'settings-font-size', 'Larger', ['14 px', '15 px', '16 px']);
  // Two quick clicks go two steps, also before the first is saved.
  const sizeStepper = page.getByTestId('settings-font-size');
  await sizeStepper.getByRole('button', { name: 'Larger' }).dblclick();
  await expect(sizeStepper).toContainText('18 px');
  await sizeStepper.getByRole('button', { name: 'Smaller' }).dblclick();
  await expect(sizeStepper).toContainText('16 px');
  // 1.6 is the largest.
  await step(page, 'settings-line-height', 'Larger', ['1.6']);
  await step(page, 'settings-line-height', 'Smaller', ['1.5', '1.4']);
  await expect.poll(() => termText(page, a)).toEqual({ fontSize: 16, lineHeight: 1.4, font: JETBRAINS });
  await expect.poll(async () => (await termSize(page, a))!.rows).toBeLessThan(before.rows);

  // The session itself was resized: its shell reports the terminal's new size.
  await page.getByTestId('settings-close').click();
  const size = (await termSize(page, a))!;
  await run(page, 'stty size');
  await expect.poll(() => screen(page, a)).toContain(`${size.rows} ${size.cols}`);
  // B kept its size off screen, and fits to the larger text once shown.
  expect((await termSize(page, b))!.rows).toBe(before.rows);
  await card(page, b).click();
  await expect.poll(() => termSize(page, b)).toEqual(size);
  await app.close();

  const again = await launchApp({ MAINFRAME_DATA_DIR: dataDir }, undefined, { settings: readSettings(dataDir, () => {}) });
  await expect.poll(() => termText(again.page, a)).toEqual({ fontSize: 16, lineHeight: 1.4, font: JETBRAINS });
  // Opened at it, not changed once open: its session started with the fewer rows the larger text gives.
  expect((await firstSpawn(again.page, a))!.rows).toBeLessThan(before.rows);
  await again.app.close();
});

test('an emoji takes two columns, as Claude Code counts it, so its tables line up', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page);
  // 🍎, one column back, then #: on a two-column emoji the # lands on its second half (blanking
  // the first); on a one-column emoji it replaces the emoji.
  await run(page, "printf 'w-\\360\\237\\215\\216\\033[D#\\n'");
  await expect.poll(() => screen(page, a)).toMatch(/^w-.?#$/m);
  expect(await screen(page, a)).toMatch(/^w- #$/m);
  await app.close();
});

test("bold text and links take the theme's colours", async () => {
  for (const [theme, bold, link] of [
    [undefined, '#f5a03a', '#7cb4ff'], // Ink, the default
    ['classic' as const, '#addb67', '#82aaff'],
  ] as const) {
    const { app, page } = await launchApp({}, undefined, { settings: { welcomeSeen: true, ...(theme && { theme }) } });
    const a = await startTask(page);
    // The words are built by the shell and the https kept in a variable, so the echoed command line
    // holds none of them.
    await run(
      page,
      "u=https; printf '\\033[1m%s\\033[22m %s \\033]8;;%s\\033\\\\%s\\033]8;;\\033\\\\ %s\\n' " +
        'bold-$((40+2)) plain-$((40+2)) "${u}://example.com/" link-$((40+2)) after-$((40+2))',
    );
    await expect.poll(() => screen(page, a)).toContain('after-42');
    expect(await styleOf(page, a, 'bold-42')).toEqual([{ fg: bold, bold: true, underline: false }]);
    expect(await styleOf(page, a, 'plain-42')).toEqual([{ fg: 'default', bold: false, underline: false }]);
    // The underline is xterm's own, under every OSC 8 link.
    expect(await styleOf(page, a, 'link-42')).toEqual([{ fg: link, bold: false, underline: true }]);
    expect(await styleOf(page, a, 'after-42')).toEqual([{ fg: 'default', bold: false, underline: false }]);
    await app.close();
  }
});

test('switching tasks keeps each one intact and shows only the selected one', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page, 'First');
  await run(page, 'echo first-$((0+1))');
  await expect.poll(() => screen(page, a)).toContain('first-1');
  const b = await startTask(page, 'Second');
  await run(page, 'echo second-$((1+1))');
  await expect.poll(() => screen(page, b)).toContain('second-2');
  await card(page, a).click();
  await expect(card(page, a)).toHaveAttribute('data-selected', 'true');
  await expect(card(page, b)).toHaveAttribute('data-selected', 'false');
  expect(await screen(page, a)).toContain('first-1');
  expect(await screen(page, a)).not.toContain('second-2');
  expect(await screen(page, b)).toContain('second-2');
  await app.close();
});

test('a new status replaces the old one, so a resolved question leaves no kind behind', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page);
  await run(page, "printf '\\033]7501;state=blocked:kind=question\\033\\\\'");
  await expect(cardIn(page, 'needs-you', a).getByTestId('task-ask')).toHaveText('Needs input');
  await expect(card(page, a).getByTestId('task-activity')).toHaveText('Asking you a question');
  await run(page, "printf '\\033]7501;state=done\\033\\\\'");
  await expect(cardIn(page, 'needs-you', a).getByTestId('task-ask')).toHaveText('Finished its turn');
  // Blocked again without a kind: a question kind left over from the first report would show here.
  await run(page, "printf '\\033]7501;state=blocked\\033\\\\'");
  await expect(cardIn(page, 'needs-you', a).getByTestId('task-ask')).toHaveText('Needs input');
  await expect(card(page, a).getByTestId('task-activity')).toHaveText('Blocked');
  await app.close();
});

test('a flood in a hidden task arrives in full', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page, 'Flood');
  // Node writes the flood, as Claude Code writes its output. Git Bash's own programs write to Windows'
  // console at tens of KB a second, too slowly to fill the window that pauses a session, and 3 MB of
  // `yes` took over 40 s on Windows CI with no Mainframe in the way.
  await run(page, `node -e "process.stdout.write('mainframe\\n'.repeat(300000))"; echo flood-$((2+3))`);
  await startTask(page, 'Other');
  await expect(card(page, a)).toHaveAttribute('data-selected', 'false');
  await expect.poll(() => screen(page, a), { timeout: 30_000 }).toContain('flood-5');
  await card(page, a).click();
  await expect(card(page, a)).toHaveAttribute('data-selected', 'true');
  expect(await screen(page, a)).toContain('flood-5');
  await app.close();
});

/** What `FAKE_CLAUDE_RAW`'s program read, all its reads joined. */
const rawReads = (text: string) => [...text.matchAll(/^read: (".*")$/gm)].map((m) => JSON.parse(m[1]) as string).join('');

test('a program that reads the terminal raw, as Claude Code does, sees a resize at once and then every key', async () => {
  const { app, page } = await launchApp({ FAKE_CLAUDE_RAW: '1' });
  const a = await startTask(page);
  const before = (await termSize(page, a))!;
  // The panel's edge takes the focus (on Windows the terminal reports the focus-out to ConPTY), and a
  // narrower panel fits the terminal: where Git Bash loses the next key (sendAfterResize).
  await page.getByTestId('panel-resize').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await termSize(page, a))!.cols).toBeLessThan(before.cols);
  const size = (await termSize(page, a))!;
  await expect.poll(() => screen(page, a)).toContain(`resized: ${size.cols}x${size.rows}`);
  await sendLine(page, a, 'stty size');
  await expect.poll(async () => rawReads(await screen(page, a))).toBe('stty size\r');
  await app.close();
});

/**
 * Changes the page's pixel ratio as a move to a screen with other scaling does: the window's size in CSS
 * pixels stays. Any ratio but the screen's own. Resolves once the change has been measured and any fit
 * it caused has run, with the session that holds the override, for `clearDeviceMetricsOverride`.
 */
async function changeScaling(page: Page) {
  const scale = (await page.evaluate(() => window.devicePixelRatio)) === 2 ? 1.5 : 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: scale, mobile: false });
  await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(scale);
  await settled(page);
  return cdp;
}

test("on Windows and Linux, a terminal on screen fits again when the window's scaling changes", async () => {
  test.skip(process.platform === 'darwin', "Windows and Linux behaviour: the Mac keeps today's fit, which a change of scaling alone leaves as it is");
  const { app, page } = await launchApp();
  const a = await startTask(page);
  const before = (await termSize(page, a))!;
  const cdp = await changeScaling(page);
  // xterm has re-measured its cells at the new ratio, rounding them to whole device pixels. A skip
  // leaves nothing behind: the override goes with the app, which cleanUp closes.
  const fitted = (await fitSize(page, a))!;
  test.skip(
    process.platform === 'linux' && isDeepStrictEqual(fitted, before),
    "the renderer here rounds a cell to the same size at both ratios (on Linux CI: the DOM renderer, 17 px high at 1x and at 2x with its font), so a change of scaling alone gives the same fit",
  );
  expect(
    fitted,
    "a change of scaling alone gives another fit here (Windows CI, with WebGL: 54x41 became 50x41); the same fit means the terminal's renderer changed, as when WebGL is missing",
  ).not.toEqual(before);
  await expect.poll(() => termSize(page, a)).toEqual(fitted);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await app.close();
});

test("on the Mac, a terminal on screen keeps its size when the window's scaling changes, as it always has", async () => {
  test.skip(process.platform !== 'darwin', "the Mac's behaviour: Windows and Linux fit again, which the test before this one shows");
  const { app, page } = await launchApp();
  const a = await startTask(page);
  const before = (await termSize(page, a))!;
  await changeScaling(page);
  // A fit now would give another size, so a terminal that kept its own was not fitted again.
  test.skip(
    isDeepStrictEqual(await fitSize(page, a), before),
    "the renderer here rounds a cell to the same size at both ratios, so a fit now would give the size the terminal has and this test could not tell the two apart",
  );
  expect(await termSize(page, a)).toEqual(before);
  await app.close();
});

test('on Windows and Linux, Ctrl+Shift+C and Ctrl+C copy the selection, Ctrl+C with none interrupts, and Ctrl+V and Ctrl+Shift+V paste', async () => {
  test.skip(process.platform === 'darwin', "Windows and Linux keys: the Mac's copy and paste are the Edit menu's Cmd+C and Cmd+V, which keys pressed in the page never reach");
  const { app, page } = await launchApp();
  const a = await startTask(page);
  // Sent, not invoked: a copy lands on the clipboard a moment after its key.
  const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
  const setClipboard = (text: string) => app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);

  // The developer's own clipboard is theirs: put back what was on it, whether the test passes or not.
  const original = await clipboard();
  try {
    await run(page, 'echo copy-me-$((6*7))');
    await expect.poll(() => screen(page, a)).toMatch(/^copy-me-42$/m);
    // cat starts before anything is selected, as a typed key clears xterm's selection itself. It runs
    // once it has numbered a line.
    await run(page, 'cat -n');
    await run(page, 'in-cat');
    await expect.poll(() => screen(page, a)).toMatch(/^\s*1\s+in-cat$/m);
    const row = (await screen(page, a)).split('\n').indexOf('copy-me-42');
    await page.evaluate(([id, r]) => window.__mainframeE2E.select(id, 0, r, 'copy-me-42'.length), [a, row] as const);

    await setClipboard('x');
    await page.keyboard.press('Control+Shift+C');
    await expect.poll(clipboard).toBe('copy-me-42');
    await setClipboard('x');
    await page.keyboard.press('Control+C');
    await expect.poll(clipboard).toBe('copy-me-42');
    // Neither copy interrupted cat. The line goes through the bridge, as typing would clear the selection.
    await sendLine(page, a, 'still-in-cat');
    await expect.poll(() => screen(page, a)).toMatch(/^\s*2\s+still-in-cat$/m);
    // That Ctrl+C cleared the selection, so this one interrupts cat, and the shell runs the next line.
    await page.keyboard.press('Control+C');
    await run(page, 'echo after-$((6*7))');
    await expect.poll(() => screen(page, a)).toMatch(/^after-42$/m);

    // Pasted once: a second paste would run on into the line's output.
    const pasteAndRun = async (keys: string, line: string) => {
      await setClipboard(line);
      await page.keyboard.press(keys);
      await expect.poll(() => screen(page, a)).toContain(`$ ${line}`);
      await page.keyboard.press('Enter');
    };
    await pasteAndRun('Control+V', 'echo pasted-$((6*7))');
    await expect.poll(() => screen(page, a)).toMatch(/^pasted-42$/m);
    await pasteAndRun('Control+Shift+V', 'echo pasted-$((7*7))');
    await expect.poll(() => screen(page, a)).toMatch(/^pasted-49$/m);
  } finally {
    // The app is still up here, unless it crashed: then the failure that matters is the crash.
    await setClipboard(original).catch(() => {});
  }
  await app.close();
});

// Which programs get the key is programCopy's unit tests'; this is the way from a copy to the session.
test('a copy with nothing selected sends a program that keeps its own selection its copy key', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page);
  const keys = async () => (await screen(page, a)).split('^[[99;6u').length - 1;

  // The mouse captured and the kitty question asked, as Claude Code's fullscreen mode does. The copy
  // waits for the reader to be reading: before, the terminal has nothing to hand the copy to.
  // The tests' own Node, not the session's PATH's; forward slashes, as Git Bash takes them on Windows.
  const [node, reader] = [process.execPath, join(__dirname, 'raw-reader.cjs')].map((p) => p.replace(/\\/g, '/'));
  await run(page, `printf '\\e[?1000h\\e[?u'; '${node}' '${reader}'`);
  await expect.poll(() => screen(page, a)).toMatch(/^raw-reader-ready$/m);
  // On the Mac, Playwright's Cmd+C runs Chromium's Copy, as the Edit menu does (its DOM copy event);
  // Windows and Linux copy with the terminal's own Ctrl+Shift+C.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+C' : 'Control+Shift+C');
  await expect.poll(keys).toBe(1);
  await app.close();
});

test("a copy a program asks for lands on the clipboard when the window isn't focused", async () => {
  const { app, page } = await launchApp();
  await startTask(page);
  // Playwright keeps the page focused whatever the window is, so the page's clipboard refuses here as it does unfocused.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('Document is not focused.', 'NotAllowedError'));
  });
  const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
  const setClipboard = (text: string) => app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
  const original = await clipboard();
  try {
    await setClipboard('x');
    await run(page, `printf '\\033]52;c;${Buffer.from('osc52-copy').toString('base64')}\\007'`);
    await expect.poll(clipboard).toBe('osc52-copy');
  } finally {
    await setClipboard(original).catch(() => {});
  }
  await app.close();
});

/** The images listed for the task's running session. */
const images = (page: Page, taskId: string) =>
  page.evaluate(async (id) => {
    for (const { dir } of await window.mainframe.listProjects()) {
      const session = (await window.mainframe.listTasks(dir)).find((t) => t.id === id)?.session;
      if (session) return window.mainframe.getImages(session.id);
    }
    throw new Error(`No running session for task ${id}`);
  }, taskId);

test('a dropped image is recorded with the number the agent shows', async () => {
  const { app, page } = await launchApp({ FAKE_CLAUDE_IMAGES: '1' });
  const a = await startTask(page);
  const path = pngFile();
  await dropFile(page, path, TASK_TERMINAL);
  await expect.poll(() => screen(page, a)).toContain('[Image #1]');
  await expect.poll(() => images(page, a)).toMatchObject([{ number: 1, path, name: 'shot.png' }]);
  await app.close();
});

test("an image the agent doesn't label isn't recorded", async () => {
  // The fake's plain shell takes the path as text, as an agent does in a question.
  const { app, page } = await launchApp();
  const a = await startTask(page);
  await dropFile(page, pngFile(), TASK_TERMINAL);
  await expect.poll(() => screen(page, a)).toContain('shot.png');
  // Past the watch's 3 s.
  await page.waitForTimeout(3500);
  expect(await images(page, a)).toEqual([]);
  await app.close();
});

test("an image for an agent whose label gives no number is pasted, and not recorded: no label could open it", async () => {
  const { app, page } = await launchWithCodex(repo());
  const a = await startTask(page, 'Task', '', 'codex');
  await dropFile(page, pngFile(), TASK_TERMINAL);
  await expect.poll(() => screen(page, a)).toContain('shot.png');
  // Time for a record sent with the paste to reach main.
  await page.waitForTimeout(1000);
  expect(await images(page, a)).toEqual([]);
  await app.close();
});

test("on the Mac, Ctrl+V pastes an image through Mainframe, which records it with the agent's number, and sends anything else to the agent as the key", async () => {
  test.skip(process.platform !== 'darwin', "the Mac's Ctrl+V: on Windows and Linux Ctrl+V is the paste key, which the test above shows");
  const { app, page, dataDir } = await launchApp({ FAKE_CLAUDE_IMAGES: '1' });
  const a = await startTask(page);
  const original = await app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    const onePixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await app.evaluate(async ({ clipboard, ClipboardItem }, png) => {
      const image = new Blob([Buffer.from(png, 'base64')], { type: 'image/png' });
      await clipboard.write([new ClipboardItem({ 'image/png': image })]);
    }, onePixel);
    await page.keyboard.press('Control+V');
    await expect.poll(() => screen(page, a)).toContain('[Image #1]');
    // The pasted file is copied into the conversation's folder, in the data folder.
    await expect.poll(async () => (await images(page, a)).map((e) => ({ number: e.number, saved: e.path.startsWith(dataDir) }))).toEqual([
      { number: 1, saved: true },
    ]);
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), original).catch(() => {});
  }
  await app.close();

  const raw = await launchApp({ FAKE_CLAUDE_RAW: '1' });
  const b = await startTask(raw.page);
  const before = await raw.app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await raw.app.evaluate(({ clipboard }) => clipboard.writeText('some text'));
    await raw.page.keyboard.press('Control+V');
    // The read shows on the prompt's line, after `$ `.
    await expect.poll(() => screen(raw.page, b)).toContain('read: "\\u0016"');
  } finally {
    await raw.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before).catch(() => {});
  }
  await raw.app.close();
});

test('quitting leaves no session process behind', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page);
  const pid = await shellPid(page, a, 'a');
  await app.close();
  await expect.poll(() => isProcessRunning(pid)).toBe(false);
});

test('Close session ends the process and keeps the task, and the other tasks keep running', async () => {
  const { app, page } = await launchApp();
  const a = await startTask(page, 'Alpha');
  const aPid = await shellPid(page, a, 'a');
  const b = await startTask(page, 'Beta');
  const bPid = await shellPid(page, b, 'b');
  const c = await startTask(page, 'Gamma');
  const cPid = await shellPid(page, c, 'c');

  await card(page, b).click();
  await expect(card(page, b)).toHaveAttribute('data-selected', 'true');
  await page.getByTestId('close-session').click();

  await expect(cardIn(page, 'paused', b).getByTestId('task-ask')).toHaveText('Paused');
  await expect.poll(() => screen(page, b)).toContain('[Process exited]');
  await expect.poll(() => isProcessRunning(bPid)).toBe(false);
  expect(await ids(page)).toEqual([a, b, c]);
  await expect(card(page, b)).toHaveAttribute('data-selected', 'true');
  await expect(page.getByTestId('close-session')).toHaveCount(0);

  // The others keep their screens and processes, and still take input.
  expect([isProcessRunning(aPid), isProcessRunning(cPid)]).toEqual([true, true]);
  for (const [id, tag] of [[a, 'a'], [c, 'c']]) {
    await expect(cardIn(page, 'working', id).getByTestId('task-activity')).toHaveText('Starting…');
    await expect(card(page, id).getByTestId('task-ask')).toHaveCount(0);
    await card(page, id).click();
    await run(page, `echo still-${tag}-$((1+1))`);
    await expect.poll(() => screen(page, id)).toContain(`still-${tag}-2`);
  }
  await app.close();
});
