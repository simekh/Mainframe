import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LSREGISTER,
  MAC_APP_NAME,
  MAC_BUNDLE_ID,
  MAC_ICON_FILE,
  prepareMacElectron,
  registerMacElectron,
} from './macElectron.mjs';

const APP = '/clone/node_modules/electron/dist/Electron.app';
const PLIST = `${APP}/Contents/Info.plist`;
const ICON = join(import.meta.dirname, '..', 'resources', 'icon.png');
const COMMANDS = [
  ['iconutil', ['-c', 'icns', '-o', `${APP}/Contents/Resources/${MAC_ICON_FILE}`, expect.stringMatching(/\.iconset$/)]],
  ['plutil', ['-replace', 'CFBundleIconFile', '-string', MAC_ICON_FILE, PLIST]],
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

/**
 * A `run` for an app signed as `signed` (an id, or null), whose plist names `icon`, whose signature `sealed` covers
 * what is on disk, and that `running` processes use. It records each command that changes the app and fails at `failAt`.
 */
function recorder({ signed, icon = MAC_ICON_FILE, sealed = true, running = false, failAt = -1 }) {
  const calls = [];
  const run = (cmd, args) => {
    if (cmd === 'codesign' && args[0] === '-d') return signedAs(signed);
    if (cmd === 'codesign' && args[0] === '--verify') return { status: sealed ? 0 : 1 };
    if (cmd === 'plutil' && args[0] === '-extract') return { status: 0, stdout: `${icon}\n` };
    if (cmd === 'ps') return { status: 0, stdout: `/usr/sbin/cfprefsd agent\n${running ? `${APP}/Contents/MacOS/Electron .\n` : ''}` };
    calls.push([cmd, args]);
    return { status: calls.length - 1 === failAt ? 1 : 0 };
  };
  return { calls, run };
}

describe('prepareMacElectron', () => {
  it('leaves an app already set up as Mainframe alone', () => {
    const { calls, run } = recorder({ signed: MAC_BUNDLE_ID });
    expect(prepareMacElectron(APP, ICON, run)).toEqual({ changed: false, error: null });
    expect(calls).toEqual([]);
  });

  it.each([
    ["Electron's own", { signed: 'com.github.Electron', icon: 'electron.icns' }],
    // An earlier start wrote Mainframe's id into the plist, then codesign failed: the signature still has the old id.
    ['a half-done setup', { signed: 'Electron' }],
    ['an unsigned', { signed: null }],
    // Set up before Mainframe put its icon in the bundle.
    ['an iconless Mainframe', { signed: MAC_BUNDLE_ID, icon: 'electron.icns' }],
    // The icon went in, then codesign failed: the old signature no longer covers the plist.
    ['an unsealed Mainframe', { signed: MAC_BUNDLE_ID, sealed: false }],
  ])('gives %s app the icon, the name and a signature', (_name, app) => {
    const { calls, run } = recorder(app);
    expect(prepareMacElectron(APP, ICON, run)).toEqual({ changed: true, error: null });
    expect(calls).toEqual(COMMANDS);
  });

  it('never re-signs an app a running Mainframe uses', () => {
    const { calls, run } = recorder({ signed: MAC_BUNDLE_ID, icon: 'electron.icns', running: true });
    expect(prepareMacElectron(APP, ICON, run)).toEqual({ changed: false, error: null });
    expect(calls).toEqual([]);
  });

  it.each(COMMANDS.map(([cmd], at) => [at, cmd]))('stops at command %i (%s) when it fails, and says which', (at, cmd) => {
    const { calls, run } = recorder({ signed: 'com.github.Electron', failAt: at });
    const result = prepareMacElectron(APP, ICON, run);
    expect(calls).toEqual(COMMANDS.slice(0, at + 1));
    expect(result.changed).toBe(false);
    expect(result.error).toContain(cmd);
  });
});

/** One record of `lsregister -dump Bundle`, cut down to the lines that matter. */
const record = (path, id) =>
  `--------------------------------------------------------------------------------\nbundle id:                  Mainframe (0x5498)\npath:                       ${path} (0x6de0)\nname:                       Mainframe\nidentifier:                 ${id}\ncodeInfoID:                 ${id}\n`;

describe('registerMacElectron', () => {
  const GONE = '/gone/worktree/node_modules/electron/dist/Electron.app';

  it("forgets only gone Electron copies with Mainframe's id, then registers this one", () => {
    const live = new Set([APP, '/clone2/node_modules/electron/dist/Electron.app']);
    const dump = [
      record(GONE, MAC_BUNDLE_ID),
      record('/clone2/node_modules/electron/dist/Electron.app', MAC_BUNDLE_ID),
      record('/gone/other/node_modules/electron/dist/Electron.app', 'com.github.Electron'),
      record('/gone/dist/mac-arm64/Mainframe.app', MAC_BUNDLE_ID),
      record(APP, MAC_BUNDLE_ID),
    ].join('');
    const calls = [];
    const run = (cmd, args) => {
      calls.push([cmd, args]);
      return args[0] === '-dump' ? { status: 0, stdout: dump } : { status: 0 };
    };
    expect(registerMacElectron(APP, run, (path) => live.has(path))).toBeNull();
    expect(calls.slice(1)).toEqual([
      [LSREGISTER, ['-u', GONE]],
      [LSREGISTER, ['-f', APP]],
    ]);
  });

  it.each([
    ['-dump', 'lsregister -dump'],
    ['-f', 'lsregister -f'],
  ])('says so when lsregister %s fails', (failing, error) => {
    const run = (_cmd, args) => (args[0] === failing ? { status: 1, stdout: '' } : { status: 0, stdout: record(GONE, MAC_BUNDLE_ID) });
    expect(registerMacElectron(APP, run, () => false)).toContain(error);
  });
});
