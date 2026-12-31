import type { ProviderConfig } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { MediaGenerationError } from './errors';
import { TRANSCRIBE_PROMPT } from './gemini-transcribe';
import { createTranscriber, defaultSpeechModel, GeminiTranscriber, listSpeechModels, MOCK_TRANSCRIPT, MockTranscriber, OpenAITranscriber, SPEECH_MODELS } from './index';
import { fakeFetch, hang, jsonResponse, noSleep } from './test-helpers';

const cfg = (protocol: ProviderConfig['protocol'], patch: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: `p-${protocol}`,
  name: protocol,
  protocol,
  apiKey: 'k',
  enabled: true,
  ...patch,
});
// 前后留了别的字节：要发的只是这个视图里的内容，不能把整块底层内存发出去
const audio = new Uint8Array([9, 9, 1, 2, 3, 4, 9]).subarray(2, 6);
const req = { audio, mimeType: 'audio/wav' };
const signal = () => new AbortController().signal;

function make(protocol: 'openai' | 'gemini', handler: Parameters<typeof fakeFetch>[0], patch: Partial<ProviderConfig> = {}) {
  const f = fakeFetch(handler);
  return { tr: createTranscriber(cfg(protocol, patch), { fetch: f.fetch, maxRetries: 0 })!, calls: f.calls };
}

async function catchErr(p: Promise<unknown>): Promise<MediaGenerationError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(MediaGenerationError);
    return e as MediaGenerationError;
  }
  throw new Error('expected rejection');
}

const gemini = (parts: unknown[] | undefined, finishReason?: string) => ({ candidates: [{ content: { role: 'model', parts }, finishReason }] });
const okBody = { openai: { text: ' 你好。\n' }, gemini: gemini([{ text: ' 你好。\n' }], 'STOP') };

describe('转写模型登记表与工厂', () => {
  it('按协议创建，不支持的协议返回 null', () => {
    expect(createTranscriber(cfg('openai'))).toBeInstanceOf(OpenAITranscriber);
    expect(createTranscriber(cfg('gemini'))).toBeInstanceOf(GeminiTranscriber);
    expect(createTranscriber(cfg('mock'))).toBeInstanceOf(MockTranscriber);
    expect(createTranscriber(cfg('anthropic'))).toBeNull();
    expect(createTranscriber(cfg('gemini'))!.providerId).toBe('p-gemini');
    expect(createTranscriber(cfg('openai'))!.listModels()).toEqual(listSpeechModels('openai'));
  });

  it('第一项是默认模型，同一协议下 id 不重复', () => {
    expect(listSpeechModels('openai').map((m) => m.id)).toEqual(['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1']);
    for (const p of ['openai', 'gemini', 'mock'] as const) expect(defaultSpeechModel(p)).toBe(listSpeechModels(p)[0]!.id);
    expect(listSpeechModels('anthropic')).toEqual([]);
    expect(defaultSpeechModel('anthropic')).toBeUndefined();
    expect(new Set(SPEECH_MODELS.map((m) => `${m.protocol}/${m.id}`)).size).toBe(SPEECH_MODELS.length);
  });
});

describe('OpenAITranscriber', () => {
  it('以 multipart 发送录音，只取文字', async () => {
    const { tr, calls } = make('openai', () => jsonResponse(okBody.openai), { baseURL: 'https://proxy.example/v1' });
    expect(await tr.transcribe(req, signal())).toEqual({ text: '你好。' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://proxy.example/v1/audio/transcriptions');
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer k');
    const form = calls[0]!.body as FormData;
    expect(form.get('model')).toBe('gpt-4o-mini-transcribe');
    expect(form.get('response_format')).toBe('json');
    const file = form.get('file') as File;
    expect(file.name).toBe('speech.wav');
    expect(file.type).toBe('audio/wav');
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3, 4]);
  });

  it('用指定的模型', async () => {
    const { tr, calls } = make('openai', () => jsonResponse(okBody.openai));
    await tr.transcribe({ ...req, model: 'whisper-1' }, signal());
    expect((calls[0]!.body as FormData).get('model')).toBe('whisper-1');
  });

  it('空文字是正常结果；没有 text 或返回网页时报错', async () => {
    expect(await make('openai', () => jsonResponse({ text: ' ' })).tr.transcribe(req, signal())).toEqual({ text: '' });
    expect((await catchErr(make('openai', () => jsonResponse({})).tr.transcribe(req, signal()))).kind).toBe('server');
    const page = () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
    expect((await catchErr(make('openai', page).tr.transcribe(req, signal()))).kind).toBe('server');
  });
});

