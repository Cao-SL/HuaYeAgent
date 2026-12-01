import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countByType, dedupe, sessionize, topUsers } from '../src/aggregate.js';

const ev = (id, user, ts, type = 'view', value = 1) => ({ id, user, ts, type, value });

test('dedupe keeps the newest version at the first position', () => {
  const out = dedupe([ev('a', 'u1', 10), ev('b', 'u1', 20), ev('a', 'u1', 30, 'click'), ev('a', 'u1', 5, 'buy')]);
  assert.deepEqual(out.map((e) => [e.id, e.ts, e.type]), [['a', 30, 'click'], ['b', 20, 'view']]);
});

test('sessionize splits on gaps per user', () => {
  const s = sessionize([ev('1', 'u2', 0), ev('2', 'u1', 5), ev('3', 'u2', 100), ev('4', 'u2', 1000)], 500);
  assert.deepEqual(s.map((x) => [x.user, x.start, x.end, x.events]), [['u2', 0, 100, 2], ['u2', 1000, 1000, 1], ['u1', 5, 5, 1]]);
});

test('topUsers ranks by value then id', () => {
  const t = topUsers([{ user: 'b', value: 5 }, { user: 'a', value: 5 }, { user: 'c', value: 9 }, { user: 'a', value: 1 }], 2);
  assert.deepEqual(t, [{ user: 'c', value: 9, sessions: 1 }, { user: 'a', value: 6, sessions: 2 }]);
});

test('countByType', () => {
  assert.deepEqual(countByType([ev(1, 'u', 0, 'x'), ev(2, 'u', 0, 'y'), ev(3, 'u', 0, 'x')]), [['x', 2], ['y', 1]]);
});
