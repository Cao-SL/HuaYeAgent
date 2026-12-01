import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeOrder } from '../src/orders.js';
import { invoiceLines } from '../src/invoices.js';
import { revenueReport } from '../src/reports.js';

const order = {
  id: 7,
  currency: 'USD',
  items: [
    { name: 'Keyboard', priceCents: 129999, qty: 1 },
    { name: 'Cable', priceCents: 499, qty: 2 },
  ],
};

test('describeOrder', () => {
  assert.equal(describeOrder(order), 'Order #7: 2 item(s), total $1,309.97');
});

test('invoiceLines', () => {
  assert.deepEqual(invoiceLines(order), [
    'Keyboard x1  $1,299.99',
    'Cable x2  $9.98',
    'Subtotal  $1,309.97',
    'Tax  $104.80',
    'Total  $1,414.77',
  ]);
});

test('revenueReport', () => {
  const eur = { id: 8, currency: 'EUR', items: [{ name: 'Mug', priceCents: 1250, qty: 4 }] };
  assert.equal(revenueReport([order, eur]), 'EUR: €50.00\nUSD: $1,309.97');
});
