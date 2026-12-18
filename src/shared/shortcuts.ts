// Every keyboard shortcut in one table. The key handlers match against it and
// the Keyboard Shortcuts dialog and the Mac menu read it, so the list cannot
// drift from what the keys do. No electron import: main and renderer share this.

export type System = 'mac' | 'windows' | 'linux';

export function systemOf(platform: NodeJS.Platform): System {
  return platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : 'linux';
}

/** `command` is Cmd on the Mac and Ctrl elsewhere. */
export type Mod = 'command' | 'ctrl' | 'shift' | 'alt';

/**
 * `key` is a KeyboardEvent.key value, a lower-case letter, or one of '1…9',
 * 'click', 'right-click'. `by` marks a chord Mainframe does not match: it is
 * listed as text only, and says whose key it is.
 */
export interface Chord {
  mods: Mod[];
  key: string;
  by?: 'terminal' | 'system';
}

export type PerSystem<T> = { mac: T; other: T; windows?: T; linux?: T };

const GROUPS = ['Mainframe', 'New task and to-dos', 'Terminal', 'Diff and images'] as const;
export type Group = (typeof GROUPS)[number];

export interface Shortcut {
  group: Group;
  does: string;
  keys: PerSystem<Chord[] | null>;
  note?: Partial<PerSystem<string>>;
}

const cmd = (key: string, ...more: Mod[]): Chord => ({ mods: ['command', ...more], key });
const plain = (key: string, ...mods: Mod[]): Chord => ({ mods, key });
const text = (c: Chord, by: 'terminal' | 'system'): Chord => ({ ...c, by });
const same = (keys: Chord[]): PerSystem<Chord[]> => ({ mac: keys, other: keys });

