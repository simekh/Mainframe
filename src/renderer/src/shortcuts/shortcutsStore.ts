import { createSignal } from 'solid-js';
import { setupView } from '../setup/setupStore';

const [open, setOpen] = createSignal(false);
export const shortcutsOpen = open;
export const closeShortcuts = () => setOpen(false);

/** As Settings: not over the setup screen, nor over another dialog. */
export function openShortcuts(): void {
  if (setupView() !== null || document.querySelector('dialog:modal')) return;
  setOpen(true);
}

window.mainframe.onShowShortcuts(openShortcuts);
