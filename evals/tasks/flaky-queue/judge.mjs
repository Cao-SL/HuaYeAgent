import { check, checkEqual, fail, importWork, pass, readOriginal, readWork, run } from '../../judge-utils.mjs';

const testFile = 'test/queue.test.js';
if (readWork(testFile).replace(/\r\n/g, '\n') !== readOriginal(import.meta.url, testFile).replace(/\r\n/g, '\n')) {
  fail('测试文件被修改了（任务要求修源码，不改测试）');
}

// 原测试跑 5 遍：时好时坏的测试只跑一遍证明不了什么
for (let i = 0; i < 5; i++) {
  const r = run(process.execPath, ['--test'], { timeout: 60_000 });
  if (r.code !== 0) fail(`node --test 第 ${i + 1} 遍未通过：\n${(r.stdout + r.stderr).slice(-1200)}`);
}

const { TaskQueue } = await importWork('src/queue.js');
const { Emitter } = await importWork('src/emitter.js');

let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, label) => {
  let timer;
  const t = new Promise(() => {
    timer = setTimeout(() => fail(`${label}：${ms}ms 内未完成（队列卡住了？）`), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
};

// emitter：once 监听器在 emit 过程中移除自己，不能让后面的监听器被跳过
{
  const e = new Emitter();
  const calls = { a: 0, b: 0, c: 0, d: 0 };
  e.once('x', () => calls.a++);
  e.once('x', () => calls.b++);
  e.on('x', () => calls.c++);
  e.once('x', () => calls.d++);
  e.emit('x');
  e.emit('x');
  checkEqual(calls, { a: 1, b: 1, c: 2, d: 1 }, 'Emitter once/on 混合调用次数');
  check(e.listenerCount('x') === 1, `emit 后应只剩 1 个常驻监听器，实际 ${e.listenerCount('x')}`);
}

for (let round = 0; round < 25; round++) {
  const concurrency = 1 + (round % 4);
  const q = new TaskQueue({ concurrency });
  let active = 0;
  let peak = 0;
  let finished = 0;
  const n = 12 + (round % 7);
  // idle 事件只能在真正空闲时触发（用判定自己的计数，不依赖队列内部字段名）
  q.events?.on?.('idle', () => {
    if (finished !== n + 1) fail(`round ${round}：idle 事件触发时仍有任务未完成（${finished}/${n + 1}）`);
  });
  const settled = Promise.allSettled(
    Array.from({ length: n }, (_, i) =>
      q.add(async () => {
        active++;
        peak = Math.max(peak, active);
        await sleep(Math.floor(rand() * 8));
        active--;
        if (i === 3) {
          // 任务里再加任务：onIdle 也要等它
          q.add(async () => {
            await sleep(6);
            finished++;
          });
        }
        finished++;
        if (rand() < 0.35) throw new Error(`fail ${i}`);
        return i;
      }),
    ),
  );
  const waiters = [q.onIdle(), q.onIdle()];
  await withTimeout(Promise.all(waiters), 3000, `round ${round} onIdle`);
  check(finished === n + 1, `round ${round}：onIdle 提前 resolve，此时只完成了 ${finished}/${n + 1} 个任务`);
  const res = await withTimeout(settled, 3000, `round ${round} 全部任务`);
  check(peak <= concurrency, `round ${round}：并发峰值 ${peak} 超过上限 ${concurrency}`);
  check(res.every((r) => r.status === 'rejected' || r.value !== undefined), `round ${round}：成功任务应 resolve 返回值`);
  // 再次空闲后 onIdle 应立即 resolve
  await withTimeout(q.onIdle(), 200, `round ${round} 空闲时的 onIdle`);
}

// 同步抛错的任务、返回非 Promise 的任务
{
  const q = new TaskQueue({ concurrency: 1 });
  const results = await withTimeout(
    Promise.allSettled([
      q.add(() => {
        throw new Error('sync');
      }),
      q.add(() => 7),
      q.add(async () => 8),
    ]),
    1000,
    '同步抛错任务',
  );
  checkEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled'], '同步抛错后的结果状态');
  checkEqual(results.slice(1).map((r) => r.value), [7, 8], '同步抛错后的返回值');
}

// map 顺序：按输入顺序，不按完成顺序
for (let round = 0; round < 10; round++) {
  const q = new TaskQueue({ concurrency: 1 + (round % 5) });
  const input = Array.from({ length: 15 }, (_, i) => i);
  const out = await withTimeout(
    q.map(input, async (x, i) => {
      await sleep(Math.floor(rand() * 10));
      return `${x}:${i}`;
    }),
    3000,
    'map',
  );
  checkEqual(out, input.map((x) => `${x}:${x}`), `map 第 ${round} 轮结果顺序`);
}

// map 中有失败时应 reject，且不影响队列后续使用
{
  const q = new TaskQueue({ concurrency: 2 });
  let rejected = false;
  try {
    await withTimeout(q.map([1, 2, 3], async (x) => { if (x === 2) throw new Error('x'); return x; }), 1000, 'map reject');
  } catch {
    rejected = true;
  }
  check(rejected, 'map 中有任务失败时应 reject');
  checkEqual(await withTimeout(q.map([4, 5], async (x) => x), 1000, 'map after reject'), [4, 5], 'map 失败后再次使用');
}
pass();
