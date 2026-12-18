// Adapted from Parallel Code (MIT): src/lib/keybindings/defaults.ts (app.nav.next-attention, app.nav.previous-attention) at 97c3558. See THIRD_PARTY_NOTICES.md.
import { chordsFor, held, pressed, SHORTCUTS, systemOf, type Shortcut } from '../../../shared/shortcuts';
import { shortcutLetter } from '../keys';

export interface BoardActions {
  jump(step: 1 | -1): void;
  /** Focuses the open project at this place in the list, counted from 0. */
  focusProject(index: number): void;
  /** Takes the focused project's pane off screen. */
  closePane(): void;
  /** Asks for a folder and opens it beside the others. */
  openProject(): void;
}

const DIGIT = /^Digit([1-9])$/;

/**
 * The board's keys, from the shared table (`SHORTCUTS`): the jumps through the sessions that need the
 * owner, a project by its place in the list, taking the focused pane off screen and, on Windows and
 * Linux, Open Project… (the Mac's is the menu's). The jumps use Ctrl on macOS too: Cmd+Tab is the
 * system's app switcher, and Option types characters on the Swedish layout. A project goes by the
 * digit key itself, so every layout has them.
 *
 * On macOS the close key goes by the character, as macOS's own shortcuts go. On Windows and Linux
 * letters go by the character whether Caps Lock is on or not, and on a layout without Latin letters by
 * the letter on the key itself (`shortcutLetter`); there the close and open keys take Shift, as plain
 * Ctrl+W stays with the terminal, where it deletes the word before the cursor, and plain Ctrl+O is
 * Claude Code's. A key matches only with exactly its modifiers, so never with Alt held: on Windows
 * AltGr arrives as Ctrl+Alt, typing characters on Nordic and German layouts.
 *
 * A capture-phase listener, so the terminal never sees the key. A matched key is always swallowed,
 * even when it has nothing to do; every other key passes through untouched. Nothing happens while a
 * modal dialog is open: it blocks what lies behind it, and the pane it sits in must stay on screen.
 * Returns the function that removes the listener.
 */
export function installBoardShortcuts(target: Window, actions: BoardActions, platform: NodeJS.Platform): () => void {
  const system = systemOf(platform);
  const onMac = system === 'mac';
  const [projectChord] = chordsFor(SHORTCUTS.project, system);
  const onKeyDown = (e: KeyboardEvent) => {
    const digit = DIGIT.exec(e.code);
    const is = (s: Shortcut, key: string) => pressed(s, e, key, system);
    let act: () => void;
    if (is(SHORTCUTS.nextNeedsYou, e.key)) act = () => actions.jump(1);
    else if (is(SHORTCUTS.previousNeedsYou, e.key)) act = () => actions.jump(-1);
    else if (digit && held(projectChord, e, onMac)) act = () => actions.focusProject(Number(digit[1]) - 1);
    // On the Mac by the character, as macOS's own shortcuts go.
    else if (is(SHORTCUTS.closePane, onMac ? e.key : shortcutLetter(e))) act = () => actions.closePane();
    // The Mac's Open Project… is the menu's, which has the key before the page.
    else if (!onMac && is(SHORTCUTS.openProject, shortcutLetter(e))) act = () => actions.openProject();
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (!target.document.querySelector('dialog:modal')) act();
  };
  target.addEventListener('keydown', onKeyDown, true);
  return () => target.removeEventListener('keydown', onKeyDown, true);
}
