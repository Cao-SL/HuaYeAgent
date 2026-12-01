import type { MediaProgress, ProviderConfig } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { MediaGenerationError } from './errors';
import { SoraVideoGenerator, soraSeconds, soraSize } from './sora-video';
import type { MediaGeneratorOptions } from './types';
import { bytesResponse, FAKE_MP4, fakeFetch, hang, jsonResponse, noSleep, PNG_1X1_BASE64 } from './test-helpers';

const config: ProviderConfig = { id: 'oa', name: 'OpenAI', protocol: 'openai', apiKey: 'sk-test', enabled: true };
const BASE = 'https://api.openai.com/v1';

function make(handler: Parameters<typeof fakeFetch>[0], opts: MediaGeneratorOptions = {}, cfg: Partial<ProviderConfig> = {}) {
  const f = fakeFetch(handler);
  const sleeps: number[] = [];
  const gen = new SoraVideoGenerator(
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

function sequence(statuses: Array<Record<string, unknown>>) {
  let i = 0;
  return (req: { url: string; method: string }) => {
    if (req.method === 'POST' && req.url.endsWith('/videos')) {
      return jsonResponse({ id: 'video_1', object: 'video', status: 'queued', progress: 0 });
    }
    if (req.url.endsWith('/videos/video_1/content')) return bytesResponse(FAKE_MP4, 'video/mp4');
    if (req.url.endsWith('/videos/video_1')) {
      const s = statuses[Math.min(i, statuses.length - 1)]!;
      i++;
      return jsonResponse({ id: 'video_1', ...s });
    }
    return jsonResponse({ error: { message: 'unexpected' } }, 404);
  };
}

describe('sora helpers', () => {
  it('snaps duration to 4/8/12 seconds', () => {
    expect(soraSeconds(undefined)).toBeUndefined();
    expect(soraSeconds(3)).toBe('4');
    expect(soraSeconds(7)).toBe('8');
    expect(soraSeconds(20)).toBe('12');
  });

  it('maps aspect ratio and resolution to sizes', () => {
    expect(soraSize('sora-2', { prompt: 'p' })).toBeUndefined();
    expect(soraSize('sora-2', { prompt: 'p', aspectRatio: '16:9' })).toBe('1280x720');
    expect(soraSize('sora-2', { prompt: 'p', aspectRatio: '9:16', resolution: '1080p' })).toBe('720x1280');
    expect(soraSize('sora-2-pro', { prompt: 'p', aspectRatio: '9:16', resolution: '1080p' })).toBe('1024x1792');
    expect(soraSize('sora-2-pro', { prompt: 'p', resolution: '1080p' })).toBe('1792x1024');
  });
});

describe('SoraVideoGenerator', () => {
  it('creates a job with multipart fields, polls progress, downloads content', async () => {
    const { gen, calls, sleeps } = make(
      sequence([
        { status: 'in_progress', progress: 40 },
        { status: 'in_progress', progress: 90 },
        { status: 'completed', progress: 100 },
      ]),
      { pollIntervalMs: 6000 },
    );
    const progress: MediaProgress[] = [];
    const out = await gen.generate(
      {
        prompt: '城市夜景延时',
        aspectRatio: '16:9',
        durationSeconds: 7,
        referenceImage: { mimeType: 'image/png', data: PNG_1X1_BASE64 },
      },
      (p) => progress.push(p),
      new AbortController().signal,
    );

    const create = calls[0]!;
    expect(create.url).toBe(`${BASE}/videos`);
    expect(create.method).toBe('POST');
    expect(create.headers.get('authorization')).toBe('Bearer sk-test');
    expect(create.body).toBeInstanceOf(FormData);
    const fd = create.body as FormData;
    expect(fd.get('model')).toBe('sora-2');
    expect(fd.get('prompt')).toBe('城市夜景延时');
    expect(fd.get('seconds')).toBe('8');
    expect(fd.get('size')).toBe('1280x720');
    const ref = fd.get('input_reference') as File;
    expect(ref).toBeInstanceOf(Blob);
    expect(ref.type).toBe('image/png');
    expect(Buffer.from(await ref.arrayBuffer()).toString('base64')).toBe(PNG_1X1_BASE64);

    const polls = calls.filter((c) => c.url === `${BASE}/videos/video_1`);
    expect(polls).toHaveLength(3);
    expect(polls.every((c) => c.method === 'GET' && c.headers.get('authorization') === 'Bearer sk-test')).toBe(true);
    expect(sleeps).toEqual([6000, 6000, 6000]);
    expect(calls[calls.length - 1]!.url).toBe(`${BASE}/videos/video_1/content`);

    expect(out.mimeType).toBe('video/mp4');
    expect(out.data).toEqual(FAKE_MP4);
    expect(progress).toEqual([
      { status: 'submitting' },
      { status: 'queued', progress: 0 },
      { status: 'in_progress', progress: 0.4 },
      { status: 'in_progress', progress: 0.9 },
      { status: 'downloading', progress: 1 },
      { status: 'completed', progress: 1 },
    ]);
  });

  it('honours custom baseURL, model and extra headers', async () => {
    const { gen, calls } = make(sequence([{ status: 'completed', progress: 100 }]), {}, {
      baseURL: 'https://relay.example/openai/v1/',
      extraHeaders: { 'x-relay': 'yes' },
    });
    await gen.generate(
      { prompt: 'p', model: 'sora-2-pro', aspectRatio: '9:16', resolution: '1080p' },
      () => undefined,
      new AbortController().signal,
    );
    expect(calls[0]!.url).toBe('https://relay.example/openai/v1/videos');
    expect(calls[0]!.headers.get('x-relay')).toBe('yes');
    const fd = calls[0]!.body as FormData;
    expect(fd.get('model')).toBe('sora-2-pro');
    expect(fd.get('size')).toBe('1024x1792');
    expect(fd.get('seconds')).toBeNull();
  });

  it('maps a failed job with moderation error to content_policy', async () => {
    const { gen } = make(
      sequence([{ status: 'failed', error: { code: 'moderation_blocked', message: 'Your request was blocked by our moderation system.' } }]),
    );
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe('content_policy');
    expect(err.providerMessage).toContain('moderation_blocked');
  });

  it('maps a generic failed job to server', async () => {
    const { gen } = make(sequence([{ status: 'failed', error: { code: 'internal_error', message: 'boom' } }]));
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe('server');
    expect(err.message).toContain('boom');
  });

  it.each([
    [400, { error: { message: 'Your request was rejected by the safety system.', code: 'content_policy_violation' } }, 'content_policy'],
    [400, { error: { message: "Invalid value for 'seconds'", type: 'invalid_request_error' } }, 'invalid_request'],
    [401, { error: { message: 'Incorrect API key' } }, 'auth'],
    [429, { error: { message: 'Rate limit' } }, 'rate_limit'],
    [502, { error: { message: 'Bad gateway' } }, 'server'],
  ])('maps create HTTP %i', async (status, body, kind) => {
    const { gen } = make(() => jsonResponse(body, status));
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
  });

  it('maps content download failures', async () => {
    const { gen } = make((req) => {
      if (req.method === 'POST') return jsonResponse({ id: 'video_1', status: 'completed', progress: 100 });
      return jsonResponse({ error: { message: 'gone' } }, 404);
    });
    expect((await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal))).kind).toBe(
      'invalid_request',
    );
  });

  it('stops polling and throws AbortError when cancelled', async () => {
    const ctl = new AbortController();
    let polls = 0;
    const f = fakeFetch((req) => {
      if (req.method === 'POST') return jsonResponse({ id: 'video_1', status: 'queued', progress: 0 });
      polls++;
      return jsonResponse({ id: 'video_1', status: 'in_progress', progress: 10 });
    });
    const gen = new SoraVideoGenerator(config, {
      fetch: f.fetch,
      sleep: async () => {
        if (polls === 1) ctl.abort();
      },
    });
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, ctl.signal));
    expect(err.kind).toBe('cancelled');
    expect(err.name).toBe('AbortError');
    expect(polls).toBe(1);
  });

  it('cancels an in-flight create request', async () => {
    const ctl = new AbortController();
    const { gen } = make(() => hang(), { sleep: noSleep });
    const p = gen.generate({ prompt: 'p' }, () => undefined, ctl.signal);
    setTimeout(() => ctl.abort(), 5);
    expect((await catchErr(p)).kind).toBe('cancelled');
  });

  it('times out after the configured limit', async () => {
    let clock = 0;
    const { gen } = make(sequence([{ status: 'in_progress', progress: 1 }]), {
      timeoutMs: 20_000,
      pollIntervalMs: 5_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    const err = await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal));
    expect(err.kind).toBe('timeout');
    expect(err.message).toContain('20');
  });

  it('times out via the real timer when a request hangs', async () => {
    const { gen } = make(() => hang(), { timeoutMs: 20 });
    expect((await catchErr(gen.generate({ prompt: 'p' }, () => undefined, new AbortController().signal))).kind).toBe(
      'timeout',
    );
  });
});
