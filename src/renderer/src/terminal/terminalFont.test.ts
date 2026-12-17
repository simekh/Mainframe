import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTerminalFont } from './terminalFont';

afterEach(() => vi.restoreAllMocks());

describe('loadTerminalFont', () => {
  it('waits for every terminal font, at the normal weight xterm measures in and the medium and the bold weight', async () => {
    const load = vi.fn(async (_font: string) => [] as FontFace[]);
    await loadTerminalFont({ load });
    expect(load.mock.calls.map(([font]) => font).sort()).toEqual(
      ['JetBrains Mono', 'Intel One Mono', 'Atkinson Hyperlegible Mono'].flatMap((family) => [`normal 13px '${family}'`, `500 13px '${family}'`, `700 13px '${family}'`]).sort(),
    );
  });

  it('still lets the terminals open when a font fails to load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failure = new SyntaxError('Could not resolve the font');
    const load = vi.fn(async (_font: string): Promise<FontFace[]> => {
      throw failure;
    });
    await expect(loadTerminalFont({ load })).resolves.toBeUndefined();
  });

  it('a font that fails fast still waits for the others', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let finish = () => {};
    const slow = new Promise<FontFace[]>((resolve) => (finish = () => resolve([])));
    const load = vi.fn(async (font: string) => {
      if (font.includes('Atkinson')) throw new SyntaxError('Could not resolve the font');
      return font.includes('JetBrains') ? slow : [];
    });
    let done = false;
    const loading = loadTerminalFont({ load }).then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toBe(false);
    finish();
    await loading;
    expect(done).toBe(true);
  });
});
