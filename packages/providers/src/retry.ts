import type { StreamEvent } from '@huaye/shared';
import { getRetryAfterMs, normalizeError, ProviderException, providerError } from './errors';
import { abortableSleep } from './util';

export interface RetryOptions {
  signal?: AbortSignal;
  /** 首次失败后的最大重试次数，默认 3。 */
  maxRetries?: number;
  /** 指数退避基数，默认 500ms：500 → 1000 → 2000。 */
  baseDelayMs?: number;
  /** 单次退避上限，默认 30s。 */
  maxDelayMs?: number;
  /** 服务端 retry-after 超过该值就放弃重试直接报错（让用户决定），默认 60s。 */
  maxRetryAfterMs?: number;
  /** 测试注入用。 */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; error: ReturnType<typeof normalizeError> }) => void;
}

/** 已经让用户看到的事件；一旦产出，重试会造成内容重复，所以不能再重试。 */
function isContentEvent(ev: StreamEvent): boolean {
  return ev.type !== 'usage' && ev.type !== 'done' && ev.type !== 'error';
}

function cancelled(): StreamEvent {
  return { type: 'error', error: providerError('cancelled', '请求已取消', { retryable: false }) };
}

/**
 * 包装一次流式尝试，提供：
 * - 在尚未产出任何内容事件前，对 retryable 错误做指数退避重试（尊重 retry-after）；
 * - 永不抛异常，最终必定以 done 或 error 结束；
 * - 取消时产出 error{kind:'cancelled'}。
 *
 * attempt 可以 throw，也可以 yield error 事件，两者等价。
 */
export async function* withRetry(
  attempt: (attemptIndex: number) => AsyncIterable<StreamEvent>,
  opts: RetryOptions = {},
): AsyncGenerator<StreamEvent, void, undefined> {
  const maxRetries = opts.maxRetries ?? 3;
  const base = opts.baseDelayMs ?? 500;
  const maxDelay = opts.maxDelayMs ?? 30_000;
  const maxRetryAfter = opts.maxRetryAfterMs ?? 60_000;
  const sleep = opts.sleep ?? abortableSleep;
  const random = opts.random ?? Math.random;
  const signal = opts.signal;

  for (let i = 0; ; i++) {
    if (signal?.aborted) {
      yield cancelled();
      return;
    }
    let emittedContent = false;
    try {
      for await (const ev of attempt(i)) {
        if (ev.type === 'error') throw new ProviderException(ev.error);
        if (ev.type === 'done') {
          yield ev;
          return;
        }
        if (isContentEvent(ev)) emittedContent = true;
        yield ev;
      }
      if (signal?.aborted) {
        yield cancelled();
        return;
      }
      // 适配器漏发 done 时兜底，保证消费方的状态机能结束；没有结束标记就不能算正常完成
      yield { type: 'done', stopReason: 'incomplete' };
      return;
    } catch (e) {
      if (signal?.aborted) {
        yield cancelled();
        return;
      }
      const error = normalizeError(e);
      const retryAfter = getRetryAfterMs(e);
      const canRetry =
        error.retryable && !emittedContent && i < maxRetries && (retryAfter === undefined || retryAfter <= maxRetryAfter);
      if (!canRetry) {
        yield { type: 'error', error };
        return;
      }
      const backoff = Math.min(maxDelay, base * 2 ** i) * (1 + random() * 0.25);
      const delayMs = retryAfter ?? backoff;
      opts.onRetry?.({ attempt: i + 1, delayMs, error });
      try {
        await sleep(delayMs, signal);
      } catch {
        yield cancelled();
        return;
      }
    }
  }
}