export const SHORTCUTS = {
  project: { group: 'Mainframe', does: 'Jump to project 1–9', keys: same([cmd('1…9')]) },
  closePane: {
    group: 'Mainframe',
    does: 'Take the focused pane off screen',
    keys: { mac: [cmd('w')], other: [cmd('w', 'shift')] },
    note: { other: 'Plain Ctrl+W deletes a word in the terminal.' },
  },
  openProject: {
    group: 'Mainframe',
    does: 'Open Project…',
    keys: { mac: [cmd('o')], other: [cmd('o', 'shift')] },
    note: { other: "Plain Ctrl+O is Claude Code's." },
  },
  settings: { group: 'Mainframe', does: 'Settings', keys: same([cmd(',')]) },
  zoomIn: { group: 'Mainframe', does: 'Zoom in (both windows; remembered)', keys: same([cmd('+')]) },
  zoomOut: {
    group: 'Mainframe',
    does: 'Zoom out (both windows; remembered)',
    keys: same([cmd('-')]),
    note: { other: 'In a terminal, undo is Ctrl+Shift+−.' },
  },
  zoomReset: { group: 'Mainframe', does: 'Back to normal size (both windows; remembered)', keys: same([cmd('0')]) },
  nextNeedsYou: { group: 'Mainframe', does: 'Next session that needs you', keys: same([plain('Tab', 'ctrl')]) },
  previousNeedsYou: {
    group: 'Mainframe',
    does: 'Previous session that needs you',
    keys: same([plain('Tab', 'ctrl', 'shift')]),
  },
  devTools: {
    group: 'Mainframe',
    does: 'Developer tools',
    // The Mac's is the View menu's own.
    keys: { mac: [text(cmd('i', 'alt'), 'system')], other: [cmd('i', 'shift')] },
  },

  startTask: { group: 'New task and to-dos', does: 'Start a task from the New task box', keys: same([cmd('Enter')]) },
  moveUp: {
    group: 'New task and to-dos',
    does: 'Move the focused project or to-do up',
    keys: same([plain('ArrowUp', 'alt')]),
  },
  moveDown: {
    group: 'New task and to-dos',
    does: 'Move the focused project or to-do down',
    keys: same([plain('ArrowDown', 'alt')]),
  },
  fieldSave: { group: 'New task and to-dos', does: 'Save a ticket field', keys: same([plain('Enter')]) },
  fieldSaveLines: {
    group: 'New task and to-dos',
    does: 'Save a ticket field of several lines (Enter is a new line there)',
    keys: { mac: [cmd('Enter'), plain('Enter', 'ctrl')], other: [cmd('Enter')] },
  },
  fieldLeave: { group: 'New task and to-dos', does: 'Leave a ticket field without saving', keys: same([plain('Escape')]) },
  closeTicket: { group: 'New task and to-dos', does: 'Close the open ticket', keys: same([plain('Escape')]) },

  newLine: { group: 'Terminal', does: 'New line in the prompt', keys: same([plain('Enter', 'shift')]) },
  copy: {
    group: 'Terminal',
    does: 'Copy',
    keys: { mac: [text(cmd('c'), 'system')], other: [cmd('c'), cmd('c', 'shift')] },
    note: { other: 'Ctrl+C copies only when text is selected; otherwise it interrupts, as usual.' },
  },
  paste: {
    group: 'Terminal',
    does: 'Paste text, files or images',
    keys: { mac: [text(cmd('v'), 'system'), plain('v', 'ctrl')], other: [cmd('v'), cmd('v', 'shift')] },
    note: { mac: '⌃V pastes a file or image too; other text goes on to the agent.' },
  },
  openLink: { group: 'Terminal', does: 'Open a link', keys: same([text(cmd('click'), 'terminal')]) },
  contextMenu: {
    group: 'Terminal',
    does: 'Copy / Paste menu',
    keys: { mac: null, other: [text(plain('right-click'), 'system')] },
  },
  lineStart: {
    group: 'Terminal',
    does: 'Start of the line',
    keys: { mac: [cmd('ArrowLeft')], other: [text(plain('Home'), 'terminal')] },
  },
  lineEnd: {
    group: 'Terminal',
    does: 'End of the line',
    keys: { mac: [cmd('ArrowRight')], other: [text(plain('End'), 'terminal')] },
  },
  deleteToLineStart: {
    group: 'Terminal',
    does: 'Delete to the start of the line',
    keys: { mac: [cmd('Backspace')], other: null },
  },
  previousWord: {
    group: 'Terminal',
    does: 'Delete the previous word',
    keys: {
      mac: [text(plain('Backspace', 'alt'), 'terminal')],
      other: [text(plain('Backspace', 'ctrl'), 'terminal')],
      linux: [plain('Backspace', 'ctrl')],
    },
  },
  scrollLineUp: { group: 'Terminal', does: 'Scroll up a line', keys: same([cmd('ArrowUp', 'shift')]) },
  scrollLineDown: { group: 'Terminal', does: 'Scroll down a line', keys: same([cmd('ArrowDown', 'shift')]) },
  scrollPageUp: {
    group: 'Terminal',
    does: 'Scroll up a page',
    keys: { mac: [cmd('PageUp', 'shift')], other: [text(plain('PageUp', 'shift'), 'terminal')] },
  },
  scrollPageDown: {
    group: 'Terminal',
    does: 'Scroll down a page',
    keys: { mac: [cmd('PageDown', 'shift')], other: [text(plain('PageDown', 'shift'), 'terminal')] },
  },

  closeDiff: { group: 'Diff and images', does: 'Close the diff window', keys: same([plain('Escape'), cmd('w')]) },
  imagePrevious: { group: 'Diff and images', does: 'Previous image', keys: same([plain('ArrowLeft')]) },
  imageNext: { group: 'Diff and images', does: 'Next image', keys: same([plain('ArrowRight')]) },
} satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof SHORTCUTS;

export type Mods = { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean };

/** For handlers that, as before the table, take their key with any modifiers down. */
export const ANY_MODS: (keyof Mods)[] = ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'];

