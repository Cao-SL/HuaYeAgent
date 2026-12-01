import type { GeneratedMedia, MediaProgress, ProviderConfig, VideoGenRequest } from '@huaye/shared';
import { errorFromHttp, extractProviderMessage, looksLikeContentPolicy, MediaGenerationError, toMediaError } from './errors';
import { GeminiRest } from './gemini-client';
import { defaultMediaModel, listMediaModels } from './registry';
import type { MediaGeneratorOptions, MediaModel, SleepFn, VideoGenerator } from './types';
import {
  asNumber,
  asRecord,
  asString,
  Deadline,
  decodeBase64,
  DEFAULT_VIDEO_TIMEOUT_MS,
  defaultSleep,
  errorFromResponse,
  requirePrompt,
  sniffMimeType,
  stripDataUrl,
} from './util';

const DEFAULT_POLL_MS = 8000;

/**
 * Gemini Veo 视频生成（异步长任务），直接 REST，依据 Gemini API 视频生成文档（v1beta）：
 * 1. POST {base}/v1beta/models/{model}:predictLongRunning
 *    body { instances: [{ prompt, image?: { bytesBase64Encoded, mimeType } }],
 *           parameters: { aspectRatio, durationSeconds, resolution, sampleCount } } → { name }
 * 2. GET {base}/v1beta/{name} 轮询，直到 done: true
 * 3. response.generateVideoResponse.generatedSamples[0].video.uri 指向 Files API 下载地址
 *    （形如 {base}/v1beta/files/{id}:download?alt=media），需带 x-goog-api-key 头并跟随重定向下载。
 *
 * 为什么不用 @google/genai：3.x 的 models.generateVideos / operations 对 Gemini API（非 Vertex）直接抛错。
 * 注意：Google 已宣布 Gemini API 上的 veo-3.0 / veo-2.0 于 2026-06-30 起下线、veo-3.1 preview 于 2026-10-22 下线，
 * 官方替代为 gemini-omni-1.2-flash（Interactions API）。保留实现以兼容仍提供该接口的中转服务。
 */
export class GeminiVideoGenerator implements VideoGenerator {
  private readonly rest: GeminiRest;
  private readonly sleep: SleepFn;
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly config: ProviderConfig,
    private readonly opts: MediaGeneratorOptions = {},
  ) {
    this.rest = new GeminiRest(config, opts);
    this.sleep = opts.sleep ?? defaultSleep;
    this.fetchFn = opts.fetch ?? fetch;
  }

  get providerId(): string {
    return this.config.id;
  }

  listModels(): MediaModel[] {
    return listMediaModels('gemini', 'video');
  }

  async generate(
    req: VideoGenRequest,
    onProgress: (p: MediaProgress) => void,
    signal: AbortSignal,
  ): Promise<GeneratedMedia> {
    const timeoutMs = this.opts.timeoutMs ?? DEFAULT_VIDEO_TIMEOUT_MS;
    const deadline = new Deadline(signal, timeoutMs, this.opts.now ?? Date.now);
    try {
      deadline.check();
      const prompt = requirePrompt(req.prompt);
      const model = (req.model || defaultMediaModel('gemini', 'video') || 'veo-3.0-generate-001').replace(
        /^models\//,
        '',
      );
      onProgress({ status: 'submitting' });

      const instance: Record<string, unknown> = { prompt };
      if (req.referenceImage) {
        instance.image = {
          bytesBase64Encoded: stripDataUrl(req.referenceImage.data),
          mimeType: req.referenceImage.mimeType,
        };
      }
      const parameters: Record<string, unknown> = { sampleCount: 1 };
      if (req.aspectRatio) parameters.aspectRatio = req.aspectRatio;
      if (req.durationSeconds) parameters.durationSeconds = Math.round(req.durationSeconds);
      if (req.resolution) parameters.resolution = req.resolution;

      let op = await this.rest.call('POST', `models/${encodeURIComponent(model)}:predictLongRunning`, deadline.signal, {
        instances: [instance],
        parameters,
      });
      const name = asString(op.name);
      if (!name && op.done !== true) throw new MediaGenerationError('server', '服务商没有返回任务 ID');
      onProgress({ status: 'queued', progress: operationProgress(op) });

      const interval = this.opts.pollIntervalMs ?? DEFAULT_POLL_MS;
      while (op.done !== true) {
        deadline.check();
        await this.sleep(interval, deadline.signal);
        deadline.check();
        op = await this.rest.call('GET', name!, deadline.signal);
        if (op.done !== true) onProgress({ status: 'in_progress', progress: operationProgress(op) });
      }

      const video = extractVideo(op);
      onProgress({ status: 'downloading', progress: 1 });
      const media = video.bytes
        ? { mimeType: sniffMimeType(video.bytes, video.mimeType ?? 'video/mp4'), data: video.bytes }
        : await this.download(video.uri!, video.mimeType, deadline);
      onProgress({ status: 'completed', progress: 1 });
      return { ...media, revisedPrompt: prompt };
    } catch (err) {
      throw deadline.classify() ?? toMediaError(err, signal);
    } finally {
      deadline.dispose();
    }
  }

  private async download(uri: string, mimeType: string | undefined, deadline: Deadline): Promise<GeneratedMedia> {
    deadline.check();
    const headers: Record<string, string> = {};
    if (this.rest.isTrustedUrl(uri)) Object.assign(headers, this.rest.headers(false));
    const res = await this.fetchFn(uri, { headers, signal: deadline.signal, redirect: 'follow' });
    if (!res.ok) throw await errorFromResponse(res);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0) throw new MediaGenerationError('server', '下载的视频为空');
    const ct = res.headers.get('content-type')?.split(';')[0]?.trim();
    const fallback = ct && ct.startsWith('video/') ? ct : (mimeType ?? 'video/mp4');
    return { mimeType: sniffMimeType(bytes, fallback), data: bytes };
  }
}

