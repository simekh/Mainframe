import { TERMINAL_FONT_FAMILY, TERMINAL_OPTIONS } from './terminalOptions';

/**
 * xterm measures its cells once, when it opens, and again only when its font changes; a font that loads later would
 * leave rows the wrong height. So every terminal font loads first, at the medium and the bold weight terminals use.
 * A font that fails to load must not keep the terminals closed, nor open them before the others are in: terminals in
 * that font then open in the monospace fallback.
 */
export async function loadTerminalFont(fonts: Pick<FontFaceSet, 'load'>): Promise<void> {
  const faces = Object.values(TERMINAL_FONT_FAMILY).flatMap((family) =>
    [TERMINAL_OPTIONS.fontWeight, TERMINAL_OPTIONS.fontWeightBold].map((weight) => `${weight} ${TERMINAL_OPTIONS.fontSize}px '${family}'`),
  );
  const results = await Promise.allSettled(faces.map((face) => fonts.load(face)));
  results.forEach((result, i) => {
    if (result.status === 'rejected') console.warn(`[fonts] ${faces[i]} failed to load; terminals in it use the fallback`, result.reason);
  });
}
