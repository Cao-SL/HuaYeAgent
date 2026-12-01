import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeStats, statsCommand } from '../src/commands/stats.js';

test('computeStats counts notes, distinct tags and words', () => {
  const s = computeStats([
    { tags: ['a', 'b'], body: 'one two three' },
    { tags: ['b'], body: 'four - five' },
  ]);
  assert.deepEqual(s, { notes: 2, tags: 2, words: 5 });
});

test('stats command text output', () => {
  assert.equal(statsCommand({}, { dir: 'notes' }), 'notes: 4\ntags:  5\nwords: 44');
});

test('stats --tag filters', () => {
  assert.equal(statsCommand({ tag: 'work' }, { dir: 'notes' }), 'notes: 2\ntags:  3\nwords: 24');
});
