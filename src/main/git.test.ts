import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiffLine, DiffRequest, DiffScope } from '../shared/types';
import {
  addWorktree,
  baseBranch,
  behindBase,
  branchExists,
  cardBase,
  cardGitFacts,
  isWorktree,
  changedFiles,
  commitAll,
  deleteBranch,
  fetchBase,
  FolderLeftError,
  mergeIntoBase,
  onBranch,
  pushBranch,
  pushRemote,
  removeWorktree,
  startCheck,
  taskCommits,
  taskDiff as readDiff,
  taskGitState,
  updateFromBase,
  worktreeBranchNames,
} from './git';

import { cloneRepo, makeRepo } from './testing/makeRepo';

/** The diff window's files, as most tests here look at them. */
const taskDiff = async (...args: Parameters<typeof readDiff>) => (await readDiff(...args))?.files ?? null;

const cleanup: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  // Retries: a test whose call fails fast can leave its other git processes running, and Windows keeps
  // their files locked until they have gone.
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function repo(): { origin: string; main: string } {
  const r = makeRepo();
  cleanup.push(dirname(r.origin));
  return r;
}

function git(dir: string, ...args: string[]): void {
  execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
}

const ALL: DiffRequest = { scope: { kind: 'all' }, context: 3 };

const ctx = (text: string, o: number, n: number): DiffLine => ({ kind: 'context', text, oldLine: o, newLine: n });
const rem = (text: string, o: number): DiffLine => ({ kind: 'remove', text, oldLine: o, newLine: null });
const add = (text: string, n: number): DiffLine => ({ kind: 'add', text, oldLine: null, newLine: n });

function commitFile(dir: string, name: string, content: string | Buffer): void {
  writeFileSync(join(dir, name), content);
  git(dir, 'add', name);
  git(dir, 'commit', '-m', `add ${name}`);
}

it("startCheck reports the main checkout's branch, origin/HEAD and how far ahead it is", async () => {
  const { main } = repo();
  expect(await startCheck(main)).toEqual({ ahead: 0, branch: 'stage', base: 'origin/stage' });
  commitFile(main, 'local.txt', 'x\n');
  expect(await startCheck(main)).toEqual({ ahead: 1, branch: 'stage', base: 'origin/stage' });
});

it('startCheck is null outside a repo and without origin/HEAD', async () => {
  const bare = mkdtempSync(join(tmpdir(), 'mainframe-norepo-'));
  cleanup.push(bare);
  expect(await startCheck(bare)).toBeNull();

  const { main } = repo();
  git(main, 'remote', 'set-head', 'origin', '--delete');
  expect(await startCheck(main)).toBeNull();
});

it('branchExists sees local branches only', async () => {
  const { main } = repo();
  expect(await branchExists(main, 'stage')).toBe(true);
  expect(await branchExists(main, 'worktree-x')).toBe(false);
  git(main, 'branch', 'worktree-x');
  expect(await branchExists(main, 'worktree-x')).toBe(true);
});

it("branchExists fails when git can't be run at all, where a missing branch is false", async () => {
  const { main } = repo();
  expect(await branchExists(main, 'worktree-x')).toBe(false);
  vi.stubEnv('PATH', '');
  await expect(branchExists(main, 'worktree-x')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('worktreeBranchNames lists worktree branches without the prefix', async () => {
  const { main } = repo();
  git(main, 'branch', 'worktree-a');
  git(main, 'branch', 'worktree-b');
  git(main, 'branch', 'other');
  expect(await worktreeBranchNames(main)).toEqual(['a', 'b']);
});

it('worktreeBranchNames ignores a tag of the same name', async () => {
  const { main } = repo();
  git(main, 'branch', 'worktree-x');
  git(main, 'tag', 'worktree-x');
  expect(await worktreeBranchNames(main)).toEqual(['x']);
});

it('changedFiles lists committed, uncommitted and untracked changes since the branch left origin/HEAD', async () => {
  const { main } = repo();
  const worktree = join(main, '.claude', 'worktrees', 'x');
  git(main, 'worktree', 'add', '-b', 'worktree-x', worktree, 'origin/stage');
  commitFile(worktree, 'a.txt', 'a\n');
  writeFileSync(join(worktree, 'README.md'), 'bye\n');
  writeFileSync(join(worktree, 'u.txt'), 'u\n');
  expect(await changedFiles(main, worktree)).toMatchObject([
    { path: 'README.md', status: 'M', added: 1, removed: 1 },
    { path: 'a.txt', status: 'A', added: 1, removed: 0 },
    { path: 'u.txt', status: '?', added: null, removed: null },
  ]);
});

it.each([
  ['a tracked file rewritten with the same counts', 'README.md', 'byf\n'],
  ['an untracked file rewritten', 'u.txt', 'v\nw\n'],
])('changedFiles gives each file a stamp that changes when %s', async (_n, path, text) => {
  const { main } = repo();
  const worktree = worktreeOf(main);
  writeFileSync(join(worktree, 'README.md'), 'bye\n');
  writeFileSync(join(worktree, 'u.txt'), 'u\n');
  const stampOf = async () => (await changedFiles(main, worktree))!.find((f) => f.path === path)!.stamp;
  const before = await stampOf();
  writeFileSync(join(worktree, path), text);
  // Later than the first write, as an edit seconds after it is.
  utimesSync(join(worktree, path), new Date(), new Date(Date.now() + 5000));
  expect(before).toEqual(expect.any(String));
  expect(await stampOf()).not.toBe(before);
});

it('changedFiles gives binary files no line counts', async () => {
  const { main } = repo();
  const worktree = join(main, '.claude', 'worktrees', 'x');
  git(main, 'worktree', 'add', '-b', 'worktree-x', worktree, 'origin/stage');
  commitFile(worktree, 'b.bin', Buffer.from([0x62, 0x00, 0x01, 0xff]));
  expect(await changedFiles(main, worktree)).toMatchObject([{ path: 'b.bin', status: 'A', added: null, removed: null }]);
});

it("changedFiles is null for a plain folder where the task's worktree goes, inside the main checkout", async () => {
  const { main } = repo();
  const folder = join(main, '.claude', 'worktrees', 'x');
  mkdirSync(folder, { recursive: true });
  // A change in the main checkout, which must not be read as the task's.
  writeFileSync(join(main, 'README.md'), 'bye\n');
  expect(await changedFiles(main, folder)).toBeNull();
});

it('changedFiles is null for a folder that is not a work tree', async () => {
  const bare = mkdtempSync(join(tmpdir(), 'mainframe-norepo-'));
  cleanup.push(bare);
  expect(await changedFiles(bare, bare)).toBeNull();
});

/** A worktree on origin/stage, as the task's own. */
function worktreeOf(main: string): string {
  const worktree = join(main, '.claude', 'worktrees', 'x');
  git(main, 'worktree', 'add', '-b', 'worktree-x', worktree, 'origin/stage');
  return worktree;
}

it('taskDiff shows committed, uncommitted and untracked changes, matching changedFiles', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  commitFile(wt, 'a.txt', 'a\n');
  writeFileSync(join(wt, 'README.md'), 'bye\n');
  writeFileSync(join(wt, 'u.txt'), 'u1\nu2\n');

  const files = (await taskDiff(main, wt, 'a.txt', ALL))!;
  expect(files.map((f) => [f.path, f.hunks])).toEqual([
    ['README.md', [[rem('hi', 1), add('bye', 1)]]],
    ['a.txt', [[add('a', 1)]]],
    ['u.txt', [[add('u1', 1), add('u2', 2)]]],
  ]);
  const listed = (await changedFiles(main, wt))!;
  const summary = (f: { path: string; status: string; added: number | null; removed: number | null }) =>
    f.status === '?' ? { path: f.path, status: f.status } : { path: f.path, status: f.status, added: f.added, removed: f.removed };
  expect(files.map(summary)).toEqual(listed.map(summary));
  expect(files.find((f) => f.path === 'u.txt')).toMatchObject({ status: '?', added: 2, removed: 0 });
});

it('taskDiff notes binary, empty and mode-only files', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  commitFile(wt, 'b.bin', Buffer.from([0x62, 0x00, 0x01, 0xff]));
  commitFile(wt, 'e.txt', '');
  writeFileSync(join(wt, 'ub.bin'), Buffer.from([0x62, 0x00, 0x01, 0xff]));
  const notes = Object.fromEntries((await taskDiff(main, wt, '', ALL))!.map((f) => [f.path, f.note]));
  expect(notes).toEqual({ 'b.bin': 'binary', 'e.txt': 'empty', 'ub.bin': 'binary' });
});

it.skipIf(process.platform === 'win32')('taskDiff notes a mode-only change', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  chmodSync(join(wt, 'README.md'), 0o755);
  expect((await taskDiff(main, wt, '', ALL))!.map((f) => [f.path, f.note])).toEqual([['README.md', 'modeOnly']]);
});

