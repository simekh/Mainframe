// Opens a task's changed file in the owner's editor, or with the system's default app. The editor runs without a shell,
// on a file whose real path is inside the task's worktree.
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { resolveExecutable, type ExecutableLookup } from './pty/findExecutable';

/** A command's words, split on whitespace; `"…"` and `'…'` group words (the quotes go). Backslashes are literal, as Windows paths hold them. */
export function splitCommand(command: string): string[] {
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
  // split/join, not replaceAll: a `$&` in a path is not a replacement pattern.
  const argv = words.map((w) => w.split('{file}').join(file).split('{line}').join(String(line)));
  return words.some((w) => w.includes('{file}')) ? argv : [...argv, file];
}

/** The real path of `path` (relative to the worktree, or absolute), refused unless it is inside the worktree's real path. */
export async function fileInWorktree(worktree: string, path: string): Promise<string> {
  const root = await realpath(worktree);
  let file: string;
  try {
    file = await realpath(resolve(root, path));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('That file is gone');
    throw err;
  }
  const rel = relative(root, file);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error("That file is not in the task's worktree");
  return file;
}

/**
 * Opens the worktree's `path` at `line` (1 when null) in `editor`, run without a shell in the worktree; with no editor
 * set, with the system's default app for the file. Rejects with a sentence the diff window shows.
 */
export async function openInEditor(o: {
  worktree: string;
  path: string;
  line: number | null;
  editor: string;
  lookup: ExecutableLookup;
  launch(file: string, args: string[], cwd: string): void;
  openPath(path: string): Promise<string>;
}): Promise<void> {
  const file = await fileInWorktree(o.worktree, o.path);
  if (splitCommand(o.editor).length === 0) {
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
  o.launch(found, args, o.worktree);
}
