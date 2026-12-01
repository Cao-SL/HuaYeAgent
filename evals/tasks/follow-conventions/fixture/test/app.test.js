import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { ConfigError, NotFoundError } from '../src/errors/index.js';
import { errorFromJSON } from '../src/errors/registry.js';

const get = (app, path, ip = '10.0.0.1') => app.handle({ method: 'GET', path, ip, headers: {} });

test('health', () => {
  const res = get(createApp(), '/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok' });
  assert.match(res.headers['X-Request-Id'], /^req-\d+$/);
});

test('not found uses the error envelope', () => {
  const res = get(createApp(), '/users/99');
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: { code: 'NOT_FOUND', message: 'user 99 not found', details: { id: '99' } } });
  assert.ok(res.headers['X-Request-Id']);
});

test('method not allowed sets Allow', () => {
  const res = createApp().handle({ method: 'DELETE', path: '/users', ip: '1', headers: {} });
  assert.equal(res.status, 405);
  assert.equal(res.headers.Allow, 'GET, POST');
});

test('validation error', () => {
  const res = createApp().handle({ method: 'POST', path: '/users', ip: '1', headers: {}, body: {} });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_FAILED');
});

test('cors is off by default and configurable', () => {
  assert.equal(get(createApp(), '/health').headers['Access-Control-Allow-Origin'], undefined);
  const res = get(createApp({ cors: { origin: 'https://a.example' } }), '/health');
  assert.equal(res.headers['Access-Control-Allow-Origin'], 'https://a.example');
  assert.equal(res.headers['Access-Control-Max-Age'], '600');
});

test('config validation reports the path', () => {
  assert.throws(() => createApp({ cors: { maxAgeSec: -1 } }), (e) => e instanceof ConfigError && e.details.path === 'cors.maxAgeSec');
  assert.throws(() => createApp({ nope: 1 }), (e) => e instanceof ConfigError && e.details.path === 'nope');
});

test('errors round-trip through JSON', () => {
  const e = errorFromJSON(new NotFoundError('x', { details: { id: '1' } }).toJSON());
  assert.ok(e instanceof NotFoundError);
  assert.deepEqual(e.details, { id: '1' });
});

test('logger uses the injected clock', () => {
  const lines = [];
  let t = 1000;
  const app = createApp({}, { now: () => (t += 5), log: (lvl, msg) => lines.push(msg) });
  get(app, '/health');
  assert.match(lines[0], / GET \/health 200 5ms$/);
});
