import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArgs } from '../src/args.js';
import { listCommand } from '../src/commands/list.js';

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['list', '--tag', 'work', 'x']), { command: 'list', flags: { tag: 'work' }, positionals: ['x'] });
  assert.deepEqual(parseArgs(['stats', '--tag=home', '--verbose']), { command: 'stats', flags: { tag: 'home', verbose: true }, positionals: [] });
});

test('list filters by tag', () => {
  const out = listCommand({ tag: 'home' }, { dir: 'notes' });
  assert.equal(out.split('\n').length, 1);
  assert.match(out, /groceries\.md/);
});
