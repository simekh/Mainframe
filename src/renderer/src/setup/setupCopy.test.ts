import { describe, expect, it } from 'vitest';
import { MIN_CLAUDE_VERSION, MIN_CODEX_VERSION, MIN_OPENCODE_VERSION, type AgentChoice, type AgentName, type ProgramCheck, type SetupView } from '../../../shared/types';
import { agentStep, buttonLabel, checkLine, explanations, intro, someAgentWorks, type SetupButton } from './setupCopy';

const found = (path: string, version: string): ProgramCheck => ({ state: 'found', path, version });
const missing: ProgramCheck = { state: 'missing' };

interface Over extends Partial<Omit<SetupView, 'agents'>> {
  claude?: ProgramCheck;
  claudeFromEnv?: boolean;
  opencode?: ProgramCheck;
  opencodeFromEnv?: boolean;
  codex?: ProgramCheck;
  codexFromEnv?: boolean;
  /** With nothing saved an agent is ticked when it is found; this says otherwise. */
  ticked?: Partial<Record<'claude' | 'opencode' | 'codex', boolean>>;
}

/** A view where git and Claude Code are found and OpenCode is not; each test changes what it is about. */
const view = (over: Over = {}): SetupView => {
  const {
    claude = found('/home/me/.local/bin/claude', '2.1.319'),
    claudeFromEnv = false,
    opencode = missing,
    opencodeFromEnv = false,
    codex = missing,
    codexFromEnv = false,
    ticked = {},
    ...rest
  } = over;
  return {
    intro: 'welcome',
    git: found('/usr/bin/git', '2.56.0'),
    agents: {
      claude: { check: claude, fromEnv: claudeFromEnv, ticked: ticked.claude ?? claude.state === 'found' },
      opencode: { check: opencode, fromEnv: opencodeFromEnv, ticked: ticked.opencode ?? opencode.state === 'found' },
      codex: { check: codex, fromEnv: codexFromEnv, ticked: ticked.codex ?? codex.state === 'found' },
    },
    lookedAgain: false,
    ask: null,
    gitInstall: { kind: 'run' },
    gitInstalling: null,
    identity: null,
    ...rest,
  };
};

const blocks = (over: Over, platform: NodeJS.Platform = 'linux') => explanations(view(over), platform);
const buttonsOf = (over: Over) => blocks(over).map((b) => b.buttons);

const NEW_TERMINAL =
  'Just installed it? A program installed after Mainframe started is often invisible to it: close Mainframe, open a new terminal and run npm start again.';
const NONE = "I need a coding agent to run your tasks, Claude Code, OpenCode or Codex, and I couldn't use any of them.";
const ASK = "If it's installed somewhere else, point me to it.\nIf it isn't, install it and I'll look again.";
const CLAUDE_NOWHERE = "Hmm. I looked on your PATH and in ~/.local/bin, and Claude Code wasn't in either.";
const OPENCODE_NOWHERE = "I looked on your PATH and in ~/.opencode/bin, and OpenCode wasn't in either.";
const CODEX_NOWHERE = "I looked on your PATH and in ~/.local/bin, and Codex wasn't in either.";
const ALL_BUTTONS: SetupButton[] = ['find-claude', 'install-claude', 'find-opencode', 'install-opencode', 'find-codex', 'install-codex', 'look-again'];

