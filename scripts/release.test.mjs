import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cutRelease,
  feedFilesMissing,
  finishRemote,
  githubRepo,
  macBuildEnv,
  missingAssets,
  nextVersion,
  parseArgs,
  publishProblem,
  signingReady,
  testsProblem,
  unreleasedNotes,
} from './release.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'release.mjs');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();

describe('nextVersion', () => {
  it('starts at 0.1.0 without a tag', () => {
    expect(nextVersion(null, 'Fixed: x')).toBe('0.1.0');
  });
  it('bumps the minor for a New: line', () => {
    expect(nextVersion('v0.4.0', 'New: x\nFixed: y')).toBe('0.5.0');
  });
  it('bumps the patch for fixes only', () => {
    expect(nextVersion('v0.4.0', 'Fixed: y')).toBe('0.4.1');
  });
  it('takes an explicit version above the newest', () => {
    expect(nextVersion('v0.4.0', 'Fixed: y', '1.0.0')).toBe('1.0.0');
  });
  it('refuses an explicit version that is not newer or not x.y.z', () => {
    expect(() => nextVersion('v0.4.0', 'Fixed: y', '0.3.0')).toThrow();
    expect(() => nextVersion('v0.4.0', 'Fixed: y', '0.4.0')).toThrow();
    expect(() => nextVersion('v0.4.0', 'Fixed: y', '1.0')).toThrow();
    expect(() => nextVersion('v0.4.0', 'Fixed: y', '1.02.0')).toThrow();
    expect(() => nextVersion('v0.4.0', 'Fixed: y', '01.2.3')).toThrow();
  });
});

describe('unreleasedNotes and cutRelease', () => {
  const log = '# Changelog\n\n## Unreleased\n\nNew: a\nFixed: b\n\n## 0.4.0 · 1 Nov 2026\n\nNew: old\n';
  it('returns the section lines', () => {
    expect(unreleasedNotes(log)).toBe('New: a\nFixed: b');
  });
  it('is empty for an empty section', () => {
    expect(unreleasedNotes('# Changelog\n\n## Unreleased\n\n## 0.4.0 · 1 Nov 2026\n\nNew: old\n')).toBe('');
    expect(unreleasedNotes('# Changelog\n\n## Unreleased\n')).toBe('');
  });
  it('renames the section and puts an empty Unreleased above it', () => {
    const out = cutRelease(log, '0.5.0', '17 Nov 2026');
    expect(out.changelog).toBe(
      '# Changelog\n\n## Unreleased\n\n## 0.5.0 · 17 Nov 2026\n\nNew: a\nFixed: b\n\n## 0.4.0 · 1 Nov 2026\n\nNew: old\n',
    );
  });
});

describe('githubRepo', () => {
  it('reads HOST/OWNER/REPO from https and ssh remote URLs', () => {
    expect(githubRepo('https://github.com/acme/tool.git')).toBe('github.com/acme/tool');
    expect(githubRepo('https://github.com/acme/tool')).toBe('github.com/acme/tool');
    expect(githubRepo('https://me@github.com/acme/tool.git/')).toBe('github.com/acme/tool');
    expect(githubRepo('git@github.com:acme/tool.git')).toBe('github.com/acme/tool');
    expect(githubRepo('ssh://git@github.com/acme/tool.git')).toBe('github.com/acme/tool');
    expect(githubRepo('ssh://git@github.com:22/acme/tool')).toBe('github.com/acme/tool');
  });
  it('is null for a remote that is not on github.com', () => {
    expect(githubRepo('/tmp/origin.git')).toBeNull();
    expect(githubRepo('C:\\repos\\origin.git')).toBeNull();
    expect(githubRepo('https://gitlab.com/acme/tool.git')).toBeNull();
    expect(githubRepo('git@notgithub.com:acme/tool.git')).toBeNull();
    expect(githubRepo('https://github.com/acme')).toBeNull();
  });
});

