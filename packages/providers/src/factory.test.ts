import { describe, expect, it } from 'vitest';
import { AnthropicProvider, GeminiProvider, MockProvider, OpenAIProvider, createProvider, guessProtocolFromKey, testConnection } from './index';
import { config, fakeFetch, json } from './testing/fake-fetch';

describe('createProvider', () => {
  it('按 protocol 分派', () => {
    expect(createProvider(config('openai'))).toBeInstanceOf(OpenAIProvider);
    expect(createProvider(config('anthropic'))).toBeInstanceOf(AnthropicProvider);
    expect(createProvider(config('gemini'))).toBeInstanceOf(GeminiProvider);
    expect(createProvider(config('mock'))).toBeInstanceOf(MockProvider);
    expect(createProvider(config('openai')).config.id).toBe('openai-test');
  });
});

describe('guessProtocolFromKey', () => {
  it.each([
    ['sk-ant-api03-xxx', 'anthropic'],
    ['AIzaSyXXXX', 'gemini'],
    ['sk-proj-abc', 'openai'],
    ['  sk-abc  ', 'openai'],
    ['random', null],
    ['', null],
  ] as const)('%s → %s', (key, protocol) => {
    expect(guessProtocolFromKey(key)).toBe(protocol);
  });
});

describe('testConnection', () => {
  it('成功时返回模型列表', async () => {
    const ff = fakeFetch(json({ object: 'list', data: [{ id: 'gpt-4.1', object: 'model', created: 1, owned_by: 'openai' }] }));
    const result = await testConnection(createProvider(config('openai'), { fetch: ff.fetch }), new AbortController().signal);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.models[0]?.id).toBe('gpt-4.1');
  });

  it('key 无效时返回 auth 错误而不抛异常', async () => {
    const ff = fakeFetch(json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401));
    const result = await testConnection(createProvider(config('anthropic'), { fetch: ff.fetch }));
    expect(result).toEqual({ ok: false, error: { kind: 'auth', message: 'invalid x-api-key', status: 401, retryable: false } });
  });

  it('不支持模型列表（404）时视为成功、返回空数组', async () => {
    const ff = fakeFetch(json({ error: { message: 'not found' } }, 404));
    expect(await testConnection(createProvider(config('openai', { baseURL: 'http://localhost:1234/v1' }), { fetch: ff.fetch }))).toEqual({ ok: true, models: [] });
  });

  it('网络错误 → network', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const result = await testConnection(createProvider(config('gemini'), { fetch: failing }));
    expect(result).toMatchObject({ ok: false, error: { kind: 'network', retryable: true } });
  });
});