it('taskDiff shows a deleted file with every line removed', async () => {
  const { main } = repo();
  commitFile(main, 'gone.txt', 'one\ntwo\n');
  git(main, 'push', 'origin', 'stage');
  const wt = worktreeOf(main);
  git(wt, 'rm', 'gone.txt');
  git(wt, 'commit', '-m', 'remove gone.txt');
  expect((await taskDiff(main, wt, 'gone.txt', ALL))!.map((f) => [f.path, f.status, f.hunks])).toEqual([
    ['gone.txt', 'D', [[rem('one', 1), rem('two', 2)]]],
  ]);
});

it.each([
  [3, 3],
  [25, 25],
  ['file', 200],
] as const)('taskDiff with context %s shows that many unchanged lines around a change', async (context, around) => {
  const { main } = repo();
  const lines = Array.from({ length: 401 }, (_, i) => `line ${i + 1}`);
  commitFile(main, 'a.txt', `${lines.join('\n')}\n`);
  git(main, 'push', 'origin', 'stage');
  const wt = worktreeOf(main);
  lines[200] = 'changed';
  writeFileSync(join(wt, 'a.txt'), `${lines.join('\n')}\n`);

  const files = await taskDiff(main, wt, 'a.txt', { scope: { kind: 'all' }, context });
  const shown = files![0].hunks.flat();
  expect(shown.filter((l) => l.kind === 'context')).toHaveLength(2 * around);
});

it("taskDiff fails with git's message when git fails after finding the worktree", async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  writeFileSync(join(main, '.git', 'worktrees', 'x', 'index'), 'not an index');
  const failure = taskDiff(main, wt, '', ALL);
  await expect(failure).rejects.toThrow(/index/);
  await expect(failure).rejects.not.toThrow(/Command failed/);
});

it('taskDiff keeps paths with spaces and non-ASCII letters', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  commitFile(wt, 'a b.txt', 'x\n');
  commitFile(wt, 'ö.txt', 'y\n');
  expect((await taskDiff(main, wt, '', ALL))!.map((f) => f.path)).toEqual(['a b.txt', 'ö.txt']);
});

it("taskDiff ignores the user's diff settings", async () => {
  const { main } = repo();
  // ten.txt is on the base, so only the edit below is a change.
  const ten = (changed: boolean) =>
    Array.from({ length: 10 }, (_, i) => `${i === 4 && changed ? 'five' : i === 2 ? '' : i + 1}\n`).join('');
  commitFile(main, 'ten.txt', ten(false));
  git(main, 'push', 'origin', 'stage');
  const wt = worktreeOf(main);
  commitFile(wt, 'ö.txt', 'y\n');
  writeFileSync(join(wt, 'ten.txt'), ten(true));
  for (const [key, value] of [
    ['diff.noprefix', 'true'],
    ['diff.mnemonicPrefix', 'true'],
    ['color.ui', 'always'],
    ['diff.context', '10'],
    ['core.quotePath', 'true'],
    ['diff.suppressBlankEmpty', 'true'],
    ['diff.submodule', 'log'],
  ]) {
    git(wt, 'config', key, value);
  }
  const files = (await taskDiff(main, wt, '', ALL))!;
  const changed = files.find((f) => f.path === 'ten.txt')!;
  expect(changed.hunks).toHaveLength(1);
  expect(changed.hunks[0]).toHaveLength(8);
  expect(changed.hunks[0].slice(0, 4)).toEqual([ctx('2', 2, 2), ctx('', 3, 3), ctx('4', 4, 4), rem('5', 5)]);
  expect(changed.hunks[0][7]).toEqual(ctx('8', 8, 8));
  expect(files.map((f) => f.path)).toContain('ö.txt');
});

it('taskDiff marks untracked files over the limits too large', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  writeFileSync(join(wt, 'lines.txt'), 'x\n'.repeat(3001));
  writeFileSync(join(wt, 'wide.txt'), 'x'.repeat(1_100_000));
  const files = (await taskDiff(main, wt, '', ALL))!;
  expect(files.find((f) => f.path === 'lines.txt')).toMatchObject({ note: 'tooLarge', added: 3001 });
  expect(files.find((f) => f.path === 'wide.txt')).toMatchObject({ note: 'tooLarge', added: null });
});

it("taskDiff marks tracked files over the limits too large, with the listing's counts", async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  commitFile(wt, 'lines.txt', 'x\n'.repeat(3001));
  commitFile(wt, 'wide.txt', 'x'.repeat(1_100_000) + '\n');
  const files = (await taskDiff(main, wt, '', ALL))!;
  expect(files.find((f) => f.path === 'lines.txt')).toMatchObject({ note: 'tooLarge', hunks: [], added: 3001, removed: 0 });
  expect(files.find((f) => f.path === 'wide.txt')).toMatchObject({ note: 'tooLarge', hunks: [], added: 1, removed: 0 });
});

it('taskDiff is null for a folder that is gone', async () => {
  const bare = mkdtempSync(join(tmpdir(), 'mainframe-norepo-'));
  cleanup.push(bare);
  expect(await taskDiff(bare, join(bare, 'missing'), '', ALL)).toBeNull();
});

it("taskDiff fails with git's message for a folder in no repository, where the worktree check fails", async () => {
  const bare = mkdtempSync(join(tmpdir(), 'mainframe-norepo-'));
  cleanup.push(bare);
  // git looks no higher than the temp folder, whatever repository may hold it.
  vi.stubEnv('GIT_CEILING_DIRECTORIES', dirname(bare));
  const failure = taskDiff(bare, bare, '', ALL);
  await expect(failure).rejects.toThrow(/not a git repository/);
  await expect(failure).rejects.not.toThrow(/Command failed/);
});

it.skipIf(process.platform === 'win32')('taskDiff shows an untracked link as one line, its target', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  symlinkSync('README.md', join(wt, 'link'));
  expect((await taskDiff(main, wt, '', ALL))!.map((f) => [f.path, f.note, f.hunks])).toEqual([['link', null, [[add('README.md', 1)]]]]);
});

it('taskDiff notes an untracked nested repository', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  git(wt, 'init', '--quiet', 'nested');
  expect((await taskDiff(main, wt, '', ALL))!.map((f) => [f.path, f.note])).toEqual([['nested/', 'repository']]);
});

