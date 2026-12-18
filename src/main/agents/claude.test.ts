import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { MIN_CLAUDE_VERSION } from '../../shared/types';
import { fakeRun } from '../testing/fakeRun';
import { files, linux, mac, NODE, win } from '../testing/lookups';
import {
  checkClaude,
  claudeAgent,
  claudePlaces,
  findClaude,
  hookSettings,
  managerArgv,
  mcpConfigJson,
  NODE_NEEDED,
  parseClaudeVersion,
  readRecordedSession,
  readSessionStart,
  reopenArgv,
  SESSION_START_FILE,
  startArgv,
} from './claude';
import { ADAPTERS } from './adapters';

const U = '0b7e8a52-2f4c-4f7e-9a51-6d2c3c1b9e10';
const S = '/data/tasks/t1/settings.json';
const MCP = '/data/managers/acme-0a1b2c3d/mcp.json';
const MS = '/data/managers/acme-0a1b2c3d/settings.json';
const M = { claudeBin: 'claude', name: 'acme-manager', claudeSessionId: U, mcpConfigPath: MCP, settingsPath: MS, rolePrompt: 'ROLE' };

it('starts claude in a named worktree with a fixed session id, the hooks file and the prompt', () => {
  expect(startArgv({ claudeBin: 'claude', slug: 'fix-login', name: 'acme-fix-login', claudeSessionId: U, settingsPath: S, prompt: 'P' }))
    .toEqual(['claude', '-w', 'fix-login', '-n', 'acme-fix-login', '--session-id', U, '--settings', S, 'P']);
});

// Claude Code makes a missing worktree from the default branch, and never resets one with work of its own.
it('reopenArgv always resumes in the task\'s worktree', () => {
  expect(reopenArgv({ claudeBin: 'claude', slug: 'fix-login', claudeSessionId: U, settingsPath: S }))
    .toEqual(['claude', '--worktree', 'fix-login', '--resume', U, '--settings', S]);
});

it('reopens with a prompt as the last argument when given one', () => {
  expect(reopenArgv({ claudeBin: 'claude', slug: 'fix-login', claudeSessionId: U, settingsPath: S, prompt: 'P' }))
    .toEqual(['claude', '--worktree', 'fix-login', '--resume', U, '--settings', S, 'P']);
});

it('a picked model and effort go on the start and the resume', () => {
  const pick = { model: 'opus', effort: 'high' };
  expect(startArgv({ claudeBin: 'claude', slug: 'fix-login', name: 'acme-fix-login', claudeSessionId: U, settingsPath: S, ...pick, prompt: 'P' }))
    .toEqual(['claude', '-w', 'fix-login', '-n', 'acme-fix-login', '--session-id', U, '--settings', S, '--model', 'opus', '--effort', 'high', 'P']);
  expect(reopenArgv({ claudeBin: 'claude', slug: 'fix-login', claudeSessionId: U, settingsPath: S, ...pick, prompt: 'P' }))
    .toEqual(['claude', '--worktree', 'fix-login', '--resume', U, '--settings', S, '--model', 'opus', '--effort', 'high', 'P']);
  // Either alone goes on alone.
  expect(reopenArgv({ claudeBin: 'claude', slug: 'fix-login', claudeSessionId: U, settingsPath: S, effort: 'max' }))
    .toEqual(['claude', '--worktree', 'fix-login', '--resume', U, '--settings', S, '--effort', 'max']);
});

it('refuses to resume an id that is not a UUID', () => {
  expect(() => reopenArgv({ claudeBin: 'claude', slug: 's', claudeSessionId: '--evil', settingsPath: S })).toThrow('--evil');
});

it('chatKept is false once the transcript is gone, and true without a transcript path', () => {
  const root = mkdtempSync(join(tmpdir(), 'mainframe-kept-'));
  const dir = join(root, 'task');
  const projects = join(root, 'projects');
  mkdirSync(dir);
  mkdirSync(join(projects, '-main'), { recursive: true });
  mkdirSync(join(projects, '-worktree'));
  const record = (payload: object) => writeFileSync(join(dir, SESSION_START_FILE), JSON.stringify(payload));

  expect(claudeAgent.chatKept(dir)).toBe(false);
  // Whatever its source: a resumed chat is gone too once Claude Code deletes its file.
  record({ session_id: U, source: 'resume', transcript_path: join(projects, '-main', `${U}.jsonl`) });
  expect(claudeAgent.chatKept(dir)).toBe(false);
  writeFileSync(join(projects, '-worktree', `${U}.jsonl`), '');
  expect(claudeAgent.chatKept(dir)).toBe(true);
  record({ session_id: U, source: 'startup' });
  rmSync(join(projects, '-worktree', `${U}.jsonl`));
  expect(claudeAgent.chatKept(dir)).toBe(true);
});

