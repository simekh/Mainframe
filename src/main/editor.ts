// Opens a task's changed file in the owner's editor, or with the system's default app. The editor runs without a shell,
// on a file whose real path is inside the task's worktree.
import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { resolveExecutable, type ExecutableLookup } from './pty/findExecutable';

/** A command's words, split on whitespace; `"…"` and `'…'` group words (the quotes go). Backslashes are literal, as Windows paths hold them. */
function splitCommand(command: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | null = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** The editor's argv: `{file}` and `{line}` filled in inside any word; with no `{file}` anywhere, the file goes last. */
export function editorArgv(command: string, file: string, line: number): string[] {
  const words = splitCommand(command);
  // One pass, so a `{line}` in the file's name stays; a function, so a `$&` in it is no replacement pattern.
  const argv = words.map((w) => w.replace(/\{(file|line)\}/g, (_m, key: string) => (key === 'file' ? file : String(line))));
  return words.some((w) => w.includes('{file}')) ? argv : [...argv, file];
}

/** `realpath`, with a missing path refused as `gone` says. */
async function realOrGone(path: string, gone: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(gone);
    throw err;
  }
}

/**
 * The real path of `path` (relative to the worktree, or absolute), refused unless it is a file inside the worktree's real
 * path (a folder, such as a submodule, is not).
 */
export async function fileInWorktree(worktree: string, path: string): Promise<string> {
  const root = await realOrGone(worktree, 'This task has no worktree');
  const file = await realOrGone(resolve(root, path), 'That file is gone');
  const rel = relative(root, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("That file is not in the task's worktree");
  if (!(await stat(file)).isFile()) throw new Error('That is not a file');
  return file;
}

/** What Windows runs by its standard PATHEXT; an env's own PATHEXT adds to it. */
const WINDOWS_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC';

/** Kinds of file the system's default app runs, or installs, rather than shows, beyond Windows' PATHEXT. */
const RUN_ON_OPEN: Partial<Record<NodeJS.Platform, string[]>> = {
  win32: [
    '.lnk', '.url', '.hta', '.scr', '.msi', '.msc', '.reg', '.jar', '.cpl', '.py', '.pyw', '.pif', '.application', '.appref-ms',
    '.msp', '.appx', '.msix', '.appinstaller', '.settingcontent-ms', '.chm', '.xll', '.diagcab', '.library-ms', '.search-ms',
    '.scf', '.sct', '.wsc', '.iso', '.vhd', '.vhdx',
  ],
  darwin: [
    '.app', '.command', '.tool', '.terminal', '.workflow', '.action', '.pkg', '.mpkg', '.fileloc', '.webloc', '.inetloc', '.prefpane',
    '.jar', '.py', '.pyw', '.mobileconfig', '.dmg',
  ],
  // xdg-open hands a file to the app registered for its type: Wine runs Windows programs, Java a .jar.
  linux: ['.desktop', '.jar', '.exe', '.com', '.msi', '.bat', '.cmd', '.lnk'],
};

/** Whether the system's default app would run `file` (a real file) instead of showing it. */
async function runsWhenOpened(file: string, lookup: ExecutableLookup): Promise<boolean> {
  const extension = extname(file).toLowerCase();
  if (lookup.platform === 'win32') {
    const key = Object.keys(lookup.env).find((k) => k.toUpperCase() === 'PATHEXT');
    const pathext = `${WINDOWS_PATHEXT};${key ? lookup.env[key] : ''}`.toLowerCase().split(';');
    return extension !== '' && (pathext.includes(extension) || RUN_ON_OPEN.win32!.includes(extension));
  }
  if (RUN_ON_OPEN[lookup.platform]?.includes(extension)) return true;
  return ((await stat(file)).mode & 0o111) !== 0;
}

/**
 * Opens the worktree's `path` at `line` (1 when null) in `editor`, run without a shell in the worktree; with no editor
 * set, with the system's default app for the file, unless that app would run it: then it is shown in its folder. Rejects with a sentence the diff window shows.
 */
export async function openInEditor(o: {
  worktree: string;
  path: string;
  line: number | null;
  editor: string;
  lookup: ExecutableLookup;
  launch(file: string, args: string[], cwd: string): Promise<void>;
  openPath(path: string): Promise<string>;
  showInFolder(path: string): void;
}): Promise<void> {
  const file = await fileInWorktree(o.worktree, o.path);
  if (splitCommand(o.editor).length === 0) {
    // The file is the agent's work: the system's default app must never run it.
    if (await runsWhenOpened(file, o.lookup)) {
      o.showInFolder(file);
      throw new Error('Your system would run this file, so it is shown in its folder instead; choose an editor in Settings › Git to open it.');
    }
    const failed = await o.openPath(file);
    if (failed) throw new Error(failed);
    return;
  }
  const [program, ...args] = editorArgv(o.editor, file, o.line ?? 1);
  let found: string;
  try {
    found = resolveExecutable(program, o.lookup);
  } catch (err) {
    // findExecutable runs only a .exe or .com there, so an editor installed as a .cmd shim needs its .exe named.
    if (o.lookup.platform !== 'win32') throw err;
    throw new Error(`${(err as Error).message} (on Windows, give the full path to the editor's .exe)`);
  }
  await o.launch(found, args, o.worktree);
}

/**
 * Runs the editor on its own, past Mainframe's quit: resolves once it has started, and rejects in plain words when it
 * can't be (found on PATH, yet not runnable).
 */
export function launchDetached(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, detached: true, stdio: 'ignore' });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
    // Kept on after the start: without a listener, a later error would throw in main.
    child.on('error', (err) => reject(new Error(`The editor could not start: ${err.message}`)));
  });
}
