import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gitError, runGit } from './git';

/** A folder ready to open, or one that needs a first commit: what that commit would take. */
export type FolderState = { kind: 'ready' } | { kind: 'no-repo' | 'no-commit'; files: string[]; gitignore: boolean };
export type NeedsSetUp = Exclude<FolderState, { kind: 'ready' }>;

const exitCode = (err: unknown) => (err as { code?: unknown }).code;
const listed = (out: string) => out.split('\0').filter(Boolean).sort();

/** The files a first commit would take, by git's own ignore rules, in a folder that isn't a repository yet. */
async function filesOfPlainFolder(dir: string): Promise<string[]> {
  // A throwaway repository of its own, so nothing is written in the folder before the user says yes.
  const scratch = mkdtempSync(join(tmpdir(), 'mainframe-first-commit-'));
  try {
    await runGit(scratch, ['init', '--quiet']);
    return listed(await runGit(dir, [`--git-dir=${join(scratch, '.git')}`, `--work-tree=${dir}`, 'ls-files', '-z', '--others', '--exclude-standard']));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Whether the folder can open: tasks are cut from a commit, so it must be in a repository that has one. A folder
 * inside a repository counts. Throws with git's own words when git can't tell.
 */
export async function folderState(dir: string): Promise<FolderState> {
  let inside: string;
  try {
    // In English whatever the user's language: its message is how a plain folder is told apart.
    inside = (await runGit(dir, ['rev-parse', '--is-inside-work-tree'], { env: { LC_ALL: 'C', LANGUAGE: 'C' } })).trim();
  } catch (err) {
    const why = gitError(err);
    if (!why.message.includes('not a git repository')) throw why;
    return { kind: 'no-repo', files: await filesOfPlainFolder(dir), gitignore: existsSync(join(dir, '.gitignore')) };
  }
  if (inside !== 'true') throw new Error(`${dir} is inside a git repository's own folder, not its files`);
  try {
    await runGit(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return { kind: 'ready' };
  } catch (err) {
    if (exitCode(err) !== 1) throw gitError(err);
  }
  // From the repository's top: in a subfolder, `git add -A` takes the whole repository.
  const top = (await runGit(dir, ['rev-parse', '--show-toplevel'])).trim();
  const files = listed(await runGit(top, ['ls-files', '-z', '--others', '--exclude-standard', '--cached']));
  return { kind: 'no-commit', files, gitignore: existsSync(join(top, '.gitignore')) };
}

/** `git init` names no branch, so the user's own git picks it. */
async function setUp(dir: string, state: NeedsSetUp): Promise<void> {
  if (state.kind === 'no-repo') await runGit(dir, ['init', '--quiet']);
  await runGit(dir, ['add', '-A']);
  await runGit(dir, ['commit', '--quiet', '-m', 'First commit', ...(state.files.length === 0 ? ['--allow-empty'] : [])]);
}

export type SetUpAnswer = 'set-up' | 'other' | 'cancel';

export interface EnsureDeps {
  /** The folder dialog; undefined when it is cancelled. */
  pick(): Promise<string | undefined>;
  ask(dir: string, state: NeedsSetUp): Promise<SetUpAnswer>;
  failed(dir: string, err: unknown): void;
}

/**
 * A folder for a project, picked by the user: a repository with a commit by the time it is returned, set up when the
 * user says so. Undefined when they give up, or when git can't check or set it up (`failed` has been told why).
 */
export async function ensureRepository(deps: EnsureDeps): Promise<string | undefined> {
  for (;;) {
    const dir = await deps.pick();
    if (dir === undefined) return undefined;
    try {
      const state = await folderState(dir);
      if (state.kind === 'ready') return dir;
      const answer = await deps.ask(dir, state);
      if (answer === 'cancel') return undefined;
      if (answer === 'other') continue;
      await setUp(dir, state);
      return dir;
    } catch (err) {
      deps.failed(dir, gitError(err));
      return undefined;
    }
  }
}

/** The question the box asks, naming the folder and what its first commit would take. */
export function setUpQuestion(dir: string, state: NeedsSetUp): { message: string; detail: string } {
  const name = basename(dir);
  const { files } = state;
  const top = [...new Set(files.map((file) => file.split('/')[0]))];
  const shown = top.length > 6 ? `${top.slice(0, 6).join(', ')} and ${top.length - 6} more` : top.join(', ');
  const commits =
    files.length === 0
      ? 'makes an empty first commit, as the folder is empty.'
      : `commits the ${files.length === 1 ? 'file' : `${files.length.toLocaleString('en')} files`} in it as they are now: ${shown}.`;
  const ignore =
    files.length === 0
      ? []
      : [
          state.gitignore
            ? 'Files its .gitignore leaves out stay out.'
            : 'It has no .gitignore, so everything in it goes in. If it holds passwords, keys or build output, choose Cancel and add a .gitignore first.',
        ];
  return {
    message: state.kind === 'no-repo' ? `${name} isn't a git repository yet` : `${name} has no commit yet`,
    detail: [
      'Each task works on its own copy of the project, made from git, so I need a first commit to copy from.',
      `Set it up ${state.kind === 'no-repo' ? 'makes it a git repository and ' : ''}${commits}`,
      ...ignore,
    ].join('\n\n'),
  };
}