/** metadata 中的进度字段没有官方文档，按常见命名防御性读取；读不到返回 undefined。 */
function operationProgress(op: Record<string, unknown>): number | undefined {
  const meta = asRecord(op.metadata);
  const pct = asNumber(meta.progressPercent) ?? asNumber(meta.progress_percent) ?? asNumber(meta.progress);
  if (pct === undefined) return undefined;
  const v = pct > 1 ? pct / 100 : pct;
  return Math.min(1, Math.max(0, v));
}

/** google.rpc.Code → 近似 HTTP 状态，用于错误归类。 */
function rpcCodeToHttp(code: number | undefined): number {
  switch (code) {
    case 3:
    case 9:
    case 11:
      return 400;
    case 7:
    case 16:
      return 403;
    case 5:
      return 404;
    case 8:
      return 429;
    case 4:
      return 504;
    default:
      return 500;
  }
}

function extractVideo(op: Record<string, unknown>): { uri?: string; bytes?: Uint8Array; mimeType?: string } {
  if (op.error != null) {
    const err = asRecord(op.error);
    const message = extractProviderMessage(err) ?? JSON.stringify(op.error);
    if (looksLikeContentPolicy(message)) {
      throw new MediaGenerationError('content_policy', undefined, { providerMessage: message });
    }
    const mapped = errorFromHttp(rpcCodeToHttp(asNumber(err.code)), message);
    throw new MediaGenerationError(mapped.kind, mapped.message, { providerMessage: message });
  }
  const response = asRecord(op.response);
  // Gemini API 形如 response.generateVideoResponse.generatedSamples；Vertex 形如 response.videos，两者都兼容
  const gvr = asRecord(response.generateVideoResponse ?? response);
  const samples = [
    ...(Array.isArray(gvr.generatedSamples) ? gvr.generatedSamples : []),
    ...(Array.isArray(gvr.videos) ? gvr.videos : []),
  ];
  for (const s of samples) {
    const sample = asRecord(s);
    const video = asRecord(sample.video ?? sample);
    const uri = asString(video.uri) ?? asString(video.gcsUri);
    const b64 = asString(video.bytesBase64Encoded) ?? asString(video.encodedVideo) ?? asString(video.videoBytes);
    const mimeType = asString(video.mimeType) ?? asString(video.encoding);
    if (b64) return { bytes: decodeBase64(b64), mimeType };
    if (uri && /^https?:/i.test(uri)) return { uri, mimeType };
  }
  const reasons = (Array.isArray(gvr.raiMediaFilteredReasons) ? gvr.raiMediaFilteredReasons : []).filter(
    (r): r is string => typeof r === 'string' && r.length > 0,
  );
  if ((asNumber(gvr.raiMediaFilteredCount) ?? 0) > 0 || reasons.length > 0) {
    throw new MediaGenerationError('content_policy', undefined, { providerMessage: reasons.join('; ') || undefined });
  }
  throw new MediaGenerationError('server', '视频任务已完成，但服务商没有返回视频');
}
