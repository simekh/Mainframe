import { describe, expect, test } from 'vitest';
import { filmSeconds, segments, type Take } from './cut';

// The recording began at 4 s on the clock; the story ran from 10 s to 38 s.
const RECORDING_START = 4_000;
const take = (waits: Take['waits']): Take => ({ start: 10_000, end: 38_000, waits, poster: 20_000 });

describe('segments', () => {
  test.each([
    {
      name: 'the film is the story from its start to its end, without what was recorded before',
      waits: [],
      parts: [{ from: 6, to: 34, speed: 1 }],
      seconds: 28,
    },
    {
      name: 'a wait plays in the time it was given, and what is around it at its own pace',
      waits: [{ from: 12_000, to: 32_000, fit: 2_000 }],
      parts: [
        { from: 6, to: 8, speed: 1 },
        { from: 8, to: 28, speed: 10 },
        { from: 28, to: 34, speed: 1 },
      ],
      seconds: 10,
    },
    {
      name: 'a wait that was over sooner than its time plays as it was',
      waits: [{ from: 12_000, to: 13_000, fit: 2_000 }],
      parts: [{ from: 6, to: 34, speed: 1 }],
      seconds: 28,
    },
    {
      name: 'a wait right at the start leaves no empty part before it',
      waits: [{ from: 10_000, to: 30_000, fit: 5_000 }],
      parts: [
        { from: 6, to: 26, speed: 4 },
        { from: 26, to: 34, speed: 1 },
      ],
      seconds: 13,
    },
  ])('$name', ({ waits, parts, seconds }) => {
    const cut = segments(take(waits), RECORDING_START);
    expect(cut).toEqual(parts);
    expect(filmSeconds(cut)).toBe(seconds);
  });
});