it('starts the manager in the main checkout, named, with a fixed session id, its MCP config, hooks file and role prompt', () => {
  expect(managerArgv({ ...M, resume: false })).toEqual([
    'claude', '-n', 'acme-manager', '--session-id', U, '--mcp-config', MCP, '--settings', MS, '--append-system-prompt', 'ROLE',
  ]);
});

it('resumes the manager with the same config, hooks file and role prompt', () => {
  expect(managerArgv({ ...M, resume: true })).toEqual([
    'claude', '--resume', U, '--mcp-config', MCP, '--settings', MS, '--append-system-prompt', 'ROLE',
  ]);
});

it.each([false, true])('the manager carry-on prompt comes last, and --mcp-config never directly before it (resume %s)', (resume) => {
  // --mcp-config takes several values, so a positional prompt after it would be read as a config file.
  const argv = managerArgv({ ...M, resume, prompt: 'P' });
  expect(argv.at(-1)).toBe('P');
  expect(argv.at(-2)).toBe('ROLE');
});

it('refuses to resume the manager on an id that is not a UUID', () => {
  expect(() => managerArgv({ ...M, resume: true, claudeSessionId: 'not-a-uuid' })).toThrow('not-a-uuid');
});

it('mcpConfigJson is the entry claude --mcp-config takes for an HTTP server', () => {
  expect(mcpConfigJson('http://127.0.0.1:5000/mcp', 'abc123')).toBe(
    '{"mcpServers":{"mainframe":{"type":"http","url":"http://127.0.0.1:5000/mcp","headers":{"Authorization":"Bearer abc123"},"timeout":360000}}}',
  );
});

it("a task's SessionStart hook runs node with no shell", () => {
  const parsed = JSON.parse(hookSettings('/d/t1', NODE));
  expect(Object.keys(parsed)).toEqual(['hooks']);
  expect(parsed.hooks.SessionStart).toHaveLength(1);
  expect(parsed.hooks.SessionStart[0].hooks).toEqual([
    { type: 'command', command: NODE, args: ['-e', expect.any(String), join('/d/t1', 'session-start.json')], timeout: 10 },
  ]);
});

it("adds the allow rules it is given as permissions.allow, beside the hook; the manager's have no turn hooks", () => {
  const settings = JSON.parse(hookSettings('/d/m', NODE, { startOnly: true, allow: ['mcp__mainframe__*'] }));
  expect(settings.permissions).toEqual({ allow: ['mcp__mainframe__*'] });
  expect(Object.keys(settings.hooks)).toEqual(['SessionStart']);
});

it.each(['taskStart', 'taskReopen'] as const)(
  "%s of a task given Mainframe's server passes its own mcp.json, only the owner can read, and allows its card tools",
  (launch) => {
    const dir = mkdtempSync(join(tmpdir(), 'mainframe-task-mcp-'));
    const mcp = { url: 'http://127.0.0.1:5000/mcp', token: 'task-token' };
    const { argv } = claudeAgent[launch]({ bin: 'claude', nodeBin: NODE, taskDir: dir, projectDir: dir, slug: 's', name: 'p-s', sessionId: U, prompt: 'P', addDir: '/b', mcp });
    const file = join(dir, 'mcp.json');
    expect(argv.slice(argv.indexOf('--mcp-config'), argv.indexOf('--settings'))).toEqual(['--mcp-config', file]);
    expect(readFileSync(file, 'utf8')).toBe(mcpConfigJson(mcp.url, mcp.token));
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(settings.permissions.allow).toEqual(
      ['card_get', 'card_comment', 'card_update', 'card_check_item', 'card_add_checklist_item', 'board_lists', 'card_move'].map((t) => `mcp__mainframe__${t}`),
    );
    expect(Object.keys(settings.hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'Stop']);

    const plain = claudeAgent[launch]({ bin: 'claude', nodeBin: NODE, taskDir: dir, projectDir: dir, slug: 's', name: 'p-s', sessionId: U, prompt: 'P' });
    expect(plain.argv).not.toContain('--mcp-config');
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).permissions).toBeUndefined();
  },
);

