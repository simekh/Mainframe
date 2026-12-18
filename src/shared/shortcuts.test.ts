import { describe, expect, it } from 'vitest'
import {
  SHORTCUTS,
  accelerator,
  keyLabel,
  pressed,
  shortcutRows,
  systemOf,
  type Chord,
  type Mods,
  type System,
} from './shortcuts'

const mods = (m: Partial<Mods>): Mods => ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...m })

describe('systemOf', () => {
  it.each([
    ['darwin', 'mac'],
    ['win32', 'windows'],
    ['linux', 'linux'],
    ['freebsd', 'linux'],
  ] as const)('%s is %s', (platform, expected) => {
    expect(systemOf(platform)).toBe(expected)
  })
})

describe('keyLabel', () => {
  it.each<[System, Chord, string]>([
    ['mac', { mods: ['command'], key: 'w' }, '⌘W'],
    ['mac', { mods: ['shift', 'ctrl'], key: 'Tab' }, '⌃⇧Tab'],
    ['mac', { mods: ['command'], key: 'Enter' }, '⌘↩'],
    ['mac', { mods: ['command', 'shift'], key: 'PageUp' }, '⇧⌘PgUp'],
    ['mac', { mods: ['alt'], key: 'Backspace' }, '⌥⌫'],
    ['mac', { mods: ['command'], key: '-' }, '⌘−'],
    ['mac', { mods: ['command'], key: '1…9' }, '⌘1…9'],
    ['mac', { mods: ['command'], key: 'click' }, '⌘-click'],
    ['windows', { mods: ['command', 'shift'], key: 'w' }, 'Ctrl+Shift+W'],
    ['windows', { mods: ['command'], key: '+' }, 'Ctrl++'],
    ['linux', { mods: [], key: 'Escape' }, 'Esc'],
    ['linux', { mods: ['alt'], key: 'ArrowUp' }, 'Alt+↑'],
    ['windows', { mods: ['command'], key: 'click' }, 'Ctrl+click'],
    ['windows', { mods: [], key: 'right-click' }, 'Right-click'],
  ])('%s %j is %s', (system, chord, expected) => {
    expect(keyLabel(chord, system)).toBe(expected)
  })
})

describe('accelerator', () => {
  it.each<[Chord, string]>([
    [{ mods: ['command'], key: ',' }, 'Cmd+,'],
    [{ mods: ['command'], key: 'o' }, 'Cmd+O'],
    [{ mods: ['command'], key: '+' }, 'Cmd+Plus'],
    [{ mods: ['command'], key: '-' }, 'Cmd+-'],
    [{ mods: ['command'], key: '0' }, 'Cmd+0'],
  ])('%j is %s', (chord, expected) => {
    expect(accelerator(chord)).toBe(expected)
  })
})

describe('pressed', () => {
  it.each<[string, (typeof SHORTCUTS)[keyof typeof SHORTCUTS], string, Partial<Mods>, System, boolean, (keyof Mods)[]?]>([
    ['Ctrl+Shift+W closes a pane on Windows', SHORTCUTS.closePane, 'w', { ctrlKey: true, shiftKey: true }, 'windows', true],
    ['AltGr (Ctrl+Alt) does not', SHORTCUTS.closePane, 'w', { ctrlKey: true, shiftKey: true, altKey: true }, 'windows', false],
    ['Cmd+W closes a pane on the Mac', SHORTCUTS.closePane, 'w', { metaKey: true }, 'mac', true],
    ['Ctrl+Backspace is ours on Linux', SHORTCUTS.previousWord, 'Backspace', { ctrlKey: true }, 'linux', true],
    ['Ctrl+Backspace is xterm\'s on Windows', SHORTCUTS.previousWord, 'Backspace', { ctrlKey: true }, 'windows', false],
    ['text-only chords never match', SHORTCUTS.lineStart, 'Home', {}, 'windows', false],
    ['Cmd+V on the Mac is the Edit menu\'s', SHORTCUTS.paste, 'v', { metaKey: true }, 'mac', false],
    ['Ctrl+V on the Mac is ours', SHORTCUTS.paste, 'v', { ctrlKey: true }, 'mac', true],
    ['an ignored modifier may be down', SHORTCUTS.zoomIn, '+', { metaKey: true, shiftKey: true }, 'mac', true, ['shiftKey']],
    ['a modifier that is not ignored must match', SHORTCUTS.zoomIn, '+', { metaKey: true, shiftKey: true }, 'mac', false],
  ])('%s', (_name, shortcut, key, m, system, expected, ignore) => {
    expect(pressed(shortcut, mods(m), key, system, ignore)).toBe(expected)
  })
})

describe('shortcutRows', () => {
  const find = (system: System, id: string) =>
    shortcutRows(system)
      .flatMap((g) => g.rows)
      .find((r) => r.id === id)

  it('lists the groups in order', () => {
    expect(shortcutRows('mac').map((g) => g.group)).toEqual([
      'Mainframe',
      'New task and to-dos',
      'Terminal',
      'Diff and images',
    ])
  })

  it.each<[System, string, string[] | undefined, string | undefined]>([
    ['mac', 'contextMenu', undefined, undefined],
    ['windows', 'contextMenu', ['Right-click'], undefined],
    ['linux', 'previousWord', ['Ctrl+Backspace'], undefined],
    ['mac', 'closePane', ['⌘W'], undefined],
    ['windows', 'closePane', ['Ctrl+Shift+W'], 'Plain Ctrl+W deletes a word in the terminal.'],
  ])('%s %s', (system, id, keys, note) => {
    const row = find(system, id)
    expect(row?.keys).toEqual(keys)
    expect(row?.note).toBe(note)
  })
})
