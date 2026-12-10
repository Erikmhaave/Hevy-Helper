import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, dayKey, daysBetween, downsample, median, percentage, round1, weekKey, weekdayIndex } from '../lib/util.js';

test('dayKey accepts ISO strings and dates', () => {
  assert.equal(dayKey('2025-03-04T18:00:00Z'), '2025-03-04');
  assert.equal(dayKey('2025-03-04T18:00:00+02:00'), '2025-03-04');
  assert.equal(dayKey(''), null);
  assert.equal(dayKey(null), null);
});

test('day arithmetic crosses months and years', () => {
  assert.equal(addDays('2025-01-31', 1), '2025-02-01');
  assert.equal(addDays('2024-12-31', 1), '2025-01-01');
  assert.equal(addDays('2025-03-01', -1), '2025-02-28');
  assert.equal(daysBetween('2025-01-01', '2025-01-31'), 30);
  assert.equal(daysBetween('2025-01-31', '2025-01-01'), -30);
});

test('weekKey snaps to monday', () => {
  assert.equal(weekKey('2025-01-06'), '2025-01-06');
  assert.equal(weekKey('2025-01-12'), '2025-01-06');
  assert.equal(weekKey('2025-01-13'), '2025-01-13');
});

test('weekdayIndex is stable for known dates', () => {
  assert.equal(weekdayIndex('2025-01-06'), 1);
  assert.equal(weekdayIndex('2025-01-05'), 0);
});

test('numeric helpers round and aggregate', () => {
  assert.equal(round1(1.234), 1.2);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(percentage(1, 3), 33.3);
  assert.equal(percentage(1, 0), 0);
});

test('downsample keeps first and last points', () => {
  const series = Array.from({ length: 100 }, (_, i) => i);
  const out = downsample(series, 10);
  assert.equal(out.length, 10);
  assert.equal(out[0], 0);
  assert.equal(out[out.length - 1], 99);
  assert.deepEqual(downsample([1, 2], 10), [1, 2]);
});
