import { expect, it } from 'vitest';
import { loadBells, projectQuiet, setProjectQuiet, setTaskQuiet, taskQuiet } from './bells';

/** A Storage with only what the bells use. */
const storage = (saved: string | null) => {
  const items = new Map<string, string>(saved === null ? [] : [['mainframe.bells', saved]]);
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) } as Storage;
};

it.each([
  ['nothing saved', null, false, false],
  ['what a bell saved', JSON.stringify({ projects: ['/p/Acme'], tasks: { '/p/Acme': ['t1'] } }), true, true],
  ['broken JSON', '{', false, false],
  ['another shape', JSON.stringify({ projects: 'all', tasks: [] }), false, false],
])('the bells start from %s', (_name, saved, project, task) => {
  loadBells(storage(saved));
  expect(projectQuiet('/p/Acme')).toBe(project);
  expect(taskQuiet('/p/Acme', 't1')).toBe(task);
});

it('a bell turned off stays off at the next start, for its own project and task only', () => {
  const saved = storage(null);
  loadBells(saved);
  setProjectQuiet('/p/Acme', true);
  setTaskQuiet('/p/Globex', 't2', true);
  loadBells(storage(null));
  loadBells(saved);
  expect([projectQuiet('/p/Acme'), projectQuiet('/p/Globex')]).toEqual([true, false]);
  expect([taskQuiet('/p/Globex', 't2'), taskQuiet('/p/Acme', 't2')]).toEqual([true, false]);
  setProjectQuiet('/p/Acme', false);
  loadBells(saved);
  expect(projectQuiet('/p/Acme')).toBe(false);
});
