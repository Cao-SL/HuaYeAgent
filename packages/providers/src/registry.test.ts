import { describe, expect, it } from 'vitest';
import { BUILTIN_MODELS, RECOMMENDED_MODELS, findModelSpec, getModelInfo, mergeModelInfo, modelPricing, pickRecommendedModel } from './registry';

describe('模型注册表', () => {
  it('覆盖要求的常见模型', () => {
    const ids = new Set(BUILTIN_MODELS.map((m) => m.id));
    for (const id of [
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
      'claude-opus-4-8',
      'claude-sonnet-4-6',
      'gpt-5',
      'gpt-4.1',
      'gpt-4o',
      'o3',
      'o4-mini',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-image',
      'gemini-3-pro-preview',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('精确匹配', () => {
    expect(getModelInfo('anthropic', 'claude-opus-5-5', 'p1')).toEqual({
      id: 'claude-opus-5-5',
      providerId: 'p1',
      displayName: 'Claude Opus 5.5',
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      limitsSource: 'builtin',
      capabilities: { vision: true, tools: true, thinking: true },
      pricing: { input: 4, output: 20, cacheRead: 0.2 },
    });
    expect(getModelInfo('gemini', 'gemini-2.5-flash-image').capabilities).toEqual({ vision: true, tools: false, thinking: false, imageOutput: true });
  });

  it('前缀推断：日期后缀、中转前缀、最长前缀优先', () => {
    expect(getModelInfo('anthropic', 'claude-sonnet-4-5-20250929').contextWindow).toBe(200_000);
    expect(findModelSpec('anthropic', 'claude-sonnet-4-5-20250929')?.thinkingStyle).toBe('budget');
    expect(getModelInfo('openai', 'openai/gpt-4o-mini-2024-07-18').maxOutputTokens).toBe(16_384);
    expect(getModelInfo('openai', 'gpt-5.1').contextWindow).toBe(400_000);
    expect(getModelInfo('gemini', 'models/gemini-2.5-flash-preview-09-2025').contextWindow).toBe(1_048_576);
    expect(getModelInfo('gemini', 'gemini-2.5-flash-image-preview').capabilities.imageOutput).toBe(true);
  });

  it('未知版本按命名规律推断，不误继承短前缀', () => {
    // claude-opus-4-9 不应继承 claude-opus-4（旧模型、budget 风格）
    expect(findModelSpec('anthropic', 'claude-opus-4-9')).toMatchObject({ contextWindow: 1_000_000, thinkingStyle: 'adaptive' });
    expect(findModelSpec('anthropic', 'claude-sonnet-6')).toMatchObject({ thinkingStyle: 'adaptive' });
    expect(findModelSpec('openai', 'o5-mini')).toMatchObject({ reasoning: true });
    expect(findModelSpec('openai', 'deepseek-reasoner')?.capabilities.thinking).toBe(true);
    expect(getModelInfo('gemini', 'gemini-3.5-ultra').capabilities.thinking).toBe(true);
  });

  it('完全未知的模型兜底', () => {
    expect(getModelInfo('openai', 'my-local-llama')).toEqual({
      id: 'my-local-llama',
      providerId: '',
      displayName: 'my-local-llama',
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      limitsSource: 'default',
      capabilities: { vision: false, tools: true, thinking: false },
    });
  });

  it('名称后缀写明的上下文大小优先，并记录来源', () => {
    expect(getModelInfo('openai', 'relay/claude/claude-opus-5-5@300k')).toMatchObject({
      contextWindow: 300_000,
      maxOutputTokens: 128_000,
      limitsSource: 'suffix',
    });
    expect(getModelInfo('openai', 'relay/claude/grok-4.7@256k')).toMatchObject({ contextWindow: 256_000, maxOutputTokens: 8_192, limitsSource: 'suffix' });
    expect(getModelInfo('anthropic', 'claude-sonnet-4-5[1m]')).toMatchObject({ contextWindow: 1_000_000, limitsSource: 'suffix' });
    // 上下文比默认输出还小时，输出不超过上下文
    expect(getModelInfo('openai', 'tiny-4k')).toMatchObject({ contextWindow: 4_000, maxOutputTokens: 4_000 });
    expect(getModelInfo('openai', 'gpt-4o-2024-08-06').limitsSource).toBe('builtin');
    expect(getModelInfo('openai', 'deepseek-v41-flash-1017').limitsSource).toBe('inferred');
    expect(getModelInfo('openai', 'gw/hy4flash').limitsSource).toBe('default');
  });

  it('mergeModelInfo：服务端数据优先于推断，但不覆盖名称后缀', () => {
    expect(mergeModelInfo('anthropic', 'a', { id: 'claude-opus-5-5@300k', contextWindow: 1_000_000, maxOutputTokens: 500_000 })).toMatchObject({
      contextWindow: 300_000,
      maxOutputTokens: 300_000,
      limitsSource: 'suffix',
    });
    expect(mergeModelInfo('anthropic', 'a', { id: 'claude-opus-5-5', contextWindow: 900_000 })).toMatchObject({
      contextWindow: 900_000,
      limitsSource: 'provider',
    });
    expect(mergeModelInfo('openai', 'o', { id: 'gpt-4o' }).limitsSource).toBe('builtin');
  });

  it('mergeModelInfo 以服务端数据为准', () => {
    expect(mergeModelInfo('gemini', 'g', { id: 'gemini-2.5-pro', contextWindow: 2_000_000, capabilities: { thinking: false } })).toMatchObject({
      contextWindow: 2_000_000,
      maxOutputTokens: 65_536,
      capabilities: { vision: true, tools: true, thinking: false },
    });
  });
});

describe('推荐模型', () => {
  it('按优先级精确匹配，其次按归一化 ID 匹配', () => {
    expect(pickRecommendedModel('openai', ['gpt-4o', 'gpt-5-mini', 'o3'])).toBe('gpt-5-mini');
    expect(pickRecommendedModel('anthropic', ['Anthropic/Claude-Sonnet-4-5', 'x'])).toBe('Anthropic/Claude-Sonnet-4-5');
    expect(pickRecommendedModel('gemini', ['foo', 'bar'])).toBeUndefined();
  });

  it('推荐表里的模型都在内置表中有规格', () => {
    for (const [protocol, ids] of Object.entries(RECOMMENDED_MODELS)) {
      if (protocol === 'mock') continue;
      for (const id of ids) expect(findModelSpec(protocol as 'openai', id), `${protocol}/${id}`).toBeDefined();
    }
  });
});

describe('modelPricing', () => {
  it('补全缓存价：有单独标价的用标价，没有的按服务商的通行比例', () => {
    expect(modelPricing('claude-fable-5-2', 'anthropic')).toEqual({ input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 });
    expect(modelPricing('claude-sonnet-4-6', 'anthropic')).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 });
    expect(modelPricing('gpt-5', 'openai')).toEqual({ input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 });
    expect(modelPricing('gemini-2.5-pro', 'gemini')).toEqual({ input: 1.25, output: 10, cacheRead: 0.3125, cacheWrite: 1.25 });
    expect(modelPricing('claude-opus-5-6')).toMatchObject({ input: 4, output: 20, cacheRead: 0.2 });
    expect(modelPricing('claude-sonnet-5-6')).toMatchObject({ input: 2, output: 10, cacheRead: 0.1 });
  });

  it('日期、-latest、网关路由后缀和中转前缀仍算同一个模型', () => {
    const sonnet = modelPricing('claude-sonnet-4-5', 'anthropic');
    expect(modelPricing('claude-sonnet-4-5-20250929', 'anthropic')).toEqual(sonnet);
    expect(modelPricing('us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'anthropic')).toEqual(sonnet);
    expect(modelPricing('claude-opus-5-5@300k', 'anthropic')).toEqual(modelPricing('claude-opus-5-5', 'anthropic'));
    expect(modelPricing('openai/gpt-4o-mini-2024-07-18', 'openai')).toEqual(modelPricing('gpt-4o-mini', 'openai'));
    expect(modelPricing('claude-fable-5-2[1m]', 'anthropic')).toEqual(modelPricing('claude-fable-5-2', 'anthropic'));
  });

  it('名字只是前缀相同的另一个模型不套用价格', () => {
    // 查规格时 gpt-5.1、gpt-5-pro 会继承 gpt-5 的上下文大小；价格不能继承
    expect(modelPricing('gpt-5-pro', 'openai')).toBeUndefined();
    expect(modelPricing('gpt-5.1', 'openai')).toBeUndefined();
    expect(modelPricing('claude-opus-4-9', 'anthropic')).toBeUndefined();
    expect(modelPricing('deepseek-chat', 'openai')).toBeUndefined();
    expect(modelPricing('mock-model', 'mock')).toBeUndefined();
  });

  it('协议对不上或没给时，按模型名到别的表里找', () => {
    // 第三方网关用 OpenAI 协议转发 Claude；服务商已经删掉、不知道协议
    expect(modelPricing('claude-sonnet-5', 'openai')).toEqual(modelPricing('claude-sonnet-5', 'anthropic'));
    expect(modelPricing('gpt-4o')).toEqual(modelPricing('gpt-4o', 'openai'));
    expect(modelPricing('gemini-2.5-flash', 'anthropic')).toEqual(modelPricing('gemini-2.5-flash', 'gemini'));
  });
});
