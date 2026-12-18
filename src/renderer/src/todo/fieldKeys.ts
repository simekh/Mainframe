import { pressed, SHORTCUTS, systemOf } from '../../../shared/shortcuts';

/**
 * Enter and Esc in a field of the ticket, with any other keys held; in one of several lines Enter is a new line, and
 * saves with Cmd or Ctrl (the table's `fieldSaveLines`). The Esc goes no further, as it would close the ticket too: a
 * native listener (`on:keydown`).
 */
export const fieldKeys = (o: { save(): void; leave(): void; multiline?: true }) => (e: KeyboardEvent) => {
  // The Enter or Esc that ends an input method's composition is its own.
  if (e.isComposing) return;
  const system = systemOf(window.mainframe.platform);
  if (pressed(SHORTCUTS.fieldLeave, e, e.key, system, ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])) {
    e.stopPropagation();
    o.leave();
  } else if (
    o.multiline
      ? pressed(SHORTCUTS.fieldSaveLines, e, e.key, system, ['shiftKey', 'altKey'])
      : pressed(SHORTCUTS.fieldSave, e, e.key, system, ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])
  ) {
    e.preventDefault();
    o.save();
  }
};