describe('checkLine', () => {
  it.each<[string, 'git' | AgentName, ProgramCheck | 'looking', boolean, string]>([
    ['what a found git is', 'git', found('/usr/bin/git', '2.56.0'), false, 'found  git 2.56.0  ✓'],
    [
      'where a found agent is and which version, in full',
      'claude',
      found('C:\\Users\\me\\.local\\bin\\claude.exe', '2.1.319'),
      false,
      'found  C:\\Users\\me\\.local\\bin\\claude.exe · v2.1.319  ✓',
    ],
    ['a found agent in full while another works too', 'opencode', found('/home/me/.opencode/bin/opencode', '2.2.7'), true, 'found  /home/me/.opencode/bin/opencode · v2.2.7  ✓'],
    ['that it is looking while a new look runs', 'claude', 'looking', true, 'looking…'],
    ['that a program that is nowhere is not found', 'claude', missing, false, 'not found  ✗'],
    ['a file that was picked and is no program, with its path', 'claude', { state: 'missing', path: '/opt/claude' }, false, "/opt/claude isn't a program I can run  ✗"],
    ['an agent that is too old, with its path and version', 'claude', { state: 'too-old', path: '/opt/claude', version: '2.0.1' }, false, '/opt/claude · v2.0.1, too old  ✗'],
    ["a program that doesn't run, with its path", 'git', { state: 'broken', path: '/usr/bin/git' }, false, "/usr/bin/git doesn't run  ✗"],
    // Quiet while another agent works: no path and no ✗.
    ['a missing agent quietly while another works', 'claude', missing, true, 'not found'],
    ['a picked file quietly while another works', 'claude', { state: 'missing', path: '/opt/claude' }, true, 'not found'],
    ['a too old agent quietly while another works', 'opencode', { state: 'too-old', path: '/opt/opencode', version: '1.18.35' }, true, 'v1.18.35, too old'],
    ["an agent that doesn't run quietly while another works", 'opencode', { state: 'broken', path: '/opt/opencode' }, true, "doesn't run"],
  ])('says %s', (_case, name, check, quiet, want) => {
    expect(checkLine(name, check, quiet)).toBe(want);
  });
});

describe('intro', () => {
  it('names no agent in the welcome', () => {
    const text = intro(view({ intro: 'welcome' })).map((l) => l.text).join('\n');
    expect(text).toContain('coding agent sessions');
    expect(text).not.toContain('Claude Code');
  });

  it('is one line at any later start', () => {
    expect(intro(view({ intro: 'moved' }))).toEqual([
      { text: 'Something moved since last time, so I had another look around.', tone: 'strong' },
    ]);
  });
});

describe('buttonLabel', () => {
  it('names the file Mainframe looks for on Windows', () => {
    expect(buttonLabel('find-claude', 'win32')).toBe('Find claude.exe…');
    expect(buttonLabel('find-claude', 'darwin')).toBe('Find claude…');
    expect(buttonLabel('find-claude', 'linux')).toBe('Find claude…');
    expect(buttonLabel('find-opencode', 'win32')).toBe('Find opencode.exe…');
    expect(buttonLabel('find-opencode', 'darwin')).toBe('Find opencode…');
    expect(buttonLabel('find-codex', 'win32')).toBe('Find codex.exe…');
    expect(buttonLabel('find-codex', 'darwin')).toBe('Find codex…');
  });
});

