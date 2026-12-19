import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GIT_SETTINGS_DEFAULT, TERMINAL_TEXT_DEFAULT, type AgentName, type ProgramCheck, type SettingsView, type TerminalFont, type TerminalText } from '../../shared/types';
import { ADAPTERS } from '../agents/adapters';
import { NODE_NEEDED } from '../agents/claude';
import type { runOpencode } from '../agents/opencode';
import { AgentsInUse } from './agentsInUse';
import { readSettings, type AppSettings } from './settings';

const C = '/bin/claude';
const O = '/bin/opencode';
const found = (path: string): ProgramCheck => ({ state: 'found', path, version: '9.9.9' });
const missing: ProgramCheck = { state: 'missing' };
const both = { claude: found(C), opencode: found(O), codex: missing };

/** The files on this computer, each with what it prints for `--version`. */
const programs: Record<string, string> = {
  '/new/claude': '2.1.319 (Claude Code)\n',
  '/old/claude': '2.0.1 (Claude Code)\n',
};
const deps = {
  run: async (file: string) => programs[file] ?? null,
  lookup: { env: {}, cwd: '/', platform: 'darwin' as const, files: { isExecutableFile: (path: string) => path in programs } },
  nodeBin: '/bin/node' as string | null,
  env: { HOME: '/h' },
};

const agents = (settings: AppSettings, checks: Record<AgentName, ProgramCheck>) =>
  new AgentsInUse({ dataDir: '/data', settings, checks, envBins: {}, ...deps, onChange: () => {} });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** An AgentsInUse on a data folder of its own, with what it saved (null for nothing) and the views it sent. */
function onDisk(
  settings: AppSettings,
  checks: Record<AgentName, ProgramCheck>,
  more: { nodeBin?: string | null; envBins?: Partial<Record<AgentName, string>>; runOpencode?: typeof runOpencode } = {},
) {
  const dataDir = mkdtempSync(join(tmpdir(), 'mainframe-agents-'));
  dirs.push(dataDir);
  const sent: SettingsView[] = [];
  const a = new AgentsInUse({ dataDir, settings, checks, envBins: {}, ...deps, ...more, onChange: (view) => sent.push(view) });
  const saved = () => (existsSync(join(dataDir, 'settings.json')) ? readSettings(dataDir, () => {}) : null);
  return { a, dataDir, sent, saved };
}

