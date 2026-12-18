import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The `statusLine` setting Mainframe gives a session: its script re-runs each minute, so the cache's minutes count down. */
export interface StatusLine { type: 'command'; command: string; refreshInterval: number }

const SCRIPT_FILE = 'statusline.cjs';

/**
 * The shell command that runs the script at `scriptPath` with the node on PATH (the one Mainframe found there), or null
 * when no quoting fits. Claude Code runs it through sh, or on Windows through Git Bash or else PowerShell: single quotes
 * are literal in all three, and Git Bash eats backslashes. A quote in the path would need escaping that differs.
 */
export function statusLineCommand(scriptPath: string, platform: NodeJS.Platform = process.platform): string | null {
  const path = platform === 'win32' ? scriptPath.replaceAll('\\', '/') : scriptPath;
  return path.includes("'") ? null : `node '${path}'`;
}

/**
 * Whether one of the settings files `--settings` outranks sets a status line: the user's (in CLAUDE_CONFIG_DIR, else
 * ~/.claude) and the project's two. A managed one outranks `--settings` itself. A file that can't be read or parsed
 * counts as setting one, so Mainframe's never hides the user's.
 */
function userHasOne(projectDir: string, env: Record<string, string> | undefined): boolean {
  const files = [
    join(env?.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json'),
    join(projectDir, '.claude', 'settings.json'),
    join(projectDir, '.claude', 'settings.local.json'),
  ];
  return files.some((file) => {
    try {
      return 'statusLine' in JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      return (err as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  });
}

/**
 * Mainframe's status line for a session whose files are in `dir`, written there on every launch, so one the user sets
 * later wins from the next; undefined when the user has one of their own, or its path can't be quoted or written.
 */
export function defaultStatusLine(o: { dir: string; projectDir: string; env?: Record<string, string> }): StatusLine | undefined {
  if (userHasOne(o.projectDir, o.env)) return undefined;
  const scriptPath = join(o.dir, SCRIPT_FILE);
  const command = statusLineCommand(scriptPath);
  if (command === null) return undefined;
  try {
    mkdirSync(o.dir, { recursive: true });
    // Beside this file's source in tests, beside the bundle in the app (electron.vite.config.ts puts it there), where
    // Electron reads it from inside app.asar. Written out, as the node that runs it can't read app.asar.
    writeFileSync(scriptPath, readFileSync(join(__dirname, 'statusLine.cjs')));
  } catch {
    // The line is an extra: the session starts without it.
    return undefined;
  }
  return { type: 'command', command, refreshInterval: 60 };
}
