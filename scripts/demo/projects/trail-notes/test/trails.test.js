import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTrail, formatKm, totalKm } from '../src/trails.js';

test('a trail is added to the log', () => {
  assert.deepEqual(addTrail([], { name: 'Ridge loop', km: 12.4 }), [{ name: 'Ridge loop', km: 12.4 }]);
});

test('a trail without a distance is refused', () => {
  assert.throws(() => addTrail([], { name: 'Ridge loop', km: 0 }), /distance/);
});

test('the total is the sum of every trail', () => {
  assert.equal(formatKm(totalKm([{ name: 'a', km: 3 }, { name: 'b', km: 4.25 }])), '7.3 km');
});
