// `npm run release [x.y.z] [--yes] [--unsigned] [--skip-tests]`: cuts a release of this clone. On GitHub, with gh, it
// first makes sure CI's Tests (.github/workflows/test.yml) passed on the commit it releases. It moves the notes under
// `## Unreleased` in CHANGELOG.md to a `## <version> · <date>` section, commits that, tags it `v<version>` and pushes
// both to the branch's remote. The app reads those two things (the tag and the heading) to tell users about the release.
// On GitHub, with gh, it then publishes the installers: a draft release for the tag, the Mac files built and signed
// here (scripts/dist.mjs), the Windows and Linux files from CI (.github/workflows/release.yml), and once all are there
// the draft becomes the latest release. `npm run release -- --finish x.y.z` picks that up again for a pushed tag.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

// Numbers without leading zeros, as the app's parseTag reads them.
const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const OPTIONS = '--yes, --unsigned, --skip-tests and --finish <version>';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parts = (match) => match.slice(1).map(Number);

function isNewer(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** The version to release: `explicit` when given (it must be x.y.z and newer than the newest tag), else a minor bump when the notes have a `New:` line, else a patch bump. */
export function nextVersion(newestTag, unreleased, explicit) {
  const base = newestTag === null ? null : parts(TAG.exec(newestTag) ?? []);
  if (explicit !== undefined) {
    const match = VERSION.exec(explicit);
    if (!match) throw new Error(`"${explicit}" is not a version like 1.2.3.`);
    if (base && !isNewer(parts(match), base)) throw new Error(`${explicit} is not newer than ${newestTag}.`);
    return explicit;
  }
  if (!base) return '0.1.0';
  const [major, minor, patch] = base;
  return /^New:/m.test(unreleased) ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/** Where the Unreleased section's lines are, as indexes into `lines`: [heading, end), the end being the next `## ` heading or the end of the file. */
function unreleasedRange(lines) {
  const heading = lines.findIndex((line) => /^##\s+Unreleased\s*$/i.test(line));
  if (heading < 0) return null;
  let end = lines.findIndex((line, i) => i > heading && /^##\s/.test(line));
  if (end < 0) end = lines.length;
  return [heading, end];
}

/** The notes under `## Unreleased`, without blank lines around them; '' when there are none. */
export function unreleasedNotes(changelog) {
  const lines = changelog.split('\n');
  const range = unreleasedRange(lines);
  return range ? lines.slice(range[0] + 1, range[1]).join('\n').trim() : '';
}

/** Renames `## Unreleased` to `## <version> · <date>`, with a new, empty `## Unreleased` above it. */
export function cutRelease(changelog, version, date) {
  const lines = changelog.split('\n');
  const range = unreleasedRange(lines);
  if (!range) throw new Error('CHANGELOG.md has no "## Unreleased" section.');
  lines.splice(range[0], 1, '## Unreleased', '', `## ${version} · ${date}`);
  return { changelog: lines.join('\n') };
}

/**
 * The remote's repository as gh's `--repo` takes it, `github.com/OWNER/REPO`, from an https or ssh URL
 * (`https://github.com/o/r.git`, `git@github.com:o/r.git`, `ssh://git@github.com/o/r`). Null when it is not on github.com.
 */
export function githubRepo(url) {
  const match = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?github\.com(?::\d+)?[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url);
  return match ? `github.com/${match[1]}/${match[2]}` : null;
}

/** The command line: `--yes`, `--unsigned`, `--skip-tests`, `--finish <x.y.z>` and an explicit version. Throws on anything else. */
export function parseArgs(argv) {
  const parsed = { yes: false, unsigned: false, skipTests: false, finish: null, explicit: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--yes') parsed.yes = true;
    else if (arg === '--unsigned') parsed.unsigned = true;
    else if (arg === '--skip-tests') parsed.skipTests = true;
    else if (arg === '--finish') {
      parsed.finish = argv[++i] ?? '';
      if (!VERSION.test(parsed.finish)) throw new Error(`--finish needs a version like 1.2.3, not "${parsed.finish}".`);
    } else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}. The options are ${OPTIONS}.`);
    else parsed.explicit ??= arg;
  }
  return parsed;
}

const API_KEY = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];

/**
 * Null when this Mac can sign and notarize; else why not. `identities` is `security find-identity -v -p codesigning`'s
 * output. Notarizing takes a notarytool keychain profile or an App Store Connect API key, as electron-builder reads them.
 */
export function signingReady(env, identities) {
  const problems = [];
  if (!identities.includes('"Developer ID Application:')) {
    problems.push('No "Developer ID Application" signing identity is in the keychain.');
  }
  if (!env.APPLE_KEYCHAIN_PROFILE) {
    const missing = API_KEY.filter((name) => !env[name]);
    if (missing.length === API_KEY.length) {
      problems.push(`Notarizing needs APPLE_KEYCHAIN_PROFILE (a notarytool keychain profile), or ${API_KEY.join(', ')}.`);
    } else if (missing.length) {
      problems.push(`The App Store Connect API key is missing ${missing.join(', ')}.`);
    }
  }
  return problems.length ? `${problems.join(' ')} Set them up, or release with --unsigned.` : null;
}

/**
 * Null when this machine can publish the installers; else why not. `actool` returns what `actool --version` prints
 * (empty without it). `signing` is signingProblem, asked last: it runs macOS's `security`. Checked before the tag is
 * pushed, which can't be undone.
 */
export function publishProblem({ platform, signedIn, actool, signing }) {
  if (platform !== 'darwin') return 'The Mac app is built during the release, which needs a Mac, signed or not. Release from macOS.';
  if (!signedIn) return 'gh is not signed in to GitHub. Run: gh auth login';
  // The Mac app's icon is an Icon Composer file, which only Xcode 26's actool compiles.
  const xcode = /<key>short-bundle-version<\/key>\s*<string>(\d+)/.exec(actool())?.[1];
  if (!(Number(xcode) >= 26)) {
    return "The Mac app's icon needs Xcode 26 or newer, not only the Command Line Tools. Install Xcode, then run: sudo xcode-select -s /Applications/Xcode.app";
  }
  const problem = signing();
  return problem && `The Mac app can't be signed: ${problem}`;
}

/** The jobs of a finished CI run that keep it from being green. */
export const redJobs = (jobs) => jobs.filter((job) => !['success', 'skipped'].includes(job.conclusion));

/**
 * Null when CI's Tests passed on the commit `sha`; else why it can't be released. `run` is its latest finished Tests
 * run, undefined when there is none. Checked before the tag is pushed, which can't be undone.
 */
export function testsProblem(sha, run) {
  const commit = sha.slice(0, 7);
  const anyway = 'To release anyway, add --skip-tests.';
  if (!run) return `There is no Tests run for ${commit} on GitHub. If it was only just pushed, try again in a minute. ${anyway}`;
  if (run.conclusion === 'success') return null;
  const red = redJobs(run.jobs).map((job) => `${job.name} ${job.conclusion}`);
  return `Tests are not green on ${commit}: ${red.join(', ') || run.conclusion}.\n${run.url}\nJobs cancelled because GitHub had no runner are re-run on their own (rerun-dropped.yml): try again once they pass. ${anyway}`;
}

/**
 * The environment the Mac build runs in: the updates come from `repo` (`github.com/OWNER/REPO`), the repository
 * published to, never from a feed or repository left in the shell. A signed app that took its updates elsewhere
 * can't be recalled.
 */
export function macBuildEnv(env, repo) {
  const { MAINFRAME_UPDATE_FEED: _feed, ...rest } = env;
  return { ...rest, GITHUB_REPOSITORY: repo.replace(/^github\.com\//, '') };
}

/**
 * The remote `--finish` publishes to: the branch's, as a release pushes to; on a checked-out tag, which has no branch,
 * the one remote that has the tag (`remotesWithTag()` lists them). Throws when that is none or several.
 */
export function finishRemote(branchRemote, remotesWithTag, tag) {
  if (branchRemote && branchRemote !== '.') return branchRemote;
  const remotes = remotesWithTag();
  if (remotes.length === 1) return remotes[0];
  if (!remotes.length) throw new Error(`No remote has the tag ${tag}. Push it first, or check out the branch the release was pushed from.`);
  throw new Error(`${remotes.join(' and ')} both have the tag ${tag}. Check out the branch the release was pushed from, at ${tag}.`);
}

/** The labels of the files built and signed on the Mac. */
const MAC_ASSETS = new Set(['latest-mac.yml', 'an arm64 .dmg', 'an x64 .dmg', 'an arm64 .zip', 'an x64 .zip']);

/** The files a release needs, each a label and a test of a file's name. */
function expectedAssets(version) {
  // The version stands alone in the name: 1.2.3 is not in Mainframe-11.2.3.zip.
  const versioned = new RegExp(`(^|[-_])${version.replaceAll('.', '\\.')}([-_.]|$)`);
  const file = (ext, word = '') => (name) => versioned.test(name) && name.includes(word) && name.endsWith(ext);
  const exactly = (expected) => (name) => name === expected;
  return [
    { label: 'latest-mac.yml', test: exactly('latest-mac.yml') },
    { label: 'an arm64 .dmg', test: file('.dmg', 'arm64') },
    { label: 'an x64 .dmg', test: file('.dmg', 'x64') },
    { label: 'an arm64 .zip', test: file('.zip', 'arm64') },
    { label: 'an x64 .zip', test: file('.zip', 'x64') },
    { label: 'latest.yml', test: exactly('latest.yml') },
    { label: 'a Setup .exe', test: file('.exe', 'Setup') },
    { label: 'latest-linux.yml', test: exactly('latest-linux.yml') },
    { label: 'a .deb', test: file('.deb') },
    { label: 'an .AppImage', test: file('.AppImage') },
  ];
}

/** What the release of `version` still lacks, as labels such as `an x64 .dmg`, given its files' `names`. */
export function missingAssets(version, names) {
  return expectedAssets(version)
    .filter((expected) => !names.some(expected.test))
    .map((expected) => expected.label);
}

/**
 * The files an update feed (latest*.yml) names that are not among `names`: the app's update request would 404 on them.
 * Throws when it names none: the app would find nothing to download.
 */
export function feedFilesMissing(feed, names) {
  const named = [...feed.matchAll(/^ *(?:- )?(?:url|path): *(\S+)/gm)].map((match) => match[1]);
  if (!named.length) throw new Error('The update feed names no files.');
  return [...new Set(named)].filter((name) => !names.includes(name));
}

/** `17 Nov 2026`, the date format the app's changelog parser expects. */
function formatDate(now) {
  return `${now.getDate()} ${MONTHS[now.getMonth()]} ${now.getFullYear()}`;
}

/** Git that never prompts, as NO_PROMPTS in src/main/git.ts. A terminal's credential helpers still work. */
const REMOTE_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
const REMOTE_FLAGS = ['-c', 'credential.interactive=false'];

function git(args, { remote = false } = {}) {
  return execFileSync('git', [...(remote ? REMOTE_FLAGS : []), ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
    env: remote ? REMOTE_ENV : process.env,
  }).trim();
}

export function gitOrEmpty(args) {
  try {
    return git(args);
  } catch {
    return '';
  }
}

/** The newest plain v<x.y.z> tag, or null. Pre-release tags such as v1.0.0-rc.1 don't count. */
function newestTag() {
  const tags = git(['tag', '--list', 'v*']).split('\n').filter((tag) => TAG.test(tag));
  tags.sort((a, b) => (isNewer(parts(TAG.exec(a)), parts(TAG.exec(b))) ? 1 : -1));
  return tags.length ? tags[tags.length - 1] : null;
}

function ghAvailable() {
  return spawnSync('gh', ['--version'], { stdio: 'ignore' }).status === 0;
}

/** Null when this machine can publish the installers to `repo` (`github.com/OWNER/REPO`); else why not. */
function machineProblem(repo, unsigned) {
  const host = repo.split('/')[0];
  return publishProblem({
    platform: process.platform,
    signedIn: spawnSync('gh', ['auth', 'status', '--hostname', host], { stdio: 'ignore' }).status === 0,
    actool: () => spawnSync('actool', ['--version'], { encoding: 'utf8' }).stdout ?? '',
    signing: () => signingProblem(unsigned),
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The release's steps on GitHub, each through gh on `repo`. */
function github(repo) {
  const gh = (args, options = {}) => {
    const result = spawnSync('gh', [...args, '--repo', repo], { encoding: 'utf8', ...options });
    if (result.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(result.stderr || '').trim()}`);
    return result.stdout;
  };
  return {
    createDraft: (tag, version, notes) =>
      gh(['release', 'create', tag, '--draft', '--verify-tag', '--title', version, '--notes-file', '-'], { input: notes }),
    assetNames: (tag) => JSON.parse(gh(['release', 'view', tag, '--json', 'assets'])).assets.map((asset) => asset.name),
    upload: (tag, files) => gh(['release', 'upload', tag, ...files, '--clobber']),
    publish: (tag) => gh(['release', 'edit', tag, '--draft=false', '--latest']),
    /**
     * The latest Tests run of the push of `sha` to `branch`, with its jobs, undefined when there is none; one still going
     * is waited for. A run started by hand doesn't count: it may be narrowed to a few tests.
     */
    async finishedTests(sha, branch) {
      const latest = () =>
        JSON.parse(gh(['run', 'list', '--workflow', 'test.yml', '--commit', sha, '--branch', branch, '--event', 'push', '--json', 'databaseId,status', '-L', '1']))[0];
      let run = latest();
      while (run && run.status !== 'completed') {
        console.log(`Waiting for Tests to finish on ${sha.slice(0, 7)}.`);
        spawnSync('gh', ['run', 'watch', String(run.databaseId), '--interval', '30', '--repo', repo], { stdio: 'inherit' });
        await sleep(5_000);
        run = latest();
      }
      return run && JSON.parse(gh(['run', 'view', String(run.databaseId), '--json', 'conclusion,url,jobs']));
    },
    /** Waits for CI's Release run on `sha` to appear (up to 2 minutes), then for it to finish. Throws when it fails. */
    async watchCi(sha) {
      for (let tries = 0; ; tries++) {
        const [run] = JSON.parse(gh(['run', 'list', '--workflow', 'release.yml', '--commit', sha, '--json', 'databaseId', '-L', '1']));
        if (run) {
          const id = String(run.databaseId);
          const watch = spawnSync('gh', ['run', 'watch', id, '--exit-status', '--repo', repo], { stdio: 'inherit' });
          if (watch.status !== 0) throw new Error(`CI's Release run failed. See why with: gh run view ${id} --repo ${repo} --log-failed`);
          return;
        }
        if (tries === 12) throw new Error(`CI's Release run for ${sha.slice(0, 7)} did not start within 2 minutes.`);
        await sleep(10_000);
      }
    },
  };
}

/** Builds the signed Mac files for `repo` into dist/ and returns them and their update feed, refusing a feed that names others. */
function buildMac(version, unsigned, repo) {
  const args = ['scripts/dist.mjs', '--mac', '--version', version, ...(unsigned ? ['--unsigned'] : [])];
  if (spawnSync(process.execPath, args, { stdio: 'inherit', env: macBuildEnv(process.env, repo) }).status !== 0) {
    throw new Error('The Mac build failed.');
  }
  const files = readdirSync('dist').filter((name) => name.includes(`-${version}-`) && /\.(dmg|zip)(\.blockmap)?$/.test(name));
  const unlisted = feedFilesMissing(readFileSync('dist/latest-mac.yml', 'utf8'), files);
  if (unlisted.length) throw new Error(`dist/latest-mac.yml names ${unlisted.join(', ')}, which the Mac build did not make.`);
  return { files: files.map((name) => `dist/${name}`), feed: 'dist/latest-mac.yml' };
}

/** Steps 4 to 6 of a release: the Mac files (unless the draft has them), CI's files, then the draft goes live. */
async function publishInstallers(gh, { repo, tag, version, unsigned }) {
  const missing = missingAssets(version, gh.assetNames(tag));
  if (missing.some((label) => MAC_ASSETS.has(label))) {
    // Checked before the push too; again here for --finish, which needs a Mac only when the Mac files are missing.
    const problem = machineProblem(repo, unsigned);
    if (problem) throw new Error(problem);
    console.log(`Building the Mac app ${version}${unsigned ? ' (unsigned)' : ''}: notarizing can take 5 to 25 minutes.`);
    const { files, feed } = buildMac(version, unsigned, repo);
    // The feed last, on its own: an upload cut off before it never leaves a feed naming another build's files.
    gh.upload(tag, files);
    gh.upload(tag, [feed]);
    console.log(`Uploaded the Mac files to the draft release ${tag}.`);
  }
  console.log('Waiting for CI to build and upload the Windows and Linux installers.');
  await gh.watchCi(git(['rev-parse', `${tag}^{commit}`]));
  const stillMissing = missingAssets(version, gh.assetNames(tag));
  if (stillMissing.length) throw new Error(`The draft release ${tag} still lacks ${stillMissing.join(', ')}.`);
  gh.publish(tag);
  console.log(`Published the release ${tag} with the installers for macOS, Windows and Linux.`);
}

function signingProblem(unsigned) {
  if (unsigned) return null;
  const identities = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }).stdout ?? '';
  return signingReady(process.env, identities);
}

/** The remotes that have `tag`, asked over the network; one that can't be reached doesn't. */
const remotesWithTag = (tag) => () =>
  git(['remote'])
    .split('\n')
    .filter((remote) => {
      try {
        return remote && git(['ls-remote', '--tags', remote, `refs/tags/${tag}`], { remote: true });
      } catch {
        return false;
      }
    });

async function finish(version, unsigned) {
  const tag = `v${version}`;
  if (git(['rev-parse', 'HEAD']) !== gitOrEmpty(['rev-parse', '--verify', '--quiet', `${tag}^{commit}`])) {
    throw new Error(`HEAD is not at ${tag}. Check out that tag first: git checkout ${tag}`);
  }
  if (git(['status', '--porcelain', '--untracked-files=no'])) {
    throw new Error('There are uncommitted changes, which would go into the Mac build. Commit or stash them first.');
  }
  const branch = gitOrEmpty(['symbolic-ref', '--short', 'HEAD']);
  const remote = finishRemote(branch && gitOrEmpty(['config', `branch.${branch}.remote`]), remotesWithTag(tag), tag);
  const repo = githubRepo(gitOrEmpty(['remote', 'get-url', remote]));
  if (!repo || !ghAvailable()) throw new Error(`--finish needs gh and a remote on GitHub; ${remote} is not.`);
  try {
    await publishInstallers(github(repo), { repo, tag, version, unsigned });
  } catch (error) {
    throw new Error(`${error.message}\nTo try again: npm run release -- --finish ${version}`);
  }
}

async function main() {
  const { yes, unsigned, skipTests, finish: finishing, explicit } = parseArgs(process.argv.slice(2));

  const root = git(['rev-parse', '--show-toplevel']);
  process.chdir(root);

  if (finishing) return finish(finishing, unsigned);

  const branch = gitOrEmpty(['symbolic-ref', '--short', 'HEAD']);
  if (!branch) throw new Error('HEAD is not on a branch.');
  // `.` is a branch that tracks a local branch: there is nothing to push to.
  const remote = gitOrEmpty(['config', `branch.${branch}.remote`]);
  const mergeRef = gitOrEmpty(['config', `branch.${branch}.merge`]);
  if (!remote || remote === '.' || !mergeRef) {
    throw new Error(`Branch ${branch} has no upstream. Set one with git branch --set-upstream-to.`);
  }
  const upstreamName = mergeRef.replace(/^refs\/heads\//, '');
  const sha = git(['rev-parse', 'HEAD']);
  const refuseUnlessReady = () => {
    if (git(['status', '--porcelain', '--untracked-files=no'])) {
      throw new Error('There are uncommitted changes. Commit or stash them first.');
    }
    if (gitOrEmpty(['symbolic-ref', '--short', 'HEAD']) !== branch || git(['rev-parse', 'HEAD']) !== sha) {
      throw new Error(`This checkout is no longer at ${sha.slice(0, 7)} on ${branch}, which was about to be released. Run the release again.`);
    }
    try {
      git(['fetch', '--quiet', remote], { remote: true });
    } catch (error) {
      throw new Error(`Could not fetch ${remote}: ${String(error.stderr ?? error.message).trim()}`);
    }
    if (!gitOrEmpty(['rev-parse', '--verify', '--quiet', '@{upstream}'])) {
      throw new Error(`The upstream of ${branch}, ${upstreamName}, is not on ${remote}. Set another with git branch --set-upstream-to.`);
    }
    const [behind, ahead] = git(['rev-list', '--left-right', '--count', '@{upstream}...HEAD']).split(/\s+/).map(Number);
    if (behind) throw new Error(`${branch} is ${behind} commit(s) behind its upstream. Pull first.`);
    if (ahead) {
      throw new Error(`${branch} is ${ahead} commit(s) ahead of its upstream. Push or review them first: a release only pushes its own commit and tag.`);
    }
  };
  refuseUnlessReady();

  const changelog = readFileSync('CHANGELOG.md', 'utf8');
  const unreleased = unreleasedNotes(changelog);
  if (!unreleased) throw new Error('There are no notes under "## Unreleased" in CHANGELOG.md.');

  const version = nextVersion(newestTag(), unreleased, explicit);
  const tag = `v${version}`;
  if (gitOrEmpty(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])) throw new Error(`Tag ${tag} already exists.`);

  // The installers need GitHub; without it the release stops once pushed, as before.
  const repo = githubRepo(gitOrEmpty(['remote', 'get-url', remote]));
  const onGithub = Boolean(repo) && ghAvailable();
  if (onGithub) {
    const problem = machineProblem(repo, unsigned);
    if (problem) throw new Error(problem);
  }
  if (skipTests) console.log('Not checking that Tests passed: --skip-tests.');
  else if (!onGithub) console.log('Could not check that Tests passed: the remote is not on GitHub, or gh is not installed.');
  else {
    const problem = testsProblem(sha, await github(repo).finishedTests(sha, upstreamName));
    if (problem) throw new Error(problem);
  }

  const cut = cutRelease(changelog, version, formatDate(new Date()));
  console.log(`Release ${version}\n\n${unreleased}\n`);
  if (!yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`Release ${version}? [y/N] `);
    rl.close();
    if (!/^y(es)?$/i.test(answer.trim())) throw new Error('Cancelled.');
  }
  // Again: another session may have edited, committed or pushed during the waits above.
  refuseUnlessReady();

  writeFileSync('CHANGELOG.md', cut.changelog);
  git(['commit', '--quiet', '-m', `Release ${version}`, '--', 'CHANGELOG.md']);
  git(['tag', '-a', tag, '-m', `Mainframe ${version}`]);
  // Atomic: the branch and the tag both land, or neither does.
  try {
    git(['push', '--quiet', '--atomic', remote, `HEAD:${mergeRef}`, tag], { remote: true });
  } catch (error) {
    throw new Error(`Committed and tagged ${tag} locally, but the push failed: ${String(error.stderr ?? error.message).trim()}\nRun: git push --atomic ${remote} HEAD:${mergeRef} ${tag}`);
  }
  console.log(`Released ${version}: pushed ${upstreamName} and ${tag} to ${remote}.`);

  if (!onGithub) {
    console.log('Skipped the GitHub Release: the remote is not on GitHub, or gh is not installed.');
    return;
  }
  // On the remote just pushed to, not gh's default repository, and for the tag just pushed: never one gh would create.
  const gh = github(repo);
  try {
    gh.createDraft(tag, version, unreleased);
  } catch (error) {
    throw new Error(`${error.message}\nThe tag ${tag} is pushed. Create its draft (gh release create ${tag} --draft --verify-tag --repo ${repo}), then finish the release: npm run release -- --finish ${version}`);
  }
  console.log(`Created the draft GitHub Release for ${tag}.`);
  try {
    await publishInstallers(gh, { repo, tag, version, unsigned });
  } catch (error) {
    throw new Error(`${error.message}\nThe tag ${tag} is pushed. To finish the release: npm run release -- --finish ${version}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
