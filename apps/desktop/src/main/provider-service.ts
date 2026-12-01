import {
  createProvider,
  getModelInfo,
  guessProtocolFromKey,
  testConnection,
} from '@huaye/providers';
import { newId, type ModelInfo, type ModelProvider, type ProviderConfig, type ProviderError } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { ProviderInput, TestResult } from '../shared/api';
import { mt } from './i18n';

/** 管理 provider 实例（按配置缓存）与模型列表刷新 */
export class ProviderService {
  private cache = new Map<string, { key: string; provider: ModelProvider }>();

  constructor(private readonly store: Store) {}

  get(providerId: string): ModelProvider {
    const config = this.store.getProviderConfig(providerId);
    if (!config) throw new Error(mt('error.providerMissing'));
    if (!config.enabled) throw new Error(mt('error.providerDisabled', { name: config.name }));
    if (!config.apiKey && config.protocol !== 'mock') throw new Error(mt('error.providerNoKey', { name: config.name }));
    const key = JSON.stringify(config);
    const hit = this.cache.get(providerId);
    if (hit && hit.key === key) return hit.provider;
    const provider = createProvider(config);
    this.cache.set(providerId, { key, provider });
    return provider;
  }

  invalidate(providerId: string): void {
    this.cache.delete(providerId);
  }

  modelInfo(providerId: string, modelId: string): ModelInfo {
    const rec = this.store.getModel(providerId, modelId);
    if (rec) return rec;
    const cfg = this.store.getProvider(providerId);
    return getModelInfo(cfg?.protocol ?? 'openai', modelId, providerId);
  }

  guessProtocol(key: string) {
    return guessProtocolFromKey(key);
  }

  /** 测试已保存的服务商，成功则刷新模型列表 */
  async test(providerId: string): Promise<TestResult> {
    let provider: ModelProvider;
    try {
      provider = this.get(providerId);
    } catch (e) {
      return { ok: false, error: { kind: 'invalid_request', message: (e as Error).message, retryable: false } };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const r = await testConnection(provider, ctrl.signal);
      if (!r.ok) return { ok: false, error: r.error };
      if (r.models.length) {
        this.store.replaceModels(
          providerId,
          r.models.map((m) => ({ ...m, providerId })),
        );
      }
      return { ok: true, models: r.models.length };
    } finally {
      clearTimeout(timer);
    }
  }

  async testDraft(input: ProviderInput): Promise<TestResult> {
    const config: ProviderConfig = {
      id: input.id ?? newId('draft'),
      name: input.name,
      protocol: input.protocol,
      baseURL: input.baseURL,
      openaiApi: input.openaiApi,
      extraHeaders: input.extraHeaders,
      apiKey: input.apiKey ?? (input.id ? this.store.getProviderConfig(input.id)?.apiKey ?? '' : ''),
      enabled: true,
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const r = await testConnection(createProvider(config), ctrl.signal);
      return r.ok ? { ok: true, models: r.models.length } : { ok: false, error: r.error };
    } catch (e) {
      const error: ProviderError = { kind: 'unknown', message: (e as Error).message, retryable: false };
      return { ok: false, error };
    } finally {
      clearTimeout(timer);
    }
  }
}