it("the node path is the hook's command as it is, spaces and all", () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  expect(JSON.parse(hookSettings('/d', node)).hooks.SessionStart[0].hooks[0].command).toBe(node);
});

it('the hook command saves its input silently, also in a folder whose path has a space, a quote and non-ASCII letters', () => {
  const dir = mkdtempSync(join(tmpdir(), "hook dir 'q' åäö "));
  const hook = JSON.parse(hookSettings(dir, process.execPath)).hooks.SessionStart[0].hooks[0];
  const first = `{"session_id":"${U}","source":"clear"}`;
  expect(execFileSync(hook.command, hook.args, { input: first }).toString()).toBe('');
  expect(readFileSync(join(dir, 'session-start.json'), 'utf8')).toBe(first);
  // The second run replaces the file the first left, as the rename must on Windows too.
  const second = `{"session_id":"${U}","source":"compact"}`;
  expect(execFileSync(hook.command, hook.args, { input: second }).toString()).toBe('');
  expect(readFileSync(join(dir, 'session-start.json'), 'utf8')).toBe(second);
  expect(readdirSync(dir)).toEqual(['session-start.json']);
});

describe('whether the last message asks the owner something', () => {
  /** What it is after Claude Code ran the task's hooks for these events, in order, with these inputs. */
  const asks = (...events: ['UserPromptSubmit' | 'Stop', string][]): boolean | null => {
    const dir = mkdtempSync(join(tmpdir(), 'mainframe-asks-'));
    const { hooks } = JSON.parse(hookSettings(dir, process.execPath));
    for (const [event, input] of events) execFileSync(hooks[event][0].hooks[0].command, hooks[event][0].hooks[0].args, { input });
    return claudeAgent.asks!(dir);
  };
  const stop = (message: string): ['Stop', string] => ['Stop', JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: message })];

  it.each([
    ['ends on a question', 'Pushed.\n\nShould I deploy `main` to dev now?', true],
    ['asks in bold, then goes on', "**In this release or the next?** I'd wait.\n\nThe steps are in the plan.", true],
    ['asks, then lists the answers', 'Which one?\n\n1. Now\n2. Later', true],
    ['asks in full-width', '続けますか？はい、と答えてください。', true],
    ['asks nothing', 'Merged and pushed. Nothing is left to do.', false],
    ['has question marks only in code and links', 'Use `a ? b : c`, see https://example.com/?page=2.\n\n```js\nok ? 1 : 2\n```', false],
    ['has one only in a fence left open', 'Run this:\n\n```js\nok ? 1 : 2', false],
    ['asks after naming a fence in its text', 'I kept the ``` fence in the README. Should I deploy?', true],
    ['asks with an emoji right after', 'Should I deploy?🚀', true],
    ['asks about a link', 'Is it live at https://example.com?', true],
  ])('a message that %s', (_what, message, expected) => {
    expect(asks(stop(message))).toBe(expected);
  });

  it('is not known once a new prompt is sent, until that turn ends: an interrupted one runs no Stop hook', () => {
    const prompt: ['UserPromptSubmit', string] = ['UserPromptSubmit', '{"hook_event_name":"UserPromptSubmit","prompt":"And the docs?"}'];
    expect(asks(stop('Merged and pushed.'), prompt)).toBeNull();
    expect(asks(stop('Merged and pushed.'), prompt, stop('Which docs?'))).toBe(true);
  });

  it.each([
    ['no turn has ended', []],
    ['the hook was handed no message', [['Stop', '{"hook_event_name":"Stop"}']]],
    ['the file is not JSON', [['Stop', '{']]],
  ] as [string, ['Stop', string][]][])('is not known when %s', (_what, events) => {
    expect(asks(...events)).toBeNull();
  });
});

