import type { MediaProgress, ProviderConfig } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { MediaGenerationError } from './errors';
import { GeminiVideoGenerator } from './gemini-video';
import type { MediaGeneratorOptions } from './types';
import { bytesResponse, FAKE_MP4, fakeFetch, hang, jsonResponse, noSleep, PNG_1X1_BASE64 } from './test-helpers';

const config: ProviderConfig = { id: 'gm', name: 'Gemini', protocol: 'gemini', apiKey: 'g-key', enabled: true };
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OP = 'models/veo-3.0-generate-001/operations/op123';
const VIDEO_URI = `${BASE}/files/abc:download?alt=media`;

function doneOp(response: unknown) {
  return { name: OP, done: true, response };
}

function samples(uri = VIDEO_URI) {
  return {
    '@type': 'type.googleapis.com/google.ai.generativelanguage.v1beta.PredictLongRunningResponse',
    generateVideoResponse: { generatedSamples: [{ video: { uri } }] },
  };
}

function make(handler: Parameters<typeof fakeFetch>[0], opts: MediaGeneratorOptions = {}, cfg: Partial<ProviderConfig> = {}) {
  const f = fakeFetch(handler);
  const sleeps: number[] = [];
  const gen = new GeminiVideoGenerator(
    { ...config, ...cfg },
    {
      fetch: f.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      ...opts,
    },
  );
  return { gen, calls: f.calls, sleeps };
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

/** 提交 → 轮询 pendingPolls 次 → 完成 → 下载 */
function happyHandler(pendingPolls: number, finalResponse: unknown = samples()) {
  let polls = 0;
  return (req: { url: string }) => {
    if (req.url.endsWith(':predictLongRunning')) return jsonResponse({ name: OP });
    if (req.url === `${BASE}/${OP}`) {
      polls++;
      return polls <= pendingPolls
        ? jsonResponse({ name: OP, metadata: { progressPercent: polls * 30 } })
        : jsonResponse(doneOp(finalResponse));
    }
    if (req.url === VIDEO_URI) return bytesResponse(FAKE_MP4, 'video/mp4');
    return jsonResponse({ error: { message: 'unexpected' } }, 404);
  };
}

describe('GeminiVideoGenerator', () => {
  it('submits, polls with the configured interval, downloads with the API key', async () => {
    const { gen, calls, sleeps } = make(happyHandler(2), { pollIntervalMs: 7000 });
    const progress: MediaProgress[] = [];
    const out = await gen.generate(
      {
        prompt: '海浪拍打礁石',
        aspectRatio: '9:16',
        durationSeconds: 8,
        resolution: '720p',
        referenceImage: { mimeType: 'image/png', data: PNG_1X1_BASE64 },
      },
      (p) => progress.push(p),
      new AbortController().signal,
    );

    const submit = calls[0]!;
    expect(submit.url).toBe(`${BASE}/models/veo-3.0-generate-001:predictLongRunning`);
    expect(submit.method).toBe('POST');
    expect(submit.headers.get('x-goog-api-key')).toBe('g-key');
    expect(submit.body).toEqual({
      instances: [{ prompt: '海浪拍打礁石', image: { bytesBase64Encoded: PNG_1X1_BASE64, mimeType: 'image/png' } }],
      parameters: { sampleCount: 1, aspectRatio: '9:16', durationSeconds: 8, resolution: '720p' },
    });
    expect(calls.filter((c) => c.url === `${BASE}/${OP}`)).toHaveLength(3);
    expect(calls.filter((c) => c.url === `${BASE}/${OP}`).every((c) => c.method === 'GET')).toBe(true);
    expect(sleeps).toEqual([7000, 7000, 7000]);

    const download = calls[calls.length - 1]!;
    expect(download.url).toBe(VIDEO_URI);
    expect(download.headers.get('x-goog-api-key')).toBe('g-key');

    expect(out.mimeType).toBe('video/mp4');
    expect(out.data).toEqual(FAKE_MP4);
    expect(progress.map((p) => p.status)).toEqual([
      'submitting',
      'queued',
      'in_progress',
      'in_progress',
      'downloading',
      'completed',
    ]);
    expect(progress[2]!.progress).toBeCloseTo(0.3);
    expect(progress[3]!.progress).toBeCloseTo(0.6);
  });

  it('uses a configured baseURL and strips the version suffix', async () => {
    const { gen, calls } = make(
      (req) =>
        req.url.endsWith(':predictLongRunning')
          ? jsonResponse(doneOp(samples('https://proxy.example/v1beta/files/x:download?alt=media')))
          : bytesResponse(FAKE_MP4, 'video/mp4'),
      {},
      { baseURL: 'https://proxy.example/v1beta/' },
    );
    await gen.generate({ prompt: 'p', model: 'veo-3.0-fast-generate-001' }, () => undefined, new AbortController().signal);
    expect(calls[0]!.url).toBe('https://proxy.example/v1beta/models/veo-3.0-fast-generate-001:predictLongRunning');
    expect(calls[1]!.headers.get('x-goog-api-key')).toBe('g-key');
  });

  it('does not leak the API key to foreign download hosts', async () => {
    const { gen, calls } = make(
      (req) =>
        req.url.endsWith(':predictLongRunning')
          ? jsonResponse(doneOp(samples('https://cdn.other.example/v.mp4')))
          : bytesResponse(FAKE_MP4, 'application/octet-stream'),
    );
    const out = await gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal);
    expect(calls[1]!.headers.get('x-goog-api-key')).toBeNull();
    expect(out.mimeType).toBe('video/mp4');
  });

  it('accepts inline video bytes without downloading', async () => {
    const b64 = Buffer.from(FAKE_MP4).toString('base64');
    const { gen, calls } = make(() =>
      jsonResponse(doneOp({ generateVideoResponse: { generatedSamples: [{ video: { bytesBase64Encoded: b64 } }] } })),
    );
    const out = await gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal);
    expect(calls).toHaveLength(1);
    expect(out.data).toEqual(FAKE_MP4);
  });

  it('maps RAI-filtered results to content_policy', async () => {
    const { gen } = make(() =>
      jsonResponse(
        doneOp({
          generateVideoResponse: {
            raiMediaFilteredCount: 1,
            raiMediaFilteredReasons: ["We encountered an issue with the audio for your prompt."],
          },
        }),
      ),
    );
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe('content_policy');
    expect(err.providerMessage).toContain('audio');
  });

  it('maps an operation error mentioning usage guidelines to content_policy', async () => {
    const { gen } = make(() =>
      jsonResponse({ name: OP, done: true, error: { code: 3, message: 'The prompt violates our usage guidelines.' } }),
    );
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe('content_policy');
  });

  it('maps other operation errors by rpc code', async () => {
    const { gen } = make(() => jsonResponse({ name: OP, done: true, error: { code: 13, message: 'Internal error' } }));
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe('server');
  });

  it.each([
    [400, 'invalid_request'],
    [403, 'auth'],
    [429, 'rate_limit'],
    [500, 'server'],
  ])('maps submit HTTP %i to %s', async (status, kind) => {
    const { gen } = make(() => jsonResponse({ error: { code: status, message: 'nope' } }, status));
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
  });

  it('maps download failures', async () => {
    const { gen } = make((req) =>
      req.url.endsWith(':predictLongRunning')
        ? jsonResponse(doneOp(samples()))
        : jsonResponse({ error: { message: 'Permission denied' } }, 403),
    );
    expect((await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal))).kind).toBe(
      'auth',
    );
  });

  it('stops polling and throws AbortError when cancelled', async () => {
    const ctl = new AbortController();
    let polls = 0;
    const f = fakeFetch((req) => {
      if (req.url.endsWith(':predictLongRunning')) return jsonResponse({ name: OP });
      polls++;
      return jsonResponse({ name: OP });
    });
    const gen = new GeminiVideoGenerator(config, {
      fetch: f.fetch,
      sleep: async () => {
        if (polls === 2) ctl.abort();
      },
    });
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, ctl.signal));
    expect(err.kind).toBe('cancelled');
    expect(err.name).toBe('AbortError');
    expect(polls).toBe(2);
  });

  it('cancels an in-flight poll request', async () => {
    const ctl = new AbortController();
    const { gen } = make((req) => (req.url.endsWith(':predictLongRunning') ? jsonResponse({ name: OP }) : hang()), {
      sleep: noSleep,
    });
    const p = gen.generate({ prompt: 'p' }, () => undefined, ctl.signal);
    setTimeout(() => ctl.abort(), 5);
    expect((await catchErr(p)).kind).toBe('cancelled');
  });

  it('times out when the operation never finishes', async () => {
    let clock = 0;
    const { gen, calls } = make(() => jsonResponse({ name: OP }), {
      timeoutMs: 30_000,
      pollIntervalMs: 10_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe('timeout');
    expect(calls.length).toBe(3); // 提交 + 2 次轮询，第 3 次 sleep 后超时
  });
});
