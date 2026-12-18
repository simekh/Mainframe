import { canOpenDialog } from '../settings/settingsStore';

// The dialog shows itself straight away: a flag kept in step by its close event would still read open for a moment
// after an Esc, and swallow an open asked for in that moment.
let show: (() => void) | undefined;
export function onOpenShortcuts(fn: () => void): void {
  show = fn;
}

export function openShortcuts(): void {
  if (canOpenDialog()) show?.();
}

window.mainframe.onShowShortcuts(openShortcuts);