it.each([
  [`{"session_id":"${U}","source":"startup","transcript_path":"/t/${U}.jsonl"}`, { id: U, source: 'startup', transcriptPath: `/t/${U}.jsonl` }],
  [`{"session_id":"${U}"}`, { id: U }],
  [`{"session_id":"${U}","source":1,"transcript_path":7}`, { id: U }],
  [null, null],
  ['{', null],
  ['{"session_id":"--evil","source":"startup"}', null],
  ['[]', null],
])('readSessionStart(%j) is %j', (text, start) => {
  expect(readSessionStart(text)).toEqual(start);
});

it('the recorded session is the id SessionStart gave, whether or not Claude Code has saved the chat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mainframe-recorded-'));
  const unsaved = join(dir, 'projects', '-main', `${U}.jsonl`);
  writeFileSync(join(dir, SESSION_START_FILE), JSON.stringify({ session_id: U, source: 'startup', transcript_path: unsaved }));
  expect(readRecordedSession(dir)).toBe(U);
});

it('Claude Code needs Node', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mainframe-no-node-'));
  const claude = ADAPTERS.claude;
  expect(() => claude.taskStart({ bin: 'claude', nodeBin: null, taskDir: dir, projectDir: dir, slug: 's', name: 'p-s', sessionId: U, prompt: 'P' })).toThrow(
    NODE_NEEDED,
  );
  await expect(
    claude.managerLaunch({
      bin: 'claude', nodeBin: null, env: {}, dir, projectDir: dir, name: 'acme-manager', mcp: { url: 'http://x', token: 't' },
      rolePrompt: 'ROLE', chat: U, resume: false, setting: {},
    }),
  ).rejects.toThrow(NODE_NEEDED);
  expect(() =>
    claude.sync.prepare({ bin: 'claude', nodeBin: null, dir, projectDir: dir, env: {}, step: { kind: 'discover' }, tools: [], setting: {} }),
  ).toThrow(NODE_NEEDED);
});

const claudeOutput = (version: string) => `${version} (Claude Code)\n`;
const NATIVE = '/Users/x/.local/bin/claude';
const mapPath = { PATH: '/usr/bin', HOME: '/Users/x' };
const BREW = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'];

