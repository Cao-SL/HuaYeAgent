import type { GeneratedMedia, MediaProgress, ProviderConfig, VideoGenRequest } from '@huaye/shared';
import { errorFromHttp, extractProviderMessage, looksLikeContentPolicy, MediaGenerationError, toMediaError } from './errors';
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
  joinUrl,
  readJson,
  requirePrompt,
  sniffMimeType,
} from './util';

export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_POLL_MS = 5000;
const SORA_SECONDS = [4, 8, 12] as const;

/** Sora 只接受 4 / 8 / 12 秒，取最接近的值。 */
export function soraSeconds(duration: number | undefined): string | undefined {
  if (!duration || !Number.isFinite(duration)) return undefined;
  let best: number = SORA_SECONDS[0];
  for (const s of SORA_SECONDS) if (Math.abs(s - duration) < Math.abs(best - duration)) best = s;
  return String(best);
}

/**
 * 尺寸：720p → 1280x720 / 720x1280；1080p 仅 sora-2-pro 支持更高分辨率 1792x1024 / 1024x1792，
 * sora-2 请求 1080p 时降级为 720p 尺寸。
 */
export function soraSize(model: string, req: VideoGenRequest): string | undefined {
  if (!req.aspectRatio && !req.resolution) return undefined;
  const portrait = req.aspectRatio === '9:16';
  const hi = req.resolution === '1080p' && /pro/i.test(model);
  if (hi) return portrait ? '1024x1792' : '1792x1024';
  return portrait ? '720x1280' : '1280x720';
}

/**
 * OpenAI Sora 视频生成（直接 REST，依据 OpenAI Videos API）：
 * 1. POST {base}/videos（multipart/form-data：model、prompt、seconds、size、input_reference）→ Video 对象
 * 2. GET {base}/videos/{id} 轮询，status: queued | in_progress | completed | failed，progress 0-100
 * 3. GET {base}/videos/{id}/content 下载 MP4
 */
export class SoraVideoGenerator implements VideoGenerator {
  private readonly sleep: SleepFn;
  private readonly fetchFn: typeof fetch;
  private readonly base: string;

  constructor(
    private readonly config: ProviderConfig,
    private readonly opts: MediaGeneratorOptions = {},
  ) {
    this.sleep = opts.sleep ?? defaultSleep;
    this.fetchFn = opts.fetch ?? fetch;
    this.base = (config.baseURL || OPENAI_DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  get providerId(): string {
    return this.config.id;
  }

  listModels(): MediaModel[] {
    return listMediaModels('openai', 'video');
  }

  private headers(): Record<string, string> {
    return { ...this.config.extraHeaders, Authorization: `Bearer ${this.config.apiKey}` };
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
      const model = req.model || defaultMediaModel('openai', 'video') || 'sora-2';
      onProgress({ status: 'submitting' });

      const form = new FormData();
      form.append('model', model);
      form.append('prompt', prompt);
      const seconds = soraSeconds(req.durationSeconds);
      if (seconds) form.append('seconds', seconds);
      const size = soraSize(model, req);
      if (size) form.append('size', size);
      if (req.referenceImage) {
        const bytes = decodeBase64(req.referenceImage.data);
        const ext = req.referenceImage.mimeType.split('/')[1] ?? 'png';
        form.append('input_reference', new Blob([bytes], { type: req.referenceImage.mimeType }), `reference.${ext}`);
      }

      let video = await this.request('POST', 'videos', deadline, form);
      const id = asString(video.id);
      if (!id) throw new MediaGenerationError('server', '服务商没有返回任务 ID');
      this.report(video, onProgress);

      const interval = this.opts.pollIntervalMs ?? DEFAULT_POLL_MS;
      while (!isTerminal(video)) {
        deadline.check();
        await this.sleep(interval, deadline.signal);
        deadline.check();
        video = await this.request('GET', `videos/${encodeURIComponent(id)}`, deadline);
        this.report(video, onProgress);
      }
      if (asString(video.status) !== 'completed') throw failureError(video);

      onProgress({ status: 'downloading', progress: 1 });
      const res = await this.fetchFn(joinUrl(this.base, `videos/${encodeURIComponent(id)}/content`), {
        method: 'GET',
        headers: this.headers(),
        signal: deadline.signal,
      });
      if (!res.ok) throw await errorFromResponse(res);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0) throw new MediaGenerationError('server', '下载的视频为空');
      const ct = res.headers.get('content-type')?.split(';')[0]?.trim();
      onProgress({ status: 'completed', progress: 1 });
      return {
        mimeType: sniffMimeType(bytes, ct && ct.startsWith('video/') ? ct : 'video/mp4'),
        data: bytes,
        revisedPrompt: prompt,
      };
    } catch (err) {
      throw deadline.classify() ?? toMediaError(err, signal);
    } finally {
      deadline.dispose();
    }
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    deadline: Deadline,
    body?: FormData,
  ): Promise<Record<string, unknown>> {
    const res = await this.fetchFn(joinUrl(this.base, path), {
      method,
      headers: this.headers(),
      body,
      signal: deadline.signal,
    });
    if (!res.ok) throw await errorFromResponse(res);
    return asRecord(await readJson(res));
  }

  private report(video: Record<string, unknown>, onProgress: (p: MediaProgress) => void): void {
    const status = asString(video.status);
    if (status === 'completed' || status === 'failed') return;
    const pct = asNumber(video.progress);
    onProgress({
      status: status === 'queued' ? 'queued' : 'in_progress',
      progress: pct === undefined ? undefined : Math.min(1, Math.max(0, pct / 100)),
    });
  }
}

function isTerminal(video: Record<string, unknown>): boolean {
  const s = asString(video.status);
  // 未知状态值视为进行中；没有 status 字段时也继续轮询，直到超时
  return s === 'completed' || s === 'failed' || s === 'cancelled' || s === 'expired';
}

function failureError(video: Record<string, unknown>): MediaGenerationError {
  const err = asRecord(video.error);
  const code = asString(err.code);
  const message = extractProviderMessage(err) ?? asString(video.error) ?? code;
  const text = [code, message].filter(Boolean).join(': ');
  if (looksLikeContentPolicy(text)) {
    return new MediaGenerationError('content_policy', undefined, { providerMessage: text || undefined });
  }
  if (code === 'rate_limit_exceeded' || code === 'insufficient_quota') return errorFromHttp(429, text);
  if (code === 'invalid_request' || code === 'invalid_request_error') return errorFromHttp(400, text);
  return new MediaGenerationError('server', text ? `视频生成失败：${text.slice(0, 300)}` : '视频生成失败', {
    providerMessage: text || undefined,
  });
}
