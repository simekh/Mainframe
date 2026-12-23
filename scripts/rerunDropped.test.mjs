import { describe, expect, it } from 'vitest';
import { onlyDropped } from './rerunDropped.mjs';

describe('onlyDropped', () => {
  const NO_RUNNER = 'The job was not acquired by Runner of type hosted even after multiple attempts';
  const passed = { conclusion: 'success', messages: [] };
  const skipped = { conclusion: 'skipped', messages: [] };
  const dropped = { conclusion: 'cancelled', messages: [NO_RUNNER, 'Due to capacity constraints, jobs may experience longer queue times.'] };
  it.each([
    ['a run whose only red jobs never got a runner', [passed, skipped, dropped, dropped], true],
    ['a green run', [passed, skipped], false],
    ['a run where a test failed too', [passed, dropped, { conclusion: 'failure', messages: ['Process completed with exit code 1.'] }], false],
    ['a run someone cancelled, or a newer push replaced', [passed, { conclusion: 'cancelled', messages: ['The operation was canceled.'] }], false],
  ])('%s', (_, jobs, expected) => {
    expect(onlyDropped(jobs)).toBe(expected);
  });
});