it('taskDiff reads untracked files within a budget, the clicked file first, and one too large is so past it', async () => {
  const { main } = repo();
  const wt = worktreeOf(main);
  const names = Array.from({ length: 17 }, (_, i) => `f${String(i + 1).padStart(2, '0')}.txt`);
  // Binary, so the files read cost nothing against the diff's own text limit.
  for (const name of names) writeFileSync(join(wt, name), '\0' + 'x'.repeat(999_999));
  // After the budget is spent: clicking it would not show it either.
  writeFileSync(join(wt, 'g.txt'), 'x'.repeat(1_100_000));
  const files = (await taskDiff(main, wt, 'f17.txt', ALL))!;
  expect(files.find((f) => f.path === 'f17.txt')!.note).toBe('binary');
  expect(files.filter((f) => f.note === 'notShown').map((f) => f.path)).toEqual(['f16.txt']);
  expect(files.find((f) => f.path === 'g.txt')!.note).toBe('tooLarge');
});

function out(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

it('addWorktree branches from origin/HEAD when there is one', async () => {
  const { main } = repo();
  commitFile(main, 'local.txt', 'x\n');
  const path = join(dirname(main), 'wt');
  await addWorktree(main, path, 'worktree-a', { create: true });
  expect(out(path, 'rev-parse', 'HEAD')).toBe(out(main, 'rev-parse', 'origin/HEAD'));
  expect(out(path, 'rev-parse', 'HEAD')).not.toBe(out(main, 'rev-parse', 'HEAD'));
  // Like a Claude task's branch, it tracks nothing on the remote.
  expect(() =>
    execFileSync('git', ['-C', main, 'rev-parse', '--abbrev-ref', 'worktree-a@{upstream}'], { stdio: 'pipe' }),
  ).toThrow(/no upstream/);
});

it('addWorktree branches from HEAD without origin/HEAD', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mainframe-norepo-'));
  cleanup.push(dir);
  git(dir, 'init', '-b', 'stage');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  commitFile(dir, 'a.txt', 'a\n');
  const path = join(dir, 'wt');
  await addWorktree(dir, path, 'worktree-a', { create: true });
  expect(out(path, 'rev-parse', 'HEAD')).toBe(out(dir, 'rev-parse', 'HEAD'));
});

it('addWorktree adds a deleted worktree back on its branch', async () => {
  const { main } = repo();
  const path = join(dirname(main), 'wt');
  await addWorktree(main, path, 'worktree-a', { create: true });
  rmSync(path, { recursive: true, force: true });
  await addWorktree(main, path, 'worktree-a', { create: false });
  expect(existsSync(path)).toBe(true);
  expect(out(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('worktree-a');
});

it('addWorktree rejects when the branch is taken', async () => {
  const { main } = repo();
  git(main, 'branch', 'worktree-a');
  await expect(addWorktree(main, join(dirname(main), 'wt'), 'worktree-a', { create: true })).rejects.toThrow();
});

it("a folder holding a .gitignore of * stays out of git status, in a repo's root or in a subfolder project", () => {
  const { main } = repo();
  for (const project of [main, join(main, 'sub')]) {
    const folder = join(project, '.mainframe', 'worktrees');
    mkdirSync(join(folder, 'x'), { recursive: true });
    writeFileSync(join(folder, '.gitignore'), '*\n');
    writeFileSync(join(folder, 'x', 'a.txt'), 'a\n');
  }
  expect(out(main, 'status', '--porcelain')).toBe('');
});

/** A task branch and its worktree, made as Mainframe makes them: from origin/HEAD, tracking nothing. */
function taskBranch(main: string, name = 't'): { branch: string; wt: string } {
  const branch = `worktree-${name}`;
  const wt = join(dirname(main), `wt-${name}`);
  git(main, 'worktree', 'add', '--no-track', '-b', branch, wt, 'origin/HEAD');
  return { branch, wt };
}

const GONE = { branch: 'gone', tip: null, uncommitted: [], elsewhere: false, unsaved: [] };

it('taskGitState is gone for a missing branch and a missing folder', async () => {
  const { main } = repo();
  expect(await taskGitState(main, 'worktree-nope', join(dirname(main), 'nowhere'))).toEqual(GONE);
});

it('taskGitState marks a worktree on another branch or a detached HEAD as elsewhere, and lists its unsaved commits', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  git(main, 'branch', '-m', branch, 'renamed');
  expect(await taskGitState(main, branch, wt)).toEqual({ ...GONE, elsewhere: true });

  git(wt, 'checkout', '--detach');
  commitFile(wt, 'd.txt', 'd\n');
  expect(await taskGitState(main, branch, wt)).toEqual({ ...GONE, elsewhere: true, unsaved: ['add d.txt'] });
});

it('removeWorktree rejects a locked worktree', async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  git(main, 'worktree', 'lock', wt);
  await expect(removeWorktree(main, wt, { force: false })).rejects.toThrow(/locked/);
  await expect(removeWorktree(main, wt, { force: true })).rejects.toThrow(/locked/);
  expect(existsSync(wt)).toBe(true);
});

function endedPid(): number {
  return Number(execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }));
}

function lockByEndedSession(main: string, wt: string): void {
  git(main, 'worktree', 'lock', '--reason', `claude session task (pid ${endedPid()} start Tue Nov 17 12:57:02 2026)`, wt);
}

it('removeWorktree clears a lock that names a process which has ended, as an agent killed by a signal leaves it', async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  lockByEndedSession(main, wt);
  await removeWorktree(main, wt, { force: false });
  expect(existsSync(wt)).toBe(false);
});

it("removeWorktree clears an ended session's lock on a hand-deleted folder, so its branch can go", async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  lockByEndedSession(main, wt);
  rmSync(wt, { recursive: true, force: true });
  await removeWorktree(main, wt, { force: false });
  await deleteBranch(main, branch);
  expect(await branchExists(main, branch)).toBe(false);
});

it('removeWorktree keeps a lock whose reason merely mentions a pid', async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  git(main, 'worktree', 'lock', '--reason', `on the external disk, see pid ${endedPid()} notes`, wt);
  await expect(removeWorktree(main, wt, { force: true })).rejects.toThrow(/locked/);
});

it('removeWorktree keeps a lock that names a process still running', async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  git(main, 'worktree', 'lock', '--reason', `claude session task (pid ${process.pid} start Wed Nov 18 12:54:08 2026)`, wt);
  await expect(removeWorktree(main, wt, { force: true })).rejects.toThrow(/locked/);
  expect(existsSync(wt)).toBe(true);
});

it('taskGitState is no-commits for a branch still where it was created, even once the base moves on', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  expect((await taskGitState(main, branch, wt)).branch).toBe('no-commits');
  commitFile(main, 'm.txt', 'm\n');
  git(main, 'push', 'origin', 'stage');
  expect(await taskGitState(main, branch, wt)).toEqual({ branch: 'no-commits', tip: expect.any(String), uncommitted: [], elsewhere: false, unsaved: [] });
});

it('taskGitState is no-commits for an empty branch moved up to a newer base by a reset, a fast-forward or a rebase', async () => {
  const { main } = repo();
  const reset = taskBranch(main, 'reset');
  const ff = taskBranch(main, 'ff');
  const rebased = taskBranch(main, 'rebased');
  commitFile(main, 'm.txt', 'm\n');
  git(main, 'push', 'origin', 'stage');

  git(reset.wt, 'reset', '--hard', 'origin/stage');
  git(ff.wt, 'merge', '--ff-only', 'origin/stage');
  git(rebased.wt, 'rebase', 'origin/stage');

  for (const { branch, wt } of [reset, ff, rebased]) {
    expect((await taskGitState(main, branch, wt)).branch).toBe('no-commits');
  }
});

