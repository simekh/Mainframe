import { describe, expect, it } from 'vitest';
import type { TerminalText } from '../../../shared/types';
import { terminalTextChanged } from './terminalText';

const JETBRAINS = { fontSize: 13, lineHeight: 1.5, fontFamily: "'JetBrains Mono', monospace" };

describe('terminalTextChanged', () => {
  it.each<[string, TerminalText, typeof JETBRAINS]>([
    ['a new size', { fontSize: 16, lineHeight: 1.3, font: 'jetbrains-mono' }, { fontSize: 16, lineHeight: 1.3, fontFamily: "'JetBrains Mono', monospace" }],
    ['only a new font', { fontSize: 13, lineHeight: 1.5, font: 'intel-one-mono' }, { fontSize: 13, lineHeight: 1.5, fontFamily: "'Intel One Mono', monospace" }],
  ])('applies %s and says it changed', (_case, text, options) => {
    const term = { options: { ...JETBRAINS } };
    expect(terminalTextChanged(term, text)).toBe(true);
    expect(term.options).toEqual(options);
  });

  it('the same values change nothing', () => {
    const options = { ...JETBRAINS };
    const term = {
      get options() {
        return new Proxy(options, {
          set: () => {
            throw new Error('options were set');
          },
        });
      },
    };
    expect(terminalTextChanged(term, { fontSize: 13, lineHeight: 1.5, font: 'jetbrains-mono' })).toBe(false);
    expect(options).toEqual(JETBRAINS);
  });
});
