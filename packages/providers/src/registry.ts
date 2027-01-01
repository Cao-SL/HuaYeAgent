import { contextWindowFromModelId, type ModelCapabilities, type ModelInfo, type ModelLimitSource, type ModelPricing, type Protocol } from '@huaye/shared';
import { normalizeModelId } from './util';

/**
 * 内置模型表。数值来源：各家公开文档（截至 2026 年末）。
 * 标注 "保守值" 的条目是官方参数不确定时取的稳妥下限，宁可少用上下文也不要超限报错。
 */
export interface BuiltinModel {
  protocol: Protocol;
  id: string;
  displayName: string;
  contextWindow: number;
  maxOutputTokens: number;
  capabilities: ModelCapabilities;
  pricing?: ModelPricing;
  /**
   * Anthropic 思考参数风格：
   * - budget：`{type:'enabled', budget_tokens}`（4.5 及更早）
   * - adaptive：`{type:'adaptive'}`（4.6+；Opus 4.7+/5.x/Fable 对 budget_tokens 直接返回 400）
   */
  thinkingStyle?: 'budget' | 'adaptive';
  /** OpenAI 推理模型：用 max_completion_tokens、不接受 temperature。 */
  reasoning?: boolean;
}

const V = { vision: true, tools: true, thinking: true } as const;
const VT = { vision: true, tools: true, thinking: false } as const;

function claude(
  id: string,
  displayName: string,
  contextWindow: number,
  maxOutputTokens: number,
  thinkingStyle: 'budget' | 'adaptive',
  pricing?: ModelPricing,
): BuiltinModel {
  return { protocol: 'anthropic', id, displayName, contextWindow, maxOutputTokens, capabilities: { ...V }, thinkingStyle, pricing };
}

const M1 = 1_000_000;
const K200 = 200_000;
const K128 = 128_000;

/**
 * 价格是各家的公开价（美元 / 百万 token），只用来估算费用，不保证和账单一致。
 * cacheRead 只在知道单独标价时写；没写的由 modelPricing 按服务商的通行比例折算。
 */