it('taskGitState is unmerged, not no-commits, for an empty branch moved by a reset onto commits the base lacks', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  git(main, 'checkout', '-q', '-b', 'side');
  commitFile(main, 's.txt', 's\n');
  git(wt, 'reset', '--hard', 'side');
  expect((await taskGitState(main, branch, wt)).branch).toBe('unmerged');
});

it('taskGitState is merged for a branch with its own commit, rebased onto a newer base and then merged', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  commitFile(main, 'm.txt', 'm\n');
  git(main, 'push', 'origin', 'stage');
  git(wt, 'rebase', 'origin/stage');
  expect((await taskGitState(main, branch, wt)).branch).toBe('unmerged');

  git(main, 'merge', '--ff-only', branch);
  git(main, 'push', 'origin', 'stage');
  expect((await taskGitState(main, branch, wt)).branch).toBe('merged');
});

it('taskGitState gives the tip it judged, and null for a branch that is gone', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  expect((await taskGitState(main, branch, wt)).tip).toBe(out(main, 'rev-parse', branch));
  expect((await taskGitState(main, 'worktree-nope', wt)).tip).toBeNull();
});

it('taskGitState is merged after a fast-forward merge, a merge commit and a squash merge', async () => {
  const { main } = repo();
  const ff = taskBranch(main, 'ff');
  commitFile(ff.wt, 'ff.txt', 'ff\n');
  const mc = taskBranch(main, 'mc');
  commitFile(mc.wt, 'mc.txt', 'mc\n');
  const sq = taskBranch(main, 'sq');
  commitFile(sq.wt, 'sq.txt', 'sq\n');

  git(main, 'merge', '--ff-only', ff.branch);
  git(main, 'push', 'origin', 'stage');
  expect(await taskGitState(main, ff.branch, ff.wt)).toEqual({ branch: 'merged', tip: expect.any(String), uncommitted: [], elsewhere: false, unsaved: [] });

  git(main, 'merge', '--no-ff', '-m', 'merge mc', mc.branch);
  git(main, 'push', 'origin', 'stage');
  expect(await taskGitState(main, mc.branch, mc.wt)).toEqual({ branch: 'merged', tip: expect.any(String), uncommitted: [], elsewhere: false, unsaved: [] });

  git(main, 'merge', '--squash', sq.branch);
  git(main, 'commit', '-m', 'squash sq');
  git(main, 'push', 'origin', 'stage');
  // The squash commit is not the branch's commit: only the tree comparison sees it as merged. Its own commit is on no remote.
  expect((await taskGitState(main, sq.branch, sq.wt)).branch).toBe('merged');
  expect((await taskGitState(main, sq.branch, sq.wt)).unsaved).toEqual(['add sq.txt']);
});

it('taskGitState is unmerged for a branch with commits not on the base, and lists those not on any remote', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  commitFile(wt, 'b.txt', 'b\n');
  expect(await taskGitState(main, branch, wt)).toEqual({
    branch: 'unmerged',
    tip: expect.any(String),
    uncommitted: [],
    elsewhere: false,
    unsaved: ['add b.txt', 'add a.txt'],
  });
  git(main, 'push', 'origin', branch);
  expect(await taskGitState(main, branch, wt)).toEqual({ branch: 'unmerged', tip: expect.any(String), uncommitted: [], elsewhere: false, unsaved: [] });
});

it('taskGitState, asking the remotes, lists commits whose every remote branch is gone on the server, and leaves the local refs alone', async () => {
  const { origin, main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  // Pushed under its own name and another, as a session may.
  git(main, 'push', 'origin', branch, `${branch}:feat/a`);
  git(main, 'config', 'fetch.prune', 'true');
  const unsaved = async () => (await taskGitState(main, branch, wt, { askRemotes: true })).unsaved;

  git(origin, 'branch', '-D', branch);
  expect(await unsaved()).toEqual([]);
  git(origin, 'branch', '-D', 'feat/a');
  expect(await unsaved()).toEqual(['add a.txt']);
  expect(out(main, 'branch', '-r')).toContain('origin/feat/a');
});

it.each([
  { how: 'merged into the default branch', merge: (other: string, pushed: string) => git(other, 'merge', '--no-ff', '-m', 'merge', pushed), into: 'stage' },
  {
    how: 'squash-merged into the default branch',
    merge: (other: string, pushed: string) => {
      git(other, 'merge', '--squash', pushed);
      git(other, 'commit', '-m', 'squash');
    },
    into: 'stage',
  },
  { how: 'merged into another branch', merge: (other: string, pushed: string) => git(other, 'merge', '--no-ff', '-m', 'merge', pushed), into: 'develop' },
])('taskGitState, asking the remotes, counts commits $how on the server as saved, though their branch there is gone and nothing was fetched', async ({ merge, into }) => {
  const { origin, main } = repo();
  git(main, 'push', 'origin', 'stage:develop');
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  git(main, 'push', 'origin', branch);
  const other = join(dirname(main), 'other');
  cloneRepo(origin, other);
  git(other, 'checkout', into);
  commitFile(other, 'o.txt', 'o\n');
  merge(other, `origin/${branch}`);
  git(other, 'push', 'origin', into, `:${branch}`);
  expect((await taskGitState(main, branch, wt, { askRemotes: true })).unsaved).toEqual([]);
});

it('taskGitState, asking the remotes, reports what was written in the worktree while they answered', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  git(main, 'push', 'origin', branch);
  const late = join(wt, 'late.txt').replaceAll('\\', '/');
  // Git runs this through a shell to reach a remote that is a folder.
  git(main, 'config', 'remote.origin.uploadpack', `echo late > '${late}'; git-upload-pack`);
  expect((await taskGitState(main, branch, wt, { askRemotes: true })).uncommitted).toEqual(['late.txt']);
});

it('taskGitState, asking a remote that cannot be reached, lists the commits only that remote has', async () => {
  const { origin, main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  git(main, 'push', 'origin', branch);
  rmSync(origin, { recursive: true, force: true });
  expect((await taskGitState(main, branch, wt, { askRemotes: true })).unsaved).toEqual(['add a.txt']);
});

it('taskGitState lists uncommitted and untracked files, not ignored ones', async () => {
  const { main } = repo();
  commitFile(main, '.gitignore', 'ignored.txt\n');
  git(main, 'push', 'origin', 'stage');
  const { branch, wt } = taskBranch(main);
  writeFileSync(join(wt, 'README.md'), 'changed\n');
  writeFileSync(join(wt, 'new.txt'), 'n\n');
  writeFileSync(join(wt, 'ignored.txt'), 'i\n');
  expect((await taskGitState(main, branch, wt)).uncommitted).toEqual(['README.md', 'new.txt']);
});

it('taskGitState uses HEAD as the base when there is no origin/HEAD', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  git(main, 'remote', 'set-head', 'origin', '--delete');
  expect((await taskGitState(main, branch, wt)).branch).toBe('unmerged');
  git(main, 'merge', '--ff-only', branch);
  expect((await taskGitState(main, branch, wt)).branch).toBe('merged');
});

