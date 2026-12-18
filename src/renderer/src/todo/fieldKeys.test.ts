import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fieldKeys } from './fieldKeys';

type Pressed = { key: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean };

function press(o: { multiline?: true }, k: Pressed) {
  const save = vi.fn();
  const leave = vi.fn();
  const e = {
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    ...k,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
  fieldKeys({ save, leave, ...o })(e as unknown as KeyboardEvent);
  return { saved: save.mock.calls.length > 0, left: leave.mock.calls.length > 0, stopped: e.stopPropagation.mock.calls.length > 0 };
}

describe('fieldKeys on the Mac', () => {
  beforeAll(() => {
    vi.stubGlobal('window', { mainframe: { platform: 'darwin' } });
  });

  it.each([
    ['several lines, Cmd+Enter', { multiline: true }, { key: 'Enter', metaKey: true }, true],
    ['several lines, Ctrl+Enter', { multiline: true }, { key: 'Enter', ctrlKey: true }, true],
    ['several lines, Cmd+Shift+Enter', { multiline: true }, { key: 'Enter', metaKey: true, shiftKey: true }, true],
    ['several lines, plain Enter', { multiline: true }, { key: 'Enter' }, false],
    ['one line, Enter', {}, { key: 'Enter' }, true],
    ['one line, Shift+Enter', {}, { key: 'Enter', shiftKey: true }, true],
    ['an input method composing', {}, { key: 'Enter', isComposing: true }, false],
  ] as [string, { multiline?: true }, Pressed, boolean][])('%s saves: %s', (_name, o, k, saves) => {
    expect(press(o, k).saved).toBe(saves);
  });

  it('Esc leaves without saving, and goes no further', () => {
    expect(press({ multiline: true }, { key: 'Escape', shiftKey: true })).toEqual({ saved: false, left: true, stopped: true });
  });
});

describe('fieldKeys on Windows', () => {
  beforeAll(() => {
    vi.stubGlobal('window', { mainframe: { platform: 'win32' } });
  });

  it.each([
    ['several lines, Ctrl+Enter', { key: 'Enter', ctrlKey: true }, true],
    ['several lines, Win+Enter', { key: 'Enter', metaKey: true }, false],
  ] as [string, Pressed, boolean][])('%s saves: %s', (_name, k, saves) => {
    expect(press({ multiline: true }, k).saved).toBe(saves);
  });
});
