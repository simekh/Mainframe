import { describe, expect, it, vi } from 'vitest';
import { loginShellPath } from './loginShellPath';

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
    expect(run).toHaveBeenCalledWith('/bin/zsh', ['-ilc', `printf "${M}%s${M}" "$PATH"`], 5000);
  });
});