const WIN_NATIVE = 'C:\\Users\\x\\.local\\bin\\claude.exe';
const WIN_NPM = 'C:\\Users\\x\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
const WIN_WINGET = 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe';
const winEnv = { Path: 'C:\\bin', USERPROFILE: 'C:\\Users\\x', APPDATA: 'C:\\Users\\x\\AppData\\Roaming' };
// A custom npm prefix (nvm-windows, fnm, Volta): claude.cmd on PATH there, the package beside it.
const PREFIX = 'D:\\nvm\\v26';
const PREFIX_CMD = `${PREFIX}\\claude.cmd`;
const PREFIX_EXE = `${PREFIX}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
const prefixEnv = { ...winEnv, Path: `C:\\bin;${PREFIX}` };

describe('parseClaudeVersion', () => {
  it("reads the version from claude's own line", () => {
    expect(parseClaudeVersion('2.1.319 (Claude Code)\n')).toBe('2.1.319');
  });

  it("takes nothing else for claude's version", () => {
    expect(parseClaudeVersion('nope')).toBeNull();
    expect(parseClaudeVersion('v26.1.0')).toBeNull();
    expect(parseClaudeVersion('1.2.3')).toBeNull();
    expect(parseClaudeVersion('')).toBeNull();
  });
});

describe('claudePlaces', () => {
  it("darwin: the native installer folder, then Homebrew's, when PATH has no claude", () => {
    expect(claudePlaces(mac(mapPath))).toEqual([NATIVE, ...BREW]);
  });

  it("darwin: PATH's claude comes first", () => {
    expect(claudePlaces(mac(mapPath, '/usr/bin/claude'))).toEqual(['/usr/bin/claude', NATIVE, ...BREW]);
  });

  it('darwin: a claude found on PATH that is the native one is listed once', () => {
    expect(claudePlaces(mac({ PATH: '/Users/x/.local/bin', HOME: '/Users/x' }, NATIVE))).toEqual([NATIVE, ...BREW]);
  });

  it('darwin: with no HOME there is no native place', () => {
    expect(claudePlaces(mac({ PATH: '/usr/bin' }))).toEqual(BREW);
  });

  it("e2e's stand-in computer lists no Homebrew place, so a developer's real claude stays hidden", () => {
    expect(claudePlaces(mac({ ...mapPath, MAINFRAME_E2E: '1' }))).toEqual([NATIVE]);
  });

  it('darwin: never lists the Windows places', () => {
    expect(claudePlaces(mac({ ...mapPath, APPDATA: '/appdata', USERPROFILE: '/profile' }))).toEqual([NATIVE, ...BREW]);
  });

  it("win32: PATH's claude.exe, the native installer's file, then npm's real executable", () => {
    expect(claudePlaces(win(winEnv))).toEqual([WIN_NATIVE, WIN_NPM]);
    expect(claudePlaces(win(winEnv, 'C:\\bin\\claude.exe'))).toEqual(['C:\\bin\\claude.exe', WIN_NATIVE, WIN_NPM]);
  });

  it('win32: a place whose env key is missing is left out', () => {
    expect(claudePlaces(win({ Path: 'C:\\bin', USERPROFILE: 'C:\\Users\\x' }))).toEqual([WIN_NATIVE]);
    expect(claudePlaces(win({ Path: 'C:\\bin', APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }))).toEqual([WIN_NPM]);
  });

  it('win32: never lists claude.cmd', () => {
    expect(claudePlaces(win(winEnv, 'C:\\bin\\claude.cmd')).some((place) => place.endsWith('.cmd'))).toBe(false);
  });

  it("win32: a PATH folder holding claude.cmd adds the package's claude.exe beside it, after the native one and before %APPDATA%'s", () => {
    expect(claudePlaces(win(prefixEnv, PREFIX_CMD))).toEqual([WIN_NATIVE, PREFIX_EXE, WIN_NPM]);
  });

  it('win32: a PATH folder without claude.cmd adds no npm place', () => {
    expect(claudePlaces(win(prefixEnv))).toEqual([WIN_NATIVE, WIN_NPM]);
  });

  it("win32: npm's own folder on PATH is listed once", () => {
    const npmFolder = 'C:\\Users\\x\\AppData\\Roaming\\npm';
    expect(claudePlaces(win({ ...winEnv, Path: npmFolder }, `${npmFolder}\\claude.cmd`))).toEqual([WIN_NATIVE, WIN_NPM]);
  });

  it('win32: reads PATH as the lookup does: quotes stripped, relative entries left out', () => {
    const quoted = { ...winEnv, Path: `"${PREFIX}";npm` };
    expect(claudePlaces(win(quoted, PREFIX_CMD, 'C:\\repo\\npm\\claude.cmd'))).toEqual([WIN_NATIVE, PREFIX_EXE, WIN_NPM]);
  });
});

describe('checkClaude', () => {
  const okFiles = files('/a/claude');

  it('is missing when the path is not an executable file, and says which path', async () => {
    const run = fakeRun({});
    expect(await checkClaude('/nowhere/claude', run, okFiles)).toEqual({ state: 'missing', path: '/nowhere/claude' });
    expect(run.calls).toEqual([]);
  });

  it('is broken when the file prints no version', async () => {
    expect(await checkClaude('/a/claude', fakeRun({ '/a/claude': null }), okFiles)).toEqual({ state: 'broken', path: '/a/claude' });
  });

  it("is broken when the file prints something that isn't claude's line", async () => {
    expect(await checkClaude('/a/claude', fakeRun({ '/a/claude': 'v26.1.0\n' }), okFiles)).toEqual({ state: 'broken', path: '/a/claude' });
  });

  it('is too old below the minimum, and says its version', async () => {
    expect(await checkClaude('/a/claude', fakeRun({ '/a/claude': claudeOutput('2.1.294') }), okFiles)).toEqual({
      state: 'too-old',
      path: '/a/claude',
      version: '2.1.294',
    });
  });

  it('is found at the minimum and above', async () => {
    expect(await checkClaude('/a/claude', fakeRun({ '/a/claude': claudeOutput(MIN_CLAUDE_VERSION) }), okFiles)).toEqual({
      state: 'found',
      path: '/a/claude',
      version: MIN_CLAUDE_VERSION,
    });
    expect(await checkClaude('/a/claude', fakeRun({ '/a/claude': claudeOutput('2.1.319') }), okFiles)).toEqual({
      state: 'found',
      path: '/a/claude',
      version: '2.1.319',
    });
  });
});

describe('findClaude', () => {
  const current = claudeOutput('2.1.319');
  const old = claudeOutput('2.1.100');

  it('with fromEnv, looks only at that path, even when the saved one and PATH are good', async () => {
    const lookup = mac(mapPath, '/env/claude', '/saved/claude', '/usr/bin/claude', NATIVE);
    const run = fakeRun({ '/env/claude': current, '/saved/claude': current, '/usr/bin/claude': current, [NATIVE]: current });
    expect(await findClaude({ fromEnv: '/env/claude', saved: ['/saved/claude'], lookup, run })).toEqual({
      state: 'found',
      path: '/env/claude',
      version: '2.1.319',
    });
    expect(run.calls).toEqual(['/env/claude']);
  });

  it('with fromEnv, a failure at that path is the answer, and nothing else is tried', async () => {
    const lookup = mac(mapPath, '/saved/claude', NATIVE);
    const run = fakeRun({ '/saved/claude': current, [NATIVE]: current });
    expect(await findClaude({ fromEnv: '/env/claude', saved: ['/saved/claude'], lookup, run })).toEqual({
      state: 'missing',
      path: '/env/claude',
    });
    expect(run.calls).toEqual([]);
  });

  it("with a relative fromEnv, checks and gives the absolute path sessions will run (from Mainframe's folder, once)", async () => {
    const lookup = mac(mapPath, '/claude-code/dist/claude');
    const run = fakeRun({ '/claude-code/dist/claude': current });
    expect(await findClaude({ fromEnv: '../claude-code/dist/claude', lookup, run })).toEqual({
      state: 'found',
      path: '/claude-code/dist/claude',
      version: '2.1.319',
    });
    expect(run.calls).toEqual(['/claude-code/dist/claude']);
  });

  it('with a bare fromEnv, looks the name up on PATH, as sessions do, and gives where it is', async () => {
    const lookup = mac(mapPath, '/usr/bin/claude-dev');
    const run = fakeRun({ '/usr/bin/claude-dev': current });
    expect(await findClaude({ fromEnv: 'claude-dev', lookup, run })).toEqual({
      state: 'found',
      path: '/usr/bin/claude-dev',
      version: '2.1.319',
    });
  });

  it("with a bare fromEnv, a file of that name in Mainframe's own folder is not run: only PATH is searched", async () => {
    const lookup = mac(mapPath, '/repo/claude-dev');
    const run = fakeRun({ '/repo/claude-dev': current });
    expect(await findClaude({ fromEnv: 'claude-dev', lookup, run })).toEqual({ state: 'missing', path: 'claude-dev' });
    expect(run.calls).toEqual([]);
  });

  it('win32: a bare fromEnv is looked up on PATH with its .exe', async () => {
    const lookup = win(winEnv, 'C:\\bin\\claude-dev.exe');
    const run = fakeRun({ 'C:\\bin\\claude-dev.exe': current });
    expect(await findClaude({ fromEnv: 'claude-dev', lookup, run })).toEqual({
      state: 'found',
      path: 'C:\\bin\\claude-dev.exe',
      version: '2.1.319',
    });
  });

  it('tries the saved paths in order, before the places', async () => {
    const lookup = mac(mapPath, '/first/claude', '/second/claude', '/usr/bin/claude', NATIVE);
    const run = fakeRun({ '/first/claude': null, '/second/claude': current, '/usr/bin/claude': current, [NATIVE]: current });
    expect(await findClaude({ saved: ['/first/claude', '/second/claude'], lookup, run })).toEqual({
      state: 'found',
      path: '/second/claude',
      version: '2.1.319',
    });
    expect(run.calls).toEqual(['/first/claude', '/second/claude']);
  });

  it('a saved path that is gone falls through to the native folder', async () => {
    const lookup = mac(mapPath, NATIVE);
    const run = fakeRun({ [NATIVE]: current });
    expect(await findClaude({ saved: ['/gone/claude'], lookup, run })).toEqual({ state: 'found', path: NATIVE, version: '2.1.319' });
  });

  // Common install folders that an app started from the Dock or a launcher may not have on PATH.
  it.each([
    ['Homebrew on Apple silicon', mac, mapPath, '/opt/homebrew/bin/claude'],
    ['Homebrew on an Intel Mac', mac, mapPath, '/usr/local/bin/claude'],
    ['Homebrew on Linux', linux, { PATH: '/usr/bin', HOME: '/home/x' }, '/home/linuxbrew/.linuxbrew/bin/claude'],
    ['WinGet', win, { Path: 'C:\\bin', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, WIN_WINGET],
  ])('finds the claude %s installs, though PATH does not name its folder', async (_, lookupOn, env, path) => {
    const run = fakeRun({ [path]: current });
    expect(await findClaude({ lookup: lookupOn(env, path), run })).toEqual({ state: 'found', path, version: '2.1.319' });
  });

  it("an old claude on PATH does not hide a current one in the native folder", async () => {
    const lookup = mac(mapPath, '/usr/bin/claude', NATIVE);
    const run = fakeRun({ '/usr/bin/claude': old, [NATIVE]: current });
    expect(await findClaude({ lookup, run })).toEqual({ state: 'found', path: NATIVE, version: '2.1.319' });
  });

  it("win32: npm's placeholder that doesn't run is broken, and its path is given", async () => {
    const lookup = win(winEnv, WIN_NPM);
    const run = fakeRun({ [WIN_NPM]: null });
    expect(await findClaude({ lookup, run })).toEqual({ state: 'broken', path: WIN_NPM });
  });

  it("win32: finds the real claude.exe behind a claude.cmd in a custom npm prefix, and never runs the .cmd", async () => {
    const lookup = win(prefixEnv, PREFIX_CMD, PREFIX_EXE);
    const run = fakeRun({ [PREFIX_EXE]: current });
    expect(await findClaude({ lookup, run })).toEqual({ state: 'found', path: PREFIX_EXE, version: '2.1.319' });
    expect(run.calls).toEqual([PREFIX_EXE]);
  });

  it("win32: a claude.cmd with only npm's placeholder behind it is broken, and the placeholder's path is given", async () => {
    const lookup = win(prefixEnv, PREFIX_CMD, PREFIX_EXE);
    expect(await findClaude({ lookup, run: fakeRun({ [PREFIX_EXE]: null }) })).toEqual({ state: 'broken', path: PREFIX_EXE });
  });

  it('with several failures, too old is more useful than broken, and broken than missing', async () => {
    const lookup = mac(mapPath, '/usr/bin/claude', NATIVE);
    expect(await findClaude({ saved: ['/gone/claude'], lookup, run: fakeRun({ '/usr/bin/claude': null, [NATIVE]: old }) })).toEqual({
      state: 'too-old',
      path: NATIVE,
      version: '2.1.100',
    });
    expect(await findClaude({ saved: ['/gone/claude'], lookup, run: fakeRun({ '/usr/bin/claude': null, [NATIVE]: null }) })).toEqual({
      state: 'broken',
      path: '/usr/bin/claude',
    });
  });

  it('with nothing anywhere, is missing and carries no path', async () => {
    const run = fakeRun({});
    expect(await findClaude({ saved: ['/gone/claude'], lookup: mac(mapPath), run })).toStrictEqual({ state: 'missing' });
    expect(run.calls).toEqual([]);
  });

  it('a saved path that is also on PATH is run once', async () => {
    const lookup = mac(mapPath, '/usr/bin/claude');
    const run = fakeRun({ '/usr/bin/claude': old });
    await findClaude({ saved: ['/usr/bin/claude'], lookup, run });
    expect(run.calls).toEqual(['/usr/bin/claude']);
  });
});

it('lists its aliases and effort levels', async () => {
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  await expect(claudeAgent.taskModels({ bin: 'claude', dataDir: '/data', env: {} })).resolves.toEqual({
    models: [
      { id: 'fable', name: 'Fable', efforts },
      { id: 'opus', name: 'Opus', efforts },
      { id: 'sonnet', name: 'Sonnet', efforts },
      { id: 'haiku', name: 'Haiku', efforts },
    ],
    defaultEfforts: efforts,
  });
});
