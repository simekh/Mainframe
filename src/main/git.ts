// Adapted from Parallel Code (MIT): electron/ipc/git.ts (getChangedFiles) at 97c3558. See THIRD_PARTY_NOTICES.md.
import { execFile } from 'node:child_process';
import { lstat, open, readlink, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ChangedFile, DiffRequest, DiffScope, FileDiff, StartCheck, TaskCommit, TaskGitState } from '../shared/types';
import { assembleDiff, DIFF_LIMITS, focusFirst, type UntrackedContent } from './diff/assembleDiff';
import { parsePatch } from './diff/parsePatch';

const execFileAsync = promisify(execFile);

/** How much of git's output a call keeps unless it asks for more; git is stopped past it. */
const GIT_MAX_BUFFER_MB = 16;

// --no-optional-locks keeps the app from taking the index lock while a session runs git.
async function git(
  dir: string,
  args: string[],
  opts: { maxBuffer?: number; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<string> {
  const { stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', dir, ...args], {
    encoding: 'utf8',
    maxBuffer: opts.maxBuffer ?? GIT_MAX_BUFFER_MB * 1024 * 1024,
    env: opts.env && { ...process.env, ...opts.env },
    timeout: opts.timeoutMs,
    // No console window flashes on Windows for each git call.
    windowsHide: true,
  });
  return stdout;
}
export { git as runGit };

export async function startCheck(projectDir: string): Promise<StartCheck | null> {
  try {
    const [branch, base, ahead] = await Promise.all([
      git(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']),
      git(projectDir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
      git(projectDir, ['rev-list', '--count', 'origin/HEAD..HEAD']),
    ]);
    return { ahead: Number(ahead), branch: branch.trim(), base: base.trim() };
  } catch {
    return null;
  }
}

/** Rejects when git can't be run at all: that says nothing of the branch. */
export async function branchExists(projectDir: string, branch: string): Promise<boolean> {
  try {
    await git(projectDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch (err) {
    // A git that ran and found no branch exits non-zero; one that never ran has a code such as ENOENT.
    if (typeof (err as { code?: unknown }).code !== 'number') throw err;
    return false;
  }
}

const WORKTREE_PREFIX = 'worktree-';

export async function worktreeBranchNames(projectDir: string): Promise<string[]> {
  try {
    const out = await git(projectDir, [
      'for-each-ref',
      '--format=%(refname:lstrip=2)',
      `refs/heads/${WORKTREE_PREFIX}*`,
    ]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((name) => name.slice(WORKTREE_PREFIX.length));
  } catch {
    return [];
  }
}

// `git diff` against the working tree refreshes stat-only changes by rewriting the index,
// which takes index.lock; a session committing in the same worktree would then fail.
const NO_INDEX_REFRESH = ['-c', 'diff.autoRefreshIndex=false'];

/** Real paths on both sides: macOS's temp folders sit behind the /var → /private/var link. */
async function isWorktreeTop(path: string): Promise<boolean> {
  const top = (await git(path, ['rev-parse', '--show-toplevel'])).trim();
  return (await realpath(top)) === (await realpath(path));
}

/** Where the worktree's branch left `from` (the project's `cardBase`); its own HEAD when they share no commit. */
const leftFrom = (worktreePath: string, from: string) =>
  git(worktreePath, ['merge-base', 'HEAD', from]).then((out) => out.trim(), () => 'HEAD');

/**
 * Where the task's branch left the project's base, the one the cards count from; the worktree's own HEAD when the base
 * can't be read.
 */
async function diffBase(projectDir: string, worktreePath: string): Promise<string> {
  const from = await cardBase(projectDir).catch(() => null);
  return from === null ? 'HEAD' : leftFrom(worktreePath, from);
}

/** A `git diff` that leaves the index alone, with renames as a deletion and an addition. */
const diffOf = (path: string, flags: string[], revs: string[]) =>
  git(path, [...NO_INDEX_REFRESH, 'diff', '--no-renames', '-z', ...flags, ...revs, '--']);

/** The commits since `base`, newest first; none when git can't list them. */
async function commitsSince(worktreePath: string, base: string): Promise<TaskCommit[]> {
  try {
    // A user's log.showSignature would print gpg's lines among the commits; only a full sha starts a commit's line.
    const out = await git(worktreePath, ['log', '--no-show-signature', '--format=%H%x00%s', `${base}..HEAD`]);
    return out.split('\n').flatMap((line) => {
      const [sha, subject] = line.split('\0');
      return /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(sha) && subject !== undefined ? [{ sha, subject }] : [];
    });
  } catch {
    return [];
  }
}

/** The branch's commits since the base, newest first; none for a path that is not a work tree's top. */
export async function taskCommits(projectDir: string, worktreePath: string): Promise<TaskCommit[]> {
  try {
    if (!(await isWorktreeTop(worktreePath))) return [];
    return await commitsSince(worktreePath, await diffBase(projectDir, worktreePath));
  } catch {
    return [];
  }
}

/** What `git diff` compares for a scope, and whether the untracked files count. */
interface Range {
  revs: string[];
  untracked: boolean;
  /** Whether it compares with the files in the worktree, which change. */
  inWorktree: boolean;
}

/**
 * A commit is taken only as one of the branch's own, as git listed them, so nothing else the window sends reaches
 * git's arguments. A merge commit is compared with its first parent. `known`: the base and the branch's commits when
 * the caller has read them already.
 */
async function rangeOf(
  projectDir: string,
  worktreePath: string,
  scope: DiffScope,
  known: { base?: string; commits?: TaskCommit[] } = {},
): Promise<Range> {
  const base = async () => known.base ?? (await diffBase(projectDir, worktreePath));
  switch (scope.kind) {
    case 'all':
      return { revs: [await base()], untracked: true, inWorktree: true };
    case 'uncommitted':
      return { revs: ['HEAD'], untracked: true, inWorktree: true };
    case 'commit': {
      const { sha } = scope;
      const commits = known.commits ?? (await commitsSince(worktreePath, await base()));
      if (!commits.some((c) => c.sha === sha)) throw new Error("That commit is not on this task's branch");
      return { revs: [`${sha}^`, sha], untracked: false, inWorktree: false };
    }
  }
}

/** A file's size and modified time in the worktree; null when it is gone. */
async function stampOf(worktreePath: string, path: string): Promise<string | null> {
  try {
    const info = await lstat(join(worktreePath, path));
    return `${info.size}:${info.mtimeMs}`;
  } catch {
    return null;
  }
}

/**
 * The panel's listing: the files changed in `range` with their counts, and the untracked ones when it counts them.
 * Each file has its stamp when the range reaches the worktree (all but a commit's).
 */
async function listChanges(path: string, range: Range): Promise<ChangedFile[]> {
  const [nameStatus, numstat, untracked] = await Promise.all([
    diffOf(path, ['--name-status'], range.revs),
    diffOf(path, ['--numstat'], range.revs),
    range.untracked ? git(path, ['ls-files', '--others', '--exclude-standard', '-z']) : '',
  ]);

  const counts = new Map<string, { added: number | null; removed: number | null }>();
  for (const record of numstat.split('\0').filter(Boolean)) {
    const [added, removed, ...rest] = record.split('\t');
    counts.set(rest.join('\t'), {
      added: added === '-' ? null : Number(added),
      removed: removed === '-' ? null : Number(removed),
    });
  }

  const files: Promise<ChangedFile>[] = [];
  const add = async (file: string, status: ChangedFile['status'], added: number | null, removed: number | null) => ({
    path: file,
    status,
    added,
    removed,
    stamp: range.inWorktree ? await stampOf(path, file) : null,
  });
  const fields = nameStatus.split('\0').filter(Boolean);
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const file = fields[i + 1];
    const { added, removed } = counts.get(file) ?? { added: null, removed: null };
    files.push(add(file, fields[i] as ChangedFile['status'], added, removed));
  }
  for (const file of untracked.split('\0').filter(Boolean)) files.push(add(file, '?', null, null));
  return (await Promise.all(files)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Null when the path is not a work tree's top (a missing folder, or a plain one inside the main checkout), or the
 * scope's commit is not the branch's.
 */
export async function changedFiles(
  projectDir: string,
  worktreePath: string,
  scope: DiffScope = { kind: 'all' },
): Promise<ChangedFile[] | null> {
  try {
    if (!(await isWorktreeTop(worktreePath))) return null;
    return await listChanges(worktreePath, await rangeOf(projectDir, worktreePath, scope));
  } catch {
    return null;
  }
}

// Untracked files are read into memory before the diff's own limits apply: a stray build folder must not fill it.
const UNTRACKED_BUDGET_BYTES = 16 * 1024 * 1024;
const DIFF_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Undefined for a file that is gone since the listing, or is neither a regular file nor a link.
 * A link reads as git shows it: one line, its target. The first file that would take `budget` past
 * its bytes, and every file after it, is left unread.
 */
async function readUntracked(
  worktreePath: string,
  path: string,
  budget: { left: number; spent: boolean },
): Promise<UntrackedContent | undefined> {
  const file = join(worktreePath, path);
  try {
    // A link's size is its target's length.
    const info = await lstat(file);
    if (!info.isFile() && !info.isSymbolicLink()) return undefined;
    if (info.size > DIFF_LIMITS.fileChars) return { kind: 'tooLarge' };
    if (budget.spent) return { kind: 'notRead' };
    if (info.size > budget.left) {
      budget.spent = true;
      return { kind: 'notRead' };
    }
    budget.left -= info.size;
    if (info.isSymbolicLink()) return { kind: 'text', lines: [await readlink(file)] };
    // No more than the size the limits were checked against: the file may grow while it is read.
    const handle = await open(file, 'r');
    const buffer = Buffer.alloc(info.size);
    let read = 0;
    try {
      // A read may return less than asked (a network drive): go on to the size, or the end of the file.
      while (read < info.size) {
        const { bytesRead } = await handle.read(buffer, read, info.size - read, read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
    } finally {
      await handle.close();
    }
    const bytes = buffer.subarray(0, read);
    if (bytes.subarray(0, 8000).includes(0)) return { kind: 'binary' };
    const lines = bytes.toString('utf8').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return { kind: 'text', lines: lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line)) };
  } catch {
    return undefined;
  }
}

/** git's own words: execFile's message leads with the whole command line. */
export function gitError(err: unknown): Error {
  const stderr = String((err as { stderr?: unknown }).stderr ?? '').trim();
  return stderr ? new Error(stderr) : (err as Error);
}

function withGitMessage(err: unknown): never {
  throw gitError(err);
}

/** A context so large the whole file shows; a file this long is still cut at `DIFF_LIMITS`. */
const FILE_CONTEXT = 100_000;

/**
 * What the diff window shows: the changed-files listing joined with the patch and the untracked files' contents, the
 * listing itself, and with `withCommits` the branch's commits since the base (otherwise none).
 * Null when the folder is gone, or is a plain one inside another checkout; any other failure throws, so a
 * broken git is not shown as a removed worktree, as does a commit that is not the branch's.
 * The flags make the patch the same under any user's diff settings, which parsePatch relies on.
 */
export async function taskDiff(
  projectDir: string,
  worktreePath: string,
  focus: string,
  req: DiffRequest,
  withCommits = false,
): Promise<{ files: FileDiff[]; listed: ChangedFile[]; commits: TaskCommit[] } | null> {
  try {
    await stat(worktreePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  if (!(await isWorktreeTop(worktreePath).catch(withGitMessage))) return null;
  const base = await diffBase(projectDir, worktreePath);
  const commits = withCommits || req.scope.kind === 'commit' ? await commitsSince(worktreePath, base) : [];
  const range = await rangeOf(projectDir, worktreePath, req.scope, { base, commits });
  const [listed, patch] = await Promise.all([
    listChanges(worktreePath, range),
    git(
      worktreePath,
      [
        '-c', 'core.quotePath=false',
        '-c', 'diff.suppressBlankEmpty=false',
        ...NO_INDEX_REFRESH,
        'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--no-renames',
        '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/', `-U${req.context === 'file' ? FILE_CONTEXT : req.context}`, ...range.revs, '--',
      ],
      { maxBuffer: DIFF_MAX_BUFFER },
    ).catch((err: unknown) => {
      if ((err as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw new Error('the changes are too large to read (over 64 MB)');
      }
      throw err;
    }),
  ]).catch(withGitMessage);
  const untracked = new Map<string, UntrackedContent>();
  // One at a time, the clicked file first, so a burst of files can't exhaust memory or file handles.
  const budget = { left: UNTRACKED_BUDGET_BYTES, spent: false };
  const paths = listed.filter((f) => f.status === '?').map((f) => f.path);
  for (const path of focusFirst(paths, (p) => p === focus)) {
    const content = await readUntracked(worktreePath, path, budget);
    if (content) untracked.set(path, content);
  }
  const files = assembleDiff(listed, parsePatch(patch, DIFF_LIMITS.fileLines), untracked, focus);
  return { files, listed, commits: withCommits ? commits : [] };
}

/** Rejects with git's own words, which a failed Reopen shows: quiet, so they are only why. `create` makes the branch from origin/HEAD, or from HEAD without one; otherwise the branch exists and only its folder is gone. */
export async function addWorktree(projectDir: string, path: string, branch: string, o: { create: boolean }): Promise<void> {
  if (!o.create) {
    await git(projectDir, ['worktree', 'prune']);
    await git(projectDir, ['worktree', 'add', '--quiet', path, branch]).catch(withGitMessage);
    return;
  }
  await git(projectDir, ['worktree', 'add', '--quiet', '--no-track', '-b', branch, path, await base(projectDir)]).catch(withGitMessage);
}

/** What a task's branch is compared with: origin/HEAD, or the main checkout's HEAD without one. */
async function base(projectDir: string): Promise<string> {
  return git(projectDir, ['rev-parse', '--verify', '--quiet', 'origin/HEAD']).then(
    () => 'origin/HEAD',
    () => 'HEAD',
  );
}

/**
 * The commit the cards' ahead and behind count from: the base as a sha, resolved in the main checkout, where a bare
 * HEAD is the main checkout's own.
 */
export async function cardBase(projectDir: string): Promise<string> {
  return (await git(projectDir, ['rev-parse', '--verify', `${await base(projectDir)}^{commit}`])).trim();
}

/**
 * What a board card shows of a task's worktree: commits ahead of and behind `from` (the project's `cardBase`), whether
 * anything is uncommitted, and the files it changes since it left the base. Null when the path is not a work tree's
 * top, or git can't read it.
 */
export async function cardGitFacts(
  worktreePath: string,
  from: string,
): Promise<{ ahead: number; behind: number; dirty: boolean; paths: string[] } | null> {
  try {
    if (!(await isWorktreeTop(worktreePath))) return null;
    // The All listing's paths by name alone: the committed ones tree to tree, so a file only touched since (its stat
    // changed, which a diff against the files would list) is not taken for a change; the rest as git status sees them.
    const [counts, committed, status] = await Promise.all([
      git(worktreePath, ['rev-list', '--left-right', '--count', `${from}...HEAD`]),
      leftFrom(worktreePath, from).then((since) => diffOf(worktreePath, ['--name-only'], [since, 'HEAD'])),
      statusRecords(worktreePath),
    ]);
    const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
    const uncommitted = status.flatMap((r) => (r.from === undefined ? [r.path] : [r.path, r.from]));
    const paths = [...new Set([...committed.split('\0').filter(Boolean), ...uncommitted])].sort();
    return { ahead, behind, dirty: status.length > 0, paths };
  } catch {
    return null;
  }
}

/**
 * What keeps a background fetch from asking anyone anything: it fails instead. Each only turns prompting off, so the
 * user's own credentials, helpers and ssh command still sign in as they would. With `credential.interactive=false`
 * (git, and helpers that read it), these say: no prompt on a terminal; an empty askpass program, so git runs none,
 * not core.askPass's nor SSH_ASKPASS's; no Git Credential Manager window; no askpass program from ssh.
 */
export const NO_PROMPTS: Record<string, string> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  GCM_INTERACTIVE: 'false',
  SSH_ASKPASS_REQUIRE: 'never',
};

/** A git command that talks to a remote: it fails instead of asking anyone anything, and gives up after `timeoutMs` (30 s). */
function askRemote(projectDir: string, args: string[], env: Record<string, string> = {}, timeoutMs = 30_000): Promise<string> {
  return git(projectDir, ['-c', 'credential.interactive=false', ...args], { env: { ...NO_PROMPTS, ...env }, timeoutMs });
}

/** The branch origin/HEAD names, read in full (a local branch named origin/<x> would make the short name ambiguous); null without one. */
async function originHeadBranch(projectDir: string): Promise<string | null> {
  const prefix = 'refs/remotes/origin/';
  const head = (await git(projectDir, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']).catch(() => '')).trim();
  return head.startsWith(prefix) ? head.slice(prefix.length) : null;
}

/** Brings the remote's default branch up to date, so a merge made elsewhere shows. Never rejects: no remote, no network or a slow one is not an error. */
export async function fetchBase(projectDir: string): Promise<void> {
  try {
    const branch = await originHeadBranch(projectDir);
    if (branch === null) return;
    // FETCH_HEAD is the main checkout's: a session's `git pull` there reads it.
    await askRemote(projectDir, ['fetch', '--quiet', '--no-write-fetch-head', 'origin', branch]);
  } catch {
    // Nothing to fetch, or the fetch failed: the check goes on with what is there.
  }
}

/** The commit the branch points at; null when there is no such branch. */
async function branchTip(projectDir: string, branch: string): Promise<string | null> {
  return git(projectDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(
    (out) => out.trim(),
    (err: unknown) => {
      // As in branchExists: a git that ran and found no branch exits non-zero; one that never ran has a code such as ENOENT.
      if (typeof (err as { code?: unknown }).code !== 'number') throw err;
      return null;
    },
  );
}

/**
 * A reflog entry of a command that made a commit on the branch: a commit (amended, merged or the first), a
 * cherry-pick or a revert. A fast-forward, a pull, a reset or a rebase only moves the branch, perhaps onto a newer
 * base, so it counts for nothing: an empty branch moved up is not mistaken for a merged one.
 */
const MADE_A_COMMIT = /^(commit( \([a-z]+\))?|cherry-pick|revert):/;

async function branchState(projectDir: string, branch: string, tip: string | null, from: string): Promise<TaskGitState['branch']> {
  if (tip === null) return 'gone';
  const reflog = (await git(projectDir, ['reflog', 'show', '--format=%gs', `refs/heads/${branch}`]).catch(() => '')).split('\n').filter(Boolean);
  const madeCommits = reflog.some((subject) => MADE_A_COMMIT.test(subject));
  // Moved onto commits the base lacks, it holds work all the same.
  if (!madeCommits && (await git(projectDir, ['rev-list', '--count', `${from}..${tip}`])).trim() === '0') return 'no-commits';
  try {
    // Merging it into the base changes nothing when the result has the base's own tree.
    const merged = (await git(projectDir, ['merge-tree', '--write-tree', from, tip])).split('\n')[0];
    const tree = (await git(projectDir, ['rev-parse', `${from}^{tree}`])).trim();
    return merged === tree ? 'merged' : 'unmerged';
  } catch {
    // A conflict, or a git without --write-tree (before 2.38).
    return 'unmerged';
  }
}

/** What git status lists: changed, staged or untracked, not ignored. A rename or copy has its source as `from`. */
async function statusRecords(worktreePath: string): Promise<{ path: string; from?: string }[]> {
  const out = await git(worktreePath, [...NO_INDEX_REFRESH, 'status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const records = out.split('\0').filter(Boolean);
  const files: { path: string; from?: string }[] = [];
  for (let i = 0; i < records.length; i++) {
    const path = records[i].slice(3);
    // A rename or copy is followed by a record for its source.
    files.push(/[RC]/.test(records[i].slice(0, 2)) ? { path, from: records[++i] } : { path });
  }
  return files;
}

/** Paths git status lists: changed, staged or untracked, not ignored. */
async function uncommittedPaths(worktreePath: string): Promise<string[]> {
  return (await statusRecords(worktreePath)).map((f) => f.path).sort();
}

/** The remote-tracking branches that hold any of the commits `tips` have and `from` lacks, as `origin/x`. */
async function remoteBranchesHolding(projectDir: string, tips: string[], from: string): Promise<string[]> {
  const lines = (await git(projectDir, ['rev-list', '--parents', ...tips, '--not', from])).split('\n').filter(Boolean);
  const commits = new Map(lines.map((line) => line.split(' ')).map(([id, ...parents]) => [id, parents]));
  // A branch that holds any of them holds one of the first.
  const first = [...commits].filter(([, parents]) => !parents.some((id) => commits.has(id))).map(([id]) => id);
  if (first.length === 0) return [];
  const refs = await git(projectDir, ['for-each-ref', '--format=%(refname:lstrip=2)', ...first.map((id) => `--contains=${id}`), 'refs/remotes']);
  return refs.split('\n').filter(Boolean);
}

/**
 * Of those branches, the ones their remote no longer has, or that can't be asked. The network is used only when there
 * are any to ask about. When some are gone, everything is fetched: their commits may have been merged elsewhere. The refs
 * stay: pruning is the user's to do.
 */
async function goneRemoteBranches(projectDir: string, tips: string[], from: string): Promise<string[]> {
  const holding = await remoteBranchesHolding(projectDir, tips, from);
  if (holding.length === 0) return [];
  const remotes = (await git(projectDir, ['remote'])).split('\n').filter(Boolean);
  const gone = await Promise.all(
    remotes.map(async (remote) => {
      try {
        // LC_ALL: the line is translated otherwise.
        const out = await askRemote(projectDir, ['remote', 'prune', '--dry-run', remote], { LC_ALL: 'C' });
        const pruned = new Set([...out.matchAll(/^ \* \[would prune\] (.+)$/gm)].map((match) => match[1]));
        return holding.filter((ref) => pruned.has(ref));
      } catch {
        return holding.filter((ref) => ref.startsWith(`${remote}/`));
      }
    }),
  ).then((refs) => refs.flat());
  // A failed fetch leaves what was there: at worst a saved commit is listed.
  if (gone.length > 0) await askRemote(projectDir, ['fetch', '--all', '--quiet', '--no-prune', '--no-write-fetch-head']).catch(() => {});
  return gone;
}

/** The commits the branch and the worktree's HEAD are at; none for one that can't be read. */
async function commitsAt(projectDir: string, branch: string, worktreePath: string): Promise<string[]> {
  const head = await git(worktreePath, ['rev-parse', '--verify', 'HEAD']).then((out) => out.trim(), () => null);
  return [await branchTip(projectDir, branch), head].filter((id) => id !== null);
}

/**
 * What removing a task's worktree and branch would lose. A folder that is gone, or a plain one inside the main checkout,
 * has nothing. With `askRemotes`, a remote branch saves a commit only while its remote still has it, which is asked over
 * the network.
 */
export async function taskGitState(
  projectDir: string,
  branch: string,
  worktreePath: string,
  o: { askRemotes: boolean } = { askRemotes: false },
): Promise<TaskGitState> {
  // A folder git can't read as a repository has no branch to find: it rejects, rather than reporting the branch gone.
  await git(projectDir, ['rev-parse', '--git-dir']).catch(withGitMessage);
  const from = await base(projectDir);
  // First, as the remotes may take a while to answer: all that follows is read after it.
  const gone = o.askRemotes ? await goneRemoteBranches(projectDir, await commitsAt(projectDir, branch, worktreePath), from) : [];
  // Everything is judged on this commit, so a commit added meanwhile is not passed by a check of the one before.
  const tip = await branchTip(projectDir, branch);
  const state = await branchState(projectDir, branch, tip, from);
  let uncommitted: string[] = [];
  let elsewhere = false;
  let head: string | null = null;
  // A missing folder has nothing to lose; any other failure rejects, so the caller leaves the task alone.
  if ((await pathExists(worktreePath)) && (await isWorktreeTop(worktreePath))) {
    uncommitted = await uncommittedPaths(worktreePath);
    const checkedOut = await git(worktreePath, ['symbolic-ref', '-q', 'HEAD']).then(
      (out) => out.trim(),
      () => null,
    );
    elsewhere = checkedOut !== `refs/heads/${branch}`;
    if (elsewhere) head = (await git(worktreePath, ['rev-parse', 'HEAD'])).trim();
  }
  // A remote branch that is gone may have been squashed into the base, which then has the work but not its commits.
  const squashed = gone.length > 0 && state === 'merged';
  const tips = [...(tip && !squashed ? [tip] : []), ...(head ? [head] : [])];
  const unsaved = tips.length
    ? (await git(projectDir, ['log', '--format=x%s', ...tips, '--not', from, ...gone.map((ref) => `--exclude=${ref}`), '--remotes']))
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(1))
    : [];
  return { branch: state, tip, uncommitted, elsewhere, unsaved };
}

/** A removal git left half done: it dropped the worktree, but some of its folder is still there. */
export class FolderLeftError extends Error {}

/**
 * Resolves when the folder is gone, clearing git's entry for it if it has one; other worktrees' entries are left
 * alone. A lock left by a session that has ended is cleared. Rejects with git's message: any other locked
 * worktree, changes without `force`, or a folder that is not a worktree; as a `FolderLeftError` when a worktree is left
 * behind no longer one.
 */
export async function removeWorktree(projectDir: string, worktreePath: string, o: { force: boolean }): Promise<void> {
  const remove = ['worktree', 'remove', ...(o.force ? ['--force'] : []), worktreePath];
  if (!(await pathExists(worktreePath))) {
    // A folder deleted by hand may still be registered; with no entry, git fails and there is nothing to clear.
    await removeClearingDeadLock(projectDir, worktreePath, remove).catch(() => {});
    return;
  }
  const wasWorktree = await isWorktreeTop(worktreePath).catch(() => false);
  try {
    await removeClearingDeadLock(projectDir, worktreePath, remove);
  } catch (err) {
    const { message } = gitError(err);
    // Only git's own removal leaves a worktree half gone: a folder that never was one is just git's reason.
    const left = wasWorktree && (await pathExists(worktreePath)) && !(await isWorktreeTop(worktreePath).catch(() => false));
    throw left ? new FolderLeftError(message) : new Error(message);
  }
}

/**
 * Runs the `remove`, and once more after unlocking when git refused it for a lock left by a session that has ended:
 * Claude Code's `--worktree` locks with the reason "claude session <name> (pid <n> start <time>)" and leaves the lock
 * when a signal ends it. Git's refusal quotes the reason. Any other lock is someone's own and stays.
 */
async function removeClearingDeadLock(projectDir: string, worktreePath: string, remove: string[]): Promise<void> {
  try {
    await git(projectDir, remove);
  } catch (err) {
    const pid = gitError(err).message.match(/\(pid (\d+) start /)?.[1];
    if (pid === undefined || processRunning(Number(pid))) throw err;
    // Its own end may have unlocked it meanwhile: the second try says whether anything still stands in the way.
    await git(projectDir, ['worktree', 'unlock', worktreePath]).catch(() => {});
    await git(projectDir, remove);
  }
}

/** A process this user may not signal is running all the same. */
function processRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** False when nothing is at `path`; any other failure to look rejects. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Deletes the branch with `git branch -D`: the caller has proved its commits are safe. Git refuses a branch checked out
 * in the main checkout or a worktree. Given the `tip` that proof was made on, only while the branch still points there;
 * it rejects otherwise. Resolves when it is gone already.
 */
export async function deleteBranch(projectDir: string, branch: string, tip?: string): Promise<void> {
  const now = await branchTip(projectDir, branch);
  if (now === null) return;
  // A commit made between this look and the delete is lost with the branch: a moment's window, where update-ref's own
  // check would skip git's guard for a branch checked out elsewhere.
  if (tip !== undefined && now !== tip) throw new Error(`The branch ${branch} has moved since it was checked, so it stays`);
  await git(projectDir, ['branch', '-D', branch]).catch(withGitMessage);
}

/** Tracked files changed but not committed: what a merge in that checkout could tangle with. */
async function trackedChanges(dir: string): Promise<boolean> {
  return (await git(dir, [...NO_INDEX_REFRESH, 'status', '--porcelain', '--untracked-files=no'])).trim() !== '';
}

/**
 * Whether the path is a work tree's top. A missing folder is not, nor is one left behind inside the main checkout:
 * git run there would act on the main checkout.
 */
export async function isWorktree(path: string): Promise<boolean> {
  return isWorktreeTop(path).catch(() => false);
}

/** Long enough for a hook (pre-commit, pre-push) that runs a project's tests or lint. */
const BUTTON_TIMEOUT_MS = 10 * 60_000;

/**
 * A git button's words for git stopped before it ended: run past `timeoutMs`, or printing more than `git` keeps (a
 * hook's output, say); null when git ended by itself.
 */
function stoppedWords(err: unknown, what: string, timeoutMs: number): string | null {
  const { code, killed } = err as { code?: unknown; killed?: unknown };
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return `The ${what} printed more than ${GIT_MAX_BUFFER_MB} MB and was stopped`;
  if (killed) return `The ${what} took longer than ${Number((timeoutMs / 60_000).toPrecision(2))} minutes and was stopped`;
  return null;
}

/** Git's own words, or a button's when git was stopped. */
const buttonError = (what: string, timeoutMs: number) => (err: unknown): never => {
  const words = stoppedWords(err, what, timeoutMs);
  throw words === null ? gitError(err) : new Error(words);
};

/** A checkout's HEAD and the records git status lists, to tell afterwards what a git command stopped part-way left. */
async function checkoutState(dir: string): Promise<{ head: string; status: string[] }> {
  const [head, status] = await Promise.all([
    git(dir, ['rev-parse', 'HEAD']),
    git(dir, [...NO_INDEX_REFRESH, 'status', '--porcelain=v1', '--untracked-files=all']),
  ]);
  return { head: head.trim(), status: status.split('\n').filter(Boolean) };
}

/** What has changed in the checkout since `before`, in a few words; null when nothing has. */
async function leftSince(dir: string, before: { head: string; status: string[] }): Promise<string | null> {
  const now = await checkoutState(dir).catch(() => null);
  if (now === null) return 'git could not read it';
  const known = new Set(before.status);
  // Each line is two status letters, a space and the path (`old -> new` for a rename).
  const paths = now.status.filter((line) => !known.has(line)).map((line) => line.slice(3));
  const words = [
    ...(now.head !== before.head ? [`HEAD has moved to ${now.head.slice(0, 7)}`] : []),
    ...(paths.length > 0 ? [`git status shows ${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`] : []),
  ];
  return words.length > 0 ? words.join(', and ') : null;
}

/** Whether the worktree has `branch` checked out: not when it is detached or on another branch. */
export async function onBranch(worktreePath: string, branch: string): Promise<boolean> {
  const checkedOut = await git(worktreePath, ['symbolic-ref', '-q', 'HEAD']).then((out) => out.trim(), () => null);
  return checkedOut === `refs/heads/${branch}`;
}

/**
 * Commits everything in the worktree, untracked files too; rejects with git's (or a hook's) words, leaving nothing
 * staged, and stops after `timeoutMs`.
 */
export async function commitAll(worktreePath: string, message: string, timeoutMs = BUTTON_TIMEOUT_MS): Promise<void> {
  if (message.trim() === '') throw new Error('Write a commit message');
  if ((await uncommittedPaths(worktreePath)).length === 0) throw new Error('Nothing to commit');
  await git(worktreePath, ['add', '-A']).catch(withGitMessage);
  await git(worktreePath, ['commit', '-m', message], { timeoutMs }).catch(async (err: unknown) => {
    await git(worktreePath, ['reset', '-q']).catch(() => {});
    buttonError('commit', timeoutMs)(err);
  });
}

/**
 * Where the branch is pushed: its upstream's remote when it is one of the repository's, else the only remote, else
 * `origin` when there is one; null otherwise.
 */
export async function pushRemote(projectDir: string, branch: string): Promise<string | null> {
  const remotes = (await git(projectDir, ['remote'])).split('\n').filter(Boolean);
  const upstream = (await git(projectDir, ['config', '--get', `branch.${branch}.remote`]).catch(() => '')).trim();
  if (remotes.includes(upstream)) return upstream;
  if (remotes.length === 1) return remotes[0];
  return remotes.includes('origin') ? 'origin' : null;
}

/** Pushes the branch and makes the remote's its upstream; fails rather than asks for a sign-in, and stops after `timeoutMs`. */
export async function pushBranch(worktreePath: string, remote: string, branch: string, timeoutMs = BUTTON_TIMEOUT_MS): Promise<void> {
  await askRemote(worktreePath, ['push', '-u', remote, `refs/heads/${branch}`], {}, timeoutMs).catch(buttonError('push', timeoutMs));
}

/** The local branch a task's work goes into: the one origin/HEAD names, else the main checkout's; null when detached. */
export async function baseBranch(projectDir: string): Promise<string | null> {
  const head = await originHeadBranch(projectDir);
  if (head !== null) return head;
  const checkedOut = (await git(projectDir, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')).trim();
  return checkedOut || null;
}

/** Commits the base has that the branch lacks; 0 when either is missing. */
export async function behindBase(projectDir: string, branch: string, base: string): Promise<number> {
  return git(projectDir, ['rev-list', '--count', `refs/heads/${branch}..refs/heads/${base}`]).then(
    (out) => Number(out.trim()),
    () => 0,
  );
}

/**
 * Moves the base up to the branch, fast-forward only, so nothing on the base is ever merged or lost. In the main
 * checkout when the base is checked out there, only while it has no uncommitted changes; otherwise the ref alone,
 * which git refuses for a base checked out in another worktree. Stops after `timeoutMs`.
 */
export async function mergeIntoBase(projectDir: string, branch: string, base: string, timeoutMs = BUTTON_TIMEOUT_MS): Promise<void> {
  if ((await branchTip(projectDir, base)) === null) throw new Error(`There is no local branch ${base}`);
  const checkedOut = (await git(projectDir, ['symbolic-ref', '-q', 'HEAD']).catch(() => '')).trim();
  if (checkedOut === `refs/heads/${base}`) {
    if (await trackedChanges(projectDir)) throw new Error('The main checkout has uncommitted changes');
    const before = await checkoutState(projectDir);
    await git(projectDir, ['merge', '--ff-only', `refs/heads/${branch}`], { timeoutMs }).catch(async (err: unknown) => {
      const words = stoppedWords(err, 'merge', timeoutMs);
      if (words === null) throw gitError(err);
      const left = await leftSince(projectDir, before);
      throw new Error(left === null ? words : `${words} part-way; check the main checkout: ${left}`);
    });
    return;
  }
  // Not --quiet: that would leave a refused fast-forward without git's reason.
  await git(projectDir, ['fetch', '--no-write-fetch-head', '.', `refs/heads/${branch}:refs/heads/${base}`], { timeoutMs }).catch(
    buttonError('merge', timeoutMs),
  );
}

/**
 * Merges the base into the task's worktree. A merge that fails or runs past `timeoutMs` is aborted and rejects with
 * git's words (a conflict's are on stdout), saying it was undone only when the worktree is as it was; otherwise what
 * was left. Refused with uncommitted changes, which an abort may not bring back.
 */
export async function updateFromBase(worktreePath: string, base: string, timeoutMs = BUTTON_TIMEOUT_MS): Promise<void> {
  if (await trackedChanges(worktreePath)) throw new Error('Commit the uncommitted changes first');
  const before = await checkoutState(worktreePath);
  try {
    await git(worktreePath, ['merge', '--no-edit', `refs/heads/${base}`], { timeoutMs });
  } catch (err) {
    // A stopped fast-forward, or a post-merge hook, leaves no merge to abort: what is left says whether it was undone.
    await git(worktreePath, ['merge', '--abort']).catch(() => {});
    const left = await leftSince(worktreePath, before);
    const stopped = stoppedWords(err, 'update', timeoutMs);
    if (stopped !== null) {
      throw new Error(left === null ? `${stopped}; it was undone and the branch is unchanged` : `${stopped} part-way; check the worktree: ${left}`);
    }
    const { stdout, stderr } = err as { stdout?: unknown; stderr?: unknown };
    const words = [stdout, stderr].map((s) => String(s ?? '').trim()).filter(Boolean);
    // git's last line says to fix the conflicts, but the merge has been aborted.
    const lead = left === null ? 'The update was undone and the branch is unchanged.' : `The update stopped part-way; check the worktree: ${left}.`;
    throw new Error([`${lead} Git said:`, ...words].join('\n'));
  }
}

export const gitQueries = {
  startCheck,
  branchExists,
  worktreeBranchNames,
  changedFiles,
  taskCommits,
  taskDiff,
  addWorktree,
  fetchBase,
  taskGitState,
  removeWorktree,
  deleteBranch,
  cardBase,
  cardGitFacts,
  isWorktree,
  onBranch,
  commitAll,
  pushRemote,
  pushBranch,
  baseBranch,
  behindBase,
  mergeIntoBase,
  updateFromBase,
};
export type GitQueries = typeof gitQueries;