describe('parseArgs', () => {
  const none = { yes: false, unsigned: false, skipTests: false, finish: null, explicit: undefined };
  it.each([
    ['no options', [], none],
    ['--yes', ['--yes'], { ...none, yes: true }],
    ['--unsigned', ['--unsigned'], { ...none, unsigned: true }],
    ['--skip-tests', ['--skip-tests'], { ...none, skipTests: true }],
    ['--finish with its version', ['--finish', '1.2.3'], { ...none, finish: '1.2.3' }],
    ['a version', ['2.0.0'], { ...none, explicit: '2.0.0' }],
    ['--finish and --unsigned', ['--unsigned', '--finish', '1.2.3'], { ...none, unsigned: true, finish: '1.2.3' }],
  ])('%s', (_, argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected);
  });

  it.each([
    ['an unknown option, listing them all', ['--dry-run'], /Unknown option --dry-run\. The options are --yes, --unsigned, --skip-tests and --finish <version>\./],
    ['--finish without a version', ['--finish'], /--finish needs a version like 1\.2\.3/],
    ['--finish followed by an option', ['--finish', '--yes'], /--finish needs a version like 1\.2\.3/],
  ])('refuses %s', (_, argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message);
  });
});

describe('signingReady', () => {
  const identity = '  1) ABCDEF "Developer ID Application: Someone (TEAM123456)"\n     1 valid identities found';
  const apiKey = { APPLE_API_KEY: '/k.p8', APPLE_API_KEY_ID: 'K', APPLE_API_ISSUER: 'I' };
  it.each([
    ['an identity and a keychain profile', { APPLE_KEYCHAIN_PROFILE: 'p' }, identity, null],
    ['an identity and an API key', apiKey, identity, null],
    ['no identity', { APPLE_KEYCHAIN_PROFILE: 'p' }, '     0 valid identities found', /No "Developer ID Application" signing identity/],
    ['only an Apple Development identity', { APPLE_KEYCHAIN_PROFILE: 'p' }, '  1) ABC "Apple Development: x"', /No "Developer ID Application" signing identity/],
    ['no notarizing credentials', {}, identity, /APPLE_KEYCHAIN_PROFILE.*APPLE_API_KEY/],
    ['a partial API key, naming what is missing', { APPLE_API_KEY: '/k.p8', APPLE_API_KEY_ID: 'K' }, identity, /is missing APPLE_API_ISSUER\./],
  ])('%s', (_, env, identities, expected) => {
    const result = signingReady(env, identities);
    if (expected === null) expect(result).toBeNull();
    else expect(result).toMatch(expected);
  });
});

describe('missingAssets', () => {
  const full = [
    'latest-mac.yml',
    'latest.yml',
    'latest-linux.yml',
    'Mainframe-1.2.3-arm64.dmg',
    'Mainframe-1.2.3-arm64.dmg.blockmap',
    'Mainframe-1.2.3-x64.dmg',
    'Mainframe-1.2.3-arm64.zip',
    'Mainframe-1.2.3-x64.zip',
    'Mainframe-Setup-1.2.3.exe',
    'mainframe_1.2.3_amd64.deb',
    'Mainframe-1.2.3.AppImage',
  ];
  it('is empty for the full set', () => {
    expect(missingAssets('1.2.3', full)).toEqual([]);
  });
  it.each([
    ['latest-mac.yml', 'latest-mac.yml'],
    ['latest.yml', 'latest.yml'],
    ['latest-linux.yml', 'latest-linux.yml'],
    ['Mainframe-1.2.3-arm64.dmg', 'an arm64 .dmg'],
    ['Mainframe-1.2.3-x64.dmg', 'an x64 .dmg'],
    ['Mainframe-1.2.3-arm64.zip', 'an arm64 .zip'],
    ['Mainframe-1.2.3-x64.zip', 'an x64 .zip'],
    ['Mainframe-Setup-1.2.3.exe', 'a Setup .exe'],
    ['mainframe_1.2.3_amd64.deb', 'a .deb'],
    ['Mainframe-1.2.3.AppImage', 'an .AppImage'],
  ])('names %s when it is missing', (file, label) => {
    expect(missingAssets('1.2.3', full.filter((name) => name !== file))).toEqual([label]);
  });
  it("doesn't count another version's files, or a blockmap for its file", () => {
    const names = full.map((name) => name.replace('1.2.3', '1.2.2')).concat('Mainframe-1.2.3-x64.dmg.blockmap', 'Mainframe-11.2.3-x64.zip');
    expect(missingAssets('1.2.3', names)).toHaveLength(7);
  });
});

