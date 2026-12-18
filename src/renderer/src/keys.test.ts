import { describe, expect, it } from 'vitest';
import { linkClickHeld, shortcutLetter } from './keys';

describe('shortcutLetter', () => {
  it('is the letter the key gives, lower case, whichever key it sits on: Dvorak and AZERTY keep what they see', () => {
    expect(shortcutLetter({ key: 'c', code: 'KeyC' })).toBe('c');
    expect(shortcutLetter({ key: 'C', code: 'KeyC' })).toBe('c');
    expect(shortcutLetter({ key: 'c', code: 'KeyI' })).toBe('c');
    expect(shortcutLetter({ key: 'j', code: 'KeyC' })).toBe('j');
    expect(shortcutLetter({ key: 'z', code: 'KeyW' })).toBe('z');
  });

  it('is the letter on the key itself when the layout gives no Latin one: Russian, Greek', () => {
    expect(shortcutLetter({ key: 'с', code: 'KeyC' })).toBe('c');
    expect(shortcutLetter({ key: 'С', code: 'KeyC' })).toBe('c');
    expect(shortcutLetter({ key: 'ц', code: 'KeyW' })).toBe('w');
    expect(shortcutLetter({ key: 'ψ', code: 'KeyC' })).toBe('c');
  });

  it('is nothing for a key that is no letter, or a key that sits on no letter', () => {
    expect(shortcutLetter({ key: 'Enter', code: 'Enter' })).toBe('');
    expect(shortcutLetter({ key: '1', code: 'Digit1' })).toBe('');
    expect(shortcutLetter({ key: '@', code: 'Digit2' })).toBe('');
    expect(shortcutLetter({ key: 'с', code: 'Digit1' })).toBe('');
    expect(shortcutLetter({ key: 'Dead', code: 'Quote' })).toBe('');
  });

  it("is nothing for another ASCII character on a letter's place: Dvorak's , and < sit where W is, AZERTY's , where M is", () => {
    expect(shortcutLetter({ key: ',', code: 'KeyW' })).toBe('');
    expect(shortcutLetter({ key: '<', code: 'KeyW' })).toBe('');
    expect(shortcutLetter({ key: ',', code: 'KeyM' })).toBe('');
  });
});

describe('linkClickHeld', () => {
  it('on the Mac is a Cmd+click, as before', () => {
    expect(linkClickHeld({ metaKey: true, ctrlKey: false }, 'darwin')).toBe(true);
    expect(linkClickHeld({ metaKey: false, ctrlKey: true }, 'darwin')).toBe(false);
  });

  it.each(['win32', 'linux'] as const)('on %s is a Ctrl+click', (platform) => {
    expect(linkClickHeld({ metaKey: false, ctrlKey: true }, platform)).toBe(true);
    expect(linkClickHeld({ metaKey: true, ctrlKey: false }, platform)).toBe(false);
  });
});
