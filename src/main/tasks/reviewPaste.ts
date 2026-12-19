/** Every control character but a newline and a tab: C0, DEL and C1, so no diff text reaches the terminal as keys. */
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * Review text as one bracketed paste: its control characters gone (an ESC can't end the paste early, nor a Ctrl-C
 * interrupt), and each newline a carriage return, as xterm's own paste sends it.
 */
export function reviewPaste(text: string): string {
  return `\x1b[200~${text.replace(CONTROLS, '').replace(/\n/g, '\r')}\x1b[201~`;
}
