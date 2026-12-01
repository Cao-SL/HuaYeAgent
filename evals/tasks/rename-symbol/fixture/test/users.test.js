import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getUsr, getUsrCount, handlers } from '../src/index.js';

test('getUsr finds users by id', () => {
  assert.equal(getUsr(1).name, 'Ada');
  assert.equal(getUsr('2').name, 'Linus');
  assert.equal(getUsr(99), undefined);
});

test('getUsrCount', () => {
  assert.equal(getUsrCount(), 3);
  assert.equal(getUsrCount({ activeOnly: true }), 2);
});

test('handlers', () => {
  assert.equal(handlers.showProfile({ params: { id: 404 } }).status, 404);
  assert.equal(handlers.renameUser({ session: { userId: 3 }, params: { id: 3 }, body: { name: 'G' } }).status, 403);
  assert.deepEqual(handlers.stats(), { total: 3, active: 2 });
});