describe('explanations', () => {
  it('has no block while everything is found and no project is asked for', () => {
    expect(blocks({})).toEqual([]);
  });

  it('asks which project to start with, once everything is found', () => {
    expect(blocks({ ask: { ticked: ['claude'], defaultAgent: 'claude' } })).toEqual([
      {
        check: 'project',
        lines: ['All here. Last thing: which project should we start with?', "Any folder: if it isn't a git repository yet, I'll offer to make it one. You can open more later."],
        buttons: ['choose-project'],
        tones: ['strong', 'hint'],
      },
    ]);
  });

  it('asks about the project only when nothing is missing', () => {
    expect(blocks({ ask: { ticked: ['claude'], defaultAgent: 'claude' }, git: missing }).map((b) => b.check)).toEqual(['git']);
  });

  it('has no agents block while one agent works', () => {
    expect(blocks({ claude: missing, opencode: found('/o', '2.2.7') })).toEqual([]);
    expect(blocks({ claude: { state: 'too-old', path: '/c', version: '2.0.1' } , opencode: found('/o', '2.2.7') })).toEqual([]);
  });

  describe('git', () => {
    const broken: ProgramCheck = { state: 'broken', path: '/usr/bin/git' };
    it.each<[string, Over, NodeJS.Platform, SetupButton[]]>([
      ['an installer to run', { git: missing }, 'darwin', ['install-git', 'git-download', 'look-again']],
      ["a Mac's git without Apple's tools", { git: broken }, 'darwin', ['install-git', 'git-download', 'look-again']],
      ["Apple's installer open, which may have been closed", { git: missing, gitInstalling: 'running' }, 'darwin', ['install-git', 'git-download', 'look-again']],
      ['winget running', { git: missing, gitInstalling: 'running' }, 'win32', ['git-download', 'look-again']],
      ['no winget', { git: missing, gitInstalling: 'no-winget' }, 'win32', ['git-download', 'look-again']],
      ['an install that failed', { git: missing, gitInstalling: { failed: 'No package found' } }, 'win32', ['install-git', 'git-download', 'look-again']],
      ["a package manager's command", { git: missing, gitInstall: { kind: 'command', command: 'sudo dnf install git' } }, 'linux', ['copy-git-command', 'git-download', 'look-again']],
      ['only the download page', { git: missing, gitInstall: { kind: 'link' } }, 'linux', ['git-download', 'look-again']],
    ])('offers its buttons for %s', (_what, over, platform, buttons) => {
      expect(blocks(over, platform).map((b) => b.buttons)).toEqual([buttons]);
    });

    it("gives a package manager's command to copy", () => {
      expect(blocks({ git: missing, gitInstall: { kind: 'command', command: 'sudo dnf install git' } })[0].command).toBe('sudo dnf install git');
    });
  });

  describe('no agent works', () => {
    it('gives one agents block: why, each agent in turn, and the buttons of each before Look again', () => {
      expect(blocks({ claude: missing })).toEqual([
        { check: 'agents', lines: [NONE, CLAUDE_NOWHERE, OPENCODE_NOWHERE, CODEX_NOWHERE, ASK], buttons: ALL_BUTTONS },
      ]);
    });

    it('on Windows: names the places looked in there', () => {
      expect(blocks({ claude: missing }, 'win32')[0].lines).toEqual([
        NONE,
        "Hmm. I looked on your PATH, in %USERPROFILE%\\.local\\bin and in npm's global folder, and Claude Code wasn't in any of them.",
        "I looked on your PATH and in %USERPROFILE%\\.opencode\\bin, and OpenCode wasn't in either.",
        "I looked on your PATH and in %LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin, and Codex wasn't in either.",
        ASK,
      ]);
    });

    it("after a file was picked that can't be run: says which file, in place of the places looked in", () => {
      expect(blocks({ claude: { state: 'missing', path: '/opt/claude' }, opencode: { state: 'missing', path: '/opt/opencode' }, codex: { state: 'missing', path: '/opt/codex' } })[0].lines).toEqual([
        NONE,
        "/opt/claude isn't a program I can run.",
        "/opt/opencode isn't a program I can run.",
        "/opt/codex isn't a program I can run.",
        ASK,
      ]);
    });

    it('too old: asks to update each, and asks nothing more when none is missing', () => {
      const result = blocks({
        claude: { state: 'too-old', path: '/opt/claude', version: '2.0.1' },
        opencode: { state: 'too-old', path: '/opt/opencode', version: '1.18.35' },
        codex: { state: 'too-old', path: '/opt/codex', version: '0.100.0' },
      });
      expect(result).toEqual([
        {
          check: 'agents',
          lines: [
            NONE,
            `This Claude Code is v2.0.1, and I need v${MIN_CLAUDE_VERSION} or newer. Run claude update in a terminal, then I'll look again.`,
            `This OpenCode is v1.18.35, and I need v${MIN_OPENCODE_VERSION} or newer. Run opencode upgrade in a terminal, then I'll look again.`,
            `This Codex is v0.100.0, and I need v${MIN_CODEX_VERSION} or newer. Run codex update in a terminal, then I'll look again.`,
          ],
          buttons: ALL_BUTTONS,
        },
      ]);
    });

    it("broken: says it didn't tell its version, and on Windows why an npm launcher doesn't work", () => {
      const broken = {
        claude: { state: 'broken', path: '/opt/claude' },
        opencode: { state: 'broken', path: '/opt/opencode' },
        codex: { state: 'broken', path: '/opt/codex' },
      } as const;
      expect(blocks(broken, 'darwin')[0].lines).toEqual([
        NONE,
        "/opt/claude is there, but it didn't tell me its version.",
        "/opt/opencode is there, but it didn't tell me its version.",
        "/opt/codex is there, but it didn't tell me its version.",
      ]);
      const npmLaunchers = { ...broken, claude: { state: 'broken', path: 'C:\\npm\\claude.cmd' }, codex: { state: 'broken', path: 'C:\\npm\\codex.cmd' } } as const;
      expect(blocks(npmLaunchers, 'win32')[0].lines).toEqual([
        NONE,
        "C:\\npm\\claude.cmd is there, but it didn't tell me its version.",
        "If Claude Code came from npm, its launcher can't run on its own; Anthropic's native installer gives me a claude.exe I can use.",
        "/opt/opencode is there, but it didn't tell me its version.",
        "C:\\npm\\codex.cmd is there, but it didn't tell me its version.",
        "If Codex came from npm, its launcher can't run on its own; Codex's own installer gives me a codex.exe I can use.",
      ]);
    });

    it("names an agent's env var, says why its file is no good, and leaves out its Find button", () => {
      const SET = "MAINFRAME_CLAUDE_BIN is set to /opt/claude, so that's the only place I look.";
      const CHANGE = 'Change it or unset it, then start Mainframe again.';
      const fromEnv = (claude: ProgramCheck) => blocks({ claudeFromEnv: true, claude })[0];
      expect(fromEnv({ state: 'missing', path: '/opt/claude' })).toEqual({
        check: 'agents',
        lines: [NONE, SET, "There's nothing there I can run.", CHANGE, OPENCODE_NOWHERE, CODEX_NOWHERE, ASK],
        buttons: ['install-claude', 'find-opencode', 'install-opencode', 'find-codex', 'install-codex', 'look-again'],
      });
      expect(fromEnv({ state: 'too-old', path: '/opt/claude', version: '2.0.1' }).lines.slice(1, 4)).toEqual([
        SET,
        `It's v2.0.1, and I need v${MIN_CLAUDE_VERSION} or newer.`,
        CHANGE,
      ]);
      expect(fromEnv({ state: 'broken', path: '/opt/claude' }).lines.slice(1, 4)).toEqual([SET, "It's there, but it didn't tell me its version.", CHANGE]);
      expect(
        blocks({ claude: missing, opencodeFromEnv: true, opencode: { state: 'missing', path: '/opt/opencode' } })[0].lines.slice(2, 5),
      ).toEqual(["MAINFRAME_OPENCODE_BIN is set to /opt/opencode, so that's the only place I look.", "There's nothing there I can run.", CHANGE]);
    });
  });

  describe('a found agent that is unticked does not count', () => {
    // A later start: only OpenCode was ticked, and it has moved; Claude Code is still installed.
    const moved: Over = { intro: 'moved', claude: found('/c', '2.1.319'), opencode: missing, ticked: { claude: false, opencode: true } };

    it('no agent works, so the failing one is not quiet', () => {
      expect(someAgentWorks(view(moved))).toBe(false);
      expect(someAgentWorks(view({ ...moved, ticked: { claude: true, opencode: true } }))).toBe(true);
    });

    it("gives the agents block for the agent that isn't found, with Use first for the one switched off, its buttons and Look again", () => {
      expect(blocks(moved)).toEqual([
        {
          check: 'agents',
          lines: [
            "I couldn't use the coding agent that's switched on. Claude Code is here, but it's switched off: I can use it instead.",
            OPENCODE_NOWHERE,
            CODEX_NOWHERE,
            ASK,
          ],
          buttons: ['use-claude', 'find-opencode', 'install-opencode', 'find-codex', 'install-codex', 'look-again'],
        },
      ]);
    });

    it('names every agent switched off, with a Use button for each', () => {
      const twoOff: Over = {
        claude: missing,
        opencode: found('/o', '2.2.7'),
        codex: found('/x', MIN_CODEX_VERSION),
        ticked: { claude: true, opencode: false, codex: false },
      };
      expect(blocks(twoOff)).toEqual([
        {
          check: 'agents',
          lines: [
            "I couldn't use the coding agent that's switched on. OpenCode and Codex are here, but switched off: I can use one of them instead.",
            CLAUDE_NOWHERE,
            ASK,
          ],
          buttons: ['use-opencode', 'use-codex', 'find-claude', 'install-claude', 'look-again'],
        },
      ]);
    });
  });

  describe('looked again', () => {
    it('adds the new-terminal hint after a git that is still missing, before the buttons', () => {
      expect(blocks({ lookedAgain: true, git: missing })).toEqual([
        {
          check: 'git',
          lines: [expect.stringContaining("I couldn't find git"), expect.any(String), expect.any(String), NEW_TERMINAL],
          buttons: ['install-git', 'git-download', 'look-again'],
        },
      ]);
    });

    it('adds it after agents that are still missing', () => {
      const [block] = blocks({ lookedAgain: true, claude: missing });
      expect(block.lines.at(-1)).toBe(NEW_TERMINAL);
      expect(block.buttons).toEqual(ALL_BUTTONS);
    });

    it('adds it once, to the last block, when git and the agents are missing', () => {
      const result = blocks({ lookedAgain: true, git: missing, claude: missing });
      expect(result.map((b) => b.check)).toEqual(['git', 'agents']);
      expect(result[0].lines).not.toContain(NEW_TERMINAL);
      expect(result[1].lines.at(-1)).toBe(NEW_TERMINAL);
    });

    it('puts it in the last block even when that block has agents that are only too old', () => {
      const result = blocks({
        lookedAgain: true,
        git: missing,
        claude: { state: 'too-old', path: '/opt/claude', version: '2.0.1' },
        opencode: { state: 'broken', path: '/opt/opencode' },
        codex: { state: 'too-old', path: '/opt/codex', version: '0.100.0' },
      });
      expect(result[0].lines).not.toContain(NEW_TERMINAL);
      expect(result[1].lines.at(-1)).toBe(NEW_TERMINAL);
    });

    it("is left out when nothing is missing: git that doesn't run, agents too old or broken", () => {
      expect(blocks({ lookedAgain: true, git: { state: 'broken', path: '/usr/bin/git' } })[0].lines).not.toContain(NEW_TERMINAL);
      const oldOrBroken = {
        claude: { state: 'too-old', path: '/p', version: '2.0.1' },
        opencode: { state: 'broken', path: '/q' },
        codex: { state: 'broken', path: '/r' },
      } as const;
      expect(blocks({ lookedAgain: true, ...oldOrBroken })[0].lines).not.toContain(NEW_TERMINAL);
    });

    it('is left out for agents from their env vars: a new terminal changes nothing there', () => {
      const [block] = blocks({
        lookedAgain: true,
        claudeFromEnv: true,
        claude: { state: 'missing', path: '/opt/claude' },
        opencodeFromEnv: true,
        opencode: { state: 'missing', path: '/opt/opencode' },
        codexFromEnv: true,
        codex: { state: 'missing', path: '/opt/codex' },
      });
      expect(block.lines).not.toContain(NEW_TERMINAL);
    });
  });

  describe('git and the agents both failing', () => {
    it("gives two blocks, git's first, with Look again only in the second", () => {
      expect(buttonsOf({ git: missing, claude: missing })).toEqual([['install-git', 'git-download'], ALL_BUTTONS]);
    });
  });
});

