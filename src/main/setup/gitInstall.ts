import { execFile } from 'node:child_process';
import type { GitInstall, GitInstalling } from '../../shared/types';
import { findExecutable, type ExecutableLookup } from '../pty/findExecutable';

/** Runs a program named on the env's PATH: its exit code and what it printed. Rejects when it can't start (code ENOENT when it isn't there). */
export type InstallExec = (file: string, args: string[]) => Promise<{ code: number; output: string }>;

/** No timeout: an install waits on the user (Windows' permission prompt) and on a download. */
export function execInstall(env: Record<string, string>): InstallExec {
  return (file, args) =>
    new Promise((resolve, reject) => {
      execFile(file, args, { env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        const output = `${stdout}${stderr}`;
        if (err === null) resolve({ code: 0, output });
        else if (typeof err.code === 'number') resolve({ code: err.code, output });
        else reject(err);
      });
    });
}

export interface GitInstaller {
  offer: GitInstall;
  /** Only with a `run` offer. Running while the installer goes on by itself (Apple's dialog); null once it has finished (winget). */
  install?: () => Promise<GitInstalling>;
}

/** Each needs root, so Linux gets the command to run in a terminal; the first package manager found wins. */
const LINUX_COMMANDS: [manager: string, command: string][] = [
  ['apt-get', 'sudo apt-get install git'],
  ['dnf', 'sudo dnf install git'],
  ['pacman', 'sudo pacman -S git'],
  ['zypper', 'sudo zypper install git'],
  ['apk', 'sudo apk add git'],
];

// The agreements are accepted up front: winget would otherwise wait for a "Y" that a hidden window never gets.
const WINGET_ARGS = ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'];

/**
 * What this computer offers to install git, and the installer itself. Programs are run by bare name, so the env's
 * PATH finds them: winget is an app execution alias that a file check can't see.
 */
export function gitInstaller(lookup: ExecutableLookup, exec: InstallExec): GitInstaller {
  const run = async (file: string, args: string[], done: GitInstalling): Promise<GitInstalling> => {
    try {
      const { code, output } = await exec(file, args);
      if (code === 0) return done;
      const last = output.split('\n').map((line) => line.trim()).filter(Boolean).at(-1);
      return { failed: last ?? `it ended with code ${code}` };
    } catch (err) {
      if (file === 'winget' && (err as { code?: unknown }).code === 'ENOENT') return 'no-winget';
      return { failed: err instanceof Error ? err.message : String(err) };
    }
  };
  switch (lookup.platform) {
    case 'darwin':
      // xcode-select returns once Apple's dialog is open; the install goes on in it.
      return { offer: { kind: 'run' }, install: () => run('xcode-select', ['--install'], 'running') };
    case 'win32':
      return { offer: { kind: 'run' }, install: () => run('winget', WINGET_ARGS, null) };
    default: {
      const found = LINUX_COMMANDS.find(([manager]) => findExecutable(manager, lookup) !== null);
      return { offer: found ? { kind: 'command', command: found[1] } : { kind: 'link' } };
    }
  }
}
