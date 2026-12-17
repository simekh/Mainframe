import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEMES, WINDOW_BACKGROUND, type ThemeName } from '../../../shared/theme';
import { TERMINAL_THEMES } from '../terminal/terminalOptions';

const css = readFileSync(join(__dirname, '..', 'app.css'), 'utf8');

/** The `--name: value` lines of the first block that starts with this selector. */
function variablesOf(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`app.css has no ${selector} block`);
  const block = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** Midnight is `:root`; Ember overrides it and inherits the rest. */
const VARIABLES: Record<ThemeName, Record<string, string>> = {
  midnight: variablesOf(':root'),
  ember: { ...variablesOf(':root'), ...variablesOf("[data-theme='ember']") },
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) throw new Error(`not a #rrggbb colour: ${a} or ${b}`);
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const AA = 4.5;

/** The pairs below AA, as `text on surface (ratio)`, so a failure names every one at once. */
function belowAA(pairs: [string, string, string, string][]): string[] {
  return pairs
    .map(([textName, text, surfaceName, surface]) => [textName, surfaceName, contrast(text, surface)] as const)
    .filter(([, , ratio]) => ratio < AA)
    .map(([text, surface, ratio]) => `${text} on ${surface} (${ratio.toFixed(2)})`);
}

const SURFACES = ['--bg', '--island', '--bg-elevated', '--task-container-bg', '--bg-input', '--hover', '--terminal'];
const TEXTS = ['--fg', '--fg-muted', '--fg-subtle', '--accent', '--success', '--warning', '--error', '--project'];

describe('theme colours', () => {
  it.each(THEMES)('%s: every text colour meets AA on every surface it sits on', (name) => {
    const v = VARIABLES[name];
    const pairs: [string, string, string, string][] = SURFACES.flatMap((s) =>
      TEXTS.map((t): [string, string, string, string] => [t, v[t], s, v[s]]),
    );
    for (const surface of ['--accent', '--accent-hover', '--error'])
      pairs.push(['--accent-text', v['--accent-text'], surface, v[surface]]);
    expect(belowAA(pairs)).toEqual([]);
  });

  it.each(THEMES)('%s: the terminal palette, bold and link meet AA on the terminal background, and the text on the selection', (name) => {
    const { theme, bold, link } = TERMINAL_THEMES[name];
    const background = theme.background as string;
    const texts = Object.entries(theme).filter(
      ([key]) => !['black', 'background', 'cursorAccent', 'selectionBackground'].includes(key),
    ) as [string, string][];
    texts.push(['bold', bold], ['link', link]);
    const selection = theme.selectionBackground as string;
    const selected = texts.filter(([key]) => ['foreground', 'bold', 'link'].includes(key));
    expect(
      belowAA([
        ...texts.map(([key, colour]): [string, string, string, string] => [key, colour, 'background', background]),
        ...selected.map(([key, colour]): [string, string, string, string] => [key, colour, 'selection', selection]),
      ]),
    ).toEqual([]);
  });

  it.each(THEMES)('%s: the pane, the terminal and the window share one background', (name) => {
    expect(VARIABLES[name]['--terminal']).toBe(TERMINAL_THEMES[name].theme.background);
    expect(VARIABLES[name]['--bg']).toBe(WINDOW_BACKGROUND[name]);
  });
});
