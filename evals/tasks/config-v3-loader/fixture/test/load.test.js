import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError } from '../src/config/errors.js';
import { loadConfig } from '../src/config/load.js';

test('v1 single host', () => {
  assert.deepEqual(loadConfig({ host: 'legacy.local', timeout: 10, retry: true }), {
    name: 'legacy.local',
    servers: [{ host: 'legacy.local', port: 80, weight: 1 }],
    timeoutMs: 10000,
    retries: 3,
    backoff: 'linear',
    tls: { enabled: false, ca: null },
    tags: [],
  });
});

test('v2 hosts with default port', () => {
  const cfg = loadConfig({
    version: 2,
    name: 'billing',
    hosts: ['b1.internal:9000', 'b2.internal'],
    defaults: { port: 7000 },
    retries: 2,
    backoff: 'exponential',
    tls: { enabled: true, ca: '/etc/ca.pem' },
    tags: ['payments'],
  });
  assert.deepEqual(cfg.servers, [
    { host: 'b1.internal', port: 9000, weight: 1 },
    { host: 'b2.internal', port: 7000, weight: 1 },
  ]);
  assert.equal(cfg.timeoutMs, 30000);
  assert.deepEqual(cfg.tls, { enabled: true, ca: '/etc/ca.pem' });
});

test('unknown version', () => {
  assert.throws(() => loadConfig({ version: 9, name: 'x' }), ConfigError);
});
