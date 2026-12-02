import { join } from 'node:path';
import type { WebPreferences } from 'electron';
import ico from '../../resources/icon.ico?asset';
import png from '../../resources/icon.png?asset';
import png256 from '../../resources/icon-256.png?asset';

export const APP_BACKGROUND = '#080c10'; // Parallel Code's --bg; matches app.css

// Mainframe's logo while it runs from a terminal; an installed app would carry it in its bundle instead.
// resources/icon.svg is the source, and scripts/render-icon.mjs makes these files from it.
/** The logo as a PNG, for the Mac's Dock (its About panel shows the Dock's). */
export const ICON_PNG = png;
/**
 * The windows' icon: Windows takes the ICO (its sizes, sharp at each), Linux a 256 px PNG (X11 sends the whole picture
 * to the X server for each window). Mac windows show none.
 */
export const WINDOW_ICON = process.platform === 'win32' ? ico : process.platform === 'linux' ? png256 : undefined;

/**
 * Mainframe's window and the diff window run their pages alike: sandboxed, through the one preload, at the
 * windows' zoom. A zoom set on a window before its page loads does not hold, so a new one takes it as made.
 */
export const webPreferences = (zoomFactor: number): WebPreferences => ({
  zoomFactor,
  preload: join(__dirname, '../preload/index.js'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  // Mainframe's window keeps output parsing and terminal replies running while hidden; the diff window has no
  // need of it, but shares the settings so the two can't drift apart.
  backgroundThrottling: false,
});