it.each([
  ['origin/HEAD', true, { ahead: 2, behind: 1, dirty: true, paths: ['a.txt', 'b.txt'] }],
  // The main checkout's HEAD, which has not moved: the branch's commits count, as they do with origin/HEAD.
  ["the main checkout's HEAD without origin/HEAD", false, { ahead: 2, behind: 0, dirty: true, paths: ['a.txt', 'b.txt'] }],
])('cardGitFacts counts commits ahead and behind %s, and whether anything is uncommitted', async (_base, withOriginHead, facts) => {
  const { origin, main } = repo();
  const { wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  commitFile(wt, 'b.txt', 'b\n');
  const other = join(dirname(main), 'other');
  cloneRepo(origin, other);
  commitFile(other, 'c.txt', 'c\n');
  git(other, 'push', 'origin', 'stage');
  git(main, 'fetch', 'origin');
  writeFileSync(join(wt, 'a.txt'), 'edited\n');
  if (!withOriginHead) git(main, 'remote', 'set-head', 'origin', '--delete');

  const from = await cardBase(main);
  expect(await cardGitFacts(wt, from)).toEqual(facts);
  expect(await cardGitFacts(join(dirname(main), 'missing'), from)).toBeNull();
});

it("without a remote, the branch's committed files show in All, the picker and the card's paths, from the main checkout's HEAD", async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  git(main, 'remote', 'remove', 'origin');
  commitFile(main, 'm.txt', 'm\n');

  expect((await changedFiles(main, wt))!.map((f) => f.path)).toEqual(['a.txt']);
  expect((await taskCommits(main, wt)).map((c) => c.subject)).toEqual(['add a.txt']);
  expect((await cardGitFacts(wt, await cardBase(main)))!.paths).toEqual(['a.txt']);
});

it.each([
  // A bare clone has no origin/HEAD, and its own record in `git worktree list` has no HEAD line.
  ['a bare clone whose task is its only worktree', (main: string) => {
    const project = join(dirname(main), 'project.git');
    execFileSync('git', ['clone', '--bare', '-q', main, project], { stdio: 'pipe' });
    return project;
  }],
  // The project is a linked worktree; the main checkout is on another branch, from an older commit.
  ['a linked worktree while the main checkout is on another branch', (main: string) => {
    commitFile(main, 's.txt', 's\n');
    git(main, 'remote', 'set-head', 'origin', '--delete');
    git(main, 'checkout', '-q', '-b', 'other', 'HEAD~1');
    const project = join(dirname(main), 'project');
    git(main, 'worktree', 'add', '-q', project, 'stage');
    return project;
  }],
])("the panel, the picker and the card's paths count from the project's base with %s", async (_n, arrange) => {
  const { main } = repo();
  const project = arrange(main);
  const wt = join(dirname(main), 'wt-task');
  git(project, 'worktree', 'add', '-q', '-b', 'worktree-task', wt, 'HEAD');
  git(wt, 'config', 'user.name', 'Test');
  git(wt, 'config', 'user.email', 'test@example.com');
  commitFile(wt, 'a.txt', 'a\n');

  expect((await changedFiles(project, wt))!.map((f) => f.path)).toEqual(['a.txt']);
  expect((await taskCommits(project, wt)).map((c) => c.subject)).toEqual(['add a.txt']);
  expect((await taskDiff(project, wt, '', ALL))!.map((f) => f.path)).toEqual(['a.txt']);
  expect((await cardGitFacts(wt, await cardBase(project)))!.paths).toEqual(['a.txt']);
});

it('cardGitFacts lists the files a task changed, not one only touched, and both sides of a staged rename', async () => {
  const { main } = repo();
  commitFile(main, 'touched.txt', 't\n');
  git(main, 'push', 'origin', 'stage');
  const { wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(wt, 'touched.txt'), later, later);
  git(wt, 'mv', 'README.md', 'moved.md');
  expect((await cardGitFacts(wt, await cardBase(main)))!.paths).toEqual(['README.md', 'a.txt', 'moved.md']);
});

it('fetchBase brings in a merge pushed from another clone, and resolves without a remote', async () => {
  const { origin, main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  git(main, 'push', 'origin', branch);
  const other = join(dirname(main), 'other');
  git(dirname(main), 'clone', origin, other);
  git(other, 'config', 'user.name', 'Test');
  git(other, 'config', 'user.email', 'test@example.com');
  git(other, 'config', 'commit.gpgsign', 'false');
  git(other, 'merge', '--no-ff', '-m', 'merge a', `origin/${branch}`);
  git(other, 'push', 'origin', 'stage');
  expect((await taskGitState(main, branch, wt)).branch).toBe('unmerged');
  await fetchBase(main);
  expect((await taskGitState(main, branch, wt)).branch).toBe('merged');

  git(main, 'remote', 'remove', 'origin');
  await expect(fetchBase(main)).resolves.toBeUndefined();
});

it('removeWorktree and deleteBranch remove a merged task\'s worktree and branch, and resolve when they are gone already', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  git(main, 'merge', '--ff-only', branch);
  await removeWorktree(main, wt, { force: false });
  await deleteBranch(main, branch);
  expect(existsSync(wt)).toBe(false);
  expect(await branchExists(main, branch)).toBe(false);
  await expect(removeWorktree(main, wt, { force: false })).resolves.toBeUndefined();
  await expect(deleteBranch(main, branch)).resolves.toBeUndefined();
});

it('removeWorktree refuses a worktree with untracked files unless forced, with an ordinary error, not a folder left behind', async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  writeFileSync(join(wt, 'u.txt'), 'u\n');
  const failed = removeWorktree(main, wt, { force: false });
  await expect(failed).rejects.toThrow(/untracked/);
  await expect(failed).rejects.not.toBeInstanceOf(FolderLeftError);
  expect(existsSync(wt)).toBe(true);
  await removeWorktree(main, wt, { force: true });
  expect(existsSync(wt)).toBe(false);
});

/** The worktree folders git has registered, as it prints them. */
function registered(main: string): string[] {
  return out(main, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

it("removeWorktree clears a hand-deleted folder's registration, so its branch can go, and leaves other worktrees' entries", async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  const other = taskBranch(main, 'other');
  rmSync(wt, { recursive: true, force: true });
  rmSync(other.wt, { recursive: true, force: true });
  expect(registered(main)).toHaveLength(3);

  await removeWorktree(main, wt, { force: false });
  await deleteBranch(main, branch);

  expect(await branchExists(main, branch)).toBe(false);
  // Only the task's own entry went: the other hand-deleted folder is the user's to prune.
  expect(registered(main)).toHaveLength(2);
  expect(registered(main).some((path) => path.endsWith('wt-other'))).toBe(true);
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a removal git leaves half done rejects as a folder left behind; once the folder is deleted by hand, removal and the check work again',
  async () => {
    const { main } = repo();
    const { branch, wt } = taskBranch(main);
    commitFile(wt, '.gitignore', 'build/\n');
    git(main, 'merge', '--ff-only', branch);
    git(main, 'push', 'origin', 'stage');
    mkdirSync(join(wt, 'build'));
    writeFileSync(join(wt, 'build', 'out.txt'), 'x\n');
    chmodSync(join(wt, 'build'), 0o555);
    try {
      const failed = removeWorktree(main, wt, { force: false });
      await expect(failed).rejects.toBeInstanceOf(FolderLeftError);
      await expect(failed).rejects.toThrow(/Permission denied/);
      expect(existsSync(wt)).toBe(true);
    } finally {
      chmodSync(join(wt, 'build'), 0o755);
    }

    rmSync(wt, { recursive: true, force: true });
    expect((await taskGitState(main, branch, wt)).branch).toBe('merged');
    await removeWorktree(main, wt, { force: true });
    await deleteBranch(main, branch);
    expect(await branchExists(main, branch)).toBe(false);
  },
);

it('a plain folder git never owned, at the worktree\'s path, rejects with git\'s reason, not as a folder left behind', async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  await removeWorktree(main, wt, { force: false });
  mkdirSync(wt);
  writeFileSync(join(wt, 'mine.txt'), 'mine\n');
  const failed = removeWorktree(main, wt, { force: false });
  await expect(failed).rejects.toThrow(/not a working tree/);
  await expect(failed).rejects.not.toBeInstanceOf(FolderLeftError);
  expect(existsSync(join(wt, 'mine.txt'))).toBe(true);
});

it('deleteBranch given the tip judged deletes the branch only while it still points there', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  commitFile(wt, 'a.txt', 'a\n');
  const judged = out(main, 'rev-parse', branch);
  commitFile(wt, 'b.txt', 'b\n');
  await removeWorktree(main, wt, { force: false });

  await expect(deleteBranch(main, branch, judged)).rejects.toThrow();
  expect(await branchExists(main, branch)).toBe(true);

  git(main, 'config', `branch.${branch}.description`, 'kept by git branch');
  await deleteBranch(main, branch, out(main, 'rev-parse', branch));
  expect(await branchExists(main, branch)).toBe(false);
  // As `git branch -D` does, the branch's settings go too: Continue makes a branch of the same name.
  expect(() => out(main, 'config', '--get-regexp', `^branch\\.${branch}\\.`)).toThrow();
});

