import { APIConnectionError, APIConnectionTimeoutError, APIUserAbortError, BadRequestError } from 'openai';
import { describe, expect, it } from 'vitest';
import {
  errorFromHttp,
  extractProviderMessage,
  looksLikeContentPolicy,
  MediaGenerationError,
  toMediaError,
} from './errors';

describe('looksLikeContentPolicy', () => {
  it.each([
    'Your request was rejected as a result of our safety system.',
    'content_policy_violation',
    'moderation_blocked: blocked by moderation',
    'The prompt violates our usage policies',
    'IMAGE_SAFETY',
    'PROHIBITED_CONTENT',
    'The prompt could not be submitted. It violates our Responsible AI practices.',
  ])('detects %s', (text) => {
    expect(looksLikeContentPolicy(text)).toBe(true);
  });

  it.each(['Invalid size', 'Rate limit reached', 'API key not valid', undefined])('ignores %s', (text) => {
    expect(looksLikeContentPolicy(text)).toBe(false);
  });
});

describe('extractProviderMessage', () => {
  it('reads nested and JSON-string bodies', () => {
    expect(extractProviderMessage({ error: { message: 'm', code: 'c' } })).toBe('c: m');
    expect(extractProviderMessage('{"error":{"code":400,"message":"bad","status":"INVALID_ARGUMENT"}}')).toBe(
      'INVALID_ARGUMENT: bad',
    );
    expect(extractProviderMessage('plain')).toBe('plain');
    expect(extractProviderMessage(null)).toBeUndefined();
  });
});

describe('errorFromHttp', () => {
  it.each([
    [401, 'x', 'auth'],
    [403, 'x', 'auth'],
    [429, 'x', 'rate_limit'],
    [408, 'x', 'timeout'],
    [400, 'x', 'invalid_request'],
    [404, 'x', 'invalid_request'],
    [500, 'x', 'server'],
    [400, 'safety system', 'content_policy'],
  ] as const)('%i %s → %s', (status, msg, kind) => {
    const e = errorFromHttp(status, msg);
    expect(e.kind).toBe(kind);
    expect(e.status).toBe(status);
  });
});

describe('toMediaError', () => {
  it('passes through MediaGenerationError', () => {
    const e = new MediaGenerationError('auth');
    expect(toMediaError(e)).toBe(e);
    expect(e.message).toContain('API Key');
    expect(e.retryable).toBe(false);
  });

  it('maps aborts to cancelled AbortError', () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(toMediaError(new Error('whatever'), ctl.signal).kind).toBe('cancelled');
    const dom = new Error('aborted');
    dom.name = 'AbortError';
    const e = toMediaError(dom);
    expect(e.kind).toBe('cancelled');
    expect(e.name).toBe('AbortError');
    expect(toMediaError(new APIUserAbortError()).kind).toBe('cancelled');
  });

  it('maps OpenAI SDK errors', () => {
    expect(toMediaError(new APIConnectionTimeoutError()).kind).toBe('timeout');
    expect(toMediaError(new APIConnectionError({ message: 'down' })).kind).toBe('network');
    const bad = new BadRequestError(
      400,
      { message: 'Your request was rejected as a result of our safety system.', code: 'moderation_blocked' },
      undefined,
      new Headers(),
    );
    const e = toMediaError(bad);
    expect(e.kind).toBe('content_policy');
    expect(e.retryable).toBe(false);
  });

  it('maps genai-style ApiError with numeric status and JSON message', () => {
    const err = Object.assign(new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}'), {
      status: 429,
    });
    const e = toMediaError(err);
    expect(e.kind).toBe('rate_limit');
    expect(e.retryable).toBe(true);
    expect(e.providerMessage).toContain('Quota exceeded');
  });

  it('maps fetch failures and unknown values', () => {
    expect(toMediaError(new TypeError('fetch failed')).kind).toBe('network');
    expect(toMediaError('weird').kind).toBe('server');
  });
});
