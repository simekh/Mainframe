import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { editorArgv, fileInWorktree, launchDetached, openInEditor } from './editor';
import type { ExecutableLookup } from './pty/findExecutable';
import { linux, mac, win as winLookup } from './testing/lookups';

// The system's own spelling, as the code under test reads it (a Windows short name such as RUNNER~1 comes out long).
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'mainframe-editor-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const worktree = join(root, 'worktree');
mkdirSync(worktree);
writeFileSync(join(worktree, 'a.ts'), 'x\n');
const outsideFile = join(root, 'outside.txt');
writeFileSync(outsideFile, 'secret\n');
// Windows makes links only with Developer Mode on, and sets no exec bits.
const posix = process.platform !== 'win32';
if (posix) symlinkSync(outsideFile, join(worktree, 'link-out'));
mkdirSync(join(worktree, 'sub'));
writeFileSync(join(worktree, '..notes'), 'x\n');
for (const name of ['run.bat', 'tool.js', 'go.command', 'Go.CMD', 'old.pif', 'app.jar', 'launch.desktop']) writeFileSync(join(worktree, name), 'x\n');
const WIN_RUN = ['.xll', '.diagcab', '.library-ms', '.search-ms', '.scf', '.sct', '.wsc', '.iso', '.vhd', '.vhdx'];
const MAC_RUN = ['.mobileconfig', '.dmg'];
for (const ext of [...WIN_RUN, ...MAC_RUN]) writeFileSync(join(worktree, `f${ext}`), 'x\n');
writeFileSync(join(worktree, 'script'), '#!/bin/sh\n');
chmodSync(join(worktree, 'script'), 0o755);

const launched: [string, string[], string][] = [];
const shown: string[] = [];
const o = {
  worktree,
  path: 'a.ts',
  line: 7 as number | null,
  editor: 'code --goto {file}:{line}',
  lookup: mac({ PATH: '/bin' }, '/bin/code'),
  launch: async (file: string, args: string[], cwd: string) => void launched.push([file, args, cwd]),
  openPath: async (_p: string) => '',
  showInFolder: (p: string) => void shown.push(p),
};

it.each([
  ['code --goto {file}:{line}', ['code', '--goto', '/w/a.ts:7']],
  ['"/Apps/My Editor/bin/ed" -l {line} {file}', ['/Apps/My Editor/bin/ed', '-l', '7', '/w/a.ts']],
  ["ed '{file}'", ['ed', '/w/a.ts']],
  ['C:\\Tools\\ed.exe', ['C:\\Tools\\ed.exe', '/w/a.ts']],
])('editorArgv(%s)', (command, argv) => expect(editorArgv(command, '/w/a.ts', 7)).toEqual(argv));

it("editorArgv leaves a {line} in the file's own name as it is", () => {
  expect(editorArgv('ed -l {line} {file}', '/w/{line}.ts', 7)).toEqual(['ed', '-l', '7', '/w/{line}.ts']);
});

const outside = "That file is not in the task's worktree";
it.each<[string, string, string, string]>([
  ['a parent path', worktree, '../outside.txt', outside],
  ['an absolute path', worktree, outsideFile, outside],
  ...(posix ? [['a link out of the worktree', worktree, 'link-out', outside] as [string, string, string, string]] : []),
  ['a missing file', worktree, 'missing.ts', 'That file is gone'],
  ['a folder', worktree, 'sub', 'That is not a file'],
  ['a gone worktree', join(root, 'gone'), 'a.ts', 'This task has no worktree'],
])('fileInWorktree refuses %s', async (_n, tree, path, message) => {
  await expect(fileInWorktree(tree, path)).rejects.toThrow(message);
});

it('fileInWorktree takes a file whose name starts with two dots', async () => {
  expect(await fileInWorktree(worktree, '..notes')).toBe(join(worktree, '..notes'));
});

