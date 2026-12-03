import { describe, expect, it } from 'vitest';
import { COMPACT_MAX_TOKENS_MIN, resolveCompactionConfig, resolveCompactionTrigger } from './compaction';

describe('resolveCompactionTrigger', () => {
  it('defaults to 75% of the context window', () => {
    expect(resolveCompactionTrigger(128_000, {})).toBe(96_000);
  });

  it('uses the smaller of ratio and token cap', () => {
    expect(resolveCompactionTrigger(1_000_000, { ratio: 0.8, maxTokens: 200_000 })).toBe(200_000);
    expect(resolveCompactionTrigger(128_000, { ratio: 0.5, maxTokens: 200_000 })).toBe(64_000);
  });

  it('lets conversation fields override global ones individually', () => {
    const global = { ratio: 0.75, maxTokens: 300_000 };
    expect(resolveCompactionTrigger(1_000_000, global, { ratio: 0.9 })).toBe(300_000);
    expect(resolveCompactionTrigger(1_000_000, global, { maxTokens: 100_000 })).toBe(100_000);
    expect(resolveCompactionTrigger(128_000, global, null)).toBe(96_000);
  });

  // 配置文件可被手改，越界值不能让压缩每轮都触发或永不触发
  it('clamps out-of-range values', () => {
    expect(resolveCompactionConfig({ ratio: 0.1 }).ratio).toBe(0.5);
    expect(resolveCompactionConfig({ ratio: 2 }).ratio).toBe(0.95);
    expect(resolveCompactionConfig({ maxTokens: 10 }).maxTokens).toBe(COMPACT_MAX_TOKENS_MIN);
    expect(resolveCompactionConfig({ maxTokens: 0 })).toEqual({ ratio: 0.75 });
  });
});
