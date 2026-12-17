import { describe, expect, it } from 'vitest';
import { draftProblem, feedProblem } from './ciUpload.mjs';

describe('feedProblem', () => {
  const feed = 'version: 1.2.3\nfiles:\n  - url: Mainframe-Setup-1.2.3.exe\n    sha512: x\npath: Mainframe-Setup-1.2.3.exe\n';
  it.each([
    ['nothing when the feed names only files among them, by name', ['dist/Mainframe-Setup-1.2.3.exe', 'dist/Mainframe-Setup-1.2.3.exe.blockmap'], null],
    [
      'the files the feed names that are not among them',
      ['dist/Mainframe Setup 1.2.3.exe'],
      'dist/latest.yml names Mainframe-Setup-1.2.3.exe, which is not among: dist/Mainframe Setup 1.2.3.exe',
    ],
  ])('%s', (_, files, expected) => {
    expect(feedProblem('dist/latest.yml', feed, files)).toBe(expected);
  });
});

describe('draftProblem', () => {
  it.each([
    ['nothing for a draft', true, null],
    // A re-run job must not replace the files of a release users already download.
    ['that a published release is left alone', false, 'The release v1.2.3 is published: its files are not replaced. Upload by hand if that is meant.'],
  ])('%s', (_, isDraft, expected) => {
    expect(draftProblem('v1.2.3', isDraft)).toBe(expected);
  });
});
