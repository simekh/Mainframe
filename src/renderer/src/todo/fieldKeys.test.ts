import { describe, expect, it, vi } from 'vitest';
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

describe('fieldKeys', () => {
  const on = (platform: NodeJS.Platform) => vi.stubGlobal('window', { mainframe: { platform } });

  it.each([
    ['darwin', 'several lines, Cmd+Enter', { multiline: true }, { key: 'Enter', metaKey: true }, true],
    ['darwin', 'several lines, Ctrl+Enter', { multiline: true }, { key: 'Enter', ctrlKey: true }, true],
    ['darwin', 'several lines, Cmd+Shift+Enter', { multiline: true }, { key: 'Enter', metaKey: true, shiftKey: true }, true],
    ['darwin', 'several lines, plain Enter', { multiline: true }, { key: 'Enter' }, false],
    ['win32', 'several lines, Ctrl+Enter', { multiline: true }, { key: 'Enter', ctrlKey: true }, true],
    ['win32', 'several lines, Win+Enter', { multiline: true }, { key: 'Enter', metaKey: true }, false],
    ['darwin', 'one line, Enter', {}, { key: 'Enter' }, true],
    ['darwin', 'one line, Shift+Enter', {}, { key: 'Enter', shiftKey: true }, true],
    ['darwin', 'an input method composing', {}, { key: 'Enter', isComposing: true }, false],
  ] as [NodeJS.Platform, string, { multiline?: true }, Pressed, boolean][])('%s, %s saves: %s', (platform, _name, o, k, saves) => {
    on(platform);
    expect(press(o, k).saved).toBe(saves);
  });

  it('Esc leaves without saving, and goes no further', () => {
    on('darwin');
    expect(press({ multiline: true }, { key: 'Escape', shiftKey: true })).toEqual({ saved: false, left: true, stopped: true });
  });
});
