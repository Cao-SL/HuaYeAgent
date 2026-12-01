/**
 * 真实 API 冒烟测试（pnpm test:live，CI 不跑）。缺少对应环境变量时跳过。
 * - OPENAI_API_KEY（可选 OPENAI_BASE_URL）：gpt-image-1 出图
 * - GEMINI_API_KEY（可选 GEMINI_BASE_URL）：gemini-2.5-flash-image 出图
 * - MEDIA_LIVE_VIDEO=1 时额外跑视频（耗时且计费）：Sora 用 OPENAI_API_KEY，Veo 用 GEMINI_API_KEY
 */
import type { ProviderConfig } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { createImageGenerator, createVideoGenerator } from './index';

const openaiKey = process.env.OPENAI_API_KEY;
const geminiKey = process.env.GEMINI_API_KEY;
const video = process.env.MEDIA_LIVE_VIDEO === '1';

function cfg(protocol: 'openai' | 'gemini', apiKey: string, baseURL?: string): ProviderConfig {
  return { id: `live-${protocol}`, name: protocol, protocol, apiKey, baseURL, enabled: true };
}

describe.skipIf(!openaiKey)('live · OpenAI', () => {
  it('gpt-image-1 generates an image', async () => {
    const gen = createImageGenerator(cfg('openai', openaiKey!, process.env.OPENAI_BASE_URL))!;
    const out = await gen.generate({ prompt: 'a small red cube on white background', quality: 'low' }, AbortSignal.timeout(120_000));
    expect(out[0]!.mimeType).toMatch(/^image\//);
    expect(out[0]!.data.length).toBeGreaterThan(1000);
  });

  it.skipIf(!video)('sora-2 generates a video', { timeout: 11 * 60_000 }, async () => {
    const gen = createVideoGenerator(cfg('openai', openaiKey!, process.env.OPENAI_BASE_URL))!;
    const out = await gen.generate({ prompt: 'a paper boat floating on a calm lake', durationSeconds: 4 }, () => undefined, new AbortController().signal);
    expect(out.mimeType).toMatch(/^video\//);
  });
});

describe.skipIf(!geminiKey)('live · Gemini', () => {
  it('gemini-2.5-flash-image generates an image', async () => {
    const gen = createImageGenerator(cfg('gemini', geminiKey!, process.env.GEMINI_BASE_URL))!;
    const out = await gen.generate({ prompt: 'a small red cube on white background', model: 'gemini-2.5-flash-image' }, AbortSignal.timeout(120_000));
    expect(out[0]!.mimeType).toMatch(/^image\//);
  });

  it.skipIf(!video)('veo generates a video', { timeout: 11 * 60_000 }, async () => {
    const gen = createVideoGenerator(cfg('gemini', geminiKey!, process.env.GEMINI_BASE_URL))!;
    const out = await gen.generate({ prompt: 'a paper boat floating on a calm lake' }, () => undefined, new AbortController().signal);
    expect(out.mimeType).toMatch(/^video\//);
  });
});
