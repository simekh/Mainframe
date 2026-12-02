import { describe, expect, it } from 'vitest';
import { MAC_APP_NAME, MAC_BUNDLE_ID, prepareMacElectron } from './macElectron.mjs';

const APP = '/clone/node_modules/electron/dist/Electron.app';
const PLIST = `${APP}/Contents/Info.plist`;
const COMMANDS = [
  ['plutil', ['-replace', 'CFBundleIdentifier', '-string', MAC_BUNDLE_ID, PLIST]],
  ['plutil', ['-replace', 'CFBundleName', '-string', MAC_APP_NAME, PLIST]],
  ['plutil', ['-replace', 'CFBundleDisplayName', '-string', MAC_APP_NAME, PLIST]],
  ['codesign', ['--force', '--deep', '--sign', '-', APP]],
];

/** A `run` that records each command and exits with `failAt`'s status 1 there (0 elsewhere). */
function recorder(failAt = -1) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, args]);
    return { status: calls.length - 1 === failAt ? 1 : 0 };
  };
  return { calls, run };
}

describe('prepareMacElectron', () => {
  it("leaves an app that is already Mainframe's alone", () => {
    const { calls, run } = recorder();
    expect(prepareMacElectron(APP, run, () => MAC_BUNDLE_ID)).toEqual({ changed: false, error: null });
    expect(calls).toEqual([]);
  });

  it('renames and signs an app that is not', () => {
    const { calls, run } = recorder();
    expect(prepareMacElectron(APP, run, () => 'com.github.Electron')).toEqual({ changed: true, error: null });
    expect(calls).toEqual(COMMANDS);
  });

  it.each(COMMANDS.map(([cmd], at) => [at, cmd]))('stops at command %i (%s) when it fails, and says which', (at, cmd) => {
    const { calls, run } = recorder(at);
    const result = prepareMacElectron(APP, run, () => 'com.github.Electron');
    expect(calls).toEqual(COMMANDS.slice(0, at + 1));
    expect(result.changed).toBe(false);
    expect(result.error).toContain(cmd);
  });

  it("does nothing for an app that isn't there", () => {
    const { calls, run } = recorder();
    expect(prepareMacElectron(APP, run, () => null)).toEqual({ changed: false, error: null });
    expect(calls).toEqual([]);
  });
});
