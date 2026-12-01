import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDuration } from '../src/index.js';

test('single components', () => {
  assert.equal(parseDuration('90s'), 90000);
  assert.equal(parseDuration('2h'), 7200000);
  assert.equal(parseDuration('1.5h'), 5400000);
});

test('combined components', () => {
  assert.equal(parseDuration('1h30m'), 5400000);
  assert.equal(parseDuration('1d 2h'), 93600000);
});

test('milliseconds', () => {
  assert.equal(parseDuration('250ms'), 250);
  assert.equal(parseDuration('1s500ms'), 1500);
});

test('negative durations negate the whole value', () => {
  assert.equal(parseDuration('-1h30m'), -5400000);
});

test('rejects junk', () => {
  assert.throws(() => parseDuration('abc'), RangeError);
  assert.throws(() => parseDuration('10'), RangeError);
  assert.throws(() => parseDuration(''), RangeError);
});
