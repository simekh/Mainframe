import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from './adapters';
import { statusLineCommand } from './claudeStatusLine';

const U = '0b7e8a52-2f4c-4f7e-9a51-6d2c3c1b9e10';

/** A user's config folder, a project and a task folder, all under a path with a space, holding `files` (relative to it). */
function setup(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mainframe status line '));
  const projectDir = join(root, 'project');
  mkdirSync(join(projectDir, '.claude'), { recursive: true });
  mkdirSync(join(root, 'config'));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return { projectDir, taskDir: join(root, 'task'), env: { CLAUDE_CONFIG_DIR: join(root, 'config') } };
}

/** The settings a Claude task started in `s` runs with. */
function taskSettings(s: ReturnType<typeof setup>) {
  ADAPTERS.claude.taskStart({ bin: 'claude', nodeBin: process.execPath, slug: 's', name: 'p-s', sessionId: U, prompt: 'P', ...s });
  return JSON.parse(readFileSync(join(s.taskDir, 'settings.json'), 'utf8'));
}

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

describe("Mainframe's status line", () => {
  // Claude Code runs it through a shell: sh here; Git Bash or PowerShell on Windows, whose form statusLineCommand's test checks.
  it.skipIf(process.platform === 'win32')("a Claude task gets it when the user has none, and it prints the session's figures", () => {
    const { statusLine } = taskSettings(setup());
    expect(statusLine).toMatchObject({ type: 'command', refreshInterval: 60 });
    const input = {
      model: { display_name: 'Opus 5.5' },
      effort: { level: 'high' },
      context_window: { total_input_tokens: 152300, used_percentage: 38 },
      prompt_cache: { warm: true, expires_at: Math.floor(Date.now() / 1000) + 42 * 60 + 30 },
      rate_limits: { seven_day: { used_percentage: 41 } },
    };
    const out = execFileSync('/bin/sh', ['-c', statusLine.command], { input: JSON.stringify(input), encoding: 'utf8' });
    expect(plain(out)).toBe('█████░░░░░░░ 152/400K │ Opus 5.5 │ high │ cache 42m │ 7d 41%');
  });

  it('the manager gets it too', async () => {
    const s = setup();
    const dir = join(s.projectDir, '..', 'manager');
    await ADAPTERS.claude.managerLaunch({
      bin: 'claude', nodeBin: process.execPath, env: s.env, dir, projectDir: s.projectDir, name: 'p-manager',
      mcp: { url: 'http://x', token: 't' }, rolePrompt: 'ROLE', chat: U, resume: false, setting: {},
    });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).statusLine).toBeDefined();
  });

  // `--settings` outranks all three, so Mainframe's would hide the user's own.
  it.each([
    ["the user's settings", { 'config/settings.json': '{"statusLine":{"type":"command","command":"mine"}}' }],
    ["the project's settings", { 'project/.claude/settings.json': '{"statusLine":{"type":"command","command":"ours"}}' }],
    ["the project's local settings", { 'project/.claude/settings.local.json': '{"statusLine":{"type":"command","command":"mine"}}' }],
    ['a settings file that is not JSON, as it may hold one', { 'config/settings.json': '{"statusLine": {' }],
  ])('is left out when %s set one', (_, files) => {
    const s = setup(files);
    expect(taskSettings(s).statusLine).toBeUndefined();
    expect(existsSync(join(s.taskDir, 'statusline.cjs'))).toBe(false);
  });

  it('is added when the settings files that are there set none', () => {
    const s = setup({ 'config/settings.json': '{"model":"opus"}', 'project/.claude/settings.json': '{}' });
    expect(taskSettings(s).statusLine).toBeDefined();
  });

  it("is left out, and the task still starts, when its script can't be written", () => {
    const s = setup();
    mkdirSync(join(s.taskDir, 'statusline.cjs'), { recursive: true });
    expect(taskSettings(s).statusLine).toBeUndefined();
  });

  it.each([
    // Git Bash eats backslashes; single quotes are literal in Git Bash and in PowerShell alike.
    ['win32', 'C:\\Users\\Jo Doe\\AppData\\Roaming\\mainframe\\tasks\\t1\\statusline.cjs', "node 'C:/Users/Jo Doe/AppData/Roaming/mainframe/tasks/t1/statusline.cjs'"],
    // Git Bash and PowerShell escape a quote differently, and Claude Code picks the shell: none fits both.
    ['win32', "C:\\Users\\O'Neil\\statusline.cjs", null],
  ] as const)("%s: a script at %s runs as %s, with the node on PATH", (platform, path, command) => {
    expect(statusLineCommand(path, platform)).toBe(command);
  });
});
