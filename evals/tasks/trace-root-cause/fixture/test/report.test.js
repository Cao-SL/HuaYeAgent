import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildInvoice } from '../src/invoice.js';

test('february report totals', () => {
  const inv = buildInvoice(readFileSync(new URL('../data/february.csv', import.meta.url), 'utf8'));
  assert.deepEqual(inv.totals, { net: 23.6, tax: 2.3, gross: 25.9 });
});
