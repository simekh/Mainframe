import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { findExecutable } from '../pty/findExecutable';
import { gitIdentityStore } from './gitIdentity';

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('saves the name and email in git\'s global settings and reads them back', async () => {
  dir = mkdtempSync(join(tmpdir(), 'mainframe-git-identity-'));
  const global = join(dir, 'gitconfig');
  writeFileSync(global, '');
  const env = { ...(process.env as Record<string, string>), GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1' };
  const git = findExecutable('git', { env, cwd: process.cwd(), platform: process.platform, files: { isExecutableFile: existsSync } })!;
  const store = gitIdentityStore(env);

  expect(await store.read(git)).toEqual({ name: '', email: '' });
  await store.save(git, { name: ' Ada ', email: ' ada@example.com ' });
  expect(await store.read(git)).toEqual({ name: 'Ada', email: 'ada@example.com' });
  expect(readFileSync(global, 'utf8')).toContain('name = Ada');
});
