import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * An environment whose Claude Code config folder sets a status line of the user's own, so a session's settings hold
 * only Mainframe's hooks, whatever the machine running the tests has in ~/.claude.
 */
export function ownStatusLineEnv(): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'mainframe-claude-config-'));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'mine' } }));
  return { CLAUDE_CONFIG_DIR: dir };
}
