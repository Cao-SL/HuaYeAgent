import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, truncateSlug } from '../src/slugify.js';

test('lowercases and joins words with dashes', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});

test('strips accents', () => {
  assert.equal(slugify('Café Crème'), 'cafe-creme');
});

test('trims leading and trailing separators', () => {
  assert.equal(slugify('  Hello, World!  '), 'hello-world');
  assert.equal(slugify('--Already--Slugged--'), 'already-slugged');
});

test('rejects non-strings', () => {
  assert.throws(() => slugify(42), TypeError);
});

test('truncates at a word boundary', () => {
  assert.equal(truncateSlug('the-quick-brown-fox-jumps', 12), 'the-quick');
});
