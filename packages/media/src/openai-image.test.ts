import type { ProviderConfig } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { MediaGenerationError } from './errors';
import { OpenAIImageGenerator } from './openai-image';
import { bytesResponse, fakeFetch, hang, jsonResponse, PNG_1X1_BASE64 } from './test-helpers';

const config: ProviderConfig = {
  id: 'oa',
  name: 'OpenAI',
  protocol: 'openai',
  apiKey: 'sk-test',
  baseURL: 'https://proxy.example/v1',
  enabled: true,
};

const signal = () => new AbortController().signal;

function make(handler: Parameters<typeof fakeFetch>[0]) {
  const f = fakeFetch(handler);
  return { gen: new OpenAIImageGenerator(config, { fetch: f.fetch, maxRetries: 0 }), calls: f.calls };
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

describe('OpenAIImageGenerator', () => {
  it('gpt-image-1: builds generation request and decodes b64_json', async () => {
    const { gen, calls } = make(() => jsonResponse({ data: [{ b64_json: PNG_1X1_BASE64 }], output_format: 'png' }));
    const out = await gen.generate({ prompt: '一只猫', n: 2, size: '1536x1024', quality: 'high' }, signal());

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://proxy.example/v1/images/generations');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer sk-test');
    expect(calls[0]!.body).toEqual({ model: 'gpt-image-1', prompt: '一只猫', n: 2, size: '1536x1024', quality: 'high' });
    expect(out).toHaveLength(1);
    expect(out[0]!.mimeType).toBe('image/png');
    expect(Buffer.from(out[0]!.data).toString('base64')).toBe(PNG_1X1_BASE64);
  });

  it('maps aspectRatio to a gpt-image size when size is absent', async () => {
    const { gen, calls } = make(() => jsonResponse({ data: [{ b64_json: PNG_1X1_BASE64 }] }));
    await gen.generate({ prompt: 'p', aspectRatio: '9:16' }, signal());
    expect(calls[0]!.body).toMatchObject({ size: '1024x1536' });
    expect(calls[0]!.body).not.toHaveProperty('response_format');
  });

  it('dall-e-3: maps size/quality, requests b64_json and fans out n', async () => {
    const { gen, calls } = make(() =>
      jsonResponse({ data: [{ b64_json: PNG_1X1_BASE64, revised_prompt: 'a cute cat' }] }),
    );
    const out = await gen.generate(
      { prompt: 'cat', model: 'dall-e-3', size: '1536x1024', quality: 'high', n: 2 },
      signal(),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]!.body).toEqual({
      model: 'dall-e-3',
      prompt: 'cat',
      n: 1,
      size: '1792x1024',
      quality: 'hd',
      response_format: 'b64_json',
    });
    expect(out).toHaveLength(2);
    expect(out[0]!.revisedPrompt).toBe('a cute cat');
  });

  it('uses images.edit (multipart) when reference images are given', async () => {
    const { gen, calls } = make(() => jsonResponse({ data: [{ b64_json: PNG_1X1_BASE64 }] }));
    await gen.generate(
      {
        prompt: '换成夜景',
        referenceImages: [
          { mimeType: 'image/png', data: PNG_1X1_BASE64 },
          { mimeType: 'image/jpeg', data: `data:image/png;base64,${PNG_1X1_BASE64}` },
        ],
        quality: 'low',
      },
      signal(),
    );
    expect(calls[0]!.url).toBe('https://proxy.example/v1/images/edits');
    const form = calls[0]!.body;
    expect(form).toBeInstanceOf(FormData);
    const fd = form as FormData;
    expect(fd.get('model')).toBe('gpt-image-1');
    expect(fd.get('prompt')).toBe('换成夜景');
    expect(fd.get('quality')).toBe('low');
    const files = [...fd.entries()].filter(([, v]) => v instanceof Blob);
    expect(files).toHaveLength(2);
    const first = files[0]![1] as File;
    expect(first.name).toBe('reference-1.png');
    expect(Buffer.from(await first.arrayBuffer()).toString('base64')).toBe(PNG_1X1_BASE64);
  });

  it('rejects reference images for dall-e-3 without calling the API', async () => {
    const { gen, calls } = make(() => jsonResponse({}));
    const err = await catchErr(
      gen.generate(
        { prompt: 'p', model: 'dall-e-3', referenceImages: [{ mimeType: 'image/png', data: PNG_1X1_BASE64 }] },
        signal(),
      ),
    );
    expect(err.kind).toBe('invalid_request');
    expect(calls).toHaveLength(0);
  });

  it('downloads url results from compatible services', async () => {
    const png = Buffer.from(PNG_1X1_BASE64, 'base64');
    const { gen, calls } = make((req) =>
      req.url.endsWith('/images/generations')
        ? jsonResponse({ data: [{ url: 'https://cdn.example/img.png' }] })
        : bytesResponse(png, 'image/png'),
    );
    const out = await gen.generate({ prompt: 'p' }, signal());
    expect(calls[1]!.url).toBe('https://cdn.example/img.png');
    expect(out[0]!.data).toEqual(new Uint8Array(png));
  });

  it('throws server error when no image data is returned', async () => {
    const { gen } = make(() => jsonResponse({ data: [] }));
    expect((await catchErr(gen.generate({ prompt: 'p' }, signal()))).kind).toBe('server');
  });

  it('rejects empty prompt', async () => {
    const { gen } = make(() => jsonResponse({}));
    expect((await catchErr(gen.generate({ prompt: '  ' }, signal()))).kind).toBe('invalid_request');
  });

  it.each([
    [
      400,
      {
        error: {
          message: 'Your request was rejected as a result of our safety system.',
          type: 'image_generation_user_error',
          code: 'moderation_blocked',
        },
      },
      'content_policy',
    ],
    [400, { error: { message: 'bad', code: 'content_policy_violation' } }, 'content_policy'],
    [400, { error: { message: 'Invalid size', type: 'invalid_request_error' } }, 'invalid_request'],
    [401, { error: { message: 'Incorrect API key provided' } }, 'auth'],
    [429, { error: { message: 'Rate limit reached' } }, 'rate_limit'],
    [500, { error: { message: 'internal' } }, 'server'],
  ])('maps HTTP %i to %s', async (status, body, kind) => {
    const { gen } = make(() => jsonResponse(body, status));
    const err = await catchErr(gen.generate({ prompt: 'p' }, signal()));
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
    expect(err.message).toMatch(/[一-龥]/);
  });

  it('maps network failure', async () => {
    const { gen } = make(() => {
      throw new TypeError('fetch failed');
    });
    expect((await catchErr(gen.generate({ prompt: 'p' }, signal()))).kind).toBe('network');
  });

  it('cancels an in-flight request', async () => {
    const ctl = new AbortController();
    const { gen } = make(() => hang());
    const p = gen.generate({ prompt: 'p' }, ctl.signal);
    setTimeout(() => ctl.abort(), 5);
    const err = await catchErr(p);
    expect(err.kind).toBe('cancelled');
    expect(err.name).toBe('AbortError');
  });

  it('does not call the API when already aborted', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const { gen, calls } = make(() => jsonResponse({}));
    expect((await catchErr(gen.generate({ prompt: 'p' }, ctl.signal))).kind).toBe('cancelled');
    expect(calls).toHaveLength(0);
  });
});
