import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeNaming } from './claudeSync';
import type { Run } from './codexInstructions';
import { makeCodexNaming } from './codexSync';
import { makeOpencodeNaming } from './opencodeSync';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'mainframe-naming-'));
  dirs.push(d);
  return d;
};
const env = { HOME: '/home/x' };

describe("Claude Code's naming run", () => {
  it('runs haiku with no tools, no connectors and no hooks, in its own folder', () => {
    const dir = tempDir();
    const spec = claudeNaming.prepare({ bin: '/bin/claude', dir, env, setting: {} });
    const settings = join(dir, 'naming-settings.json');
    expect(spec).toEqual({
      argv: ['/bin/claude', '-p', '--model', 'haiku', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--settings', settings, '--output-format', 'json', '--max-budget-usd', '0.25'],
      cwd: dir,
      env,
    });
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ disableAllHooks: true });
  });

  it('reads the name from the result', () => {
    expect(claudeNaming.readAnswer(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Fix login' }))).toBe('Fix login');
  });

  it.each([
    ['an error', JSON.stringify({ subtype: 'success', is_error: true, result: 'Credit balance is too low' })],
    ['no result', JSON.stringify({ subtype: 'success', is_error: false })],
    ['not JSON', 'oops'],
  ])('has no name from %s', (_what, stdout) => {
    expect(() => claudeNaming.readAnswer(stdout)).toThrow();
  });
});

describe("Codex's naming run", () => {
  const jsonl = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join('\n');

  it('runs at low effort with its tools and every MCP server off, outside any repo', async () => {
    const run = vi.fn<Run>().mockResolvedValue('[{"name":"trk"},{"name":"docs"}]');
    const spec = await makeCodexNaming({ run }).prepare({ bin: '/bin/codex', dir: '/data/naming', env, setting: {} });
    expect(spec).toEqual({
      argv: [
        '/bin/codex', 'exec', '--json', '--ephemeral', '-s', 'read-only', '--skip-git-repo-check', '-C', '/data/naming',
        '-c', 'features.shell_tool=false', '-c', 'web_search="disabled"', '-c', 'agents.enabled=false', '-c', 'features.apps=false',
        '-c', 'features.goals=false', '-c', 'model_reasoning_effort="low"',
        '-c', 'mcp_servers.trk.enabled=false', '-c', 'mcp_servers.docs.enabled=false',
        '-',
      ],
      cwd: '/data/naming',
      env,
    });
    expect(run).toHaveBeenCalledWith(['/bin/codex', 'mcp', 'list', '--json'], { cwd: '/data/naming', env });
  });

  it('reads the name from the last agent message, and none from a failed turn', () => {
    const message = (text: string) => ({ type: 'item.completed', item: { type: 'agent_message', text } });
    const naming = makeCodexNaming({ run: vi.fn<Run>() });
    expect(naming.readAnswer(jsonl(message('Draft'), message('Fix login'), { type: 'turn.completed' }))).toBe('Fix login');
    expect(() => naming.readAnswer(jsonl({ type: 'turn.failed', error: { message: 'quota' } }))).toThrow('quota');
  });
});

describe("OpenCode's naming run", () => {
  const ev = (type: string, data: object) => JSON.stringify({ type, timestamp: 1, sessionID: 'ses_1', ...data });
  const naming = makeOpencodeNaming({ run: vi.fn() });

  it('runs on the sync model with every tool denied and no project config, and not without one', async () => {
    const dir = tempDir();
    expect(await naming.prepare({ bin: '/bin/opencode', dir, env, setting: {} })).toBeNull();
    const spec = await naming.prepare({ bin: '/bin/opencode', dir, env, setting: { syncModel: 'cheap/mini' } });
    expect(spec?.argv).toEqual(['/bin/opencode', 'run', '--standalone', '--format', 'json', '--agent', 'mainframe-name', '--title', 'name', '--archived', '-m', 'cheap/mini']);
    expect(spec?.cwd).toBe(dir);
    expect(spec?.env).toMatchObject({ HOME: '/home/x', PWD: dir, OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1' });
    const config = JSON.parse(spec!.env.OPENCODE_CONFIG_CONTENT);
    expect(config.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }]);
    expect(config.agents['mainframe-name']).toMatchObject({ mode: 'primary', permissions: config.permissions });
  });

  it('reads the name from the message that stopped, and none from an error', () => {
    const text = (messageID: string, t: string) => ev('text', { part: { messageID, type: 'text', text: t } });
    const stop = (messageID: string) => ev('step_finish', { part: { messageID, type: 'step-finish', reason: 'stop' } });
    expect(naming.readAnswer([text('m1', 'Fix '), text('m1', 'login'), stop('m1')].join('\n'))).toBe('Fix login');
    expect(() => naming.readAnswer(ev('error', { error: { message: 'no model' } }))).toThrow('no model');
  });
});
