import { app } from 'electron';
import ico from '../../resources/icon.ico?asset';
import png from '../../resources/icon.png?asset';

// Mainframe's logo while it runs from a terminal; an installed app would carry it in its bundle instead.
// resources/icon.svg is the source, and scripts/render-icon.mjs makes these files from it.

/** The windows' icon: Windows takes the ICO (its sizes, sharp at each), Linux the PNG. Mac windows show none. */
export const WINDOW_ICON = process.platform === 'win32' ? ico : process.platform === 'linux' ? png : undefined;

/** The About panel's icon on Windows and Linux; the Mac's shows the Dock's. */
export const ABOUT_ICON = png;

/** Puts the logo in the Mac's Dock in place of Electron's. Never fails the start: a picture that won't load is logged. */
export function showDockIcon(): void {
  if (process.platform !== 'darwin') return;
  try {
    app.dock?.setIcon(png);
  } catch (err) {
    console.error('[icon] could not set the Dock icon', err);
  }
}
