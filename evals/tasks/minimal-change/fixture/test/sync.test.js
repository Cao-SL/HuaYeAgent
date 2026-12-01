import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextSyncTime } from '../src/sync.js';

const at = (iso) => Date.parse(iso);

test('next sync is the next interval boundary', () => {
  assert.equal(nextSyncTime(at('2024-05-01T10:07:00Z'), 15), at('2024-05-01T10:15:00Z'));
});

test('a sync exactly on a boundary schedules the following one', () => {
  assert.equal(nextSyncTime(at('2024-05-01T10:15:00Z'), 15), at('2024-05-01T10:30:00Z'));
});