describe('feedFilesMissing', () => {
  const feed =
    'version: 1.2.3\nfiles:\n  - url: Mainframe-1.2.3-arm64.zip\n    sha512: x\n  - url: Mainframe-1.2.3-x64.zip\n    sha512: y\npath: Mainframe-1.2.3-arm64.zip\n';
  it.each([
    ['nothing when every file is there', ['Mainframe-1.2.3-arm64.zip', 'Mainframe-1.2.3-x64.zip'], []],
    ['each file the feed names that is not there', ['Mainframe-1.2.3-arm64.zip'], ['Mainframe-1.2.3-x64.zip']],
  ])('%s', (_, names, expected) => {
    expect(feedFilesMissing(feed, names)).toEqual(expected);
  });

  it('refuses a feed that names no file', () => {
    expect(() => feedFilesMissing('version: 1.2.3\n', ['Mainframe-1.2.3-arm64.zip'])).toThrow('The update feed names no files.');
  });
});

describe('macBuildEnv', () => {
  it.each([
    ['names the repository published to', { PATH: '/bin' }, { PATH: '/bin', GITHUB_REPOSITORY: 'acme/tool' }],
    // A feed or repository left in the shell would ship signed apps that take their updates elsewhere.
    ['in place of a feed or repository left in the shell', { MAINFRAME_UPDATE_FEED: 'http://localhost:8080/', GITHUB_REPOSITORY: 'other/fork' }, { GITHUB_REPOSITORY: 'acme/tool' }],
  ])('%s', (_, env, expected) => {
    expect(macBuildEnv(env, 'github.com/acme/tool')).toEqual(expected);
  });
});

describe('finishRemote', () => {
  it.each([
    ["the branch's remote, as a release pushes to", 'upstream', ['origin'], 'upstream'],
    ['the one remote with the tag, on a checked-out tag', '', ['upstream'], 'upstream'],
  ])('is %s', (_, branchRemote, withTag, expected) => {
    expect(finishRemote(branchRemote, () => withTag, 'v1.2.3')).toBe(expected);
  });

  it.each([
    ['no remote has the tag', [], /No remote has the tag v1\.2\.3/],
    ['several remotes have it', ['origin', 'upstream'], /origin and upstream both have the tag v1\.2\.3/],
  ])('refuses when HEAD is not on a branch and %s', (_, withTag, message) => {
    expect(() => finishRemote('', () => withTag, 'v1.2.3')).toThrow(message);
  });
});

