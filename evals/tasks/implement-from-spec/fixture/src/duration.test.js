import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration } from './duration.js';

test('single units', () => {
  assert.equal(parseDuration('500ms'), 500);
  assert.equal(parseDuration('2s'), 2000);
  assert.equal(parseDuration('1h'), 3_600_000);
});

test('combined segments', () => {
  assert.equal(parseDuration('1h30m'), 5_400_000);
});

test('invalid input', () => {
  assert.throws(() => parseDuration('abc'), SyntaxError);
});
