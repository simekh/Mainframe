import { describe, expect, it } from 'vitest';
import { builderConfig, repoFrom, versionFrom } from './dist.mjs';

describe('versionFrom', () => {
  it.each([
    ['--version wins over the tag', ['--mac', '--version', '1.2.3'], 'v0.4.0', '1.2.3'],
    ['the exact tag, without its v', ['--mac'], 'v0.4.0', '0.4.0'],
    ['0.0.0 with neither', [], null, '0.0.0'],
    ['0.0.0 for a tag that is not a release', [], 'v1.0.0-rc.1', '0.0.0'],
  ])('%s', (_, args, tag, expected) => {
    expect(versionFrom(args, tag)).toBe(expected);
  });

  it('refuses a version that is not x.y.z', () => {
    expect(() => versionFrom(['--version', '1.2'], null)).toThrow();
  });
});

describe('repoFrom', () => {
  it.each([
    ['GITHUB_REPOSITORY wins over the origin', { GITHUB_REPOSITORY: 'o/r' }, 'https://github.com/x/y.git', { owner: 'o', repo: 'r' }],
    ['an https GitHub origin', {}, 'https://github.com/x/y.git', { owner: 'x', repo: 'y' }],
    ['an ssh GitHub origin', {}, 'git@github.com:x/y.git', { owner: 'x', repo: 'y' }],
    ['null for a non-GitHub origin', {}, 'https://gitlab.com/x/y.git', null],
    ['null without an origin', {}, null, null],
  ])('%s', (_, env, origin, expected) => {
    expect(repoFrom(env, origin)).toEqual(expected);
  });
});

describe('builderConfig', () => {
  const repo = { owner: 'o', repo: 'r' };

  it.each([
    ['a repo publishes a draft GitHub release', { repo }, { provider: 'github', owner: 'o', repo: 'r', releaseType: 'draft' }],
    ['a feed URL uses a generic feed', { repo: null, feedUrl: 'http://localhost:8080/' }, { provider: 'generic', url: 'http://localhost:8080/' }],
    ['a feed URL wins over a repo', { repo, feedUrl: 'http://localhost:8080/' }, { provider: 'generic', url: 'http://localhost:8080/' }],
    ['neither publishes nothing', { repo: null }, undefined],
  ])('%s', (_, options, publish) => {
    expect(builderConfig({ version: '1.2.3', unsigned: false, ...options }).publish).toEqual(publish);
  });

  it.each([
    ['the version, and the repo as homepage', false, { version: '1.2.3', homepage: 'https://github.com/o/r' }],
    // The Mac app reads it to offer its release page: Squirrel.Mac won't install an unsigned app's updates.
    ['that the build is unsigned', true, { version: '1.2.3', homepage: 'https://github.com/o/r', unsigned: true }],
  ])('stamps %s', (_, unsigned, metadata) => {
    expect(builderConfig({ version: '1.2.3', repo, unsigned }).extraMetadata).toEqual(metadata);
  });

  it.each([
    [true, { identity: '-', hardenedRuntime: false, notarize: false }],
    [false, { notarize: true }],
  ])('unsigned: %s signs and notarizes the Mac app or not', (unsigned, expected) => {
    expect(builderConfig({ version: '1.2.3', repo: null, unsigned }).mac).toMatchObject(expected);
  });

  it('gives the Mac the Icon Composer icon and keeps the PNG for Linux', () => {
    const config = builderConfig({ version: '1.2.3', repo: null, unsigned: false });
    // Linux takes mac.icon over the shared icon and drops a .icon, which would leave it Electron's icon.
    expect(config).toMatchObject({ mac: { icon: 'resources/icon.icon' }, linux: { icon: 'resources/icon.png' } });
  });

  it('gives the Mac its own app id, and keeps the one Windows installs upgrade by', () => {
    const config = builderConfig({ version: '1.2.3', repo: null, unsigned: false });
    // The Windows installer's GUID comes from appId: a new one would install a second Mainframe beside the first.
    expect(config).toMatchObject({ appId: 'dev.mainframe.app', mac: { appId: 'dev.mainframe.desktop' } });
  });

  it('names the installers as the release and update feeds expect them', () => {
    const config = builderConfig({ version: '1.2.3', repo: null, unsigned: false });
    expect(config).toMatchObject({
      // Both Mac archs carry their arch, so the release can tell them apart; the updater picks by `arm64` in the name.
      mac: { artifactName: '${productName}-${version}-${arch}.${ext}' },
      // latest.yml names the installer with dashes; GitHub would turn the default name's spaces into dots.
      win: { artifactName: '${productName}-Setup-${version}.${ext}' },
    });
  });
});
