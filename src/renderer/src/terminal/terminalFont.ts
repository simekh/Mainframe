import { TERMINAL_FONT_FAMILY, TERMINAL_OPTIONS } from './terminalOptions';

/**
 * xterm measures its cells once, when it opens, and again only when its font changes; a font that loads later would
 * leave rows the wrong height. So every terminal font loads first, at the medium and the bold weight terminals use.
 * A font that fails to load must not keep the terminals closed: they then open in the monospace fallback.
 */
export function loadTerminalFont(fonts: Pick<FontFaceSet, 'load'>): Promise<void> {
  const loads = Object.values(TERMINAL_FONT_FAMILY).flatMap((family) =>
    [TERMINAL_OPTIONS.fontWeight, TERMINAL_OPTIONS.fontWeightBold].map((weight) => fonts.load(`${weight} ${TERMINAL_OPTIONS.fontSize}px '${family}'`)),
  );
  return Promise.all(loads).then(
    () => undefined,
    (e: unknown) => console.warn('[fonts] a terminal font failed to load; terminals use the fallback', e),
  );
}
