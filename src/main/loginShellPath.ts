import { execFile } from 'node:child_process';

/** Runs a program and returns its stdout; null on a timeout, a non-zero exit or any other error. */
export type ShellRunner = (file: string, args: string[], timeoutMs: number) => Promise<string | null>;

const MARK = '__MAINFRAME_PATH__';
const TIMEOUT_MS = 5000;

/**
 * The PATH the user's own terminal gets: an app started from the Dock or a launcher has only a minimal one. Asks the
 * shell as a login shell, so its rc files run, and reads the PATH between markers (rc files may print too). Null when
 * it can't be had.
 */
export async function loginShellPath(shell: string, run: ShellRunner): Promise<string | null> {
  const out = await run(shell, ['-ilc', `printf "${MARK}%s${MARK}" "$PATH"`], TIMEOUT_MS);
  const match = out && new RegExp(`${MARK}(.*?)${MARK}`, 's').exec(out);
  return match && match[1] ? match[1] : null;
}

/** The real runner: stdin closed so an interactive shell never waits for input. */
export const runShell: ShellRunner = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    const child = execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
    child.stdin?.end();
  });
