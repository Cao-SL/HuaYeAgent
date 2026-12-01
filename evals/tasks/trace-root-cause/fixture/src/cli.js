#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { DataError } from './errors.js';
import { buildInvoice } from './invoice.js';
import { renderInvoice } from './render.js';

const file = process.argv[2];
if (!file) {
  console.error('usage: node src/cli.js <invoice.csv>');
  process.exit(2);
}

try {
  const inv = buildInvoice(readFileSync(file, 'utf8'));
  console.log(renderInvoice(inv));
} catch (e) {
  if (e instanceof DataError) {
    console.error(`error: ${e.name}: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
