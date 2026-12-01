import type { GeneratedMedia, ImageGenRequest, ProviderConfig } from '@huaye/shared';
import OpenAI, { toFile } from 'openai';
import type { ImageEditParamsNonStreaming, ImageGenerateParamsNonStreaming } from 'openai/resources/images';
import { MediaGenerationError, throwIfAborted, toMediaError } from './errors';
import { defaultMediaModel, listMediaModels } from './registry';
import type { ImageGenerator, MediaGeneratorOptions, MediaModel } from './types';
import { asRecord, asString, clampInt, decodeBase64, requirePrompt, sniffMimeType, stripDataUrl } from './util';

type GptImageSize = '1024x1024' | '1536x1024' | '1024x1536' | 'auto';
type DalleSize = '1024x1024' | '1792x1024' | '1024x1792';

export function createOpenAIClient(config: ProviderConfig, opts: MediaGeneratorOptions): OpenAI {
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL || undefined,
    defaultHeaders: config.extraHeaders,
    fetch: opts.fetch,
    maxRetries: opts.maxRetries ?? 1,
  });
}

function isDalle(model: string): boolean {
  return /^dall-e/i.test(model);
}

/** gpt-image 系列只支持三种尺寸；未指定 size 时按 aspectRatio 选最接近的。 */
export function gptImageSize(req: ImageGenRequest): GptImageSize | undefined {
  if (req.size) return req.size;
  switch (req.aspectRatio) {
    case '1:1':
      return '1024x1024';
    case '16:9':
    case '4:3':
      return '1536x1024';
    case '9:16':
    case '3:4':
      return '1024x1536';
    default:
      return undefined;
  }
}

export function dalle3Size(req: ImageGenRequest): DalleSize {
  const size = gptImageSize(req);
  if (size === '1536x1024') return '1792x1024';
  if (size === '1024x1536') return '1024x1792';
  return '1024x1024';
}

function gptImageQuality(q: ImageGenRequest['quality']): 'low' | 'medium' | 'high' | 'auto' | undefined {
  return q;
}

/**
 * OpenAI 图片生成：
 * - 生成：POST {base}/images/generations（images.generate）
 * - 带参考图：POST {base}/images/edits（images.edit，multipart；gpt-image-1 支持多张参考图）
 */
export class OpenAIImageGenerator implements ImageGenerator {
  private readonly client: OpenAI;

  constructor(
    private readonly config: ProviderConfig,
    private readonly opts: MediaGeneratorOptions = {},
  ) {
    this.client = createOpenAIClient(config, opts);
  }

  get providerId(): string {
    return this.config.id;
  }

  listModels(): MediaModel[] {
    return listMediaModels('openai', 'image');
  }

  async generate(req: ImageGenRequest, signal: AbortSignal): Promise<GeneratedMedia[]> {
    try {
      throwIfAborted(signal);
      const prompt = requirePrompt(req.prompt);
      const model = req.model || defaultMediaModel('openai', 'image') || 'gpt-image-1';
      const refs = req.referenceImages ?? [];
      if (refs.length > 0) return await this.edit(model, prompt, req, signal);
      if (isDalle(model)) return await this.generateDalle(model, prompt, req, signal);
      return await this.generateGptImage(model, prompt, req, signal);
    } catch (err) {
      throw toMediaError(err, signal);
    }
  }

  private async generateGptImage(
    model: string,
    prompt: string,
    req: ImageGenRequest,
    signal: AbortSignal,
  ): Promise<GeneratedMedia[]> {
    // gpt-image 系列总是返回 b64_json，且不接受 response_format 参数
    const body: ImageGenerateParamsNonStreaming = {
      model,
      prompt,
      n: clampInt(req.n, 1, 10, 1),
    };
    const size = gptImageSize(req);
    if (size) body.size = size;
    const quality = gptImageQuality(req.quality);
    if (quality) body.quality = quality;
    const res = await this.client.images.generate(body, { signal });
    return this.parse(res, prompt, signal);
  }

