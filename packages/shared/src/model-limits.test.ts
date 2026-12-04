import { describe, expect, it } from 'vitest';
import { contextWindowFromModelId, modelLimitOverridesSchema, parseTokenCount } from './model-limits';

describe('parseTokenCount', () => {
  it('识别常见写法', () => {
    expect(parseTokenCount('300k')).toBe(300_000);
    expect(parseTokenCount('1M')).toBe(1_000_000);
    expect(parseTokenCount('1.5m')).toBe(1_500_000);
    expect(parseTokenCount(' 128000 ')).toBe(128_000);
    expect(parseTokenCount('1,000,000')).toBe(1_000_000);
    expect(parseTokenCount('200 k')).toBe(200_000);
  });

  it('认不出返回 undefined', () => {
    expect(parseTokenCount('')).toBeUndefined();
    expect(parseTokenCount('abc')).toBeUndefined();
    expect(parseTokenCount('12g')).toBeUndefined();
    expect(parseTokenCount('0')).toBeUndefined();
    expect(parseTokenCount('-5k')).toBeUndefined();
  });
});

describe('contextWindowFromModelId', () => {
  it('读出名称末尾的上下文大小', () => {
    expect(contextWindowFromModelId('relay/claude/claude-opus-5-5@300k')).toBe(300_000);
    expect(contextWindowFromModelId('grok-4.7@256K')).toBe(256_000);
    expect(contextWindowFromModelId('moonshot-v1-32k')).toBe(32_000);
    expect(contextWindowFromModelId('claude-sonnet-4-6[1m]')).toBe(1_000_000);
    expect(contextWindowFromModelId('model_128k')).toBe(128_000);
  });

  it('日期、版本号、中间位置的 k 不算', () => {
    expect(contextWindowFromModelId('claude-sonnet-4-5-20250929')).toBeUndefined();
    expect(contextWindowFromModelId('deepseek-v41-flash-1017')).toBeUndefined();
    expect(contextWindowFromModelId('moonshot-v1-32k-vision')).toBeUndefined();
    expect(contextWindowFromModelId('gpt-4o')).toBeUndefined();
    expect(contextWindowFromModelId('hy4flash')).toBeUndefined();
  });

  it('超出合理范围的不算', () => {
    expect(contextWindowFromModelId('x-0k')).toBeUndefined();
    expect(contextWindowFromModelId('x-9999m')).toBeUndefined();
  });
});

describe('modelLimitOverridesSchema', () => {
  it('只接受范围内的整数', () => {
    expect(modelLimitOverridesSchema.safeParse({ contextWindow: 300_000 }).success).toBe(true);
    expect(modelLimitOverridesSchema.safeParse({ contextWindow: 500 }).success).toBe(false);
    expect(modelLimitOverridesSchema.safeParse({ maxOutputTokens: 1.5 }).success).toBe(false);
    expect(modelLimitOverridesSchema.safeParse({ other: 1 }).success).toBe(false);
  });
});
