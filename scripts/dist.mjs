// `npm run dist`: builds Mainframe's installers into dist/ with electron-builder.
//   node scripts/dist.mjs [--mac|--win|--linux] [--dir] [--version x.y.z] [--unsigned]
// The version is --version, else the release tag on HEAD, else 0.0.0. The repository the installed app takes its
// updates from is GITHUB_REPOSITORY (as CI sets it), else this clone's origin when it is on GitHub. For test builds,
// MAINFRAME_UPDATE_FEED=<url> points updates at a plain web folder in its place. Nothing is uploaded: that is the
// release's job. Signing and notarizing read electron-builder's own environment variables and the keychain.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAC_BUNDLE_ID } from './macElectron.mjs';
import { githubRepo } from './release.mjs';

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const TAG = /^v((0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/;
const OPTIONS = ['--mac', '--win', '--linux', '--dir', '--version', '--unsigned'];

/** The app's version: `--version x.y.z`, else the release tag `exactTag` (on HEAD) without its v, else 0.0.0. */
export function versionFrom(args, exactTag) {
  const at = args.indexOf('--version');
  if (at >= 0) {
    const explicit = args[at + 1];
    if (!VERSION.test(explicit ?? '')) throw new Error(`--version needs a version like 1.2.3, not "${explicit ?? ''}".`);
    return explicit;
  }
  return TAG.exec(exactTag ?? '')?.[1] ?? '0.0.0';
}

/** The GitHub repository updates come from: `GITHUB_REPOSITORY` (`owner/repo`), else a GitHub `originUrl`, else null. */
export function repoFrom(env, originUrl) {
  const named = env.GITHUB_REPOSITORY ?? githubRepo(originUrl ?? '')?.replace(/^github\.com\//, '');
  if (!named) return null;
  const [owner, repo] = named.split('/');
  return { owner, repo };
}

/** electron-builder's configuration. `feedUrl` wins over `repo` as where updates come from; with neither, none. */
export function builderConfig({ version, repo, feedUrl, unsigned }) {
  const publish = feedUrl
    ? { provider: 'generic', url: feedUrl }
    : repo
      ? { provider: 'github', owner: repo.owner, repo: repo.repo, releaseType: 'draft' }
      : undefined;
  const bothArchs = ['arm64', 'x64'];
  return {
    appId: MAC_BUNDLE_ID,
    productName: 'Mainframe',
    directories: { output: 'dist' },
    files: ['out/**', 'resources/**', 'package.json'],
    asarUnpack: ['resources/**'],
    // node-pty stays as `npm ci` left it: its N-API prebuilds on macOS and Windows, its own build on Linux.
    npmRebuild: false,
    icon: 'resources/icon.png',
    extraMetadata: { version, ...(repo && { homepage: `https://github.com/${repo.owner}/${repo.repo}` }) },
    ...(publish && { publish }),
    mac: {
      // One run builds both, so the update feed (latest-mac.yml) lists both.
      target: [
        { target: 'dmg', arch: bothArchs },
        { target: 'zip', arch: bothArchs },
      ],
      // Both archs named by their arch (x64 too), so the release tells them apart; the updater picks by `arm64`.
      artifactName: '${productName}-${version}-${arch}.${ext}',
      category: 'public.app-category.developer-tools',
      hardenedRuntime: true,
      notarize: !unsigned,
      ...(unsigned && { identity: null }),
    },
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      icon: 'resources/icon.ico',
      // The name latest.yml gives the installer: the default has spaces, which GitHub turns into dots on upload.
      artifactName: '${productName}-Setup-${version}.${ext}',
    },
    nsis: { oneClick: true, perMachine: false },
    linux: {
      target: [
        { target: 'deb', arch: ['x64'] },
        { target: 'AppImage', arch: ['x64'] },
      ],
      category: 'Development',
      executableName: 'mainframe',
    },
  };
}

function gitOrNull(args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim() || null;
  } catch {
    return null;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.find((arg) => arg.startsWith('-') && !OPTIONS.includes(arg));
  if (unknown) throw new Error(`Unknown option ${unknown}. The options are ${OPTIONS.join(', ')}.`);

  process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));
  const config = builderConfig({
    version: versionFrom(args, gitOrNull(['describe', '--tags', '--exact-match', 'HEAD'])),
    repo: repoFrom(process.env, gitOrNull(['remote', 'get-url', 'origin'])),
    feedUrl: process.env.MAINFRAME_UPDATE_FEED || undefined,
    unsigned: args.includes('--unsigned'),
  });

  const { build: viteBuild } = await import('electron-vite');
  await viteBuild({});
  const { build } = await import('electron-builder');
  // A platform flag with no targets takes the targets in the config; --dir builds only the app, for this machine's arch.
  const platforms = Object.fromEntries(['mac', 'win', 'linux'].filter((p) => args.includes(`--${p}`)).map((p) => [p, []]));
  await build({ ...platforms, dir: args.includes('--dir'), config, publish: 'never' });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
