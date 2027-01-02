import type { GeneratedMedia, ImageGenRequest, ProviderConfig } from '@huaye/shared';
import type { GoogleGenAI, Part } from '@google/genai';
import { looksLikeContentPolicy, MediaGenerationError, throwIfAborted, toMediaError } from './errors';
import { createGeminiClient, GeminiRest } from './gemini-client';
import { defaultMediaModel, listMediaModels } from './registry';
import type { ImageGenerator, MediaGeneratorOptions, MediaModel } from './types';
import { asRecord, asString, clampInt, decodeBase64, requirePrompt, sniffMimeType, stripDataUrl } from './util';

/** Gemini 在这些 finishReason 下表示被安全策略拦截。 */
export const SAFETY_FINISH_REASONS = new Set([
  'SAFETY',
  'IMAGE_SAFETY',
  'PROHIBITED_CONTENT',
  'IMAGE_PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
  'IMAGE_RECITATION',
]);

export function isImagenModel(model: string): boolean {
  return /^imagen/i.test(model.replace(/^models\//, ''));
}

/** Imagen 只支持 1:1、3:4、4:3、9:16、16:9；由 size 推导时取最接近的比例。 */
export function imagenAspectRatio(req: ImageGenRequest): string | undefined {
  if (req.aspectRatio) return req.aspectRatio;
  switch (req.size) {
    case '1024x1024':
      return '1:1';
    case '1536x1024':
      return '4:3';
    case '1024x1536':
      return '3:4';
    default:
      return undefined;
  }
}

/**
 * Gemini 图片生成：
 * - Imagen：直接 REST POST {base}/v1beta/models/{model}:predict（@google/genai 3.x 的 generateImages 已仅支持 Vertex）。
 *   注意：Google 已宣布 Gemini API 上的 Imagen 4 于 2026-08-17 起下线，保留实现以兼容仍提供该接口的中转服务。
 * - Gemini 原生出图（gemini-2.5-flash-image 等）：models.generateContent → POST {base}/v1beta/models/{model}:generateContent，
 *   responseModalities 含 IMAGE，图片在 candidates[].content.parts[].inlineData 中；支持参考图输入。
 */
export class GeminiImageGenerator implements ImageGenerator {
  private readonly ai: GoogleGenAI;
  private readonly rest: GeminiRest;

  constructor(
    private readonly config: ProviderConfig,
    opts: MediaGeneratorOptions = {},
  ) {
    this.ai = createGeminiClient(config, opts);
    this.rest = new GeminiRest(config, opts);
  }

  get providerId(): string {
    return this.config.id;
  }

  listModels(): MediaModel[] {
    return listMediaModels('gemini', 'image');
  }

  async generate(req: ImageGenRequest, signal: AbortSignal): Promise<GeneratedMedia[]> {
    try {
      throwIfAborted(signal);
      const prompt = requirePrompt(req.prompt);
      const model = req.model || defaultMediaModel('gemini', 'image') || 'gemini-2.5-flash-image';
      if (isImagenModel(model)) {
        if (req.referenceImages?.length) {
          throw new MediaGenerationError('invalid_request', `${model} 不支持参考图，请改用 gemini-2.5-flash-image`);
        }
        return await this.generateImagen(model, prompt, req, signal);
      }
      return await this.generateNative(model, prompt, req, signal);
    } catch (err) {
      throw toMediaError(err, signal);
    }
  }

  /** Imagen：POST {base}/v1beta/models/{model}:predict，body { instances: [{ prompt }], parameters: { sampleCount, aspectRatio } }。 */
  private async generateImagen(
    model: string,
    prompt: string,
    req: ImageGenRequest,
    signal: AbortSignal,
  ): Promise<GeneratedMedia[]> {
    const aspectRatio = imagenAspectRatio(req);
    const modelId = encodeURIComponent(model.replace(/^models\//, ''));
    const res = await this.rest.call('POST', `models/${modelId}:predict`, signal, {
      instances: [{ prompt }],
      parameters: {
        sampleCount: clampInt(req.n, 1, 4, 1),
        ...(aspectRatio ? { aspectRatio } : {}),
        // 被过滤时让服务端返回原因，便于识别内容安全拒绝
        includeRaiReason: true,
      },
    });
    const out: GeneratedMedia[] = [];
    const reasons: string[] = [];
    const predictions = Array.isArray(res.predictions) ? res.predictions : [];
    for (const p of predictions) {
      const pred = asRecord(p);
      const b64 = asString(pred.bytesBase64Encoded);
      const reason = asString(pred.raiFilteredReason);
      if (b64) {
        const bytes = decodeBase64(b64);
        out.push({
          mimeType: sniffMimeType(bytes, asString(pred.mimeType) || 'image/png'),
          data: bytes,
          revisedPrompt: asString(pred.prompt) || prompt,
        });
      } else if (reason) {
        reasons.push(reason);
      }
    }
    if (out.length === 0) {
      // Imagen 在全部被过滤时可能返回空列表（没有原因），同样视为内容安全拒绝
      throw new MediaGenerationError('content_policy', undefined, { providerMessage: reasons.join('; ') || undefined });
    }
    return out;
  }

  private async generateNative(
    model: string,
    prompt: string,
    req: ImageGenRequest,
    signal: AbortSignal,
  ): Promise<GeneratedMedia[]> {
    const parts: Part[] = [
      ...(req.referenceImages ?? []).map((r) => ({ inlineData: { mimeType: r.mimeType, data: stripDataUrl(r.data) } })),
      { text: prompt },
    ];
    const aspectRatio = req.aspectRatio ?? imagenAspectRatio(req);
    // 原生出图一次只出一张，n>1 时并发请求
    const n = clampInt(req.n, 1, 4, 1);
    const results = await Promise.all(
      Array.from({ length: n }, () =>
        this.ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts }],
          config: {
            responseModalities: ['IMAGE', 'TEXT'],
            ...(aspectRatio ? { imageConfig: { aspectRatio } } : {}),
            abortSignal: signal,
          },
        }),
      ),
    );
    return results.flatMap((r) => parseGenerateContentImages(r, prompt));
  }
}

