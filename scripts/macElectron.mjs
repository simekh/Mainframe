// On macOS, notifications need a signed app with a bundle id of its own: Electron's own copy in node_modules is
// neither, so macOS refuses every notification from it. `npm start` gives this clone's copy Mainframe's id, name and
// icon (banners take the icon from the bundle, not from the Dock, and macOS keeps the first icon an id shows on a
// banner for good, so the icon goes in with the id, never after it) and signs it ad hoc (no Apple account needed), once:
// an app already set up is left alone, and an app something runs from is never re-signed, so a second start never
// touches an app a running Mainframe uses. A new Electron from `npm install` comes signed as Electron, and the next
// start does it again. The check reads the signature, not only the plist, so a setup whose codesign failed is done again.
//
// Every clone and worktree gives its copy the same id. macOS keeps a registration for each, also after its folder is
// deleted, and can pick a deleted one for the id, refusing every banner. So each start forgets the gone copies and
// registers this one.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Not `dev.mainframe.app`, the id the Mac app had up to 0.5.0: old setups had given it Electron's icon, which macOS
// keeps showing on that id's banners.
export const MAC_BUNDLE_ID = 'dev.mainframe.desktop';
export const MAC_APP_NAME = 'Mainframe';
export const MAC_ICON_FILE = 'mainframe.icns';
export const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/**
 * Prepares the Electron app at `appPath`, with `iconPng` (1024 px) as its icon. `run` runs a command and returns its
 * exit status and what it wrote. `changed`: the app was prepared now; `error`: why it couldn't be, naming the command
 * that failed.
 */
export function prepareMacElectron(appPath, iconPng, run) {
  const plist = `${appPath}/Contents/Info.plist`;
  // `codesign -d` writes the identifier the app is signed with to stderr; an unsigned app has none.
  const signed = /^Identifier=(.*)$/m.exec(run('codesign', ['-d', '--verbose=1', appPath]).stderr)?.[1];
  const done =
    signed === MAC_BUNDLE_ID &&
    run('plutil', ['-extract', 'CFBundleIconFile', 'raw', plist]).stdout?.trim() === MAC_ICON_FILE &&
    run('codesign', ['--verify', appPath]).status === 0;
  if (done) return { changed: false, error: null };
  const running = run('ps', ['-axww', '-o', 'command=']).stdout?.split('\n').some((line) => line.startsWith(`${appPath}/`));
  if (running) return { changed: false, error: null };

  // iconutil makes an icns from a folder of PNGs; the 1024 px one alone is enough, and macOS scales it down.
  const dir = mkdtempSync(join(tmpdir(), 'mainframe-icon-'));
  try {
    const iconset = join(dir, 'mainframe.iconset');
    mkdirSync(iconset);
    copyFileSync(iconPng, join(iconset, 'icon_512x512@2x.png'));
    const steps = [
      ['iconutil', ['-c', 'icns', '-o', `${appPath}/Contents/Resources/${MAC_ICON_FILE}`, iconset]],
      ['plutil', ['-replace', 'CFBundleIconFile', '-string', MAC_ICON_FILE, plist]],
      ['plutil', ['-replace', 'CFBundleIdentifier', '-string', MAC_BUNDLE_ID, plist]],
      ['plutil', ['-replace', 'CFBundleName', '-string', MAC_APP_NAME, plist]],
      ['plutil', ['-replace', 'CFBundleDisplayName', '-string', MAC_APP_NAME, plist]],
      // Last: the changes above break the old signature, and this one covers them.
      ['codesign', ['--force', '--deep', '--sign', '-', appPath]],
    ];
    for (const [cmd, args] of steps) {
      if (run(cmd, args).status !== 0) return { changed: false, error: `${cmd} ${args.slice(0, 2).join(' ')} failed` };
    }
    return { changed: true, error: null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Registers the app at `appPath` with LaunchServices, after unregistering every Electron copy with Mainframe's id
 * whose folder is gone (`exists` says which are there; one on an unplugged disk counts as gone, and its own next start
 * registers it again). Only copies in a `node_modules/electron`, as this script makes them, are touched. Returns why it
 * failed, or null.
 */
export function registerMacElectron(appPath, run, exists) {
  const dump = run(LSREGISTER, ['-dump', 'Bundle']);
  if (dump.status !== 0) return 'lsregister -dump failed';
  for (const entry of dump.stdout.split(/^-{20,}$/m)) {
    const path = /^path:\s+(.+) \(0x[0-9a-f]+\)$/m.exec(entry)?.[1];
    const id = /^identifier:\s+(.+)$/m.exec(entry)?.[1];
    if (id === MAC_BUNDLE_ID && path?.endsWith('/node_modules/electron/dist/Electron.app') && !exists(path)) {
      run(LSREGISTER, ['-u', path]);
    }
  }
  return run(LSREGISTER, ['-f', appPath]).status === 0 ? null : 'lsregister -f failed';
}