it('deleteBranch given the tip judged leaves a branch checked out in the main checkout, as git branch -D does', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  // The task's folder is gone, and its branch is checked out in the main checkout.
  await removeWorktree(main, wt, { force: false });
  git(main, 'checkout', branch);
  const tip = out(main, 'rev-parse', branch);

  await expect(deleteBranch(main, branch, tip)).rejects.toThrow(branch);
  expect(await branchExists(main, branch)).toBe(true);
  expect(out(main, 'rev-parse', 'HEAD')).toBe(tip);
});

it("fetchBase leaves the main checkout's FETCH_HEAD alone, and fetches the remote's branch though a local branch is named origin/<it>", async () => {
  const { origin, main } = repo();
  const other = join(dirname(main), 'other');
  git(dirname(main), 'clone', origin, other);
  git(other, 'config', 'user.name', 'Test');
  git(other, 'config', 'user.email', 'test@example.com');
  git(other, 'config', 'commit.gpgsign', 'false');
  commitFile(other, 'o.txt', 'o\n');
  git(other, 'push', 'origin', 'stage');
  // A local branch whose short name is the same as the remote-tracking one's.
  git(main, 'branch', 'origin/stage');
  const fetchHead = join(main, '.git', 'FETCH_HEAD');
  rmSync(fetchHead, { force: true });

  await fetchBase(main);

  expect(out(main, 'rev-parse', 'refs/remotes/origin/stage')).toBe(out(other, 'rev-parse', 'HEAD'));
  expect(existsSync(fetchHead)).toBe(false);
});

it.skipIf(process.platform === 'win32')(
  'fetchBase never runs an askpass program, whether GIT_ASKPASS, core.askPass or SSH_ASKPASS names it',
  async () => {
    const { main } = repo();
    // A remote that asks for a password.
    const server = createServer((_req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' });
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      git(main, 'remote', 'set-url', 'origin', `http://127.0.0.1:${(server.address() as AddressInfo).port}/repo.git`);
      const asked = join(dirname(main), 'asked');
      const askpass = join(dirname(main), 'askpass.sh');
      writeFileSync(askpass, `#!/bin/sh\necho "$1" >> '${asked}'\necho secret\n`, { mode: 0o755 });
      // No credential helper of this machine's own answers or prompts.
      const noConfig = join(dirname(main), 'no-config');
      writeFileSync(noConfig, '');
      vi.stubEnv('GIT_CONFIG_GLOBAL', noConfig);
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
      git(main, 'config', 'core.askPass', askpass);
      vi.stubEnv('SSH_ASKPASS', askpass);
      // A credential helper, as Git Credential Manager is one: it is told not to prompt.
      const helped = join(dirname(main), 'helped');
      git(
        main, 'config', 'credential.helper',
        `!f() { echo "$GCM_INTERACTIVE $SSH_ASKPASS_REQUIRE $(git config credential.interactive)" >> '${helped}'; }; f`,
      );

      vi.stubEnv('GIT_ASKPASS', askpass);
      await fetchBase(main);
      // Without GIT_ASKPASS, git would turn to core.askPass, then SSH_ASKPASS.
      vi.stubEnv('GIT_ASKPASS', undefined);
      await fetchBase(main);

      expect(existsSync(asked) ? readFileSync(asked, 'utf8') : '').toBe('');
      expect(new Set(readFileSync(helped, 'utf8').trim().split('\n'))).toEqual(new Set(['false never false']));
    } finally {
      server.close();
    }
  },
);

it('taskGitState rejects for a project folder that is not a repository, rather than finding its branch gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mainframe-norepo-'));
  cleanup.push(dir);
  await expect(taskGitState(dir, 'worktree-x', join(dir, 'nowhere'))).rejects.toThrow(/not a git repository/);
});

it('taskGitState keeps a commit with an empty subject among the unsaved ones', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  git(wt, 'commit', '--allow-empty', '--allow-empty-message', '-m', '');
  expect((await taskGitState(main, branch, wt)).unsaved).toEqual(['']);
});

it('taskGitState rejects when it cannot read the worktree, rather than reporting nothing to lose', async () => {
  const { main } = repo();
  const { branch, wt } = taskBranch(main);
  // Replaced, not overwritten: Git for Windows hides the worktree's .git file, and Windows refuses to
  // overwrite a hidden file (EPERM).
  rmSync(join(wt, '.git'));
  writeFileSync(join(wt, '.git'), 'garbage\n');
  await expect(taskGitState(main, branch, wt)).rejects.toThrow();
});

describe("a task's branch with two commits, a staged file and an untracked one", () => {
  let worktree: string;
  let main: string;
  let baseSha: string;
  const shas = new Map<string, string>();
  const shaOf = (subject: string) => shas.get(subject)!;
  const head = (dir: string) => execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  beforeEach(() => {
    ({ main } = repo());
    worktree = worktreeOf(main);
    baseSha = head(worktree);
    for (const subject of ['first', 'second']) {
      writeFileSync(join(worktree, `${subject}.txt`), `${subject}\n`);
      git(worktree, 'add', `${subject}.txt`);
      git(worktree, 'commit', '-m', subject);
      shas.set(subject, head(worktree));
    }
    // Staged, not committed: tracked, so the uncommitted diff shows it.
    writeFileSync(join(worktree, 'dirty.txt'), 'dirty\n');
    git(worktree, 'add', 'dirty.txt');
    writeFileSync(join(worktree, 'new.txt'), 'new\n');
  });

  it("taskCommits lists the branch's commits since the base, newest first", async () => {
    expect((await taskCommits(main, worktree)).map((c) => c.subject)).toEqual(['second', 'first']);
  });

  it.each([
    ['all', { kind: 'all' }, ['first.txt', 'second.txt', 'dirty.txt', 'new.txt']],
    ['uncommitted', { kind: 'uncommitted' }, ['dirty.txt', 'new.txt']],
    ['one commit', 'second', ['second.txt']],
  ] as const)('taskDiff and changedFiles show the same files for scope %s', async (_n, scope, paths) => {
    const s: DiffScope = typeof scope === 'string' ? { kind: 'commit', sha: shaOf(scope) } : scope;
    const listed = await changedFiles(main, worktree, s);
    const diffed = await readDiff(main, worktree, '', { scope: s, context: 3 });
    expect(listed!.map((f) => f.path).sort()).toEqual([...paths].sort());
    expect(diffed!.files.map((f) => f.path)).toEqual(listed!.map((f) => f.path));
    expect(diffed!.listed).toEqual(listed);
    expect(diffed!.commits.map((c) => c.subject)).toEqual(['second', 'first']);
  });

  it.each([['a commit of the base', () => baseSha], ['an option', () => '--output=x'], ['a revision', () => 'HEAD~1']])(
    'taskDiff refuses %s as a commit, before git runs it',
    async (_n, sha) => {
      await expect(taskDiff(main, worktree, '', { scope: { kind: 'commit', sha: sha() }, context: 3 })).rejects.toThrow(
        "That commit is not on this task's branch",
      );
    },
  );
});

