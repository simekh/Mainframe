import { execFile } from 'node:child_process';
import { posix, win32 } from 'node:path';
import { promisify } from 'node:util';
import type { ProgramCheck } from '../../shared/types';
import { findExecutable, type ExecutableFiles, type ExecutableLookup } from '../pty/findExecutable';

const execFileAsync = promisify(execFile);

/** What a program prints for `--version`, or null when it can't run, times out or fails. */
export type VersionRunner = (file: string, args: string[]) => Promise<string | null>;

/** Runs the file itself, never through a shell, so a `.cmd` launcher can't be run by mistake. */
export function runVersion(env: Record<string, string>): VersionRunner {
  return async (file, args) => {
    try {
      const { stdout } = await execFileAsync(file, args, { env, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
      return stdout;
    } catch {
      return null;
    }
  };
}

export function isAtLeast(version: string, min: string): boolean {
  const have = version.split('.').map(Number);
  const need = min.split('.').map(Number);
  for (let i = 0; i < Math.max(have.length, need.length); i++) {
    const difference = (have[i] ?? 0) - (need[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

export async function checkProgram(
  path: string,
  parse: (stdout: string) => string | null,
  min: string,
  run: VersionRunner,
  files: ExecutableFiles,
): Promise<ProgramCheck> {
  if (!files.isExecutableFile(path)) return { state: 'missing', path };
  const stdout = await run(path, ['--version']);
  const version = stdout === null ? null : parse(stdout);
  if (version === null) return { state: 'broken', path };
  return { state: isAtLeast(version, min) ? 'found' : 'too-old', path, version };
}

// Homebrew's default prefixes (on a Mac, Apple silicon's, then Intel's).
const HOMEBREW_PREFIXES: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['/opt/homebrew', '/usr/local'],
  linux: ['/home/linuxbrew/.linuxbrew'],
};

/**
 * `name` in the bin folder of each of Homebrew's default prefixes, where its casks and formulae link their commands. An
 * app started from the Dock or a launcher may not have that folder on PATH. None in e2e, whose stand-in computer has
 * only its own folders: a developer's real agents must stay hidden from it.
 */
export function homebrewPlaces(name: string, lookup: ExecutableLookup): string[] {
  if (lookup.env.MAINFRAME_E2E === '1') return [];
  return (HOMEBREW_PREFIXES[lookup.platform] ?? []).map((prefix) => posix.join(prefix, 'bin', name));
}

/** Node on PATH, else in Homebrew's folders; null when there is none. Claude Code tasks' hooks run it. */
export function nodePath(lookup: ExecutableLookup): string | null {
  return findExecutable('node', lookup) ?? homebrewPlaces('node', lookup).find((place) => lookup.files.isExecutableFile(place)) ?? null;
}

export type FindOptions = { fromEnv?: string; saved?: string[]; lookup: ExecutableLookup; run: VersionRunner };

/**
 * `fromEnv` (the agent's MAINFRAME_*_BIN) is the only place looked at when set. Otherwise the saved paths in order,
 * then `places`, and the first that works wins; an old one on PATH doesn't hide a current one beside it. When none
 * works, the failure that helps most: too old, then broken, then missing.
 */
export async function findProgram(
  o: FindOptions,
  places: (lookup: ExecutableLookup) => string[],
  check: (path: string, run: VersionRunner, files: ExecutableFiles) => Promise<ProgramCheck>,
): Promise<ProgramCheck> {
  // An empty fromEnv counts as unset (config already throws on an empty one). Looked up as sessions look it up,
  // so the absolute path that is checked is the one they will run.
  if (o.fromEnv) return check(findExecutable(o.fromEnv, o.lookup) ?? o.fromEnv, o.run, o.lookup.files);
  const failures: ProgramCheck[] = [];
  for (const path of new Set([...(o.saved ?? []), ...places(o.lookup)])) {
    const result = await check(path, o.run, o.lookup.files);
    if (result.state === 'found') return result;
    failures.push(result);
  }
  return failures.find((f) => f.state === 'too-old') ?? failures.find((f) => f.state === 'broken') ?? { state: 'missing' };
}

/**
 * Git on PATH, else on Windows in Git for Windows' own folders: an install changes PATH only for processes started
 * after it, so one made while Mainframe runs is there and not on its PATH.
 */
function gitPath(lookup: ExecutableLookup): string | null {
  const onPath = findExecutable('git', lookup);
  if (onPath !== null || lookup.platform !== 'win32') return onPath;
  const { ProgramFiles, LOCALAPPDATA } = lookup.env;
  const places = [
    ProgramFiles && win32.join(ProgramFiles, 'Git', 'cmd', 'git.exe'),
    LOCALAPPDATA && win32.join(LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe'),
  ];
  return places.find((place) => place && lookup.files.isExecutableFile(place)) || null;
}

/**
 * Without Apple's command line tools, the Mac's /usr/bin/git is a stub that may open Apple's installer when run, so it
 * runs only once xcode-select names a folder with git in it.
 */
async function appleToolsMissing(run: VersionRunner, files: ExecutableFiles): Promise<boolean> {
  const dir = (await run('/usr/bin/xcode-select', ['-p']))?.trim();
  return !dir || !files.isExecutableFile(posix.join(dir, 'usr', 'bin', 'git'));
}

export async function checkGit(lookup: ExecutableLookup, run: VersionRunner): Promise<ProgramCheck> {
  const path = gitPath(lookup);
  if (path === null) return { state: 'missing' };
  if (lookup.platform === 'darwin' && path === '/usr/bin/git' && (await appleToolsMissing(run, lookup.files))) return { state: 'broken', path };
  const version = /git version (\S+)/.exec((await run(path, ['--version'])) ?? '')?.[1];
  return version === undefined ? { state: 'broken', path } : { state: 'found', path, version };
}
