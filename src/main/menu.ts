import { app, Menu } from 'electron';
import { SHORTCUTS, accelerator, chordsFor, type Shortcut } from '../shared/shortcuts';
import type { ZoomStep } from './zoom';

const keyOf = (s: Shortcut): string => accelerator(chordsFor(s, 'mac')[0]);

/**
 * The Mac's app menu; Windows and Linux have none (`launch` in index.ts). Its key equivalents reach the
 * app before the page does, so Cmd+C/Cmd+V stay with the Edit menu (the terminal handles the DOM
 * copy/paste events), and Cmd+, opens Settings before a focused terminal gets it. The File menu holds
 * only Open Project… (Cmd+O), so Cmd+W is unbound; no reload. View's zoom items show their keys, but
 * the window catches the keys first (`prepareWebContents` in index.ts), so only a click reaches them.
 * Without `openProject`, `openSettings`, `openShortcuts` and `checkForUpdates`, their items are disabled: the menu is up
 * from the first moment, and there is nothing to open into until the setup has started the projects.
 */
export function buildMenu(o: {
  zoom: (step: ZoomStep) => void;
  openProject?: () => void;
  openSettings?: () => void;
  openShortcuts?: () => void;
  checkForUpdates?: () => void;
}): Menu {
  const { zoom, openProject, openSettings, openShortcuts, checkForUpdates } = o;
  return Menu.buildFromTemplate([
    {
      // The app menu, spelled out so it can hold Settings…; the Mac titles it with the app's name.
      label: app.name,
      submenu: [
        { role: 'about' },
        { id: 'check-for-updates', label: 'Check for Updates…', enabled: checkForUpdates !== undefined, click: checkForUpdates },
        { type: 'separator' },
        { id: 'settings', label: 'Settings…', accelerator: keyOf(SHORTCUTS.settings), enabled: openSettings !== undefined, click: openSettings },
        { id: 'keyboard-shortcuts', label: 'Keyboard Shortcuts…', enabled: openShortcuts !== undefined, click: openShortcuts },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { id: 'open-project', label: 'Open Project…', accelerator: keyOf(SHORTCUTS.openProject), enabled: openProject !== undefined, click: openProject },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Actual Size', accelerator: keyOf(SHORTCUTS.zoomReset), click: () => zoom('reset') },
        { label: 'Zoom In', accelerator: keyOf(SHORTCUTS.zoomIn), click: () => zoom('in') },
        { label: 'Zoom Out', accelerator: keyOf(SHORTCUTS.zoomOut), click: () => zoom('out') },
        { type: 'separator' },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]);
}
