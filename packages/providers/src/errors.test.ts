import { describe, expect, it } from 'vitest';
import { getRetryAfterMs, normalizeError, ProviderException, providerError } from './errors';

function http(status: number, message = 'x', extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { status, ...extra });
}

describe('normalizeError', () => {
  it.each([
    [401, 'auth', false],
    [403, 'auth', false],
    [429, 'rate_limit', true],
    [500, 'server', true],
    [503, 'server', true],
    [529, 'server', true],
    [408, 'network', true],
    [400, 'invalid_request', false],
    [404, 'invalid_request', false],
  ] as const)('HTTP %i → %s', (status, kind, retryable) => {
    expect(normalizeError(http(status))).toMatchObject({ kind, status, retryable });
  });

  it('上下文超长的多种措辞', () => {
    for (const m of [
      "This model's maximum context length is 128000 tokens",
      'prompt is too long: 210000 tokens > 200000 maximum',
      'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).',
    ]) {
      expect(normalizeError(http(400, m)).kind).toBe('context_length');
    }
  });

  it('OpenAI 额度耗尽的 429 不重试', () => {
    expect(normalizeError(http(429, 'You exceeded your current quota', { error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }))).toMatchObject({
      kind: 'rate_limit',
      retryable: false,
    });
  });

  it('AbortError / APIUserAbortError → cancelled', () => {
    expect(normalizeError(Object.assign(new Error('a'), { name: 'AbortError' })).kind).toBe('cancelled');
    expect(normalizeError(Object.assign(new Error('a'), { name: 'APIUserAbortError' })).kind).toBe('cancelled');
  });

  it('网络错误：SDK 连接错误、fetch failed、cause 链上的系统错误码', () => {
    expect(normalizeError(Object.assign(new Error('Connection error.'), { name: 'APIConnectionError' }))).toMatchObject({ kind: 'network', retryable: true });
    expect(normalizeError(new TypeError('fetch failed')).kind).toBe('network');
    expect(normalizeError(new Error('wrapped', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) })).kind).toBe('network');
  });

  it('Anthropic 流内错误（无状态码，靠 error.type）', () => {
    expect(normalizeError(Object.assign(new Error('Overloaded'), { error: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }))).toMatchObject({
      kind: 'server',
      message: 'Overloaded',
      retryable: true,
    });
  });

  it('Gemini ApiError：从 JSON 文本中提取 message', () => {
    const e = http(503, '{"error":{"code":503,"message":"The model is overloaded.","status":"UNAVAILABLE"}}');
    expect(normalizeError(e)).toEqual({ kind: 'server', message: 'The model is overloaded.', status: 503, retryable: true });
  });

  it('ProviderException 原样返回；非 Error 值兜底为 unknown', () => {
    const pe = providerError('invalid_request', 'bad');
    expect(normalizeError(new ProviderException(pe))).toBe(pe);
    expect(normalizeError('boom')).toEqual({ kind: 'unknown', message: 'boom', retryable: false });
  });
});

describe('getRetryAfterMs', () => {
  it('retry-after-ms / retry-after 秒 / HTTP 日期 / Gemini retryDelay', () => {
    expect(getRetryAfterMs({ headers: new Headers({ 'retry-after-ms': '1500' }) })).toBe(1500);
    expect(getRetryAfterMs({ headers: new Headers({ 'retry-after': '3' }) })).toBe(3000);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(getRetryAfterMs({ headers: { 'retry-after': 'Thu, 01 Jan 2026 00:00:05 GMT' } }, now)).toBe(5000);
    expect(getRetryAfterMs({ message: '{"retryDelay": "7s"}' })).toBe(7000);
    expect(getRetryAfterMs(new Error('x'))).toBeUndefined();
  });
});
