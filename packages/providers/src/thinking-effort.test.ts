import { describe, expect, it } from 'vitest';
import type { CanonicalMessage, ChatRequest, ThinkingEffort } from '@huaye/shared';
import { toAnthropicRequest } from './anthropic';
import { toGeminiRequest } from './gemini';
import { reasoningEffort, toChatRequest, toResponsesRequest } from './openai';
import { thinkingBudget } from './util';

const user: CanonicalMessage = { id: 'm1', role: 'user', content: [{ type: 'text', text: '你好' }], createdAt: 0 };
const req = (model: string, effort?: ThinkingEffort, budgetTokens?: number): ChatRequest => ({
  model,
  messages: [user],
  thinking: { enabled: true, effort, budgetTokens },
});

describe('思考强度按协议换算', () => {
  it('预算换算：显式 budgetTokens 优先，缺省按中档', () => {
    expect(thinkingBudget({ effort: 'low' })).toBe(2048);
    expect(thinkingBudget({ effort: 'medium' })).toBe(8192);
    expect(thinkingBudget({ effort: 'high' })).toBe(24_576);
    expect(thinkingBudget({})).toBe(8192);
    expect(thinkingBudget({ effort: 'low', budgetTokens: 5000 })).toBe(5000);
    expect(reasoningEffort({ effort: 'low', budgetTokens: 30_000 })).toBe('low');
    expect(reasoningEffort({ budgetTokens: 30_000 })).toBe('high');
  });

  it('OpenAI：Chat Completions 与 Responses 直接使用档位', () => {
    expect(toChatRequest(req('gpt-5', 'low')).reasoning_effort).toBe('low');
    expect(toResponsesRequest(req('o3', 'high')).reasoning).toEqual({ effort: 'high', summary: 'auto' });
  });

  it('Anthropic adaptive 模型：output_config.effort', () => {
    const body = toAnthropicRequest(req('claude-opus-5-5', 'high'));
    expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(body.output_config).toEqual({ effort: 'high' });
  });

  it('Anthropic budget 模型：档位 → budget_tokens，max_tokens 自动抬高', () => {
    const low = toAnthropicRequest(req('claude-sonnet-4-5', 'low'));
    expect(low.thinking).toEqual({ type: 'enabled', budget_tokens: 2048 });
    const high = toAnthropicRequest({ ...req('claude-sonnet-4-5', 'high'), maxTokens: 4000 });
    expect(high.thinking).toEqual({ type: 'enabled', budget_tokens: 24_576 });
    expect(high.max_tokens).toBeGreaterThan(24_576);
    expect(high).not.toHaveProperty('output_config');
  });

  it('非 Claude 的 Anthropic 兼容模型：开启思考但不发 output_config', () => {
    const body = toAnthropicRequest(req('glm-4.6', 'high'));
    expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(body).not.toHaveProperty('output_config');
  });

  it('适配器以请求为准：内置表认为不支持思考的模型，请求开启时也照发', () => {
    // 输出上限只有 8192，预算被收到 max_tokens - 1024
    expect(toAnthropicRequest(req('claude-3-5-haiku-latest', 'medium')).thinking).toEqual({ type: 'enabled', budget_tokens: 7168 });
    const gen = toGeminiRequest(req('gemini-2.0-flash', 'low')).config;
    expect(gen?.thinkingConfig).toEqual({ includeThoughts: true, thinkingBudget: 2048 });
  });

  it('Gemini：中档为动态预算 -1，高档 24576，显式预算优先', () => {
    expect(toGeminiRequest(req('gemini-2.5-pro', 'medium')).config?.thinkingConfig?.thinkingBudget).toBe(-1);
    expect(toGeminiRequest(req('gemini-2.5-pro', 'high')).config?.thinkingConfig?.thinkingBudget).toBe(24_576);
    expect(toGeminiRequest(req('gemini-2.5-pro', 'high', 1000)).config?.thinkingConfig?.thinkingBudget).toBe(1000);
  });

  it('未开启思考时三家都不带思考参数', () => {
    const off: ChatRequest = { model: 'x', messages: [user] };
    expect(toChatRequest({ ...off, model: 'gpt-5' })).not.toHaveProperty('reasoning_effort');
    expect(toAnthropicRequest({ ...off, model: 'claude-opus-5-5' })).not.toHaveProperty('thinking');
    expect(toAnthropicRequest({ ...off, model: 'claude-opus-5-5' })).not.toHaveProperty('output_config');
    expect(toGeminiRequest({ ...off, model: 'gemini-2.5-pro' }).config).not.toHaveProperty('thinkingConfig');
  });
});
