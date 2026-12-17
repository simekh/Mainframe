import { TERMINAL_FONT_FAMILY, TERMINAL_OPTIONS } from './terminalOptions';

/**
 * xterm measures its cells when it opens, in the font's normal weight, and again only when its font changes or the
 * terminal resizes; a face that loads later would leave rows the wrong height. So every terminal font loads first, at
 * that normal weight and at the medium and the bold weight terminals draw in.
 * A font that fails to load must not keep the terminals closed, nor open them before the others are in: terminals in
 * that font then open in the monospace fallback.
 */
export async function loadTerminalFont(fonts: Pick<FontFaceSet, 'load'>): Promise<void> {
  const faces = Object.values(TERMINAL_FONT_FAMILY).flatMap((family) =>
    ['normal', TERMINAL_OPTIONS.fontWeight, TERMINAL_OPTIONS.fontWeightBold].map((weight) => `${weight} ${TERMINAL_OPTIONS.fontSize}px '${family}'`),
  );
  const results = await Promise.allSettled(faces.map((face) => fonts.load(face)));
  results.forEach((result, i) => {
    if (result.status === 'rejected') console.warn(`[fonts] ${faces[i]} failed to load; terminals in it use the fallback`, result.reason);
  });
}
