import type { ModelInfo, ModelProvider, Protocol, ProviderConfig, ProviderError } from '@huaye/shared';
import { AnthropicProvider } from './anthropic';
import { normalizeError } from './errors';
import { GeminiProvider } from './gemini';
import { MockProvider } from './mock';
import { OpenAIProvider } from './openai';
import type { ProviderOptions } from './types';

/** 按 protocol 创建适配器。 */
export function createProvider(config: ProviderConfig, opts: ProviderOptions = {}): ModelProvider {
  switch (config.protocol) {
    case 'openai':
      return new OpenAIProvider(config, opts);
    case 'anthropic':
      return new AnthropicProvider(config, opts);
    case 'gemini':
      return new GeminiProvider(config, opts);
    case 'mock':
      return new MockProvider(config, opts);
    default: {
      const never: never = config.protocol;
      throw new Error(`未知协议：${String(never)}`);
    }
  }
}

/** 根据 key 前缀猜协议，用于"粘贴 key 自动选协议"。顺序重要：sk-ant- 也以 sk- 开头。 */
export function guessProtocolFromKey(key: string): Protocol | null {
  const k = key.trim();
  if (k.startsWith('sk-ant-')) return 'anthropic';
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('sk-')) return 'openai';
  return null;
}

export type TestConnectionResult = { ok: true; models: ModelInfo[] } | { ok: false; error: ProviderError };

/** 通过拉取模型列表验证 key / baseURL；不抛异常。 */
export async function testConnection(provider: ModelProvider, signal?: AbortSignal): Promise<TestConnectionResult> {
  try {
    const models = await provider.listModels(signal);
    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: normalizeError(e) };
  }
}
