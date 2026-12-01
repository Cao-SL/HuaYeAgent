import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatClock, formatDuration } from '../src/index.js';

test('formatDuration', () => {
  assert.equal(formatDuration(5400000), '1h 30m');
  assert.equal(formatDuration(93784000), '1d 2h 3m 4s');
  assert.equal(formatDuration(59999), '59s');
  assert.equal(formatDuration(0), '0s');
});

test('formatDuration negative', () => {
  assert.equal(formatDuration(-90000), '-1m 30s');
});

test('formatClock', () => {
  assert.equal(formatClock(3909000), '1:05:09');
  assert.equal(formatClock(59000), '0:00:59');
  assert.equal(formatClock(90000000), '25:00:00');
});
