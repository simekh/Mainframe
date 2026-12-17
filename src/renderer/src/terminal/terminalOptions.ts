// Colours adapted from Parallel Code (MIT): src/lib/parallelCodeTerminalTheme.ts at 97c3558. See THIRD_PARTY_NOTICES.md.
import type { ITerminalOptions, ITheme } from '@xterm/xterm';
import type { ThemeName } from '../../../shared/theme';
import { TERMINAL_TEXT_DEFAULT, type TerminalFont, type TerminalText } from '../../../shared/types';

/** Each terminal font's CSS family, bundled with the app (App.tsx imports them); terminalFont.ts loads them all first. */
export const TERMINAL_FONT_FAMILY: Record<TerminalFont, string> = {
  'jetbrains-mono': 'JetBrains Mono',
  'intel-one-mono': 'Intel One Mono',
  'atkinson-hyperlegible-mono': 'Atkinson Hyperlegible Mono',
};

/** The xterm options a text setting gives. */
export function terminalTextOptions({ fontSize, lineHeight, font }: TerminalText): Required<Pick<ITerminalOptions, 'fontSize' | 'lineHeight' | 'fontFamily'>> {
  return { fontSize, lineHeight, fontFamily: `'${TERMINAL_FONT_FAMILY[font]}', monospace` };
}

/**
 * The default text, at medium weight with bold at 700; the colours come from TERMINAL_THEMES.
 * The cursor stays steady. Option stays a normal key: the Swedish – Pro layout types @ $ | [ ] { }
 * with it.
 */
export const TERMINAL_OPTIONS: ITerminalOptions = {
  ...terminalTextOptions(TERMINAL_TEXT_DEFAULT),
  fontWeight: 500,
  fontWeightBold: 700,
  cursorBlink: false,
  // term.unicode, which the Unicode 11 width addon needs, is still a proposed API.
  allowProposedApi: true,
  macOptionIsMeta: false,
  macOptionClickForcesSelection: true,
  scrollback: 10_000,
  scrollSensitivity: 2,
};

/**
 * Each theme's xterm colours, with the colours of bold text and links. xterm has no option for
 * either of those, so termStyle.ts colours that text in the output before xterm reads it.
 * Midnight is Parallel Code's muted palette on its blue-black panel (`--task-panel-bg`), with the
 * bold and link colours of the owner's iTerm2 profile (Night Owl). Ember is neutral grey with an
 * orange bold. The background is app.css's `--terminal` for the theme (themeColours.test.ts).
 */
export const TERMINAL_THEMES: Record<ThemeName, { theme: ITheme; bold: string; link: string }> = {
  midnight: {
    theme: {
      background: '#13191f', // app.css's --terminal
      foreground: '#f0f4f7',
      cursor: '#67d9ed',
      cursorAccent: '#080c10',
      selectionBackground: '#18343e',
      black: '#29343d',
      red: '#f08f8a',
      green: '#98c9ae',
      yellow: '#dfba83',
      blue: '#8fbddd',
      magenta: '#c1b0e8',
      cyan: '#67d9ed',
      white: '#c4d0d9',
      brightBlack: '#8193a2',
      brightRed: '#f5a8a4',
      brightGreen: '#addcc1',
      brightYellow: '#ead0a5',
      brightBlue: '#a9cdea',
      brightMagenta: '#d2c4f0',
      brightCyan: '#91e5f3',
      brightWhite: '#f0f4f7',
    },
    bold: '#addb67',
    link: '#82aaff',
  },
  ember: {
    theme: {
      background: '#0b0b0c', // app.css's --terminal
      foreground: '#e8e8e8',
      cursor: '#e8e8e8',
      cursorAccent: '#0b0b0c',
      selectionBackground: '#3a3a40',
      black: '#2c2c30',
      red: '#f2837d',
      green: '#8fd3a8',
      yellow: '#f5c46b',
      blue: '#8ab4f8',
      magenta: '#b18cf2',
      cyan: '#6fd0d8',
      white: '#c8c8cc',
      brightBlack: '#8c8c8c',
      brightRed: '#f7a29d',
      brightGreen: '#addfbf',
      brightYellow: '#f8d48f',
      brightBlue: '#a9c8fa',
      brightMagenta: '#c7aaf6',
      brightCyan: '#93dde3',
      brightWhite: '#f4f4f4',
    },
    bold: '#f5a03a',
    link: '#7cb4ff',
  },
};

/**
 * What a terminal on this system adds to TERMINAL_OPTIONS. On Windows the session runs on ConPTY,
 * which reprints the screen on a resize in its own way, and one wheel notch scrolls 50 px, about
 * three rows, as in Windows Terminal. The Mac and Linux keep TERMINAL_OPTIONS as they are.
 */
export function platformTerminalOptions(platform: NodeJS.Platform, windowsBuild: number | null): ITerminalOptions {
  if (platform !== 'win32') return {};
  return { windowsPty: { backend: 'conpty', buildNumber: windowsBuild ?? undefined }, scrollSensitivity: 1 };
}