  private async generateDalle(
    model: string,
    prompt: string,
    req: ImageGenRequest,
    signal: AbortSignal,
  ): Promise<GeneratedMedia[]> {
    const body: ImageGenerateParamsNonStreaming = {
      model,
      prompt,
      n: 1,
      size: dalle3Size(req),
      quality: req.quality === 'high' ? 'hd' : 'standard',
      response_format: 'b64_json',
    };
    // dall-e-3 每次只能出 1 张，n>1 时并发多次请求
    const n = clampInt(req.n, 1, 4, 1);
    const results = await Promise.all(
      Array.from({ length: n }, () => this.client.images.generate(body, { signal })),
    );
    const out: GeneratedMedia[] = [];
    for (const r of results) out.push(...(await this.parse(r, prompt, signal)));
    return out;
  }

  private async edit(
    model: string,
    prompt: string,
    req: ImageGenRequest,
    signal: AbortSignal,
  ): Promise<GeneratedMedia[]> {
    if (isDalle(model)) {
      throw new MediaGenerationError('invalid_request', `${model} 不支持参考图，请改用 gpt-image-1`);
    }
    const refs = req.referenceImages ?? [];
    const images = await Promise.all(
      refs.map((r, i) =>
        toFile(Buffer.from(stripDataUrl(r.data), 'base64'), `reference-${i + 1}.${extOf(r.mimeType)}`, {
          type: r.mimeType,
        }),
      ),
    );
    const body: ImageEditParamsNonStreaming = {
      model,
      prompt,
      image: images.length === 1 ? images[0]! : images,
      n: clampInt(req.n, 1, 10, 1),
    };
    const size = gptImageSize(req);
    if (size) body.size = size;
    const quality = gptImageQuality(req.quality);
    if (quality) body.quality = quality;
    const res = await this.client.images.edit(body, { signal });
    return this.parse(res, prompt, signal);
  }

  /** 防御性解析：优先 b64_json；部分兼容服务只返回 url，则下载。 */
  private async parse(res: unknown, prompt: string, signal: AbortSignal): Promise<GeneratedMedia[]> {
    const rec = asRecord(res);
    const data = Array.isArray(rec.data) ? rec.data : [];
    const fallbackMime = mimeFromFormat(asString(rec.output_format));
    const out: GeneratedMedia[] = [];
    for (const item of data) {
      const it = asRecord(item);
      const b64 = asString(it.b64_json);
      const url = asString(it.url);
      let bytes: Uint8Array | undefined;
      let mime = fallbackMime;
      if (b64) {
        bytes = decodeBase64(b64);
      } else if (url) {
        const downloaded = await this.download(url, signal);
        bytes = downloaded.bytes;
        mime = downloaded.mimeType ?? mime;
      }
      if (!bytes || bytes.length === 0) continue;
      out.push({
        mimeType: sniffMimeType(bytes, mime),
        data: bytes,
        revisedPrompt: asString(it.revised_prompt) ?? prompt,
      });
    }
    if (out.length === 0) {
      throw new MediaGenerationError('server', '服务商没有返回图片数据');
    }
    return out;
  }

  private async download(url: string, signal: AbortSignal): Promise<{ bytes: Uint8Array; mimeType?: string }> {
    if (url.startsWith('data:')) {
      const mime = /^data:([^;,]+)/.exec(url)?.[1];
      return { bytes: decodeBase64(url), mimeType: mime };
    }
    const f = this.opts.fetch ?? fetch;
    const res = await f(url, { signal });
    if (!res.ok) throw new MediaGenerationError('server', `下载生成的图片失败（HTTP ${res.status}）`, { status: res.status });
    const ct = res.headers.get('content-type')?.split(';')[0]?.trim();
    return { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: ct || undefined };
  }
}

function extOf(mime: string): string {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('webp')) return 'webp';
  return 'png';
}

function mimeFromFormat(fmt: string | undefined): string {
  if (fmt === 'jpeg' || fmt === 'jpg') return 'image/jpeg';
  if (fmt === 'webp') return 'image/webp';
  return 'image/png';
}
