// On macOS, notifications need a signed app with a bundle id of its own: Electron's own copy in node_modules is
// neither, so macOS refuses every notification from it. `npm start` gives this clone's copy Mainframe's id and name and
// signs it ad hoc (no Apple account needed), once: an app already signed with the id is left alone, so a second start
// never re-signs an app a running Mainframe uses. A new Electron from `npm install` comes signed as Electron, and the next
// start does it again. The check reads the signature, not the plist, so a setup whose codesign failed is done again.

export const MAC_BUNDLE_ID = 'dev.mainframe.app';
export const MAC_APP_NAME = 'Mainframe';

/**
 * Prepares the Electron app at `appPath`. `run` runs a command and returns its exit status and what it wrote to stderr.
 * `changed`: the app was prepared now; `error`: why it couldn't be, naming the command that failed.
 */
export function prepareMacElectron(appPath, run) {
  const plist = `${appPath}/Contents/Info.plist`;
  // `codesign -d` writes the identifier the app is signed with to stderr; an unsigned app has none.
  const signed = /^Identifier=(.*)$/m.exec(run('codesign', ['-d', '--verbose=1', appPath]).stderr)?.[1];
  if (signed === MAC_BUNDLE_ID) return { changed: false, error: null };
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
