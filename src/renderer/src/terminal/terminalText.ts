import type { ITerminalOptions } from '@xterm/xterm';
import type { TerminalText } from '../../../shared/types';
import { terminalTextOptions } from './terminalOptions';

type TextOptions = Pick<ITerminalOptions, 'fontSize' | 'lineHeight' | 'fontFamily'>;

/** Gives the terminal the text size, line height and font; true when any changed, so the caller fits and redraws only then. */
export function terminalTextChanged(term: { options: TextOptions }, text: TerminalText): boolean {
  const { options } = term;
  const next = terminalTextOptions(text);
  if (options.fontSize === next.fontSize && options.lineHeight === next.lineHeight && options.fontFamily === next.fontFamily) return false;
  options.fontSize = next.fontSize;
  options.lineHeight = next.lineHeight;
  options.fontFamily = next.fontFamily;
  return true;
}