it('a path out of the worktree runs and opens nothing', async () => {
  const opened: string[] = [];
  launched.length = 0;
  await expect(openInEditor({ ...o, path: '../outside.txt' })).rejects.toThrow("That file is not in the task's worktree");
  await expect(openInEditor({ ...o, editor: '', path: '../outside.txt', openPath: async (p) => (opened.push(p), '') })).rejects.toThrow();
  expect([launched, opened]).toEqual([[], []]);
});

it.each<[string, string, ExecutableLookup]>([
  ['win32 .bat', 'run.bat', winLookup({ Path: 'C:\\bin', PATHEXT: '.COM;.EXE;.BAT;.CMD' })],
  ['win32 PATHEXT in any case', 'Go.CMD', winLookup({ Path: 'C:\\bin', PATHEXT: '.com;.exe;.bat;.cmd' })],
  ['win32 .js, with no PATHEXT', 'tool.js', winLookup({ Path: 'C:\\bin' })],
  ['win32 .js, with a PATHEXT that leaves it out', 'tool.js', winLookup({ Path: 'C:\\bin', PATHEXT: '.EXE' })],
  ['win32 .pif', 'old.pif', winLookup({ Path: 'C:\\bin' })],
  ['darwin .command', 'go.command', mac({ PATH: '/bin' })],
  ['darwin .jar', 'app.jar', mac({ PATH: '/bin' })],
  ['linux .desktop', 'launch.desktop', linux({ PATH: '/bin' })],
  ...WIN_RUN.map((ext): [string, string, ExecutableLookup] => [`win32 ${ext}`, `f${ext}`, winLookup({ Path: 'C:\\bin' })]),
  ...MAC_RUN.map((ext): [string, string, ExecutableLookup] => [`darwin ${ext}`, `f${ext}`, mac({ PATH: '/bin' })]),
  ...(posix ? [['a POSIX file with an exec bit', 'script', linux({ PATH: '/bin' })] as [string, string, ExecutableLookup]] : []),
])('with no editor set, %s is shown in its folder, never opened', async (_n, path, lookup) => {
  const opened: string[] = [];
  shown.length = 0;
  await expect(openInEditor({ ...o, editor: '', path, lookup, openPath: async (p) => (opened.push(p), '') })).rejects.toThrow(
    'Your system would run this file, so it is shown in its folder instead; choose an editor in Settings › Git to open it.',
  );
  expect([opened, shown]).toEqual([[], [join(worktree, path)]]);
});

it('with an editor set, it runs the program in the worktree at the line, or line 1 without one', async () => {
  launched.length = 0;
  await openInEditor(o);
  await openInEditor({ ...o, line: null });
  const file = join(worktree, 'a.ts');
  expect(launched).toEqual([
    ['/bin/code', ['--goto', `${file}:7`], worktree],
    ['/bin/code', ['--goto', `${file}:1`], worktree],
  ]);
});

it('with no editor set, the system opens the file', async () => {
  const opened: string[] = [];
  await openInEditor({ ...o, editor: '', openPath: async (p) => (opened.push(p), '') });
  expect(opened).toEqual([join(worktree, 'a.ts')]);
});

it("the system's refusal to open the file is passed on", async () => {
  await expect(openInEditor({ ...o, editor: '', openPath: async () => 'No app opens .ts files' })).rejects.toThrow('No app opens .ts files');
});

it('an editor that is not on PATH is refused, with a hint on Windows', async () => {
  await expect(openInEditor({ ...o, editor: 'code {file}', lookup: winLookup({ Path: 'C:\\bin' }, 'C:\\bin\\code.cmd') })).rejects.toThrow(
    /code was not found.*give the full path to the editor's \.exe/,
  );
});

it('launchDetached resolves once the program has started, and rejects in plain words when it cannot start', async () => {
  // Not in the folder the tests delete: on Windows, a program still running there keeps it from being deleted.
  await expect(launchDetached(process.execPath, ['-e', ''], tmpdir(), process.env)).resolves.toBeUndefined();
  await expect(launchDetached(join(root, 'no-such-program'), [], tmpdir(), process.env)).rejects.toThrow(/^The editor could not start: /);
});
