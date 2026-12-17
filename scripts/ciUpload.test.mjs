import { describe, expect, it } from 'vitest';
import { feedProblem } from './ciUpload.mjs';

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
