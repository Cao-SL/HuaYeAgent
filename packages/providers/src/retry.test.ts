import { describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@huaye/shared';
import { ProviderException, providerError } from './errors';
import { withRetry } from './retry';
import { collect } from './testing/fake-fetch';

const noSleep = { sleep: vi.fn(async () => {}), random: () => 0, baseDelayMs: 100 };

function httpError(status: number, headers: Record<string, string> = {}): Error {
  return Object.assign(new Error(`HTTP ${status}`), { status, headers: new Headers(headers) });
}

/** 首次 next() 即异步失败的流：模拟 SDK 在建立连接时抛出（而不是同步抛）。 */
function failing(e: unknown): AsyncIterable<StreamEvent> {
  return { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(e) }) };
}

describe('withRetry', () => {
  it('内容产出前的可重试错误：指数退避重试直至成功', async () => {
    const sleep = vi.fn(async () => {});
    let n = 0;
    const events = await collect(
      withRetry(
        async function* () {
          n++;
          if (n < 3) throw httpError(503);
          yield { type: 'text_delta', text: 'ok' } as StreamEvent;
          yield { type: 'done', stopReason: 'end' } as StreamEvent;
        },
        { ...noSleep, sleep },
      ),
    );
    expect(events).toEqual([
      { type: 'text_delta', text: 'ok' },
      { type: 'done', stopReason: 'end' },
    ]);
    expect(n).toBe(3);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([100, 200]);
  });

  it('尊重 retry-after（秒）', async () => {
    const sleep = vi.fn(async () => {});
    let n = 0;
    await collect(
      withRetry(
        async function* () {
          n++;
          if (n === 1) throw httpError(429, { 'retry-after': '2' });
          yield { type: 'done', stopReason: 'end' } as StreamEvent;
        },
        { ...noSleep, sleep },
      ),
    );
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([2000]);
  });

  it('retry-after 过长时放弃重试', async () => {
    let n = 0;
    const events = await collect(
      withRetry(
        () => {
          n++;
          return failing(httpError(429, { 'retry-after': '3600' }));
        },
        noSleep,
      ),
    );
    expect(n).toBe(1);
    expect(events[0]).toMatchObject({ type: 'error', error: { kind: 'rate_limit' } });
  });

  it('最多重试 3 次（共 4 次尝试）', async () => {
    let n = 0;
    const events = await collect(
      withRetry(() => {
        n++;
        return failing(httpError(500));
      }, noSleep),
    );
    expect(n).toBe(4);
    expect(events).toEqual([{ type: 'error', error: { kind: 'server', message: 'HTTP 500', status: 500, retryable: true } }]);
  });

  it('已产出内容后不重试', async () => {
    let n = 0;
    const events = await collect(
      withRetry(async function* () {
        n++;
        yield { type: 'text_delta', text: '半' } as StreamEvent;
        throw httpError(502);
      }, noSleep),
    );
    expect(n).toBe(1);
    expect(events.map((e) => e.type)).toEqual(['text_delta', 'error']);
  });

  it('usage 不算内容，之后出错仍可重试', async () => {
    let n = 0;
    await collect(
      withRetry(async function* () {
        n++;
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 0 } } as StreamEvent;
        if (n === 1) throw httpError(502);
        yield { type: 'done', stopReason: 'end' } as StreamEvent;
      }, noSleep),
    );
    expect(n).toBe(2);
  });

  it('不可重试错误立即结束；适配器 yield 的 error 事件与 throw 等价', async () => {
    let n = 0;
    const events = await collect(
      withRetry(async function* () {
        n++;
        yield { type: 'error', error: providerError('invalid_request', 'bad', { status: 400 }) } as StreamEvent;
      }, noSleep),
    );
    expect(n).toBe(1);
    expect(events).toEqual([{ type: 'error', error: { kind: 'invalid_request', message: 'bad', status: 400, retryable: false } }]);
  });

  it('适配器漏发 done 时补 done{incomplete}', async () => {
    const events = await collect(
      withRetry(async function* () {
        yield { type: 'text_delta', text: 'x' } as StreamEvent;
      }, noSleep),
    );
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'incomplete' });
  });
});

describe('withRetry 取消', () => {
  it('退避等待期间取消 → cancelled，且不再尝试', async () => {
    const ac = new AbortController();
    let n = 0;
    const iter = withRetry(
      () => {
        n++;
        return failing(new ProviderException(providerError('network', 'down')));
      },
      { signal: ac.signal, baseDelayMs: 10_000, random: () => 0 },
    );
    setTimeout(() => ac.abort(), 10);
    const events = await collect(iter);
    expect(n).toBe(1);
    expect(events).toEqual([{ type: 'error', error: { kind: 'cancelled', message: '请求已取消', retryable: false } }]);
  });

  it('attempt 同步抛异常也不会让 stream 抛出', async () => {
    const events = await collect(
      withRetry(() => {
        throw new Error('sync boom');
      }, noSleep),
    );
    expect(events).toEqual([{ type: 'error', error: { kind: 'unknown', message: 'sync boom', retryable: false } }]);
  });
});
