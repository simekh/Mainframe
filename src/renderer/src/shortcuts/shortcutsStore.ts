import { createSignal } from 'solid-js';
import { canOpenDialog } from '../settings/settingsStore';

const [shortcutsOpen, setOpen] = createSignal(false);
export { shortcutsOpen };
export const closeShortcuts = () => setOpen(false);

export function openShortcuts(): void {
  if (canOpenDialog()) setOpen(true);
}

window.mainframe.onShowShortcuts(openShortcuts);
