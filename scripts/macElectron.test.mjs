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

/** What `codesign -d --verbose=1` says of an app signed as `id`, or of one that isn't signed. */
const signedAs = (id) =>
  id
    ? { status: 0, stderr: `Executable=${APP}/Contents/MacOS/Electron\nIdentifier=${id}\nSignature=adhoc\n` }
    : { status: 1, stderr: `${APP}: code object is not signed at all\n` };

/** A `run` that answers the signature read as signed by `signed` (an id, or null), records each command, and fails at `failAt`. */
function recorder(signed, failAt = -1) {
  const calls = [];
  const run = (cmd, args) => {
    if (cmd === 'codesign' && args[0] === '-d') return signedAs(signed);
    calls.push([cmd, args]);
    return { status: calls.length - 1 === failAt ? 1 : 0 };
  };
  return { calls, run };
}

describe('prepareMacElectron', () => {
  it('leaves an app already signed as Mainframe alone', () => {
    const { calls, run } = recorder(MAC_BUNDLE_ID);
    expect(prepareMacElectron(APP, run)).toEqual({ changed: false, error: null });
    expect(calls).toEqual([]);
  });

  it.each([
    ["Electron's own", 'com.github.Electron'],
    // An earlier start wrote Mainframe's id into the plist, then codesign failed: the signature still has the old id.
    ['a half-done setup', 'Electron'],
    ['an unsigned', null],
  ])('renames and signs %s app', (_name, signed) => {
    const { calls, run } = recorder(signed);
    expect(prepareMacElectron(APP, run)).toEqual({ changed: true, error: null });
    expect(calls).toEqual(COMMANDS);
  });

  it.each(COMMANDS.map(([cmd], at) => [at, cmd]))('stops at command %i (%s) when it fails, and says which', (at, cmd) => {
    const { calls, run } = recorder('com.github.Electron', at);
    const result = prepareMacElectron(APP, run);
    expect(calls).toEqual(COMMANDS.slice(0, at + 1));
    expect(result.changed).toBe(false);
    expect(result.error).toContain(cmd);
  });
});