// ssh-keygen is not on Windows' PATH by default.
it.skipIf(process.platform === 'win32')("taskCommits lists a signed commit as it is under log.showSignature, and no signature line as a commit", async () => {
  const { main } = repo();
  const { wt } = taskBranch(main);
  const key = join(dirname(main), 'key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { stdio: 'pipe' });
  git(main, 'config', 'gpg.format', 'ssh');
  git(main, 'config', 'user.signingkey', key);
  writeFileSync(join(wt, 'a.txt'), 'a\n');
  git(wt, 'add', 'a.txt');
  git(wt, 'commit', '-q', '-S', '-m', 'signed');
  // With no allowed signers set, git prints a line about the signature before each commit.
  git(main, 'config', 'log.showSignature', 'true');

  expect(await taskCommits(main, wt)).toEqual([{ sha: out(wt, 'rev-parse', 'HEAD'), subject: 'signed' }]);
});

describe('the side panel git buttons', () => {
  it('commitAll commits everything in the worktree, untracked files too', async () => {
    const { main } = repo();
    const { wt } = taskBranch(main);
    writeFileSync(join(wt, 'README.md'), 'changed\n');
    writeFileSync(join(wt, 'new.txt'), 'new\n');
    await commitAll(wt, 'Add file');
    expect(out(wt, 'log', '-1', '--format=%s')).toBe('Add file');
    expect(out(wt, 'status', '--porcelain')).toBe('');
  });

  it('commitAll refuses a blank message and a clean worktree, committing nothing', async () => {
    const { main } = repo();
    const { wt } = taskBranch(main);
    const before = out(wt, 'rev-parse', 'HEAD');
    await expect(commitAll(wt, 'Nothing')).rejects.toThrow('Nothing to commit');
    writeFileSync(join(wt, 'new.txt'), 'new\n');
    await expect(commitAll(wt, '  \n')).rejects.toThrow('Write a commit message');
    expect(out(wt, 'rev-parse', 'HEAD')).toBe(before);
  });

  it('isWorktree is true for a worktree only: not for a folder left behind inside the main checkout, nor one that is gone', async () => {
    const { main } = repo();
    const { wt } = taskBranch(main);
    const folder = join(main, 'left-behind');
    mkdirSync(folder);
    expect([await isWorktree(wt), await isWorktree(folder), await isWorktree(join(main, 'missing'))]).toEqual([true, false, false]);
  });

  it("commitAll rejects with a hook's words when the commit hook refuses", async () => {
    const { main } = repo();
    const { wt } = taskBranch(main);
    const hook = join(main, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "refused by the hook" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    writeFileSync(join(wt, 'new.txt'), 'new\n');
    await expect(commitAll(wt, 'Add file')).rejects.toThrow('refused by the hook');
    // Nothing is left staged that the user didn't stage.
    expect(out(wt, 'status', '--porcelain')).toBe('?? new.txt');
  });

  // Long enough for git to reach the stalled step on a busy machine, short of the hooks' sleep (which the call waits out).
  const TIME_ALLOWED = 1000;

  it.each([
    ['commitAll', 'commit', (_main: string, wt: string) => writeFileSync(join(wt, 'new.txt'), 'new\n'),
      (_main: string, wt: string) => commitAll(wt, 'Add file', TIME_ALLOWED)],
    ['mergeIntoBase into a base not checked out', 'merge', (main: string, wt: string) => {
      commitFile(wt, 'a.txt', 'a\n');
      git(main, 'checkout', '-q', '-b', 'elsewhere');
    }, (main: string, _wt: string, branch: string) => mergeIntoBase(main, branch, 'stage', TIME_ALLOWED)],
  ])('%s says so in plain words when a hook runs past the time allowed', async (_n, what, arrange, act) => {
    const { main } = repo();
    const { branch, wt } = taskBranch(main);
    arrange(main, wt);
    stallRefUpdates(main);
    await expect(act(main, wt, branch)).rejects.toThrow(new RegExp(`^The ${what} took longer than .+ minutes and was stopped$`));
  });

  /** Before a branch moves (commit, merge and fetch each move one), a hook that runs past the tests' time. */
  const stallRefUpdates = (main: string) => {
    const hook = join(main, '.git', 'hooks', 'reference-transaction');
    // Once only: the cleanup after the stop (a reset, an abort) moves a branch too, and must not wait again.
    const once = join(main, '.git', 'stalled');
    writeFileSync(hook, `#!/bin/sh\n[ "$1" = prepared ] && grep -q " refs/heads/" && [ ! -e '${once}' ] && touch '${once}' && sleep 2\nexit 0\n`);
    chmodSync(hook, 0o755);
  };

  it.each([
    ['an update by fast-forward stopped before the branch moves', 'wt', (main: string) => {
      commitFile(main, 'b.txt', 'b\n');
      stallRefUpdates(main);
    }, (_main: string, wt: string) => updateFromBase(wt, 'stage', TIME_ALLOWED),
    /^The update took longer than .+ minutes and was stopped part-way; check the worktree: git status shows b\.txt$/, 'before', 'A  b.txt'],
    ['an update by a merge commit stopped before the branch moves', 'wt', (main: string, wt: string) => {
      commitFile(main, 'b.txt', 'b\n');
      commitFile(wt, 'c.txt', 'c\n');
      stallRefUpdates(main);
    }, (_main: string, wt: string) => updateFromBase(wt, 'stage', TIME_ALLOWED),
    /^The update took longer than .+ minutes and was stopped; it was undone and the branch is unchanged$/, 'before', ''],
    ['an update whose post-merge hook runs past the time', 'wt', (main: string) => {
      commitFile(main, 'b.txt', 'b\n');
      writeFileSync(join(main, '.git', 'hooks', 'post-merge'), '#!/bin/sh\nsleep 2\n');
      chmodSync(join(main, '.git', 'hooks', 'post-merge'), 0o755);
    }, (_main: string, wt: string) => updateFromBase(wt, 'stage', TIME_ALLOWED),
    /^The update took longer than .+ minutes and was stopped part-way; check the worktree: HEAD has moved to [0-9a-f]{7}$/, 'base', ''],
    ['a merge in the main checkout stopped before the base moves', 'main', (main: string, wt: string) => {
      commitFile(wt, 'a.txt', 'a\n');
      stallRefUpdates(main);
    }, (main: string, _wt: string, branch: string) => mergeIntoBase(main, branch, 'stage', TIME_ALLOWED),
    /^The merge took longer than .+ minutes and was stopped part-way; check the main checkout: git status shows a\.txt$/, 'before', 'A  a.txt'],
  ] as const)('%s says what it left', async (_n, where, arrange, act, error, head, status) => {
    const { main } = repo();
    const { branch, wt } = taskBranch(main);
    const dir = where === 'wt' ? wt : main;
    arrange(main, wt);
    const before = out(dir, 'rev-parse', 'HEAD');
    await expect(act(main, wt, branch)).rejects.toThrow(error);
    expect(out(dir, 'rev-parse', 'HEAD')).toBe(head === 'before' ? before : out(main, 'rev-parse', 'refs/heads/stage'));
    expect(out(dir, 'status', '--porcelain')).toBe(status);
  });

  it("commitAll says a hook's flood of output stopped it, not the time, leaving nothing staged", async () => {
    const { main } = repo();
    const { wt } = taskBranch(main);
    const hook = join(main, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\nhead -c 17000000 /dev/zero | tr "\\0" x >&2\n');
    chmodSync(hook, 0o755);
    writeFileSync(join(wt, 'new.txt'), 'new\n');
    await expect(commitAll(wt, 'Add file')).rejects.toThrow(/^The commit printed more than 16 MB and was stopped$/);
    expect(out(wt, 'status', '--porcelain')).toBe('?? new.txt');
  });

  it.each([
    ['on its branch', () => {}, true],
    ['detached', (wt: string) => git(wt, 'checkout', '-q', '--detach'), false],
    ['switched to another branch', (wt: string) => git(wt, 'checkout', '-q', '-b', 'other'), false],
  ])('onBranch with a worktree %s', async (_n, arrange, on) => {
    const { main } = repo();
    const { branch, wt } = taskBranch(main);
    arrange(wt);
    expect(await onBranch(wt, branch)).toBe(on);
  });

  it.each([
    ['the base checked out in the main checkout', 'checkedOut'],
    ['the base not checked out anywhere', 'free'],
  ])('mergeIntoBase fast-forwards the base to the branch with %s', async (_n, where) => {
    const { main } = repo();
    const { branch, wt } = taskBranch(main);
    commitFile(wt, 'a.txt', 'a\n');
    if (where === 'free') git(main, 'checkout', '-q', '-b', 'elsewhere');
    await mergeIntoBase(main, branch, 'stage');
    expect(out(main, 'rev-parse', 'refs/heads/stage')).toBe(out(main, 'rev-parse', `refs/heads/${branch}`));
    if (where === 'checkedOut') expect(out(main, 'status', '--porcelain')).toBe('');
  });

  it.each([
    ['the branch is behind the base', 'diverged', /fast-forward|non-fast-forward|rejected/],
    ['the branch is behind a base not checked out', 'divergedFree', /fast-forward|non-fast-forward|rejected/],
    ['the main checkout has uncommitted changes', 'dirtyMain', /The main checkout has uncommitted changes/],
    ['there is no local base branch', 'noBase', /There is no local branch develop/],
  ])('mergeIntoBase refuses when %s, and the base stays where it was', async (_n, how, error) => {
    const { main } = repo();
    const { branch, wt } = taskBranch(main);
    commitFile(wt, 'a.txt', 'a\n');
    if (how === 'diverged' || how === 'divergedFree') commitFile(main, 'b.txt', 'b\n');
    if (how === 'divergedFree') git(main, 'checkout', '-q', '-b', 'elsewhere');
    if (how === 'dirtyMain') writeFileSync(join(main, 'README.md'), 'edited\n');
    const before = out(main, 'rev-parse', 'refs/heads/stage');
    await expect(mergeIntoBase(main, branch, how === 'noBase' ? 'develop' : 'stage')).rejects.toThrow(error);
    expect(out(main, 'rev-parse', 'refs/heads/stage')).toBe(before);
  });

  it("updateFromBase merges the base into the worktree, and on a conflict aborts with git's words", async () => {
    const { main } = repo();
    const { branch, wt } = taskBranch(main);
    commitFile(main, 'b.txt', 'b\n');
    expect(await behindBase(main, branch, 'stage')).toBe(1);
    await updateFromBase(wt, 'stage');
    expect(existsSync(join(wt, 'b.txt'))).toBe(true);
    expect(await behindBase(main, branch, 'stage')).toBe(0);

    commitFile(main, 'README.md', 'base\n');
    commitFile(wt, 'README.md', 'branch\n');
    const before = out(wt, 'rev-parse', 'HEAD');
    await expect(updateFromBase(wt, 'stage')).rejects.toThrow(/^The update was undone and the branch is unchanged\.[^]*CONFLICT/);
    expect(existsSync(join(main, '.git', 'worktrees', basename(wt), 'MERGE_HEAD'))).toBe(false);
    expect(out(wt, 'rev-parse', 'HEAD')).toBe(before);
    expect(out(wt, 'status', '--porcelain')).toBe('');
  });

  it('updateFromBase refuses a worktree with uncommitted changes, which a failed merge could lose', async () => {
    const { main } = repo();
    const { wt } = taskBranch(main);
    commitFile(main, 'b.txt', 'b\n');
    writeFileSync(join(wt, 'README.md'), 'edited\n');
    await expect(updateFromBase(wt, 'stage')).rejects.toThrow('Commit the uncommitted changes first');
    expect(existsSync(join(wt, 'b.txt'))).toBe(false);
  });

  it.each([
    ['an upstream remote', (main: string, branch: string) => {
      git(main, 'remote', 'add', 'up', '../elsewhere.git');
      git(main, 'config', `branch.${branch}.remote`, 'up');
    }, 'up'],
    ['one remote', (main: string) => git(main, 'remote', 'rename', 'origin', 'only'), 'only'],
    ['several with origin', (main: string) => git(main, 'remote', 'add', 'other', '../elsewhere.git'), 'origin'],
    ['several without origin', (main: string) => {
      git(main, 'remote', 'rename', 'origin', 'a');
      git(main, 'remote', 'add', 'b', '../elsewhere.git');
    }, null],
    ['no remote', (main: string) => git(main, 'remote', 'remove', 'origin'), null],
    ['an upstream of this repository itself', (main: string, branch: string) => git(main, 'config', `branch.${branch}.remote`, '.'), 'origin'],
    ['an upstream that is no remote', (main: string, branch: string) => git(main, 'config', `branch.${branch}.remote`, '--upload-pack=x'), 'origin'],
  ])('pushRemote with %s', async (_n, arrange, remote) => {
    const { main } = repo();
    const { branch } = taskBranch(main);
    arrange(main, branch);
    expect(await pushRemote(main, branch)).toBe(remote);
  });

  it('pushBranch pushes the branch to the remote and sets its upstream', async () => {
    const { origin, main } = repo();
    const { branch, wt } = taskBranch(main);
    commitFile(wt, 'a.txt', 'a\n');
    await pushBranch(wt, 'origin', branch);
    expect(out(origin, 'rev-parse', `refs/heads/${branch}`)).toBe(out(wt, 'rev-parse', 'HEAD'));
    expect(out(main, 'config', `branch.${branch}.remote`)).toBe('origin');
  });

  it('pushBranch runs the pre-push hook, and says so in plain words when it runs past the time allowed', async () => {
    const { origin, main } = repo();
    const { branch, wt } = taskBranch(main);
    commitFile(wt, 'a.txt', 'a\n');
    const hook = join(main, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, '#!/bin/sh\nsleep 1\n');
    chmodSync(hook, 0o755);
    await expect(pushBranch(wt, 'origin', branch, 300)).rejects.toThrow(/^The push took longer than .+ minutes and was stopped$/);
    expect(() => out(origin, 'rev-parse', '--verify', `refs/heads/${branch}`)).toThrow();
  });

  it.each([
    ['origin/HEAD', () => {}, 'stage'],
    ["the main checkout's branch without origin/HEAD", (main: string) => {
      git(main, 'remote', 'set-head', 'origin', '--delete');
      git(main, 'checkout', '-q', '-b', 'trunk');
    }, 'trunk'],
    ['a detached main checkout without origin/HEAD', (main: string) => {
      git(main, 'remote', 'set-head', 'origin', '--delete');
      git(main, 'checkout', '-q', '--detach');
    }, null],
  ])('baseBranch is the branch of %s', async (_n, arrange, base) => {
    const { main } = repo();
    arrange(main);
    expect(await baseBranch(main)).toBe(base);
  });
});
