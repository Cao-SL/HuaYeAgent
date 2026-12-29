import {
  createProvider,
  getModelInfo,
  guessProtocolFromKey,
  pickRecommendedModel,
  testConnection,
} from '@huaye/providers';
import { newId, type ModelInfo, type ModelProvider, type ModelRecord, type ProviderConfig, type ProviderError } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { CatalogResult, ProviderInput, TestResult } from '../shared/api';
import { mt } from './i18n';

/** 管理 provider 实例（按配置缓存）与模型列表刷新 */
export class ProviderService {
  private cache = new Map<string, { key: string; provider: ModelProvider }>();
  /** 远端模型清单只缓存在内存：重启后重新拉取即可，持久化反而要处理过期。 */
  private catalogs = new Map<string, ModelInfo[]>();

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
    this.catalogs.delete(providerId);
    this.cache.delete(providerId);
  }

  /** 已添加的模型返回库里的记录（含用户修正）；未添加的（如会话里残留的旧模型 ID）现场推断。 */
  modelInfo(providerId: string, modelId: string): ModelInfo & Pick<Partial<ModelRecord>, 'limitOverrides' | 'engine'> {
    const rec = this.store.getModel(providerId, modelId);
    if (rec) return rec;
    const cfg = this.store.getProvider(providerId);
    return getModelInfo(cfg?.protocol ?? 'openai', modelId, providerId);
  }

  /** 启动时调用：按当前推断规则更新已添加模型的自动上限，升级后旧数据（推断规则或内置表变了）随之纠正。 */
  reinferLimits(): number {
    return this.store.reinferModelLimits((protocol, id) => getModelInfo(protocol, id));
  }

  guessProtocol(key: string) {
    return guessProtocolFromKey(key);
  }

  /** 拉取服务商的模型清单（同时验证连接）。不写数据库。 */
  private async fetchModels(providerId: string): Promise<{ ok: true; models: ModelInfo[] } | { ok: false; error: ProviderError }> {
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
      return r.ok ? { ok: true, models: r.models.map((m) => ({ ...m, providerId })) } : { ok: false, error: r.error };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 测试已保存的服务商。成功时缓存清单，并用它更新已添加模型的元数据；
   * 不新增也不删除模型，添加哪些由用户在「可添加的模型」里决定。
   */
  async test(providerId: string): Promise<TestResult> {
    const r = await this.fetchModels(providerId);
    if (!r.ok) return r;
    this.catalogs.set(providerId, r.models);
    if (r.models.length) this.store.refreshModelMetadata(providerId, r.models);
    return { ok: true, models: r.models.length, added: this.store.listModels(providerId).length };
  }

  /** 可添加的模型清单。默认用缓存（保存后刚测试过就不必再拉一次），refresh 时重新拉取。 */
  async catalog(providerId: string, refresh = false): Promise<CatalogResult> {
    let models = this.catalogs.get(providerId);
    if (!models || refresh) {
      const r = await this.test(providerId);
      if (!r.ok) return r;
      models = this.catalogs.get(providerId) ?? [];
    }
    const have = new Set(this.store.listModels(providerId).map((m) => m.id));
    const protocol = this.store.getProvider(providerId)?.protocol ?? 'openai';
    return {
      ok: true,
      models: models.map((m) => ({ ...m, added: have.has(m.id) })),
      recommended: pickRecommendedModel(protocol, models.filter((m) => !have.has(m.id)).map((m) => m.id)),
    };
  }

  /**
   * 添加模型：优先用清单里的元数据，清单里没有（手动输入的 ID）时按内置表推断。
   * 已添加的跳过。返回新增的 ID。
   */
  addModels(providerId: string, ids: readonly string[]): string[] {
    const cached = new Map((this.catalogs.get(providerId) ?? []).map((m) => [m.id, m]));
    const protocol = this.store.getProvider(providerId)?.protocol ?? 'openai';
    const infos = [...new Set(ids)].map((id) => cached.get(id) ?? getModelInfo(protocol, id, providerId));
    return this.store.addModels(
      providerId,
      infos.map((m) => ({ ...m, providerId })),
    );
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
