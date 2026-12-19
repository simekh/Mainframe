import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { editorArgv, fileInWorktree, openInEditor } from './editor';
import { mac, win as winLookup } from './testing/lookups';

const root = mkdtempSync(join(tmpdir(), 'mainframe-editor-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const worktree = join(root, 'worktree');
mkdirSync(worktree);
writeFileSync(join(worktree, 'a.ts'), 'x\n');
const outsideFile = join(root, 'outside.txt');
writeFileSync(outsideFile, 'secret\n');
symlinkSync(outsideFile, join(worktree, 'link-out'));

const launched: [string, string[], string][] = [];
const o = {
  worktree,
  path: 'a.ts',
  line: 7 as number | null,
  editor: 'code --goto {file}:{line}',
  lookup: mac({ PATH: '/bin' }, '/bin/code'),
  launch: (file: string, args: string[], cwd: string) => void launched.push([file, args, cwd]),
  openPath: async (_p: string) => '',
};

it.each([
  ['code --goto {file}:{line}', ['code', '--goto', '/w/a.ts:7']],
  ['"/Apps/My Editor/bin/ed" -l {line} {file}', ['/Apps/My Editor/bin/ed', '-l', '7', '/w/a.ts']],
  ["ed '{file}'", ['ed', '/w/a.ts']],
  ['C:\\Tools\\ed.exe', ['C:\\Tools\\ed.exe', '/w/a.ts']],
])('editorArgv(%s)', (command, argv) => expect(editorArgv(command, '/w/a.ts', 7)).toEqual(argv));

it.each([
  ['a parent path', '../outside.txt'],
  ['an absolute path', () => outsideFile],
  ['a link out of the worktree', 'link-out'],
])('fileInWorktree refuses %s', async (_n, path) => {
  await expect(fileInWorktree(worktree, typeof path === 'function' ? path() : path)).rejects.toThrow("That file is not in the task's worktree");
});

it('fileInWorktree says a missing file is gone', async () => {
  await expect(fileInWorktree(worktree, 'missing.ts')).rejects.toThrow('That file is gone');
});

it('with an editor set, it runs the program in the worktree at the line, or line 1 without one', async () => {
  launched.length = 0;
  await openInEditor(o);
  await openInEditor({ ...o, line: null });
  const file = realpathSync(join(worktree, 'a.ts'));
  expect(launched).toEqual([
    ['/bin/code', ['--goto', `${file}:7`], worktree],
    ['/bin/code', ['--goto', `${file}:1`], worktree],
  ]);
});

it('with no editor set, the system opens the file', async () => {
  const opened: string[] = [];
  await openInEditor({ ...o, editor: '', openPath: async (p) => (opened.push(p), '') });
  expect(opened).toEqual([realpathSync(join(worktree, 'a.ts'))]);
});

it("the system's refusal to open the file is passed on", async () => {
  await expect(openInEditor({ ...o, editor: '', openPath: async () => 'No app opens .ts files' })).rejects.toThrow('No app opens .ts files');
});

it('an editor that is not on PATH is refused, with a hint on Windows', async () => {
  await expect(openInEditor({ ...o, editor: 'code {file}', lookup: winLookup({ Path: 'C:\\bin' }, 'C:\\bin\\code.cmd') })).rejects.toThrow(
    /code was not found.*give the full path to the editor's \.exe/,
  );
});
