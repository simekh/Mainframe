import { describe, expect, it } from 'vitest';
import { releaseNotesText } from './releaseNotes';

describe('releaseNotesText', () => {
  it.each([
    ['a paragraph with line breaks', '<p>New: a<br>Fixed: b</p>', '## 0.5.0\n\nNew: a\nFixed: b'],
    ['a list', '<ul>\n<li>New: a</li>\n<li>Fixed: b</li>\n</ul>', '## 0.5.0\n\n- New: a\n- Fixed: b'],
    ['entities', '<p>Tom &amp; Jerry &lt;3 it&#39;s</p>', "## 0.5.0\n\nTom & Jerry <3 it's"],
    ['other tags, dropped', '<p><strong>New:</strong> <a href="https://x">a link</a><br/></p>', '## 0.5.0\n\nNew: a link'],
    [
      'every release, newest first',
      [
        { version: '0.5.0', note: '<p>New: b</p>' },
        { version: '0.4.1', note: '<p>Fixed: a</p>' },
      ],
      '## 0.5.0\n\nNew: b\n\n## 0.4.1\n\nFixed: a',
    ],
    ['a release with no note', [{ version: '0.5.0', note: null }], '## 0.5.0\n\nNo notes for this release.'],
    ['no notes', null, 'No notes for this release.'],
    ['no notes given', undefined, 'No notes for this release.'],
    ['empty notes', '', 'No notes for this release.'],
    ['no releases', [], 'No notes for this release.'],
  ])('gives the text of %s', (_name, notes, text) => {
    const out = releaseNotesText(notes, '0.5.0');
    expect(out).toBe(text);
    expect(out).not.toMatch(/<\/?[a-z][^>]*>/i);
  });
});
