import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskQueue } from '../src/queue.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = () => sleep(Math.floor(Math.random() * 15));

test('never runs more than `concurrency` tasks at once', async () => {
  const q = new TaskQueue({ concurrency: 3 });
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 20 }, () =>
      q.add(async () => {
        active++;
        peak = Math.max(peak, active);
        await jitter();
        active--;
      }),
    ),
  );
  assert.ok(peak <= 3, `peak concurrency ${peak}`);
});

test('onIdle waits for every task', async () => {
  const q = new TaskQueue({ concurrency: 3 });
  const done = [];
  for (let i = 0; i < 8; i++) q.add(async () => { await jitter(); done.push(i); });
  await q.onIdle();
  assert.equal(done.length, 8);
});

test('map keeps input order', async () => {
  const q = new TaskQueue({ concurrency: 4 });
  const out = await q.map([1, 2, 3, 4, 5, 6], async (x) => { await jitter(); return x * 10; });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60]);
});

test('a failing task does not stall the queue', { timeout: 2000 }, async () => {
  const q = new TaskQueue({ concurrency: 2 });
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, (_, i) => q.add(async () => {
      await jitter();
      if (i % 2 === 0) throw new Error(`boom ${i}`);
      return i;
    })),
  );
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'rejected', 'fulfilled', 'rejected', 'fulfilled']);
});

test('several onIdle callers all resolve', { timeout: 2000 }, async () => {
  const q = new TaskQueue({ concurrency: 2 });
  q.add(() => sleep(5));
  q.add(() => sleep(10));
  await Promise.all([q.onIdle(), q.onIdle(), q.onIdle()]);
});
