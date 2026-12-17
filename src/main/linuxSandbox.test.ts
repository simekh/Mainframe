import { describe, expect, it } from 'vitest';
import { sandboxOff } from './linuxSandbox';

const AI = '/home/me/Mainframe.AppImage';

describe('sandboxOff', () => {
  it.each([
    ['AppImage on a restricted Ubuntu', 'linux', true, AI, '1\n', true],
    ['AppImage where the restriction is 0', 'linux', true, AI, '0\n', false],
    ['AppImage where the restriction is unreadable', 'linux', true, AI, null, false],
    ['.deb (no APPIMAGE) on a restricted Ubuntu', 'linux', true, undefined, '1\n', false],
    ['a clone (not packaged)', 'linux', false, AI, '1\n', false],
    ['macOS', 'darwin', true, AI, '1\n', false],
    ['Windows', 'win32', true, AI, '1\n', false],
  ] as const)('%s', (_name, platform, packaged, appImage, restriction, expected) => {
    expect(sandboxOff({ platform, packaged, appImage, restriction: () => restriction })).toBe(expected);
  });
});
