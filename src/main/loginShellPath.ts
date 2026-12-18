import { spawn } from 'node:child_process';

/** Runs a program and returns its stdout once `until` matches it; null on a timeout, an exit before it or any other error. */
export type ShellRunner = (file: string, args: string[], until: RegExp, timeoutMs: number) => Promise<string | null>;

const MARK = '__MAINFRAME_PATH__';
const TIMEOUT_MS = 5000;

/** The user's login shell: their account's, else SHELL, else /bin/sh. `userInfo` throws for a user with no passwd entry. */
export function loginShell(userInfo: () => { shell: string | null }, env: NodeJS.ProcessEnv): string {
  let shell: string | null = null;
  try {
    shell = userInfo().shell;
  } catch {
    // No passwd entry: SHELL or /bin/sh below.
  }
  return shell || env.SHELL || '/bin/sh';
}

/**
 * The PATH the user's own terminal gets: an app started from the Dock or a launcher has only a minimal one. Asks the
 * shell as a login shell, so its rc files run, and reads the PATH between markers (rc files may print too). Null when
 * it can't be had.
 */
export async function loginShellPath(shell: string, run: ShellRunner): Promise<string | null> {
  const until = new RegExp(`${MARK}(.*?)${MARK}`, 's');
  const out = await run(shell, ['-ilc', `printf "${MARK}%s${MARK}" "$PATH"`], until, TIMEOUT_MS);
  const match = out && until.exec(out);
  return match && match[1] ? match[1] : null;
}

/**
 * The real runner. It answers from the output alone, never from the shell's exit: an rc file's background job holds the
 * output open, and an interactive shell ignores SIGTERM. stdin is closed so the shell never waits for input.
 */
export const runShell: ShellRunner = (file, args, until, timeoutMs) =>
  new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const done = (result: string | null) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.kill('SIGKILL');
      resolve(result);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      if (until.test(out)) done(out);
    });
    child.on('error', () => done(null));
    child.on('close', () => done(until.test(out) ? out : null));
    child.stdin.end();
  });
