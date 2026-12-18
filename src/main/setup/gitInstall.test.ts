import { describe, expect, it } from 'vitest';
import { linux, mac, win } from '../testing/lookups';
import { buildSpawnEnv } from '../pty/spawnEnv';
import { execInstall, gitInstaller, type InstallExec } from './gitInstall';

/** An exec that answers every call with `result`, and records what it ran. */
function fakeExec(result: { code: number; output: string } | Error): InstallExec & { calls: [string, string[]][] } {
  const calls: [string, string[]][] = [];
  const exec = async (file: string, args: string[]) => {
    calls.push([file, args]);
    if (result instanceof Error) throw result;
    return result;
  };
  return Object.assign(exec, { calls });
}

const ok = { code: 0, output: '' };
const PATH = { PATH: '/usr/bin:/bin' };

describe('gitInstaller', () => {
  it.each([
    ['a Mac', mac(PATH), { kind: 'run' }],
    ['Windows', win({ Path: 'C:\\Windows' }), { kind: 'run' }],
    ['Linux with dnf', linux(PATH, '/usr/bin/dnf'), { kind: 'command', command: 'sudo dnf install git' }],
    ['Linux with apt-get and dnf', linux(PATH, '/bin/dnf', '/usr/bin/apt-get'), { kind: 'command', command: 'sudo apt-get install git' }],
    ['Linux with pacman', linux(PATH, '/usr/bin/pacman'), { kind: 'command', command: 'sudo pacman -S git' }],
    ['Linux with zypper', linux(PATH, '/usr/bin/zypper'), { kind: 'command', command: 'sudo zypper install git' }],
    ['Linux with apk', linux(PATH, '/bin/apk'), { kind: 'command', command: 'sudo apk add git' }],
    ['Linux with no package manager it knows', linux(PATH), { kind: 'link' }],
  ])("offers what %s has", (_os, lookup, offer) => {
    expect(gitInstaller(lookup, fakeExec(ok)).offer).toEqual(offer);
  });

  it.each([
    // Apple's installer is a dialog that goes on after xcode-select returns.
    ["Apple's installer on a Mac", mac(PATH), ['xcode-select', ['--install']], 'running'],
    [
      'winget on Windows, with the agreements accepted',
      win({ Path: 'C:\\Windows' }),
      ['winget', ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity']],
      null,
    ],
  ])('runs %s', async (_what, lookup, call, outcome) => {
    const exec = fakeExec(ok);
    expect(await gitInstaller(lookup, exec).install?.()).toBe(outcome);
    expect(exec.calls).toEqual([call]);
  });

  it.each([
    ["Windows without winget", win({ Path: 'C:\\Windows' }), Object.assign(new Error('spawn winget ENOENT'), { code: 'ENOENT' }), 'no-winget'],
    ['a winget that fails', win({ Path: 'C:\\Windows' }), { code: 1, output: 'Found Git [Git.Git]\nNo package found\n\n' }, { failed: 'No package found' }],
    ['a Mac whose installer refuses', mac(PATH), { code: 1, output: 'xcode-select: note: Command line tools are already installed.\n' }, { failed: 'xcode-select: note: Command line tools are already installed.' }],
    ['an installer that fails without a word', mac(PATH), { code: 3, output: '' }, { failed: 'it ended with code 3' }],
    ['an installer that cannot start', mac(PATH), new Error('spawn EACCES'), { failed: 'spawn EACCES' }],
  ] as const)('tells why the install could not run: %s', async (_what, lookup, result, outcome) => {
    expect(await gitInstaller(lookup, fakeExec(result as Error)).install?.()).toEqual(outcome);
  });
});

describe('execInstall', () => {
  const exec = execInstall(buildSpawnEnv(process.env, process.platform));

  it('gives the exit code and all that was printed, also when the program fails', async () => {
    const script = "process.stdout.write('out\\n'); process.stderr.write('err\\n'); process.exit(3)";
    expect(await exec(process.execPath, ['-e', script])).toEqual({ code: 3, output: 'out\nerr\n' });
  });

  it("rejects with ENOENT for a program that isn't there", async () => {
    await expect(exec('mainframe-no-such-installer', [])).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
