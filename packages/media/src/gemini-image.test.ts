import type { ProviderConfig } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { MediaGenerationError } from './errors';
import { splitGeminiBaseUrl } from './gemini-client';
import { GeminiImageGenerator } from './gemini-image';
import { fakeFetch, hang, jsonResponse, PNG_1X1_BASE64 } from './test-helpers';

const config: ProviderConfig = {
  id: 'gm',
  name: 'Gemini',
  protocol: 'gemini',
  apiKey: 'g-key',
  enabled: true,
};

const signal = () => new AbortController().signal;
const IMAGEN = 'imagen-4.0-generate-001';

function make(handler: Parameters<typeof fakeFetch>[0], cfg: Partial<ProviderConfig> = {}) {
  const f = fakeFetch(handler);
  return { gen: new GeminiImageGenerator({ ...config, ...cfg }, { fetch: f.fetch }), calls: f.calls };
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

describe('splitGeminiBaseUrl', () => {
  it('splits a trailing api version', () => {
    expect(splitGeminiBaseUrl('https://proxy.example/v1beta/')).toEqual({
      baseUrl: 'https://proxy.example',
      apiVersion: 'v1beta',
    });
    expect(splitGeminiBaseUrl('https://proxy.example/gemini')).toEqual({ baseUrl: 'https://proxy.example/gemini' });
    expect(splitGeminiBaseUrl(undefined)).toEqual({});
  });
});

describe('GeminiImageGenerator · Imagen', () => {
  it('builds a :predict request and decodes predictions', async () => {
    const { gen, calls } = make(() =>
      jsonResponse({ predictions: [{ bytesBase64Encoded: PNG_1X1_BASE64, mimeType: 'image/png' }] }),
    );
    const out = await gen.generate({ prompt: '山水画', model: 'imagen-4.0-generate-001', n: 2, aspectRatio: '16:9' }, signal());

    expect(calls).toHaveLength(1);
    const req = calls[0]!;
    expect(req.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict');
    expect(req.method).toBe('POST');
    expect(req.headers.get('x-goog-api-key')).toBe('g-key');
    expect(req.body).toMatchObject({
      instances: [{ prompt: '山水画' }],
      parameters: { sampleCount: 2, aspectRatio: '16:9', includeRaiReason: true },
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.mimeType).toBe('image/png');
    expect(Buffer.from(out[0]!.data).toString('base64')).toBe(PNG_1X1_BASE64);
  });

  it('derives aspect ratio from size and honours a custom baseURL with version', async () => {
    const { gen, calls } = make(
      () => jsonResponse({ predictions: [{ bytesBase64Encoded: PNG_1X1_BASE64 }] }),
      { baseURL: 'https://proxy.example/v1beta', extraHeaders: { 'x-extra': '1' } },
    );
    await gen.generate({ prompt: 'p', size: '1024x1536', model: 'imagen-4.0-fast-generate-001' }, signal());
    expect(calls[0]!.url).toBe('https://proxy.example/v1beta/models/imagen-4.0-fast-generate-001:predict');
    expect(calls[0]!.headers.get('x-extra')).toBe('1');
    expect(calls[0]!.body).toMatchObject({ parameters: { aspectRatio: '3:4' } });
  });

  it('treats RAI-filtered results as content_policy', async () => {
    const { gen } = make(() =>
      jsonResponse({ predictions: [{ raiFilteredReason: 'Your current safety filter threshold prohibited...' }] }),
    );
    const err = await catchErr(gen.generate({ prompt: 'p', model: IMAGEN }, signal()));
    expect(err.kind).toBe('content_policy');
    expect(err.providerMessage).toContain('safety filter');
  });

  it('treats an empty prediction list as content_policy', async () => {
    const { gen } = make(() => jsonResponse({}));
    expect((await catchErr(gen.generate({ prompt: 'p', model: IMAGEN }, signal()))).kind).toBe('content_policy');
  });

  it('rejects reference images for Imagen', async () => {
    const { gen, calls } = make(() => jsonResponse({}));
    const err = await catchErr(
      gen.generate({ prompt: 'p', model: IMAGEN, referenceImages: [{ mimeType: 'image/png', data: PNG_1X1_BASE64 }] }, signal()),
    );
    expect(err.kind).toBe('invalid_request');
    expect(calls).toHaveLength(0);
  });

  it.each([
    [400, { error: { code: 400, message: 'Request contains an invalid argument.', status: 'INVALID_ARGUMENT' } }, 'invalid_request'],
    [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 'invalid_request'],
    [403, { error: { code: 403, message: 'Permission denied', status: 'PERMISSION_DENIED' } }, 'auth'],
    [429, { error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, 'rate_limit'],
    [503, { error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }, 'server'],
    [
      400,
      { error: { code: 400, message: 'The prompt could not be submitted. It violates our Responsible AI practices.' } },
      'content_policy',
    ],
  ])('maps HTTP %i to expected kind', async (status, body, kind) => {
    const { gen } = make(() => jsonResponse(body, status));
    const err = await catchErr(gen.generate({ prompt: 'p', model: IMAGEN }, signal()));
    expect(err.kind).toBe(kind);
    expect(err.status).toBe(status);
  });

  it('cancels an in-flight request', async () => {
    const ctl = new AbortController();
    const { gen } = make(() => hang());
    const p = gen.generate({ prompt: 'p', model: IMAGEN }, ctl.signal);
    setTimeout(() => ctl.abort(), 5);
    expect((await catchErr(p)).kind).toBe('cancelled');
  });
});

describe('GeminiImageGenerator · native image output', () => {
  const model = 'gemini-2.5-flash-image';

  it('sends reference images + prompt with IMAGE modality and reads inlineData', async () => {
    const { gen, calls } = make(() =>
      jsonResponse({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text: '这是你要的图' }, { inlineData: { mimeType: 'image/png', data: PNG_1X1_BASE64 } }],
            },
            finishReason: 'STOP',
          },
        ],
      }),
    );
    const out = await gen.generate(
      {
        prompt: '把背景换成海边',
        model,
        aspectRatio: '4:3',
        referenceImages: [{ mimeType: 'image/jpeg', data: PNG_1X1_BASE64 }],
      },
      signal(),
    );
    const req = calls[0]!;
    // @google/genai 3.x 默认 v1，旧版本为 v1beta，两者都接受
    expect(req.url).toMatch(
      /^https:\/\/generativelanguage\.googleapis\.com\/v1(beta)?\/models\/gemini-2\.5-flash-image:generateContent$/,
    );
    expect(req.body).toMatchObject({
      contents: [
        {
          role: 'user',
          parts: [{ inlineData: { mimeType: 'image/jpeg', data: PNG_1X1_BASE64 } }, { text: '把背景换成海边' }],
        },
      ],
      generationConfig: { responseModalities: ['IMAGE', 'TEXT'], imageConfig: { aspectRatio: '4:3' } },
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.mimeType).toBe('image/png');
    expect(out[0]!.revisedPrompt).toBe('这是你要的图');
  });

  it('fans out n requests', async () => {
    const { gen, calls } = make(() =>
      jsonResponse({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_1X1_BASE64 } }] } }] }),
    );
    const out = await gen.generate({ prompt: 'p', model, n: 3 }, signal());
    expect(calls).toHaveLength(3);
    expect(out).toHaveLength(3);
  });

  it('maps promptFeedback.blockReason to content_policy', async () => {
    const { gen } = make(() => jsonResponse({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }));
    const err = await catchErr(gen.generate({ prompt: 'p', model }, signal()));
    expect(err.kind).toBe('content_policy');
    expect(err.providerMessage).toContain('PROHIBITED_CONTENT');
  });

  it('maps IMAGE_SAFETY finish reason to content_policy', async () => {
    const { gen } = make(() => jsonResponse({ candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] }));
    expect((await catchErr(gen.generate({ prompt: 'p', model }, signal()))).kind).toBe('content_policy');
  });

  it('reports text-only answers as invalid_request with the model text', async () => {
    const { gen } = make(() =>
      jsonResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'I can only describe it.' }] } }] }),
    );
    const err = await catchErr(gen.generate({ prompt: 'p', model }, signal()));
    expect(err.kind).toBe('invalid_request');
    expect(err.message).toContain('I can only describe it.');
  });
});
