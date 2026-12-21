import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSettings, writeSettings } from './settings';

let dataDir: string;
let warnings: string[];
const warn = (message: string) => warnings.push(message);

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'mainframe-settings-'));
  warnings = [];
});

afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const file = () => join(dataDir, 'settings.json');
const onDisk = () => JSON.parse(readFileSync(file(), 'utf8'));

describe('settings.json', () => {
  it.each([
    ['with claudeBin', { version: 1, claudeBin: '/x/claude', welcomeSeen: true }, { agents: { claude: { enabled: true, bin: '/x/claude' } }, defaultAgent: 'claude', welcomeSeen: true }],
    ['without claudeBin', { version: 1 }, { agents: { claude: { enabled: true } }, defaultAgent: 'claude' }],
  ])('a version 1 file %s reads as version 2', (_case, v1, v2) => {
    writeFileSync(file(), JSON.stringify(v1));
    expect(readSettings(dataDir, warn)).toStrictEqual(v2);
    expect(warnings).toEqual([]);
  });

  it('version 2 round-trips', () => {
    const settings = {
      agents: { claude: { enabled: false }, opencode: { enabled: true, bin: '/o', managerAgent: 'build', syncModel: 'p/m' } },
      defaultAgent: 'opencode' as const,
      welcomeSeen: true,
      terminalText: { fontSize: 15, lineHeight: 1.3, font: 'atkinson-hyperlegible-mono' as const },
    };
    writeSettings(dataDir, settings);
    expect(onDisk()).toEqual({ version: 2, ...settings });
    expect(readSettings(dataDir, warn)).toStrictEqual(settings);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['terminal text', { terminalText: { fontSize: '14', lineHeight: 1.2 } }],
    ['a theme', { theme: 'sepia' }],
  ])('%s it cannot use drops only itself, and the other settings are kept', (_case, unusable) => {
    writeFileSync(file(), JSON.stringify({ version: 2, defaultAgent: 'opencode', welcomeSeen: true, ...unusable }));
    expect(readSettings(dataDir, warn)).toEqual({ defaultAgent: 'opencode', welcomeSeen: true });
  });

  it.each([
    ['no font, saved before there were fonts', {}],
    ['an unknown font', { font: 'comic-sans' }],
  ])('terminal text with %s keeps its size and line height, in the default font', (_case, font) => {
    writeFileSync(file(), JSON.stringify({ version: 2, terminalText: { fontSize: 14, lineHeight: 1.2, ...font } }));
    expect(readSettings(dataDir, warn).terminalText).toEqual({ fontSize: 14, lineHeight: 1.2, font: 'jetbrains-mono' });
  });

  it.each([
    ['each field kept', { buttons: true, editor: 'ed {file}' }, { buttons: true, editor: 'ed {file}' }],
    ['a bad field dropped alone', { buttons: 'no', editor: 'ed {file}' }, { editor: 'ed {file}' }],
    ['a switch an earlier build saved dropped', { colours: false, liveDiff: false, buttons: true }, { buttons: true }],
    ['a bad object dropped alone', 'on', undefined],
  ])('the git settings: %s, the rest of the file kept', (_name, git, expected) => {
    writeFileSync(file(), JSON.stringify({ version: 2, notify: false, git }));
    expect(readSettings(dataDir, warn)).toEqual({ notify: false, ...(expected && { git: expected }) });
  });

  it('holds each entry on its own', () => {
    writeSettings(dataDir, { welcomeSeen: true });
    expect(readSettings(dataDir, warn)).toStrictEqual({ welcomeSeen: true });
    writeSettings(dataDir, { agents: { claude: { bin: '/x/claude' } } });
    expect(readSettings(dataDir, warn)).toStrictEqual({ agents: { claude: { bin: '/x/claude' } } });
    writeSettings(dataDir, {});
    expect(readSettings(dataDir, warn)).toStrictEqual({});
  });

  it('an unknown key is ignored and the rest kept, at the top and in an agent, for both versions', () => {
    writeFileSync(
      file(),
      JSON.stringify({ version: 2, later: 1, agents: { opencode: { enabled: true, later: 'x' } }, defaultAgent: 'opencode' }),
    );
    expect(readSettings(dataDir, warn)).toStrictEqual({ agents: { opencode: { enabled: true } }, defaultAgent: 'opencode' });
    writeFileSync(file(), JSON.stringify({ version: 1, claudeBin: '/x/claude', later: true }));
    expect(readSettings(dataDir, warn)).toStrictEqual({ agents: { claude: { enabled: true, bin: '/x/claude' } }, defaultAgent: 'claude' });
    expect(warnings).toEqual([]);
  });

  it('is empty, and quiet, when there is no file', () => {
    expect(readSettings(dataDir, warn)).toStrictEqual({});
    expect(warnings).toEqual([]);
  });

  it.each([
    ['is not JSON', '{'],
    ['is JSON null', 'null'],
    ['holds a list', '[]'],
    ['has no version', JSON.stringify({ claudeBin: '/x/claude' })],
    ['has an older version', JSON.stringify({ version: 0 })],
    ['holds a claudeBin that is no path', JSON.stringify({ version: 1, claudeBin: 7 })],
    ['holds a welcomeSeen that is no flag', JSON.stringify({ version: 2, welcomeSeen: 'yes' })],
    ['holds an agent that is unknown', JSON.stringify({ version: 2, agents: { gemini: {} } })],
    ['holds a default agent that is unknown', JSON.stringify({ version: 2, defaultAgent: 'gemini' })],
    ['holds a bin that is no path', JSON.stringify({ version: 2, agents: { claude: { bin: 7 } } })],
  ])('is empty, with one warning, when the file %s', (_case, text) => {
    writeFileSync(file(), text);
    expect(readSettings(dataDir, warn)).toStrictEqual({});
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(file());
  });

  it('is empty, with one warning, when the file cannot be read', () => {
    mkdirSync(file());
    expect(readSettings(dataDir, warn)).toStrictEqual({});
    expect(warnings).toHaveLength(1);
  });

  it('a newer file is refused, and left as it is', () => {
    const text = JSON.stringify({ version: 3, claudeBin: '/x/claude' });
    writeFileSync(file(), text);
    expect(() => readSettings(dataDir, warn)).toThrow(
      'settings.json was written by a newer Mainframe; update this one, or move the file away',
    );
    expect(readFileSync(file(), 'utf8')).toBe(text);
    expect(warnings).toEqual([]);
  });
});