/** 从 generateContent 响应中取出图片；没有图片时按 blockReason / finishReason / 文本判断原因。 */
export function parseGenerateContentImages(res: unknown, prompt: string): GeneratedMedia[] {
  const rec = asRecord(res);
  const feedback = asRecord(rec.promptFeedback);
  const blockReason = asString(feedback.blockReason);
  if (blockReason) {
    throw new MediaGenerationError('content_policy', undefined, {
      providerMessage: [blockReason, asString(feedback.blockReasonMessage)].filter(Boolean).join(': '),
    });
  }
  const candidates = Array.isArray(rec.candidates) ? rec.candidates : [];
  const out: GeneratedMedia[] = [];
  const texts: string[] = [];
  const finishReasons: string[] = [];
  for (const c of candidates) {
    const cand = asRecord(c);
    const fr = asString(cand.finishReason);
    if (fr) finishReasons.push(fr);
    const parts = Array.isArray(asRecord(cand.content).parts) ? (asRecord(cand.content).parts as unknown[]) : [];
    for (const p of parts) {
      const part = asRecord(p);
      if (part.thought === true) continue;
      const inline = asRecord(part.inlineData);
      const data = asString(inline.data);
      if (data) {
        const bytes = decodeBase64(data);
        out.push({ mimeType: sniffMimeType(bytes, asString(inline.mimeType) || 'image/png'), data: bytes });
      } else if (typeof part.text === 'string' && part.text.trim()) {
        texts.push(part.text.trim());
      }
    }
  }
  if (out.length > 0) {
    const caption = texts.join('\n');
    return out.map((m) => ({ ...m, revisedPrompt: caption || prompt }));
  }
  const text = texts.join('\n');
  const safetyReason = finishReasons.find((r) => SAFETY_FINISH_REASONS.has(r));
  if (safetyReason || looksLikeContentPolicy(text)) {
    throw new MediaGenerationError('content_policy', undefined, {
      providerMessage: [safetyReason, text].filter(Boolean).join(': ') || undefined,
    });
  }
  throw new MediaGenerationError(
    'invalid_request',
    text ? `模型没有返回图片：${text.slice(0, 300)}` : '模型没有返回图片，请确认所选模型支持图片输出',
    { providerMessage: [finishReasons.join(','), text].filter(Boolean).join(': ') || undefined },
  );
}
