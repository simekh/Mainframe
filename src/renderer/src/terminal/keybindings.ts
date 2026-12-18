// Sequences from Parallel Code (MIT) src/lib/keybindings/defaults.ts at 97c3558. See THIRD_PARTY_NOTICES.md.
import { pressed, SHORTCUTS, systemOf, type Shortcut } from '../../../shared/shortcuts';
import { shortcutLetter } from '../keys';

export interface KeyLike {
  type: string;
  key: string;
  code: string;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
}

export type TerminalAction =
  | { send: string }
  | { scroll: 'line-up' | 'line-down' | 'page-up' | 'page-down' }
  | { clipboard: 'copy' | 'copy-and-clear' | 'paste' | 'paste-or-key' };

/** The keys matched by `e.key`. A chord the table lists as text only (Home, End, Shift+PgUp/PgDn off the Mac) never matches. */
const KEYS: [Shortcut, TerminalAction][] = [
  [SHORTCUTS.newLine, { send: '\x1b\r' }],
  [SHORTCUTS.lineStart, { send: '\x1b[H' }],
  [SHORTCUTS.lineEnd, { send: '\x1b[F' }],
  [SHORTCUTS.deleteToLineStart, { send: '\x15' }], // kill line backward
  // Option+Delete's ESC DEL: Claude Code's previous word. Linux only, by the table: on Windows xterm's ^H is left,
  // which Claude Code reads there as Ctrl+Backspace.
  [SHORTCUTS.previousWord, { send: '\x1b\x7f' }],
  [SHORTCUTS.scrollLineUp, { scroll: 'line-up' }],
  [SHORTCUTS.scrollLineDown, { scroll: 'line-down' }],
  [SHORTCUTS.scrollPageUp, { scroll: 'page-up' }],
  [SHORTCUTS.scrollPageDown, { scroll: 'page-down' }],
];

/**
 * The keydown bindings the terminal handles itself, from the shared table (`SHORTCUTS`). A key matches only with
 * exactly its modifiers.
 *
 * On the Mac, Option and Ctrl combinations are never matched, but for Ctrl+V: Option types characters on the Swedish
 * layout, and Cmd+C/V belong to the Edit menu. Ctrl+V pastes a file or an image through Mainframe as Cmd+V does, so
 * the agent never reads the clipboard itself; with anything else on the clipboard it goes on to the agent.
 * `hasSelection` changes nothing there.
 *
 * Windows and Linux have no menu, so copy and paste are keys here, as in Windows Terminal. Alt and
 * Meta combinations are never matched: AltGr arrives as Ctrl+Alt on Windows, typing `@ { [ ] }` on
 * Nordic and German layouts. Copy without Shift copies only a selection, else xterm sends ^C; Home, End and
 * Shift+PgUp/PgDn are xterm's own. A letter is the character the layout gives, or on a layout without
 * Latin letters (Russian, Greek) the letter on the key itself (`shortcutLetter`).
 */
export function matchTerminalBinding(e: KeyLike, platform: NodeJS.Platform, hasSelection: boolean): TerminalAction | undefined {
  if (e.type !== 'keydown') return undefined;
  const system = systemOf(platform);
  const letter = shortcutLetter(e);
  if (pressed(SHORTCUTS.paste, e, letter, system)) return { clipboard: system === 'mac' ? 'paste-or-key' : 'paste' };
  // The Mac's Cmd+C is the Edit menu's, so this is Windows and Linux only, by the table.
  if (pressed(SHORTCUTS.copy, e, letter, system)) return e.shiftKey ? { clipboard: 'copy' } : hasSelection ? { clipboard: 'copy-and-clear' } : undefined;
  return KEYS.find(([s]) => pressed(s, e, e.key, system))?.[1];
}

/**
 * True for the keypress and keyup of Shift+Enter. Once its keydown has sent ESC CR, a keypress
 * reaching xterm would also send a plain CR and submit the prompt. The key is the same on every system.
 */
export function swallowsKeyEvent(e: KeyLike): boolean {
  return e.type !== 'keydown' && pressed(SHORTCUTS.newLine, e, e.key, 'mac');
}