export const BUILTIN_MODELS: readonly BuiltinModel[] = [
  // ── Anthropic ──
  claude('claude-fable-5-2', 'Claude Fable 5.2', M1, K128, 'adaptive', { input: 8, output: 40, cacheRead: 0.2 }),
  claude('claude-fable-5-1', 'Claude Fable 5.1', M1, K128, 'adaptive', { input: 10, output: 50 }),
  claude('claude-fable-5', 'Claude Fable 5', M1, K128, 'adaptive', { input: 10, output: 50 }),
  claude('claude-opus-5-6', 'Claude Opus 5.6', M1, K128, 'adaptive', { input: 4, output: 20, cacheRead: 0.2 }),
  claude('claude-opus-5-5', 'Claude Opus 5.5', M1, K128, 'adaptive', { input: 4, output: 20, cacheRead: 0.2 }),
  claude('claude-opus-5', 'Claude Opus 5', M1, K128, 'adaptive', { input: 5, output: 25 }),
  claude('claude-sonnet-5-6', 'Claude Sonnet 5.6', M1, K128, 'adaptive', { input: 2, output: 10, cacheRead: 0.1 }),
  claude('claude-sonnet-5-5', 'Claude Sonnet 5.5', M1, K128, 'adaptive', { input: 2, output: 10, cacheRead: 0.1 }),
  claude('claude-sonnet-5', 'Claude Sonnet 5', M1, K128, 'adaptive', { input: 2, output: 10 }),
  claude('claude-haiku-5-5', 'Claude Haiku 5.5', M1, K128, 'adaptive', { input: 0.1, output: 0.5 }),
  claude('claude-opus-4-8', 'Claude Opus 4.8', M1, K128, 'adaptive', { input: 5, output: 25 }),
  claude('claude-opus-4-7', 'Claude Opus 4.7', M1, K128, 'adaptive', { input: 5, output: 25 }),
  claude('claude-opus-4-6', 'Claude Opus 4.6', M1, K128, 'adaptive', { input: 5, output: 25 }),
  claude('claude-sonnet-4-6', 'Claude Sonnet 4.6', M1, K128, 'adaptive', { input: 3, output: 15 }),
  claude('claude-opus-4-5', 'Claude Opus 4.5', K200, 64_000, 'budget', { input: 5, output: 25 }),
  claude('claude-sonnet-4-5', 'Claude Sonnet 4.5', K200, 64_000, 'budget', { input: 3, output: 15 }),
  claude('claude-haiku-4-5', 'Claude Haiku 4.5', K200, 64_000, 'budget', { input: 1, output: 5 }),
  claude('claude-opus-4-1', 'Claude Opus 4.1', K200, 32_000, 'budget', { input: 15, output: 75 }),
  claude('claude-opus-4', 'Claude Opus 4', K200, 32_000, 'budget', { input: 15, output: 75 }),
  claude('claude-sonnet-4', 'Claude Sonnet 4', K200, 64_000, 'budget', { input: 3, output: 15 }),

  // ── OpenAI ──
  { protocol: 'openai', id: 'gpt-5', displayName: 'GPT-5', contextWindow: 400_000, maxOutputTokens: K128, capabilities: { ...V }, reasoning: true, pricing: { input: 1.25, output: 10, cacheRead: 0.125 } },
  { protocol: 'openai', id: 'gpt-5-mini', displayName: 'GPT-5 mini', contextWindow: 400_000, maxOutputTokens: K128, capabilities: { ...V }, reasoning: true, pricing: { input: 0.25, output: 2, cacheRead: 0.025 } },
  { protocol: 'openai', id: 'gpt-5-nano', displayName: 'GPT-5 nano', contextWindow: 400_000, maxOutputTokens: K128, capabilities: { ...V }, reasoning: true, pricing: { input: 0.05, output: 0.4, cacheRead: 0.005 } },
  // gpt-5.x 后续版本未逐一收录：按前缀继承 gpt-5 的保守值
  { protocol: 'openai', id: 'gpt-5-chat-latest', displayName: 'GPT-5 Chat', contextWindow: K128, maxOutputTokens: 16_384, capabilities: { ...VT }, reasoning: false },
  { protocol: 'openai', id: 'gpt-4.1', displayName: 'GPT-4.1', contextWindow: 1_047_576, maxOutputTokens: 32_768, capabilities: { ...VT }, pricing: { input: 2, output: 8, cacheRead: 0.5 } },
  { protocol: 'openai', id: 'gpt-4.1-mini', displayName: 'GPT-4.1 mini', contextWindow: 1_047_576, maxOutputTokens: 32_768, capabilities: { ...VT }, pricing: { input: 0.4, output: 1.6, cacheRead: 0.1 } },
  { protocol: 'openai', id: 'gpt-4.1-nano', displayName: 'GPT-4.1 nano', contextWindow: 1_047_576, maxOutputTokens: 32_768, capabilities: { ...VT }, pricing: { input: 0.1, output: 0.4, cacheRead: 0.025 } },
  { protocol: 'openai', id: 'gpt-4o', displayName: 'GPT-4o', contextWindow: K128, maxOutputTokens: 16_384, capabilities: { ...VT }, pricing: { input: 2.5, output: 10, cacheRead: 1.25 } },
  { protocol: 'openai', id: 'gpt-4o-mini', displayName: 'GPT-4o mini', contextWindow: K128, maxOutputTokens: 16_384, capabilities: { ...VT }, pricing: { input: 0.15, output: 0.6, cacheRead: 0.075 } },
  { protocol: 'openai', id: 'o3', displayName: 'o3', contextWindow: K200, maxOutputTokens: 100_000, capabilities: { ...V }, reasoning: true, pricing: { input: 2, output: 8, cacheRead: 0.5 } },
  { protocol: 'openai', id: 'o3-mini', displayName: 'o3-mini', contextWindow: K200, maxOutputTokens: 100_000, capabilities: { vision: false, tools: true, thinking: true }, reasoning: true },
  { protocol: 'openai', id: 'o4-mini', displayName: 'o4-mini', contextWindow: K200, maxOutputTokens: 100_000, capabilities: { ...V }, reasoning: true, pricing: { input: 1.1, output: 4.4, cacheRead: 0.275 } },

  // ── Gemini ──
  { protocol: 'gemini', id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', contextWindow: 1_048_576, maxOutputTokens: 65_536, capabilities: { ...V }, pricing: { input: 1.25, output: 10 } },
  { protocol: 'gemini', id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', contextWindow: 1_048_576, maxOutputTokens: 65_536, capabilities: { ...V }, pricing: { input: 0.3, output: 2.5 } },
  { protocol: 'gemini', id: 'gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', contextWindow: 1_048_576, maxOutputTokens: 65_536, capabilities: { ...V }, pricing: { input: 0.1, output: 0.4 } },
  // 图片模型不支持函数调用与思考
  { protocol: 'gemini', id: 'gemini-2.5-flash-image', displayName: 'Gemini 2.5 Flash Image', contextWindow: 32_768, maxOutputTokens: 32_768, capabilities: { vision: true, tools: false, thinking: false, imageOutput: true } },
  // Gemini 3 系列：上下文/输出按公开预览参数，正式版若有变化以 listModels 返回为准（保守值）
  { protocol: 'gemini', id: 'gemini-3-pro-preview', displayName: 'Gemini 3 Pro', contextWindow: 1_048_576, maxOutputTokens: 65_536, capabilities: { ...V }, pricing: { input: 2, output: 12 } },
  { protocol: 'gemini', id: 'gemini-3-flash-preview', displayName: 'Gemini 3 Flash', contextWindow: 1_048_576, maxOutputTokens: 65_536, capabilities: { ...V } },
  { protocol: 'gemini', id: 'gemini-3-pro-image-preview', displayName: 'Gemini 3 Pro Image', contextWindow: 65_536, maxOutputTokens: 32_768, capabilities: { vision: true, tools: false, thinking: true, imageOutput: true } },

  // ── Mock ──
  { protocol: 'mock', id: 'mock-fast', displayName: 'Mock Fast', contextWindow: K128, maxOutputTokens: 8_192, capabilities: { ...VT } },
  { protocol: 'mock', id: 'mock-thinking', displayName: 'Mock Thinking', contextWindow: K200, maxOutputTokens: 32_000, capabilities: { ...V } },
];

const DEFAULT_CAPS: ModelCapabilities = { vision: false, tools: true, thinking: false };

/** 未知模型按命名规律推断；返回 null 表示该协议下也认不出。 */
function inferFamily(protocol: Protocol, id: string): Omit<BuiltinModel, 'protocol' | 'id' | 'displayName'> | null {
  if (protocol === 'anthropic' || id.startsWith('claude')) {
    const m = /^claude-(?:opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:\b|-|$)/.exec(id);
    if (m) {
      const major = Number(m[1]);
      const minor = m[2] ? Number(m[2]) : 0;
      const modern = major >= 5 || (major === 4 && minor >= 6);
      return modern
        ? { contextWindow: M1, maxOutputTokens: K128, capabilities: { ...V }, thinkingStyle: 'adaptive' }
        : { contextWindow: K200, maxOutputTokens: 32_000, capabilities: { ...V }, thinkingStyle: 'budget' };
    }
    if (id.startsWith('claude-3')) {
      return { contextWindow: K200, maxOutputTokens: 8_192, capabilities: { ...VT }, thinkingStyle: 'budget' };
    }
    if (protocol === 'anthropic') {
      // 未知的 Anthropic 兼容模型：假定是较新的模型
      return { contextWindow: K200, maxOutputTokens: 32_000, capabilities: { ...V }, thinkingStyle: 'adaptive' };
    }
  }
  if (protocol === 'gemini' || id.startsWith('gemini')) {
    const m = /^gemini-(\d+(?:\.\d+)?)/.exec(id);
    const version = m?.[1] ? Number(m[1]) : 0;
    const imageOutput = /image/.test(id);
    if (version >= 2.5) {
      return imageOutput
        ? { contextWindow: 32_768, maxOutputTokens: 32_768, capabilities: { vision: true, tools: false, thinking: version >= 3, imageOutput: true } }
        : { contextWindow: 1_048_576, maxOutputTokens: 65_536, capabilities: { ...V } };
    }
    if (m) return { contextWindow: 1_048_576, maxOutputTokens: 8_192, capabilities: { ...VT, imageOutput } };
    if (protocol === 'gemini') return { contextWindow: K128, maxOutputTokens: 8_192, capabilities: { ...VT } };
  }
  if (protocol === 'openai') {
    if (/^o\d/.test(id)) return { contextWindow: K200, maxOutputTokens: 100_000, capabilities: { ...V }, reasoning: true };
    if (/^gpt-5/.test(id)) {
      return /-chat/.test(id)
        ? { contextWindow: K128, maxOutputTokens: 16_384, capabilities: { ...VT }, reasoning: false }
        : { contextWindow: 400_000, maxOutputTokens: K128, capabilities: { ...V }, reasoning: true };
    }
    if (/^gpt-4\.1/.test(id)) return { contextWindow: 1_047_576, maxOutputTokens: 32_768, capabilities: { ...VT } };
    if (/^gpt-4o/.test(id)) return { contextWindow: K128, maxOutputTokens: 16_384, capabilities: { ...VT } };
    if (/^gpt-4/.test(id)) return { contextWindow: K128, maxOutputTokens: 4_096, capabilities: { ...VT } };
    if (/^gpt-3\.5/.test(id)) return { contextWindow: 16_385, maxOutputTokens: 4_096, capabilities: { ...DEFAULT_CAPS } };
    // 常见 OpenAI 兼容第三方
    if (/deepseek-(reasoner|r1)/.test(id)) return { contextWindow: K128, maxOutputTokens: 32_768, capabilities: { vision: false, tools: true, thinking: true } };
    if (/deepseek/.test(id)) return { contextWindow: K128, maxOutputTokens: 8_192, capabilities: { ...DEFAULT_CAPS } };
    if (/qwen|qwq/.test(id)) return { contextWindow: 131_072, maxOutputTokens: 8_192, capabilities: { vision: /vl|omni/.test(id), tools: true, thinking: /qwq|thinking|qwen3/.test(id) } };
  }
  return null;
}

interface ResolvedSpec extends BuiltinModel {
  limitsSource: ModelLimitSource;
}

/** 精确匹配 → 内置表最长前缀 → 命名规律推断。 */
function lookupSpec(protocol: Protocol, modelId: string): ResolvedSpec | undefined {
  const id = normalizeModelId(modelId);
  const sameProtocol = BUILTIN_MODELS.filter((m) => m.protocol === protocol);
  const exact = sameProtocol.find((m) => m.id === id);
  if (exact) return { ...exact, id: modelId, limitsSource: 'builtin' };
  let best: BuiltinModel | undefined;
  for (const m of sameProtocol) {
    // 前缀之后必须是分隔符（避免 gpt-4 误匹配 gpt-40），且不能是又一级短版本号
    // （claude-opus-4-9 不应继承 claude-opus-4；而 -20250514 这类日期后缀可以）
    const rest = id.slice(m.id.length);
    if (!id.startsWith(m.id) || !/^[-.@:_]|^$/.test(rest) || /^-\d{1,2}(?!\d)/.test(rest)) continue;
    if (!best || m.id.length > best.id.length) best = m;
  }
  if (best) return { ...best, id: modelId, displayName: modelId, limitsSource: 'builtin' };
  const fam = inferFamily(protocol, id);
  if (fam) return { protocol, id: modelId, displayName: modelId, ...fam, limitsSource: 'inferred' };
  return undefined;
}

/**
 * 网关常把实际限制写进路由名（`claude-opus-5-5@300k`），这比按模型家族推断的官方上限更可信：
 * 官方 1M、网关只给 300K 时，按 1M 算会在压缩前先被网关拒绝。
 */
function applyIdSuffix(spec: ResolvedSpec): ResolvedSpec {
  const ctx = contextWindowFromModelId(spec.id);
  if (ctx === undefined) return spec;
  return { ...spec, contextWindow: ctx, maxOutputTokens: Math.min(spec.maxOutputTokens, ctx), limitsSource: 'suffix' };
}

/** 认得的模型才返回规格；不返回兜底值，供内部区分"认得/不认得"。 */
export function findModelSpec(protocol: Protocol, modelId: string): ResolvedSpec | undefined {
  const spec = lookupSpec(protocol, modelId);
  return spec && applyIdSuffix(spec);
}

/** 内部使用：总能拿到一份完整规格（含兜底）。 */
export function resolveModelSpec(protocol: Protocol, modelId: string): ResolvedSpec {
  return applyIdSuffix(
    lookupSpec(protocol, modelId) ?? {
      protocol,
      id: modelId,
      displayName: modelId,
      contextWindow: K128,
      maxOutputTokens: 8_192,
      capabilities: { ...DEFAULT_CAPS },
      limitsSource: 'default',
    },
  );
}

/** 查询模型信息：名称后缀 → 内置表 → 前缀推断，最后兜底为 128K 上下文 / 8K 输出 / 仅工具能力。 */
export function getModelInfo(protocol: Protocol, modelId: string, providerId = ''): ModelInfo {
  const spec = resolveModelSpec(protocol, modelId);
  const info: ModelInfo = {
    id: modelId,
    providerId,
    displayName: spec.displayName,
    contextWindow: spec.contextWindow,
    maxOutputTokens: spec.maxOutputTokens,
    limitsSource: spec.limitsSource,
    capabilities: { ...spec.capabilities },
  };
  if (spec.pricing) info.pricing = { ...spec.pricing };
  return info;
}

/**
 * 把服务商模型清单返回的字段（可能只有一部分）合并到注册表推断结果上，服务商数据优先；
 * 只有名称后缀写明的上下文大小比服务商数据更优先（那是网关自己声明的限制）。
 */
export function mergeModelInfo(
  protocol: Protocol,
  providerId: string,
  remote: { id: string; displayName?: string; contextWindow?: number; maxOutputTokens?: number; capabilities?: Partial<ModelCapabilities> },
): ModelInfo {
  const base = getModelInfo(protocol, remote.id, providerId);
  const fromSuffix = base.limitsSource === 'suffix';
  if (remote.displayName) base.displayName = remote.displayName;
  if (!fromSuffix && remote.contextWindow && remote.contextWindow > 0) {
    base.contextWindow = remote.contextWindow;
    base.limitsSource = 'provider';
  }
  if (remote.maxOutputTokens && remote.maxOutputTokens > 0) {
    base.maxOutputTokens = fromSuffix ? Math.min(remote.maxOutputTokens, base.contextWindow) : remote.maxOutputTokens;
    if (!fromSuffix) base.limitsSource = 'provider';
  }
  if (remote.capabilities) base.capabilities = { ...base.capabilities, ...stripUndefined(remote.capabilities) };
  return base;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/**
 * 新建服务商后在「可添加的模型」里预选的常用模型，按优先级排列。
 * 只预选一个：让用户一步就能开始对话，又不会把整份清单塞进列表。
 */
export const RECOMMENDED_MODELS: Readonly<Record<Protocol, readonly string[]>> = {
  anthropic: ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-opus-5-5', 'claude-sonnet-4-6', 'claude-sonnet-4-5', 'claude-sonnet-4'],
  openai: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-4o'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-pro-preview'],
  mock: ['mock-fast'],
};

/**
 * 从清单里挑推荐模型：先精确匹配，再按归一化 ID 匹配（中转站常带 `vendor/` 前缀或大小写不同）。
 * 都没有时返回 undefined，由界面让用户自己选。
 */
export function pickRecommendedModel(protocol: Protocol, ids: readonly string[]): string | undefined {
  const wanted = RECOMMENDED_MODELS[protocol] ?? [];
  const exact = new Set(ids);
  const hit = wanted.find((w) => exact.has(w));
  if (hit) return hit;
  for (const w of wanted) {
    const found = ids.find((id) => normalizeModelId(id) === w);
    if (found) return found;
  }
  return undefined;
}

/** 缓存读写没有单独标价时，按输入价的这个比例算。Anthropic 的是官方规则（读 0.1 倍、5 分钟写入 1.25 倍）；其余是各家常见的折扣，取偏高的一档，宁可多估 */
const CACHE_RATIOS: Record<Protocol, { read: number; write: number }> = {
  anthropic: { read: 0.1, write: 1.25 },
  openai: { read: 0.5, write: 1 },
  gemini: { read: 0.25, write: 1 },
  mock: { read: 1, write: 1 },
};

/**
 * 模型名在内置名字之后还能跟什么、仍算同一个模型：日期（-20250929、-2024-07-18，Bedrock 还会再带 -v1:0）、
 * -latest、网关的路由后缀（@300k）。
 * 比查规格时的前缀继承严得多：gpt-5-pro 继承 gpt-5 的上下文大小没问题，继承它的价格会差十几倍。
 */
/** 3 × 0.1 这类乘法会带出浮点尾数 */
const derived = (n: number): number => Number(n.toFixed(6));

const SAME_MODEL_SUFFIX = /^$|^[-@_](?:\d{8}|\d{4}-\d{2}-\d{2})(?:-v\d+(?::\d+)?)?$|^-latest$|^@[\w.-]+$/;

/**
 * 估算费用用的价格，缓存读写已经补全。没有收录价格的模型返回 undefined。
 * 先按给出的协议找；找不到再到别的协议的表里按模型名找：
 * 服务商可能已经被删掉（旧记录还在），第三方网关也常用另一种协议转发官方的模型名。
 */
export function modelPricing(modelId: string, protocol?: Protocol): Required<ModelPricing> | undefined {
  const id = normalizeModelId(modelId);
  const order: Protocol[] = [...(protocol ? [protocol] : []), 'anthropic', 'openai', 'gemini'];
  for (const proto of new Set(order)) {
    let best: BuiltinModel | undefined;
    for (const m of BUILTIN_MODELS) {
      if (m.protocol !== proto || !m.pricing || !id.startsWith(m.id) || !SAME_MODEL_SUFFIX.test(id.slice(m.id.length))) continue;
      if (!best || m.id.length > best.id.length) best = m;
    }
    if (!best?.pricing) continue;
    const ratio = CACHE_RATIOS[proto];
    return {
      input: best.pricing.input,
      output: best.pricing.output,
      cacheRead: best.pricing.cacheRead ?? derived(best.pricing.input * ratio.read),
      cacheWrite: best.pricing.cacheWrite ?? derived(best.pricing.input * ratio.write),
    };
  }
  return undefined;
}