describe('AgentsInUse', () => {
  it("without node Claude Code doesn't work this run: it drops out of ticked(), and the default falls back", () => {
    const ticked = { defaultAgent: 'claude' as const, agents: { claude: { enabled: true }, opencode: { enabled: true } } };
    const { a } = onDisk(ticked, both, { nodeBin: null });
    expect(a.ticked()).toEqual(['opencode']);
    expect(a.defaultAgent()).toBe('opencode');
    expect(a.inUse().adapter).toBe(ADAPTERS.opencode);
    // Ticked only by being found, as with nothing saved.
    expect(onDisk({}, both, { nodeBin: null }).a.ticked()).toEqual(['opencode']);
  });

  it('without node and no other ticked agent that works, it refuses to start with NODE_NEEDED', () => {
    expect(() => onDisk({ agents: { claude: { enabled: true }, opencode: { enabled: false } } }, both, { nodeBin: null })).toThrow(NODE_NEEDED);
    expect(() => onDisk({}, { claude: found(C), opencode: missing, codex: missing }, { nodeBin: null })).toThrow(NODE_NEEDED);
  });

  it('ticked() leaves out an agent that is not found', () => {
    const a = agents({ agents: { claude: { enabled: true }, opencode: { enabled: true } } }, { claude: missing, opencode: found(O), codex: missing });
    expect(a.ticked()).toEqual(['opencode']);
  });

  it('bin() is the found path, ticked or not, and null otherwise', () => {
    const a = agents({ agents: { opencode: { enabled: false } } }, { claude: found(C), opencode: found(O), codex: missing });
    expect(a.ticked()).toEqual(['claude']);
    expect(a.bin('claude')).toBe(C);
    expect(a.bin('opencode')).toBe(O);
    expect(agents({}, { claude: found(C), opencode: missing, codex: missing }).bin('opencode')).toBeNull();
  });

  it('inUse() is the default agent with its adapter, path and setting', () => {
    const setting = { enabled: true, syncModel: 'm' };
    const a = agents({ defaultAgent: 'opencode', agents: { opencode: setting } }, { claude: found(C), opencode: found(O), codex: missing });
    expect(a.inUse()).toEqual({ adapter: ADAPTERS.opencode, bin: O, setting });
    expect(agents({}, { claude: found(C), opencode: missing, codex: missing }).inUse()).toEqual({ adapter: ADAPTERS.claude, bin: C, setting: {} });
  });

  it('Settings shows the default terminal text until one is saved', () => {
    expect(onDisk({}, both).a.view().terminalText).toEqual(TERMINAL_TEXT_DEFAULT);
  });

  it.each([
    ['the size keeps the line height and the font', { fontSize: 16 }, { fontSize: 16, lineHeight: 1.5, font: 'jetbrains-mono' }],
    ['the font keeps the size and the line height', { font: 'intel-one-mono' as const }, { fontSize: 13, lineHeight: 1.5, font: 'intel-one-mono' }],
  ])('saving %s, and tells the page', (_case, patch: Partial<TerminalText>, saved) => {
    const h = onDisk({}, both);
    h.a.setTerminalText(patch);
    expect(h.saved()?.terminalText).toEqual(saved);
    expect(h.sent.at(-1)?.terminalText).toEqual(saved);
  });

  it.each([
    [{ fontSize: 9 }, 'Terminal text size must be 10 to 20 px'],
    [{ fontSize: 21 }, 'Terminal text size must be 10 to 20 px'],
    [{ lineHeight: 1.7 }, 'Line height must be 1.0 to 1.6'],
    [{ fontSize: 13.5 }, 'Terminal text size must be 10 to 20 px'],
    [{ font: 'comic-sans' as TerminalFont }, 'Unknown terminal font'],
  ])('%o is refused, and nothing is saved', (patch: Partial<TerminalText>, message) => {
    const h = onDisk({}, both);
    expect(() => h.a.setTerminalText(patch)).toThrow(message);
    expect(h.saved()).toBeNull();
  });

  it('a saved text outside the limits shows as the default, and either stepper repairs it', () => {
    for (const terminalText of [{ fontSize: 99, lineHeight: 1, font: 'jetbrains-mono' as const }, { fontSize: 13, lineHeight: 0.2, font: 'jetbrains-mono' as const }]) {
      const h = onDisk({ terminalText }, both);
      expect(h.a.view().terminalText).toEqual(TERMINAL_TEXT_DEFAULT);
      h.a.setTerminalText({ lineHeight: 1.2 });
      expect(h.saved()?.terminalText).toEqual({ fontSize: 13, lineHeight: 1.2, font: 'jetbrains-mono' });
    }
  });

  it.each([
    [{}, true],
    [{ notify: false }, false],
    [{ notify: true }, true],
  ])('with %j saved, notifications are on: %s', (saved, on) => {
    const { a } = onDisk(saved, both);
    expect(a.view().notify).toBe(on);
    expect(a.notifyOn()).toBe(on);
  });

  it('Settings shows the git defaults until one is saved, and a saved change is kept and sent', () => {
    const { a, sent, saved } = onDisk({}, both);
    expect(a.view().git).toEqual(GIT_SETTINGS_DEFAULT);
    a.setGit({ buttons: true, editor: 'ed {file}' });
    expect(saved()?.git).toEqual({ buttons: true, editor: 'ed {file}' });
    expect(sent.at(-1)!.git).toEqual({ ...GIT_SETTINGS_DEFAULT, buttons: true, editor: 'ed {file}' });
  });

  it.each([['a line break', 'ed\n{file}'], ['a carriage return', 'ed\r{file}']])('setGit refuses an editor command with %s', (_n, editor) => {
    const { a, saved } = onDisk({}, both);
    expect(() => a.setGit({ editor })).toThrow('The editor command must be one line');
    expect(saved()).toBeNull();
  });

  it('setGit keeps an editor command with a tab between its words', () => {
    const { a, saved } = onDisk({}, both);
    a.setGit({ editor: 'ed\t{file}' });
    expect(saved()?.git).toEqual({ editor: 'ed\t{file}' });
  });

  it('Settings shows Ember until a theme is saved, and a saved theme is kept and sent', () => {
    const h = onDisk({}, both);
    expect(h.a.view().theme).toBe('ember');
    h.a.setTheme('midnight');
    expect(h.saved()?.theme).toBe('midnight');
    expect(h.sent.at(-1)?.theme).toBe('midnight');
  });

  it('turning notifications off saves it and tells the page', () => {
    const h = onDisk({}, both);
    h.a.setNotify(false);
    expect(h.saved()?.notify).toBe(false);
    expect(h.sent.at(-1)?.notify).toBe(false);
    expect(h.a.notifyOn()).toBe(false);
  });

  it('saveAgentSetting writes settings.json and inUse() sees it', () => {
    const h = onDisk({ defaultAgent: 'opencode', agents: { opencode: { enabled: true, syncModel: 'p/old' } }, welcomeSeen: true }, both);
    h.a.saveAgentSetting('opencode', { syncModel: 'p/new' });
    const setting = { enabled: true, syncModel: 'p/new' };
    expect(h.a.inUse().setting).toEqual(setting);
    expect(h.saved()).toEqual({ defaultAgent: 'opencode', agents: { opencode: setting }, welcomeSeen: true });
  });

  it("setTicked refuses an agent that doesn't work, the saved default and the last tick, and Claude Code without Node", () => {
    const notFound = onDisk({ defaultAgent: 'opencode' }, { claude: missing, opencode: found(O), codex: missing });
    expect(() => notFound.a.setTicked('claude', true)).toThrow("Claude Code doesn't work, so it can't be ticked");

    const savedDefault = onDisk({ defaultAgent: 'claude' }, both);
    expect(() => savedDefault.a.setTicked('claude', false)).toThrow('Make another agent the default first');

    // Claude Code is the saved default but missing, so OpenCode, which stands in, is the last one that works.
    const last = onDisk({ defaultAgent: 'claude', agents: { claude: { enabled: true } } }, { claude: missing, opencode: found(O), codex: missing });
    expect(() => last.a.setTicked('opencode', false)).toThrow('At least one agent must stay ticked');

    const noNode = onDisk({ defaultAgent: 'opencode', agents: { claude: { enabled: false } } }, both, { nodeBin: null });
    expect(() => noNode.a.setTicked('claude', true)).toThrow(NODE_NEEDED);

    for (const h of [notFound, savedDefault, last, noNode]) {
      expect(h.saved()).toBeNull();
      expect(h.sent).toEqual([]);
    }
  });

  it("unticking a ticked agent that isn't the default saves enabled false; ticking it back saves true", () => {
    const h = onDisk({ defaultAgent: 'claude', agents: { opencode: { enabled: true, syncModel: 'p/m' } } }, both);
    h.a.setTicked('opencode', false);
    expect(h.saved()?.agents?.opencode).toEqual({ enabled: false, syncModel: 'p/m' });
    expect(h.a.ticked()).toEqual(['claude']);
    expect(h.sent.at(-1)?.agents.opencode.ticked).toBe(false);

    h.a.setTicked('opencode', true);
    expect(h.saved()?.agents?.opencode).toEqual({ enabled: true, syncModel: 'p/m' });
    expect(h.a.ticked()).toEqual(['claude', 'opencode']);
    expect(h.sent).toHaveLength(2);
  });

  it('setDefault saves the default and runDefault follows', () => {
    const h = onDisk({ defaultAgent: 'claude', agents: { opencode: { syncModel: 'p/m' } } }, both);
    h.a.setDefault('opencode');
    expect(h.saved()).toEqual({ defaultAgent: 'opencode', agents: { opencode: { syncModel: 'p/m' } } });
    expect(h.a.defaultAgent()).toBe('opencode');
    expect(h.a.inUse().adapter).toBe(ADAPTERS.opencode);
    expect(h.sent.at(-1)).toMatchObject({ defaultAgent: 'opencode', runDefault: 'opencode' });

    const unticked = onDisk({ defaultAgent: 'claude', agents: { opencode: { enabled: false } } }, both);
    expect(() => unticked.a.setDefault('opencode')).toThrow('OpenCode must be ticked and work to be the default');
    const notFound = onDisk({ defaultAgent: 'opencode' }, { claude: missing, opencode: found(O), codex: missing });
    expect(() => notFound.a.setDefault('claude')).toThrow('Claude Code must be ticked and work to be the default');
    expect(unticked.saved()).toBeNull();
    expect(notFound.saved()).toBeNull();
  });

  it('find saves the path of a file that works and its new check, and leaves a bad file unsaved', async () => {
    const h = onDisk({ defaultAgent: 'claude', agents: { opencode: { syncModel: 'p/m' } } }, both);
    await expect(h.a.find('claude', '/old/claude')).rejects.toThrow('/old/claude is v2.0.1');
    await expect(h.a.find('claude', '/nowhere/claude')).rejects.toThrow("/nowhere/claude isn't a program Mainframe can run");
    expect(h.saved()).toBeNull();
    expect(h.a.bin('claude')).toBe(C);

    await h.a.find('claude', '/new/claude');
    expect(h.saved()?.agents).toEqual({ claude: { bin: '/new/claude' }, opencode: { syncModel: 'p/m' } });
    expect(h.a.bin('claude')).toBe('/new/claude');
    expect(h.sent.at(-1)?.agents.claude.check).toEqual({ state: 'found', path: '/new/claude', version: '2.1.319' });

    // While its env var names it, the new check is used but no path is saved.
    const env = onDisk({ defaultAgent: 'claude' }, both, { envBins: { claude: C } });
    await env.a.find('claude', '/new/claude');
    expect(env.a.bin('claude')).toBe('/new/claude');
    expect(env.saved()?.agents?.claude?.bin).toBeUndefined();
  });

  it('view lists every agent with its checks, ticks and options', () => {
    const settings: AppSettings = {
      defaultAgent: 'claude',
      agents: { claude: { enabled: true, bin: C }, opencode: { enabled: true, managerAgent: 'plan', syncModel: 'p/m' } },
    };
    const a = new AgentsInUse({ dataDir: '/data', settings, checks: { claude: missing, opencode: found(O), codex: missing }, envBins: { opencode: O }, ...deps, onChange: () => {} });
    expect(a.view()).toEqual({
      agents: {
        claude: { check: missing, fromEnv: false, ticked: true },
        opencode: { check: found(O), fromEnv: true, ticked: true, managerAgent: 'plan', syncModel: 'p/m' },
        codex: { check: missing, fromEnv: false, ticked: false },
      },
      defaultAgent: 'claude',
      runDefault: 'opencode',
      terminalText: TERMINAL_TEXT_DEFAULT,
      notify: true,
      theme: 'ember',
      git: GIT_SETTINGS_DEFAULT,
    });
  });

  it('saveAgentSetting with null deletes the key, and a saved syncModel survives tick and default changes', () => {
    const h = onDisk({ defaultAgent: 'claude', agents: { opencode: { managerAgent: 'plan' } } }, both);
    h.a.saveAgentSetting('opencode', { syncModel: 'p/m' });
    h.a.saveAgentSetting('opencode', { managerAgent: null });
    expect(h.saved()?.agents?.opencode).toEqual({ syncModel: 'p/m' });
    h.a.setDefault('opencode');
    h.a.setTicked('claude', false);
    expect(h.saved()?.agents?.opencode).toEqual({ syncModel: 'p/m' });
    expect(h.sent).toHaveLength(4);
  });

  it('opencodeChoices keeps no secrets', async () => {
    // The fixtures of opencode.test.ts and opencodeSync.test.ts, each with its secret.
    const agentList = JSON.stringify({
      data: [
        { id: 'build', mode: 'primary', hidden: false, request: { headers: { Authorization: 'Bearer SECRET-1' } } },
        { id: 'plan', mode: 'all', hidden: false },
        { id: 'general', mode: 'subagent', hidden: false },
        { id: 'title', mode: 'primary', hidden: true },
      ],
    });
    const cost = (input: number, output: number) => ({ input, output, cache: { read: 0, write: 0 } });
    const modelList = JSON.stringify({
      data: [
        { id: 'dear', providerID: 'prov', name: 'Model dear', status: 'active', enabled: true, cost: [cost(2.4, 12)] },
        {
          id: 'cheap', providerID: 'prov', name: 'Model cheap', status: 'beta', cost: [cost(0.11, 0.55)],
          settings: { apiKey: 'sk-SECRET-2' }, headers: { Authorization: 'Bearer sk-SECRET-2' },
        },
        { id: 'unknown', providerID: 'prov', name: 'Model unknown', status: 'active', cost: [] },
      ],
    });
    const run = vi.fn(async (argv: string[], _o: { cwd: string; env: Record<string, string> }) =>
      argv.includes('agent.list') ? agentList : modelList,
    );
    const h = onDisk({ defaultAgent: 'claude' }, both, { runOpencode: run });
    const lists = join(h.dataDir, 'opencode-lists');

    const choices = await h.a.opencodeChoices();

    expect(choices).toEqual({
      agents: [
        { id: 'build', isDefault: true },
        { id: 'plan', isDefault: false },
      ],
      models: [
        { id: 'prov/cheap', name: 'Model cheap', status: 'beta', price: { input: 0.11, output: 0.55 } },
        { id: 'prov/dear', name: 'Model dear', status: 'active', price: { input: 2.4, output: 12 } },
        { id: 'prov/unknown', name: 'Model unknown', status: 'active', price: null },
      ],
    });
    const json = JSON.stringify(choices);
    expect(json).not.toContain('SECRET-1');
    expect(json).not.toContain('sk-SECRET-2');
    // Both run OpenCode's binary in the lists' own folder, with the same environment but for PWD: the project's config
    // is off for the agents as it is for the models.
    expect(run).toHaveBeenCalledTimes(2);
    const envs = run.mock.calls.map(([argv, o]) => {
      expect(argv[0]).toBe(O);
      expect(o.cwd.startsWith(lists)).toBe(true);
      return { ...o.env, PWD: undefined };
    });
    expect(envs[0]).toEqual(envs[1]);
    expect(envs[0]).toMatchObject({ HOME: '/h' });
    expect(h.saved()).toBeNull();
  });

  it("an agent that isn't found has no model choices", async () => {
    await expect(agents({ defaultAgent: 'claude' }, both).taskModelChoices('codex')).rejects.toThrow("Codex doesn't work");
  });

  describe('codexClaudeMdNote', () => {
    const withCodex = (missed: boolean | null) => {
      const check = vi.fn(async () => missed === true);
      const a = new AgentsInUse({ dataDir: '/data', settings: {}, checks: { ...both, codex: missed === null ? missing : found('/bin/codex') }, envBins: {}, ...deps, env: { CODEX_HOME: '/c' }, onChange: () => {}, codexMissesClaudeMd: check });
      return { a, check };
    };

    it('is null, without running the check, when Codex is not found', async () => {
      const { a, check } = withCodex(null);
      await expect(a.codexClaudeMdNote('/p')).resolves.toBeNull();
      expect(check).not.toHaveBeenCalled();
    });

    it('names the config file when the check says CLAUDE.md is missed, and is null when not', async () => {
      const missed = withCodex(true);
      await expect(missed.a.codexClaudeMdNote('/p')).resolves.toMatch(/config\.toml$/);
      expect(missed.check).toHaveBeenCalledWith({ bin: '/bin/codex', projectDir: '/p', env: { CODEX_HOME: '/c' } });
      await expect(withCodex(false).a.codexClaudeMdNote('/p')).resolves.toBeNull();
    });

    it('builds the config path for the lookup platform, not the running one', async () => {
      const a = new AgentsInUse({ dataDir: '/data', settings: {}, checks: { ...both, codex: found('/bin/codex') }, envBins: {}, ...deps, lookup: { ...deps.lookup, platform: 'win32' as const }, env: { USERPROFILE: 'C:\\Users\\u' }, onChange: () => {}, codexMissesClaudeMd: async () => true });
      await expect(a.codexClaudeMdNote('/p')).resolves.toBe('C:\\Users\\u\\.codex\\config.toml');
    });
  });
});