describe('agentStep', () => {
  const both: Over = { opencode: found('/home/me/.opencode/bin/opencode', '2.2.7') };
  const step = (over: Over, choice: AgentChoice) => agentStep(view(over), choice);

  it('gives a row per agent, ticked as the choice says, with its version', () => {
    expect(step(both, { ticked: ['claude', 'opencode'], defaultAgent: 'claude' }).rows).toEqual([
      { name: 'claude', works: true, ticked: true, version: '2.1.319', buttons: [] },
      { name: 'opencode', works: true, ticked: true, version: '2.2.7', buttons: [] },
      { name: 'codex', works: false, ticked: false, buttons: ['install-codex', 'find-codex'] },
    ]);
  });

  it('asks for the default, and says the New task box can still pick another, only with two or more ticked', () => {
    const two = step(both, { ticked: ['claude', 'opencode'], defaultAgent: 'claude' });
    expect(two.showDefault).toBe(true);
    expect(two.hint).toBe('You can still pick another ticked agent for a single task in the New task box. All of this can be changed in Settings later.');
    const one = step(both, { ticked: ['opencode'], defaultAgent: 'opencode' });
    expect(one.showDefault).toBe(false);
    expect(one.hint).toBe('OpenCode runs everything: the manager, your tasks and the Todo sync, except for a Trello list Mainframe reads itself. Settings can change this later.');
  });

  it("offers How to install and Find on a row that doesn't work, and Find only while no env var names it", () => {
    const choice: AgentChoice = { ticked: ['opencode'], defaultAgent: 'opencode' };
    expect(step({ ...both, claude: missing }, choice).rows[0]).toEqual({
      name: 'claude',
      works: false,
      ticked: false,
      buttons: ['install-claude', 'find-claude'],
    });
    expect(step({ ...both, claude: missing, claudeFromEnv: true }, choice).rows[0].buttons).toEqual(['install-claude']);
  });
});
