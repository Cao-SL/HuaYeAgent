import assert from 'node:assert/strict';
import { test } from 'node:test';
import { humanize } from '../src/index.js';

test('seconds and minutes', () => {
  assert.equal(humanize(10_000), 'a few seconds');
  assert.equal(humanize(60_000), '1 minute');
  assert.equal(humanize(150_000), '3 minutes');
  assert.equal(humanize(-600_000), '10 minutes');
});

test('hours and days', () => {
  assert.equal(humanize(60 * 60_000), 'about 1 hour');
  assert.equal(humanize(5 * 60 * 60_000), 'about 5 hours');
  assert.equal(humanize(30 * 60 * 60_000), '1 day');
  assert.equal(humanize(4 * 24 * 60 * 60_000), '4 days');
});
