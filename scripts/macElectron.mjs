// On macOS, notifications need a signed app with a bundle id of its own: Electron's own copy in node_modules is
// neither, so macOS refuses every notification from it. `npm start` gives this clone's copy Mainframe's id and name and
// signs it ad hoc (no Apple account needed), once: an app that already has the id is left alone, so a second start never
// re-signs an app a running Mainframe uses. A new Electron from `npm install` comes unsigned, and the next start does it
// again.

export const MAC_BUNDLE_ID = 'dev.mainframe.app';
export const MAC_APP_NAME = 'Mainframe';

/**
 * Prepares the Electron app at `appPath`. `run` runs a command and returns its exit status; `readBundleId` reads the
 * Info.plist's bundle id, null when there is none to read (no app there). `changed`: the app was prepared now; `error`:
 * why it couldn't be, naming the command that failed.
 */
export function prepareMacElectron(appPath, run, readBundleId) {
  const plist = `${appPath}/Contents/Info.plist`;
  const id = readBundleId(plist);
  if (id === null || id === MAC_BUNDLE_ID) return { changed: false, error: null };
  const steps = [
    ['plutil', ['-replace', 'CFBundleIdentifier', '-string', MAC_BUNDLE_ID, plist]],
    ['plutil', ['-replace', 'CFBundleName', '-string', MAC_APP_NAME, plist]],
    ['plutil', ['-replace', 'CFBundleDisplayName', '-string', MAC_APP_NAME, plist]],
    // Last: the plist edits above break the old signature, and this one covers them.
    ['codesign', ['--force', '--deep', '--sign', '-', appPath]],
  ];
  for (const [cmd, args] of steps) {
    if (run(cmd, args).status !== 0) return { changed: false, error: `${cmd} ${args.slice(0, 2).join(' ')} failed` };
  }
  return { changed: true, error: null };
}
