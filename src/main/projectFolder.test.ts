import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureRepository, folderState, type SetUpAnswer } from './projectFolder';
import { git, makeRepo } from './testing/makeRepo';

const nativeFails = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const native = (path: string) => {
    if (nativeFails.on) throw Object.assign(new Error(`EISDIR: illegal operation on a directory, realpath '${path}'`), { code: 'EISDIR' });
    return fs.realpathSync.native(path);
  };
  const realpathSync = Object.assign((path: string) => fs.realpathSync(path), { native });
  return { ...fs, default: { ...fs, realpathSync }, realpathSync };
});

// A first commit needs a name and an email; a test machine's git may have none.
const IDENTITY = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
const before: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const [key, value] of Object.entries(IDENTITY)) {
    before[key] = process.env[key];
    process.env[key] = value;
  }
});
afterAll(() => {
  for (const [key, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mainframe-folder-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const gitOut = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

/** A folder with two files, a .gitignore that leaves out node_modules, and something in node_modules. */
function plainFolder(): string {
  const dir = join(root, 'plain');
  for (const [file, text] of [['a.txt', 'a'], ['src/b.txt', 'b'], ['.gitignore', 'node_modules/\n'], ['node_modules/x.js', 'x']]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}
const FILES = ['.gitignore', 'a.txt', 'src/b.txt'];

describe('folderState', () => {
  it('tells a plain folder, a repository without a commit and a ready one apart', async () => {
    const dir = plainFolder();
    expect(await folderState(dir)).toEqual({ kind: 'no-repo', top: dir, files: FILES, gitignore: true });
    git(dir, 'init');
    expect(await folderState(dir)).toEqual({ kind: 'no-commit', top: dir, files: FILES, gitignore: true });
    const { main } = makeRepo();
    try {
      expect(await folderState(main)).toEqual({ kind: 'ready' });
      mkdirSync(join(main, 'sub'));
      expect(await folderState(join(main, 'sub'))).toEqual({ kind: 'ready' });
    } finally {
      rmSync(dirname(main), { recursive: true, force: true });
    }
  });
});

describe('folderState in another language', () => {
  const keys = ['LANGUAGE', 'LC_ALL', 'LANG'] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  // Git translates its messages; a plain folder is still told apart where git speaks German.
  it('tells a plain folder from a repository whatever language git speaks', async () => {
    Object.assign(process.env, { LANGUAGE: 'de', LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8' });
    expect(await folderState(plainFolder())).toMatchObject({ kind: 'no-repo' });
  });
});

describe('ensureRepository', () => {
  const deps = (picks: (string | undefined)[], answer: SetUpAnswer) => ({
    pick: vi.fn(async () => picks.shift()),
    ask: vi.fn(async () => answer),
    failed: vi.fn(),
  });

  it.each([
    ['a plain folder', (dir: string) => dir],
    ['a repository without a commit', (dir: string) => (git(dir, 'init'), dir)],
  ])("Set it up gives %s a first commit of the files git doesn't ignore", async (_what, prepare) => {
    const dir = prepare(plainFolder());
    const d = deps([dir], 'set-up');
    expect(await ensureRepository(d)).toBe(dir);
    expect(gitOut(dir, 'log', '--format=%s')).toBe('First commit');
    expect(gitOut(dir, 'ls-files').split('\n')).toEqual(FILES);
    expect(gitOut(dir, 'status', '--porcelain')).toBe('');
    expect(d.failed).not.toHaveBeenCalled();
  });

  // The system's resolve throws on some Windows drives (RAM disks, cloud drives); the plain one still tells.
  it.each([false, true])("a subfolder of a repository without a commit lists what the commit takes: the whole repository's files (system resolve fails: %s)", async (fails) => {
    const dir = plainFolder();
    git(dir, 'init');
    nativeFails.on = fails;
    const state = await folderState(join(dir, 'src')).finally(() => (nativeFails.on = false));
    expect(state).toMatchObject({ kind: 'no-commit', files: FILES, gitignore: true });
    expect(state.kind !== 'ready' && realpathSync.native(state.top)).toBe(realpathSync.native(dir));
  });

  it('an empty folder gets an empty first commit', async () => {
    const dir = join(root, 'empty');
    mkdirSync(dir);
    expect(await ensureRepository(deps([dir], 'set-up'))).toBe(dir);
    expect(gitOut(dir, 'log', '--format=%s')).toBe('First commit');
  });

  it('opens a ready repository without a question', async () => {
    const { main } = makeRepo();
    try {
      const d = deps([main], 'cancel');
      expect(await ensureRepository(d)).toBe(main);
      expect(d.ask).not.toHaveBeenCalled();
    } finally {
      rmSync(dirname(main), { recursive: true, force: true });
    }
  });

  it('Choose another folder… asks again, and Cancel gives up and changes nothing', async () => {
    const dir = plainFolder();
    const other = join(root, 'other');
    mkdirSync(other);
    const again = deps([dir, other], 'other');
    again.ask.mockResolvedValueOnce('other').mockResolvedValueOnce('cancel');
    expect(await ensureRepository(again)).toBeUndefined();
    expect(again.pick).toHaveBeenCalledTimes(2);
    expect(again.ask).toHaveBeenLastCalledWith(other, { kind: 'no-repo', top: other, files: [], gitignore: false });
    expect(existsSync(join(dir, '.git'))).toBe(false);
    expect(existsSync(join(other, '.git'))).toBe(false);
  });

  it('a git with no name or email to commit with says how to set them, before anything is asked or written', async () => {
    const dir = plainFolder();
    const before = { ...process.env };
    Object.assign(process.env, { GIT_AUTHOR_NAME: '', GIT_COMMITTER_NAME: '', GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_EMAIL: '' });
    try {
      const d = deps([dir], 'set-up');
      expect(await ensureRepository(d)).toBeUndefined();
      expect(d.ask).not.toHaveBeenCalled();
      expect(String(d.failed.mock.calls[0][1])).toContain('git config --global user.email');
      expect(existsSync(join(dir, '.git'))).toBe(false);
    } finally {
      Object.assign(process.env, before);
    }
  });

  it("a set-up git refuses shows git's message and opens nothing", async () => {
    const dir = plainFolder();
    git(dir, 'init');
    writeFileSync(join(dir, '.git', 'index.lock'), '');
    const d = deps([dir], 'set-up');
    expect(await ensureRepository(d)).toBeUndefined();
    expect(d.failed).toHaveBeenCalledOnce();
    expect(String(d.failed.mock.calls[0][1])).toContain('index.lock');
  });
});
