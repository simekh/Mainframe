import { describe, expect, it, vi } from 'vitest';
import { loginShell, loginShellPath, runShell } from './loginShellPath';

const M = '__MAINFRAME_PATH__';

describe('loginShellPath', () => {
  it.each([
    ['rc-file noise before and after the markers', `welcome\n${M}/opt/bin:/usr/bin${M}\nbye`, '/opt/bin:/usr/bin'],
    ['no markers', 'just noise', null],
    ['a runner that failed', null, null],
    ['an empty PATH between the markers', `${M}${M}`, null],
  ])('%s', async (_name, output, expected) => {
    expect(await loginShellPath('/bin/zsh', async () => output)).toBe(expected);
  });

  it('runs the shell as an interactive login shell with a 5 s timeout', async () => {
    const run = vi.fn(async () => null);
    await loginShellPath('/bin/zsh', run);
    expect(run).toHaveBeenCalledWith('/bin/zsh', ['-ilc', `printf "${M}%s${M}" "$PATH"`], expect.any(RegExp), 5000);
  });
});

// The app asks no login shell on Windows.
describe.skipIf(process.platform === 'win32')('runShell', () => {
  const until = new RegExp(`${M}.*?${M}`, 's');
  it.each([
    // An rc file that starts a background job, or never returns, holds the shell's output open: the answer can't wait for its exit.
    ['answers as soon as the output is in, without waiting for the shell to end', `printf "${M}/opt/bin${M}"; sleep 30`, `${M}/opt/bin${M}`],
    ['gives up on its own timer when the output never comes, even from a shell that ignores SIGTERM', "trap '' TERM; sleep 30", null],
    ['is null when the shell ends without the output', 'exit 3', null],
  ])('%s', async (_name, script, expected) => {
    const started = Date.now();
    expect(await runShell('/bin/sh', ['-c', script], until, 500)).toBe(expected);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('is null when the shell does not exist', async () => {
    expect(await runShell('/no/such/shell', [], until, 500)).toBeNull();
  });
});

describe('loginShell', () => {
  const noUser = () => {
    throw new Error('no passwd entry');
  };
  it.each([
    ["the user's shell", () => ({ shell: '/bin/zsh' }), { SHELL: '/bin/bash' }, '/bin/zsh'],
    ['SHELL when the user has none', () => ({ shell: null }), { SHELL: '/bin/bash' }, '/bin/bash'],
    ['SHELL when the user has no passwd entry', noUser, { SHELL: '/bin/bash' }, '/bin/bash'],
    ['/bin/sh with neither', noUser, {}, '/bin/sh'],
  ])('is %s', (_name, userInfo, env, expected) => {
    expect(loginShell(userInfo, env)).toBe(expected);
  });
});
