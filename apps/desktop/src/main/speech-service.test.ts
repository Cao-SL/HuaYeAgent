import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaGenerationError, type Transcriber } from '@huaye/media';
import type { ProviderConfig } from '@huaye/shared';
import { Store } from '@huaye/storage';
import { initMainI18n } from './i18n';
import { SpeechService } from './speech-service';

let store: Store;
let transcribe: ReturnType<typeof vi.fn<Transcriber['transcribe']>>;
let create: ReturnType<typeof vi.fn<(config: ProviderConfig) => Transcriber>>;
let speech: SpeechService;
const audio = new Uint8Array([1, 2, 3]);

beforeEach(() => {
  store = new Store(':memory:');
  transcribe = vi.fn<Transcriber['transcribe']>(async () => ({ text: '你好' }));
  create = vi.fn((config: ProviderConfig): Transcriber => ({ providerId: config.id, listModels: () => [], transcribe }));
  speech = new SpeechService(store, create);
});
afterEach(() => {
  initMainI18n(() => 'zh-CN');
  store.close();
});

const add = (name: string, protocol: ProviderConfig['protocol'], patch: { apiKey?: string; enabled?: boolean } = {}) =>
  store.upsertProvider({ name, protocol, apiKey: 'k', enabled: true, ...patch });

describe('target', () => {
  it('没选时用第一个启用、有 key、协议支持的服务商', () => {
    expect(speech.target()).toBeNull();
    add('克劳德', 'anthropic');
    expect(speech.target()).toBeNull();
    add('停用', 'openai', { enabled: false });
    add('没 key', 'openai', { apiKey: '' });
    const g = add('谷歌', 'gemini');
    add('欧派', 'openai');
    expect(speech.target()).toMatchObject({ providerId: g.id, providerName: '谷歌' });
  });

  it('演示服务不需要 key', () => {
    const m = add('演示', 'mock', { apiKey: '' });
    expect(speech.target()).toEqual({ providerId: m.id, providerName: '演示', model: 'mock-transcribe' });
  });

  it('选了就用选的；选的停用、删除或改成不支持的协议后退回自动', () => {
    const first = add('谷歌', 'gemini');
    const chosen = add('中转', 'openai');
    store.updateSettings({ speechProviderId: chosen.id, speechModel: 'whisper-1' });
    expect(speech.target()).toEqual({ providerId: chosen.id, providerName: '中转', model: 'whisper-1' });
    store.upsertProvider({ id: chosen.id, name: '中转', protocol: 'anthropic', enabled: true });
    expect(speech.target()?.providerId).toBe(first.id);
    store.upsertProvider({ id: chosen.id, name: '中转', protocol: 'openai', enabled: false });
    expect(speech.target()?.providerId).toBe(first.id);
    store.deleteProvider(chosen.id);
    expect(speech.target()?.providerId).toBe(first.id);
  });
});

it('options 只列出能用的服务商的转写模型：启用、有 key、协议支持', () => {
  add('克劳德', 'anthropic');
  add('停用', 'gemini', { enabled: false });
  add('没 key', 'gemini', { apiKey: '' });
  const o = add('欧派', 'openai');
  expect(speech.options().map((m) => m.id)).toEqual(['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1']);
  expect(speech.options()[2]).toEqual({ id: 'whisper-1', displayName: 'Whisper', providerId: o.id, providerName: '欧派' });
});

it('手动选中的服务商后来没了 key，退回自动选择', () => {
  const g = add('谷歌', 'gemini', { apiKey: '' });
  const o = add('欧派', 'openai');
  store.updateSettings({ speechProviderId: g.id, speechModel: 'x' });
  expect(speech.target()?.providerId).toBe(o.id);
});

describe('transcribe', () => {
  it('把录音和模型交给选定的服务商', async () => {
    const o = add('欧派', 'openai');
    expect(await speech.transcribe('a', audio)).toEqual({ text: '你好' });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ id: o.id, apiKey: 'k' }));
    expect(transcribe).toHaveBeenCalledWith({ audio, mimeType: 'audio/wav', model: 'gpt-4o-mini-transcribe' }, expect.any(AbortSignal));
  });

  it('没有可用的服务时说明要去设置里加', async () => {
    await expect(speech.transcribe('a', audio)).rejects.toThrow('没有可用的语音转写服务');
    initMainI18n(() => 'en-US');
    await expect(speech.transcribe('a', audio)).rejects.toThrow('No speech-to-text service');
  });

  it('只取消指定的那一次；结束后再取消什么也不做', async () => {
    add('欧派', 'openai');
    const signals: AbortSignal[] = [];
    transcribe.mockImplementation(
      (_req, signal) =>
        new Promise((resolve, reject) => {
          signals.push(signal);
          signal.addEventListener('abort', () => reject(new MediaGenerationError('cancelled')));
          if (signals.length === 2) setTimeout(() => resolve({ text: '第二段' }), 5);
        }),
    );
    const a = speech.transcribe('a', audio);
    const b = speech.transcribe('b', audio);
    speech.cancel('a');
    await expect(a).rejects.toThrow('已取消转写');
    expect(await b).toEqual({ text: '第二段' });
    speech.cancel('b');
    speech.cancel('没有这一次');
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
  });

  it.each([
    [new MediaGenerationError('auth', undefined, { status: 401 }), '「欧派」的 API Key 无效'],
    [new MediaGenerationError('rate_limit'), '「欧派」请求过于频繁'],
    [new MediaGenerationError('content_policy'), '安全策略'],
    [new MediaGenerationError('network'), '连接不上「欧派」'],
    [new MediaGenerationError('timeout'), '没有及时响应'],
    [new MediaGenerationError('invalid_request', undefined, { status: 404, providerMessage: 'model not found' }), /gpt-4o-mini-transcribe.*model not found/],
    [new MediaGenerationError('server', undefined, { status: 502 }), 'HTTP 502'],
    [new MediaGenerationError('server', '服务商没有返回转写结果'), '没有转写结果'],
  ])('失败时按种类给出原因 %#', async (err, text) => {
    add('欧派', 'openai');
    transcribe.mockRejectedValueOnce(err);
    await expect(speech.transcribe('a', audio)).rejects.toThrow(text);
  });
});
