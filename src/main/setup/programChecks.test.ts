import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIN_CLAUDE_VERSION } from '../../shared/types';
import { buildSpawnEnv } from '../pty/spawnEnv';
import { fakeRun } from '../testing/fakeRun';
import { mac, win } from '../testing/lookups';
import { checkGit, isAtLeast, nodePath, runVersion, type VersionRunner } from './programChecks';

const mapPath = { PATH: '/usr/bin', HOME: '/Users/x' };
const winEnv = { Path: 'C:\\bin', USERPROFILE: 'C:\\Users\\x', APPDATA: 'C:\\Users\\x\\AppData\\Roaming' };

describe('isAtLeast', () => {
  it('compares each part as a number', () => {
    expect(isAtLeast('2.1.295', MIN_CLAUDE_VERSION)).toBe(true);
    expect(isAtLeast('2.1.319', MIN_CLAUDE_VERSION)).toBe(true);
    expect(isAtLeast('2.10.0', '2.9.9')).toBe(true);
    expect(isAtLeast('2.1.294', MIN_CLAUDE_VERSION)).toBe(false);
    expect(isAtLeast('1.9.999', MIN_CLAUDE_VERSION)).toBe(false);
  });
});

/** A run that answers by file and arguments, `"file arg…"`; it records what it ran. */
function runner(answers: Record<string, string | null>): VersionRunner & { calls: string[] } {
  const calls: string[] = [];
  const run = async (file: string, args: string[]) => {
    const key = [file, ...args].join(' ');
    calls.push(key);
    return answers[key] ?? null;
  };
  return Object.assign(run, { calls });
}

const TOOLS = '/Library/Developer/CommandLineTools';
const toolsInstalled = { '/usr/bin/xcode-select -p': `${TOOLS}\n` };

describe('checkGit', () => {
  const winPlaces = { ...winEnv, ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' };

  it.each([
    ['macOS', mac(mapPath, '/usr/bin/git', `${TOOLS}/usr/bin/git`), '/usr/bin/git', 'git version 2.56.0\n', '2.56.0'],
    ["Windows, keeping its whole version token", win(winEnv, 'C:\\bin\\git.exe'), 'C:\\bin\\git.exe', 'git version 2.56.0.windows.1\n', '2.56.0.windows.1'],
    // A fresh install changes PATH only for new processes, so Git for Windows' own folders are looked at too.
    ['Windows, installed for all users but not on PATH', win(winPlaces, 'C:\\Program Files\\Git\\cmd\\git.exe'), 'C:\\Program Files\\Git\\cmd\\git.exe', 'git version 2.56.1.windows.1\n', '2.56.1.windows.1'],
    ['Windows, installed for one user but not on PATH', win(winPlaces, 'C:\\Users\\x\\AppData\\Local\\Programs\\Git\\cmd\\git.exe'), 'C:\\Users\\x\\AppData\\Local\\Programs\\Git\\cmd\\git.exe', 'git version 2.56.1.windows.1\n', '2.56.1.windows.1'],
  ])('is found with its path and version on %s', async (_os, lookup, path, stdout, version) => {
    expect(await checkGit(lookup, runner({ ...toolsInstalled, [`${path} --version`]: stdout }))).toEqual({ state: 'found', path, version });
  });

  // Running Apple's stub without the tools may open Apple's installer, and the setup looks for git every few seconds.
  it.each([
    ['xcode-select names no folder', {}, ['/usr/bin/git']],
    ['the folder it names has no git', toolsInstalled, ['/usr/bin/git']],
  ])("on a Mac without Apple's tools git is broken and the stub never runs: %s", async (_why, answers, existing) => {
    const run = runner({ ...answers, '/usr/bin/git --version': 'git version 2.56.0\n' });
    expect(await checkGit(mac(mapPath, ...existing), run)).toEqual({ state: 'broken', path: '/usr/bin/git' });
    expect(run.calls).not.toContain('/usr/bin/git --version');
  });

  it('is missing when PATH has no git, and runs nothing', async () => {
    const run = fakeRun({});
    expect(await checkGit(mac(mapPath), run)).toStrictEqual({ state: 'missing' });
    expect(run.calls).toEqual([]);
  });

  it("is broken when git doesn't run or doesn't say its version", async () => {
    const lookup = mac(mapPath, '/usr/bin/git', `${TOOLS}/usr/bin/git`);
    expect(await checkGit(lookup, runner({ ...toolsInstalled, '/usr/bin/git --version': null }))).toEqual({ state: 'broken', path: '/usr/bin/git' });
    expect(await checkGit(lookup, runner({ ...toolsInstalled, '/usr/bin/git --version': 'hello\n' }))).toEqual({ state: 'broken', path: '/usr/bin/git' });
  });
});

// Claude Code tasks need node for their hooks: a node only Homebrew has must be found as claude is.
describe('nodePath', () => {
  it.each([
    ["PATH's node first", mac(mapPath, '/usr/bin/node', '/opt/homebrew/bin/node'), '/usr/bin/node'],
    ["Homebrew's node when PATH has none", mac(mapPath, '/opt/homebrew/bin/node'), '/opt/homebrew/bin/node'],
    ['none anywhere', mac(mapPath), null],
  ])('%s', (_, lookup, expected) => {
    expect(nodePath(lookup)).toBe(expected);
  });
});

describe('runVersion', () => {
  const env = buildSpawnEnv(process.env, process.platform);

  it("runs a real program with its arguments and gives its stdout", async () => {
    expect((await runVersion(env)(process.execPath, ['--version']))?.trim()).toBe(process.version);
  });

  it("gives null for a file that isn't there", async () => {
    expect(await runVersion(env)(join(tmpdir(), 'mainframe-no-such-program'), ['--version'])).toBeNull();
  });
});