describe('publishProblem', () => {
  // What `actool --version` prints, for the Xcode `version`.
  const actool = (version) => () =>
    `<plist version="1.0"><dict><key>com.apple.actool.version</key><dict><key>short-bundle-version</key>\n\t\t<string>${version}</string></dict></dict></plist>`;
  const ready = { platform: 'darwin', signedIn: true, actool: actool('26.0'), signing: () => null };
  it.each([
    ['nothing on a signed-in Mac that can sign', ready, null],
    ['that the Mac build needs a Mac, unsigned or not', { ...ready, platform: 'linux' }, /needs a Mac/],
    ['that gh is not signed in', { ...ready, signedIn: false }, /gh auth login/],
    // The Mac app's icon is compiled by Xcode's actool; Command Line Tools alone have none.
    ['that the icon needs Xcode 26, with an older one', { ...ready, actool: actool('16.4') }, /Xcode 26/],
    ['that the icon needs Xcode 26, with none', { ...ready, actool: () => '' }, /Xcode 26/],
    ["why the Mac app can't be signed", { ...ready, signing: () => 'No identity.' }, /can't be signed: No identity\./],
  ])('says %s', (_, machine, expected) => {
    const problem = publishProblem(machine);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

describe('testsProblem', () => {
  const sha = '214e4163cab0d89a94132a0a2c2fe28d602b4e85';
  const run = (conclusion, jobs) => ({ conclusion, url: 'https://github.com/o/r/actions/runs/1', jobs });
  const passed = { name: 'checks (ubuntu)', conclusion: 'success' };
  const skipped = { name: 'extra', conclusion: 'skipped' };
  it.each([
    ['nothing when Tests passed', run('success', [passed, skipped]), null],
    ['that Tests never ran on the commit', undefined, /no Tests run for 214e416\b.*--skip-tests/s],
    [
      'the jobs that failed or were cancelled, and only those, with the run',
      run('failure', [passed, skipped, { name: 'e2e (windows)', conclusion: 'failure' }, { name: 'e2e (macos)', conclusion: 'cancelled' }]),
      /not green on 214e416: e2e \(windows\) failure, e2e \(macos\) cancelled\.\nhttps:\/\/github\.com\/o\/r\/actions\/runs\/1\n.*--skip-tests/s,
    ],
  ])('says %s', (_, latest, expected) => {
    const problem = testsProblem(sha, latest);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });
});

describe('release.mjs', () => {
  // The remotes are local paths, so no run here reaches GitHub, whether or not gh is installed.
  let root, origin, dev;
  const run = (dir, ...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' });
  const commit = (dir, file, text, msg) => {
    writeFileSync(join(dir, file), text);
    git('-C', dir, 'add', file);
    git('-C', dir, 'commit', '--quiet', '-m', msg);
  };
  const clone = (dir) => {
    git('clone', '--quiet', origin, dir);
    git('-C', dir, 'config', 'user.name', 'Test');
    git('-C', dir, 'config', 'user.email', 'test@example.com');
    git('-C', dir, 'config', 'commit.gpgsign', 'false');
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mainframe-release-'));
    origin = join(root, 'origin.git');
    dev = join(root, 'dev');
    git('init', '--quiet', '--bare', '-b', 'trunk', origin);
    clone(dev);
    commit(dev, 'CHANGELOG.md', '# Changelog\n\n## Unreleased\n\nNew: a thing.\n', 'first');
    git('-C', dev, 'push', '--quiet', 'origin', 'HEAD:trunk');
    git('-C', dev, 'branch', '--set-upstream-to=origin/trunk');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('cuts the release: a Markdown-only commit, an annotated tag, both on the remote', () => {
    const r = run(dev, '--yes');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git('-C', dev, 'cat-file', '-t', 'v0.1.0')).toBe('tag');
    expect(git('-C', dev, 'show', '--name-only', '--format=%s', 'HEAD')).toBe('Release 0.1.0\n\nCHANGELOG.md');
    expect(git('-C', origin, 'rev-parse', 'trunk')).toBe(git('-C', dev, 'rev-parse', 'HEAD'));
    expect(git('-C', origin, 'cat-file', '-t', 'v0.1.0')).toBe('tag');
    expect(readFileSync(join(dev, 'CHANGELOG.md'), 'utf8')).toMatch(
      /## Unreleased\n\n## 0\.1\.0 · \d+ \w{3} \d{4}\n\nNew: a thing\./,
    );
    expect(r.stdout).toMatch(/could not check that Tests passed/i);
    expect(r.stdout).toMatch(/skipp\w+ the GitHub Release/i);
  });

  it('advances the upstream branch when the local branch has another name', () => {
    git('-C', dev, 'checkout', '--quiet', '-b', 'foo');
    git('-C', dev, 'branch', '--set-upstream-to=origin/trunk');
    const r = run(dev, '--yes');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git('-C', origin, 'rev-parse', 'trunk')).toBe(git('-C', dev, 'rev-parse', 'HEAD'));
    expect(git('-C', origin, 'branch', '--list', 'foo')).toBe('');
  });

  it('refuses an empty Unreleased', () => {
    commit(dev, 'CHANGELOG.md', '# Changelog\n\n## Unreleased\n', 'empty');
    git('-C', dev, 'push', '--quiet', 'origin', 'HEAD:trunk');
    const r = run(dev, '--yes');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/no notes under "## Unreleased"/);
    expect(git('-C', origin, 'tag')).toBe('');
  });

  it('refuses uncommitted changes', () => {
    writeFileSync(join(dev, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\nNew: edited.\n');
    const r = run(dev, '--yes');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/uncommitted changes/);
    expect(git('-C', origin, 'tag')).toBe('');
  });

  it('refuses when behind', () => {
    const other = join(root, 'other');
    clone(other);
    commit(other, 'x.txt', 'x\n', 'more');
    git('-C', other, 'push', '--quiet', 'origin', 'HEAD:trunk');
    const r = run(dev, '--yes');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/1 commit\(s\) behind its upstream/);
    expect(git('-C', origin, 'tag')).toBe('');
  });

  it('refuses when ahead, so a release never pushes other commits', () => {
    commit(dev, 'x.txt', 'x\n', 'mine');
    const before = git('-C', origin, 'rev-parse', 'trunk');
    const r = run(dev, '--yes');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/1 commit\(s\) ahead of its upstream/);
    expect(git('-C', origin, 'rev-parse', 'trunk')).toBe(before);
    expect(git('-C', origin, 'tag')).toBe('');
  });

  it.each([
    ['a note added to CHANGELOG.md', () => writeFileSync(join(dev, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\nNew: a thing.\nNew: late.\n'), /uncommitted changes/],
    [
      'a commit made and pushed',
      () => {
        commit(dev, 'x.txt', 'x\n', 'late');
        git('-C', dev, 'push', '--quiet', 'origin', 'HEAD:trunk');
      },
      /is no longer at/,
    ],
  ])('refuses after %s in this checkout while it waited for an answer, and keeps it', async (_, change, message) => {
    const child = spawn(process.execPath, [script], { cwd: dev });
    let [out, err] = ['', ''];
    child.stderr.on('data', (chunk) => (err += chunk));
    const ended = new Promise((resolve) => child.on('close', resolve));
    let before;
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (before !== undefined || !out.includes('[y/N]')) return;
      change();
      before = readFileSync(join(dev, 'CHANGELOG.md'), 'utf8');
      child.stdin.end('y\n');
    });
    expect(await ended, out + err).not.toBe(0);
    expect(err).toMatch(message);
    expect(readFileSync(join(dev, 'CHANGELOG.md'), 'utf8')).toBe(before);
    expect(git('-C', origin, 'tag')).toBe('');
  });

  it('refuses an option it does not know, before doing anything', () => {
    const r = run(dev, '--dry-run');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Unknown option --dry-run/);
    expect(git('-C', dev, 'tag')).toBe('');
    expect(git('-C', dev, 'log', '--format=%s')).toBe('first');
  });

  it('refuses --finish when HEAD is not at that tag, before doing anything', () => {
    const r = run(dev, '--finish', '9.9.9');
    expect(r.status).not.toBe(0);
    expect(r.stderr.trim()).toBe('HEAD is not at v9.9.9. Check out that tag first: git checkout v9.9.9');
    expect(git('-C', dev, 'tag')).toBe('');
  });

  it('refuses --finish with uncommitted changes, which would go into the build', () => {
    git('-C', dev, 'tag', 'v9.9.9');
    writeFileSync(join(dev, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\nNew: edited.\n');
    const r = run(dev, '--finish', '9.9.9');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/uncommitted changes/);
  });

  it('refuses plainly when the upstream branch is not on the remote', () => {
    git('-C', dev, 'config', 'branch.trunk.merge', 'refs/heads/gone');
    const r = run(dev, '--yes');
    expect(r.status).not.toBe(0);
    expect(r.stderr.trim()).toBe('The upstream of trunk, gone, is not on origin. Set another with git branch --set-upstream-to.');
    expect(git('-C', origin, 'tag')).toBe('');
  });

  it('counts a branch that tracks a local branch as having no upstream', () => {
    git('-C', dev, 'checkout', '--quiet', '-b', 'foo', '--track', 'trunk');
    const r = run(dev, '--yes');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Branch foo has no upstream/);
    expect(git('-C', origin, 'tag')).toBe('');
  });
});