describe('GeminiTranscriber', () => {
  it('把录音作为内联数据和指令一起发，跳过思考内容', async () => {
    const { tr, calls } = make('gemini', () => jsonResponse(gemini([{ text: '想一想', thought: true }, { text: ' 你好，' }, { text: '世界。\n' }], 'STOP')));
    expect(await tr.transcribe(req, signal())).toEqual({ text: '你好，世界。' });
    // 版本号由 SDK 决定（3.x 默认 v1，旧版本是 v1beta），两者都接受
    expect(calls[0]!.url).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1(beta)?\/models\/gemini-3-flash-preview:generateContent$/);
    expect(calls[0]!.headers.get('x-goog-api-key')).toBe('k');
    expect(calls[0]!.body).toMatchObject({
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: Buffer.from([1, 2, 3, 4]).toString('base64') } }, { text: TRANSCRIBE_PROMPT }] }],
    });
  });

  it('用指定的模型', async () => {
    const { tr, calls } = make('gemini', () => jsonResponse(okBody.gemini));
    await tr.transcribe({ ...req, model: 'gemini-2.5-pro' }, signal());
    expect(calls[0]!.url).toContain('/models/gemini-2.5-pro:generateContent');
  });

  it.each([[undefined], [[]], [[{ text: ' \n' }]]])('正常结束但没有文字时返回空串 %j', async (parts) => {
    expect(await make('gemini', () => jsonResponse(gemini(parts, 'STOP'))).tr.transcribe(req, signal())).toEqual({ text: '' });
  });

  it.each([
    [{ promptFeedback: { blockReason: 'SAFETY' } }, 'content_policy'],
    [gemini(undefined, 'PROHIBITED_CONTENT'), 'content_policy'],
    [gemini(undefined, 'MAX_TOKENS'), 'server'],
    [{}, 'server'],
  ])('被拦截或异常结束时报错 %j', async (body, kind) => {
    expect((await catchErr(make('gemini', () => jsonResponse(body)).tr.transcribe(req, signal()))).kind).toBe(kind);
  });
});

describe.each(['openai', 'gemini'] as const)('%s 的错误与取消', (protocol) => {
  it('空录音不发请求', async () => {
    const { tr, calls } = make(protocol, () => jsonResponse(okBody[protocol]));
    expect((await catchErr(tr.transcribe({ ...req, audio: new Uint8Array() }, signal()))).kind).toBe('invalid_request');
    expect(calls).toHaveLength(0);
  });

  it.each([
    [400, 'invalid_request'],
    [401, 'auth'],
    [404, 'invalid_request'],
    [429, 'rate_limit'],
    [500, 'server'],
  ])('HTTP %i → %s', async (status, kind) => {
    const { tr } = make(protocol, () => jsonResponse({ error: { message: 'oops', code: status } }, status));
    const err = await catchErr(tr.transcribe(req, signal()));
    expect(err).toMatchObject({ kind, status });
    expect(err.providerMessage).toContain('oops');
  });

  it('网络失败', async () => {
    const { tr } = make(protocol, () => {
      throw new TypeError('fetch failed');
    });
    expect((await catchErr(tr.transcribe(req, signal()))).kind).toBe('network');
  });

  it('进行中取消；已经取消的不发请求', async () => {
    const ctl = new AbortController();
    const { tr, calls } = make(protocol, () => hang());
    const p = catchErr(tr.transcribe(req, ctl.signal));
    setTimeout(() => ctl.abort(), 5);
    expect((await p).kind).toBe('cancelled');
    const sent = calls.length;
    expect((await catchErr(tr.transcribe(req, ctl.signal))).kind).toBe('cancelled');
    expect(calls).toHaveLength(sent);
  });
});

describe('MockTranscriber', () => {
  it('返回固定的文字，可以中途取消，空录音报错', async () => {
    const mock = new MockTranscriber('m', { sleep: noSleep });
    expect(await mock.transcribe(req, signal())).toEqual({ text: MOCK_TRANSCRIPT });
    expect((await catchErr(mock.transcribe({ ...req, audio: new Uint8Array() }, signal()))).kind).toBe('invalid_request');
    const ctl = new AbortController();
    const p = catchErr(new MockTranscriber('m').transcribe(req, ctl.signal));
    ctl.abort();
    expect((await p).kind).toBe('cancelled');
  });
});
