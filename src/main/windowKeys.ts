// The window's own keys, read from Electron's `before-input-event` input. No `electron` import here,
// so a unit test never loads it.

import { SHORTCUTS, pressed, type Mods, type Shortcut } from '../shared/shortcuts';

type Input = { type: string; key: string; code: string; control: boolean; shift: boolean; alt: boolean; meta: boolean };

const modsOf = (i: Input): Mods => ({ metaKey: i.meta, ctrlKey: i.control, shiftKey: i.shift, altKey: i.alt });

/**
 * Ctrl+Shift+I pressed down: DevTools on Windows and Linux (the same chord), as in Chrome and VS Code. Never with
 * Alt, as AltGr arrives as Ctrl+Alt on Windows, nor with Meta. The key is `I` or `i`, as Shift and Caps Lock leave it.
 */
export function isDevToolsKey(input: Input): boolean {
  return input.type === 'keyDown' && pressed(SHORTCUTS.devTools, modsOf(input), input.key.toLowerCase(), 'windows');
}

/** Ctrl+, pressed down: Settings on Windows and Linux, which have no menu for it and the same chord. Never with Shift, Alt (AltGr) or Meta. */
export function isSettingsKey(input: Input): boolean {
  return input.type === 'keyDown' && pressed(SHORTCUTS.settings, modsOf(input), input.key, 'windows');
}

/**
 * Cmd (the Mac) or Ctrl (elsewhere) with + or =, - or 0 pressed down: zoom in, out or back to 100%, as in
 * browsers. + and = both zoom in, as + is Shift+= on many layouts and a key of its own on others. Never with
 * Alt (AltGr on Windows), nor with the other of Cmd and Ctrl. Off the Mac this takes Ctrl+- from the terminals,
 * which read it as Ctrl+_ (undo in shells and agents' prompts), as VS Code and browsers do; Ctrl+Shift+- still
 * reaches them, as its key is _. Never the 1 to 9 keys, which the board's projects take by place (AZERTY's 6
 * types -).
 */
export function zoomKey(input: Input, onMac: boolean): 'in' | 'out' | 'reset' | null {
  if (input.type !== 'keyDown' || /^Digit[1-9]$/.test(input.code)) return null;
  const system = onMac ? 'mac' : 'windows';
  const key = input.key === '=' ? '+' : input.key;
  const is = (s: Shortcut) => pressed(s, modsOf(input), key, system, ['shiftKey']);
  if (is(SHORTCUTS.zoomIn)) return 'in';
  if (is(SHORTCUTS.zoomOut)) return 'out';
  if (is(SHORTCUTS.zoomReset)) return 'reset';
  return null;
}
