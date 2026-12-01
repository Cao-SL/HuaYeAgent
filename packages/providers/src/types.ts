import type { ChatRequest, ModelInfo, ModelProvider, ProviderConfig, StreamEvent } from '@huaye/shared';
import { normalizeError, ProviderException } from './errors';
import { withRetry, type RetryOptions } from './retry';

export interface ProviderOptions {
  /** 注入自定义 fetch（测试回放、代理）。 */
  fetch?: typeof fetch;
  /** 重试参数（测试中用来缩短退避）。signal 由 stream() 自动传入。 */
  retry?: Omit<RetryOptions, 'signal'>;
}

/**
 * 适配器公共骨架：子类只需实现"一次尝试"的 streamOnce（可以 throw），
 * 重试、取消、"永不抛异常"这些契约由这里统一保证，避免每家各写一遍出现差异。
 */
export abstract class BaseProvider implements ModelProvider {
  constructor(
    readonly config: ProviderConfig,
    protected readonly options: ProviderOptions = {},
  ) {}

  abstract listModels(signal?: AbortSignal): Promise<ModelInfo[]>;

  protected abstract streamOnce(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;

  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    return withRetry(() => this.streamOnce(req, signal), { ...this.options.retry, signal });
  }

  /** 模型列表接口不存在（404/405）时按契约返回空数组，其余错误抛出归一化后的异常供 testConnection 使用。 */
  protected async guardList(fn: () => Promise<ModelInfo[]>): Promise<ModelInfo[]> {
    try {
      return await fn();
    } catch (e) {
      const err = normalizeError(e);
      if (err.status === 404 || err.status === 405) return [];
      throw new ProviderException(err, { cause: e });
    }
  }
}
