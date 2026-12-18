import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import type { GitIdentity } from '../../shared/types';

const execFileAsync = promisify(execFile);

/** Git's name and email for commits, run with the git the setup found. */
export interface IdentityStore {
  /** What git would use; a value that isn't set reads as ''. */
  read(git: string): Promise<GitIdentity>;
  /** Saved in the user's global git settings, so every repository and every agent's commit has them. */
  save(git: string, identity: GitIdentity): Promise<void>;
}

export function gitIdentityStore(env: Record<string, string>): IdentityStore {
  // Run outside any repository, so a repository's own settings never answer.
  const opts = { env, cwd: tmpdir(), encoding: 'utf8' as const, windowsHide: true };
  const get = async (git: string, key: string): Promise<string> => {
    try {
      return (await execFileAsync(git, ['config', '--get', key], opts)).stdout.trim();
    } catch (err) {
      // Exit 1: the key isn't set.
      if ((err as { code?: unknown }).code === 1) return '';
      throw err;
    }
  };
  return {
    read: async (git) => {
      const [name, email] = await Promise.all([get(git, 'user.name'), get(git, 'user.email')]);
      return { name, email };
    },
    save: async (git, { name, email }) => {
      await execFileAsync(git, ['config', '--global', 'user.name', name.trim()], opts);
      await execFileAsync(git, ['config', '--global', 'user.email', email.trim()], opts);
    },
  };
}
