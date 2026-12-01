import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setTransport } from '../src/lib/http.js';
import { getUser, listUsers } from '../src/services/users.js';
import { createOrder } from '../src/services/orders.js';
import { searchProducts } from '../src/services/products.js';

const calls = [];
function fake(routes) {
  setTransport(async (req) => {
    calls.push(req);
    const u = new URL(req.url);
    const key = `${req.method} ${u.pathname}${u.search}`;
    const r = routes[key];
    if (!r) return { status: 404, headers: {}, text: '{"error":"no route"}' };
    return { status: r[0], headers: {}, text: typeof r[1] === 'string' ? r[1] : JSON.stringify(r[1]) };
  });
}
afterEach(() => (calls.length = 0));

test('getUser returns the user or null', async () => {
  fake({ 'GET /users/1': [200, { id: 1, name: 'Ada' }] });
  assert.deepEqual(await getUser(1), { id: 1, name: 'Ada' });
  assert.equal(await getUser(2), null);
});

test('listUsers passes paging params', async () => {
  fake({ 'GET /users?page=2&per_page=50': [200, { items: [{ id: 3 }] }] });
  assert.deepEqual(await listUsers({ page: 2 }), [{ id: 3 }]);
});

test('createOrder posts JSON', async () => {
  fake({ 'POST /orders': [201, { id: 'o1', total: 5 }] });
  assert.deepEqual(await createOrder({ total: 5 }), { id: 'o1', total: 5 });
  assert.equal(calls[0].body, '{"total":5}');
  assert.equal(calls[0].headers['content-type'], 'application/json');
});

test('searchProducts maps skus', async () => {
  fake({ 'GET /products?q=lamp&limit=20': [200, { results: [{ sku: 'L1' }, { sku: 'L2' }] }] });
  assert.deepEqual(await searchProducts('lamp'), ['L1', 'L2']);
});