function perSystem<T>(p: Partial<PerSystem<T>>, system: System): T | undefined {
  return system === 'mac' ? p.mac : (p[system] ?? p.other);
}

export function chordsFor(s: Shortcut, system: System): Chord[] {
  return perSystem(s.keys, system) ?? [];
}

/** Exactly the chord's modifiers are down, apart from those in `ignore`. */
export function held(chord: Chord, e: Mods, onMac: boolean, ignore: (keyof Mods)[] = []): boolean {
  const command = chord.mods.includes('command');
  const wanted: Mods = {
    metaKey: command && onMac,
    ctrlKey: chord.mods.includes('ctrl') || (command && !onMac),
    shiftKey: chord.mods.includes('shift'),
    altKey: chord.mods.includes('alt'),
  };
  // `!!`: test doubles leave a modifier that isn't down out.
  return ANY_MODS.every((m) => ignore.includes(m) || !!e[m] === wanted[m]);
}

/** `key` is what the caller reads from the event (`e.key`, a letter helper, …). */
export function pressed(s: Shortcut, e: Mods, key: string, system: System, ignore?: (keyof Mods)[]): boolean {
  return chordsFor(s, system).some((c) => !c.by && c.key === key && held(c, e, system === 'mac', ignore));
}

const MAC_ORDER: Mod[] = ['ctrl', 'alt', 'shift', 'command'];
const MAC_SYMBOL: Record<Mod, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', command: '⌘' };
const WORD_ORDER: Mod[] = ['command', 'ctrl', 'alt', 'shift'];
const WORD: Record<Mod, string> = { command: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' };
const KEY_NAME: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  '-': '−',
};
const MAC_KEY_NAME: Record<string, string> = { Enter: '↩', Backspace: '⌫' };

export function keyLabel(chord: Chord, system: System): string {
  const mac = system === 'mac';
  const key = chord.key;
  const name = mac ? (MAC_KEY_NAME[key] ?? KEY_NAME[key]) : KEY_NAME[key];
  const base = name ?? (key === 'right-click' ? 'Right-click' : key.length === 1 ? key.toUpperCase() : key);
  if (mac) {
    const symbols = MAC_ORDER.filter((m) => chord.mods.includes(m)).map((m) => MAC_SYMBOL[m]).join('');
    return symbols + (key === 'click' ? '-click' : base);
  }
  const words = WORD_ORDER.filter((m) => chord.mods.includes(m)).map((m) => WORD[m]);
  return [...new Set(words), base].join('+');
}

const ACCELERATOR_MOD: Record<Mod, string> = { command: 'Cmd', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' };

/** Electron accelerator, for the Mac menu. */
export function accelerator(chord: Chord): string {
  const mods = MAC_ORDER.filter((m) => chord.mods.includes(m)).map((m) => ACCELERATOR_MOD[m]);
  const key = chord.key === '+' ? 'Plus' : chord.key.length === 1 ? chord.key.toUpperCase() : chord.key;
  return [...mods, key].join('+');
}

export interface ShortcutRow {
  id: ShortcutId;
  does: string;
  keys: string[];
  note?: string;
}

export function shortcutRows(system: System): { group: Group; rows: ShortcutRow[] }[] {
  const entries = Object.entries(SHORTCUTS) as [ShortcutId, Shortcut][];
  return GROUPS.map((group) => ({
    group,
    rows: entries
      .filter(([, s]) => s.group === group && chordsFor(s, system).length > 0)
      .map(([id, s]) => ({
        id,
        does: s.does,
        keys: chordsFor(s, system).map((c) => keyLabel(c, system)),
        note: s.note && perSystem(s.note, system),
      })),
  }));
}

export const ALTGR_NOTE =
  'On Windows and Linux no key shortcut takes AltGr, which Windows reports as Ctrl+Alt, so it types @, {, [ and the rest as usual.';
