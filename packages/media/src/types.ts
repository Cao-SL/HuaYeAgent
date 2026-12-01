import type { GeneratedMedia, ImageGenRequest, MediaProgress, VideoGenRequest } from '@huaye/shared';

export interface MediaModel {
  id: string;
  displayName: string;
  kind: 'image' | 'video';
  /** 是否接受参考图（图片：以图生图 / 编辑；视频：首帧图生视频） */
  supportsReference: boolean;
}

export interface ImageGenerator {
  readonly providerId: string;
  listModels(): MediaModel[];
  generate(req: ImageGenRequest, signal: AbortSignal): Promise<GeneratedMedia[]>;
}

export interface VideoGenerator {
  readonly providerId: string;
  listModels(): MediaModel[];
  generate(
    req: VideoGenRequest,
    onProgress: (p: MediaProgress) => void,
    signal: AbortSignal,
  ): Promise<GeneratedMedia>;
}

/**
 * MediaProgress.status 的取值。用稳定的代码而不是中文文案，便于 UI 做 i18n。
 */
export type MediaProgressStatus = 'submitting' | 'queued' | 'in_progress' | 'downloading' | 'completed';

export type SleepFn = (ms: number, signal: AbortSignal) => Promise<void>;

export interface MediaGeneratorOptions {
  /** 注入 fetch（测试用假 fetch；也可用于代理）。SDK 与直接 HTTP 调用都走它。 */
  fetch?: typeof fetch;
  /** 视频轮询使用的 sleep，测试可注入立即返回的实现。 */
  sleep?: SleepFn;
  /** 视频轮询间隔，默认 Veo 8s、Sora 5s。 */
  pollIntervalMs?: number;
  /** 视频任务整体超时，默认 10 分钟。 */
  timeoutMs?: number;
  /** 时钟，测试超时用。 */
  now?: () => number;
  /** OpenAI SDK 的自动重试次数，默认 1。 */
  maxRetries?: number;
}
