import { cancelledError, errorFromHttp, extractProviderMessage, MediaGenerationError, timeoutError } from './errors';
import type { SleepFn } from './types';

export const DEFAULT_VIDEO_TIMEOUT_MS = 10 * 60 * 1000;

/** 解码 base64（容忍 data URL 前缀与空白）。返回普通 Uint8Array，便于跨 IPC 结构化克隆。 */
export function decodeBase64(input: string): Uint8Array {
  const comma = input.startsWith('data:') ? input.indexOf(',') : -1;
  const raw = comma >= 0 ? input.slice(comma + 1) : input;
  return Uint8Array.from(Buffer.from(raw.replace(/\s+/g, ''), 'base64'));
}

export function stripDataUrl(input: string): string {
  const comma = input.startsWith('data:') ? input.indexOf(',') : -1;
  return comma >= 0 ? input.slice(comma + 1) : input;
}

/** 按文件头识别常见图片 / 视频格式；识别不了时返回 fallback。 */
export function sniffMimeType(bytes: Uint8Array, fallback: string): string {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && ascii(b, 4, 8) === 'ftyp') return ascii(b, 8, 11) === 'qt ' ? 'video/quicktime' : 'video/mp4';
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return fallback;
}

function ascii(b: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...b.subarray(start, end));
}

export const defaultSleep: SleepFn = (ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelledError(signal.reason));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelledError(signal.reason));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/** 把非 2xx 响应转换为 MediaGenerationError。 */
export async function errorFromResponse(res: Response): Promise<MediaGenerationError> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    // 读取错误体失败时只按状态码归类
  }
  return errorFromHttp(res.status, extractProviderMessage(text) ?? res.statusText);
}

export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MediaGenerationError('server', '服务商返回了无法解析的响应', {
      status: res.status,
      providerMessage: text.slice(0, 300),
    });
  }
}

export function asRecord(v: unknown): Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

export function clampInt(v: number | undefined, min: number, max: number, dflt: number): number {
  if (v === undefined || !Number.isFinite(v)) return dflt;
  return Math.min(max, Math.max(min, Math.round(v)));
}

export function requirePrompt(prompt: string | undefined): string {
  const p = (prompt ?? '').trim();
  if (!p) throw new MediaGenerationError('invalid_request', '提示词不能为空');
  return p;
}

export function requireAudio(audio: Uint8Array): Uint8Array {
  if (audio.length === 0) throw new MediaGenerationError('invalid_request', '录音是空的');
  return audio;
}

/**
 * 视频任务的截止控制：用户取消（cancelled）与整体超时（timeout）分开识别。
 * `signal` 合并了两者，传给 SDK / fetch；`check()` 在每次轮询前调用（使用可注入的时钟，便于测试）。
 */
export class Deadline {
  readonly signal: AbortSignal;
  private readonly timeoutCtl = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly expiresAt: number;

  constructor(
    private readonly userSignal: AbortSignal,
    private readonly timeoutMs: number,
    private readonly now: () => number,
  ) {
    this.expiresAt = now() + timeoutMs;
    this.timer = setTimeout(() => this.timeoutCtl.abort(), timeoutMs);
    this.signal = AbortSignal.any([userSignal, this.timeoutCtl.signal]);
  }

  check(): void {
    if (this.userSignal.aborted) throw cancelledError(this.userSignal.reason);
    if (this.timeoutCtl.signal.aborted || this.now() >= this.expiresAt) throw timeoutError(this.timeoutMs);
  }

  /** 若已取消或超时，返回对应错误；否则返回 undefined，由调用方按原错误映射。 */
  classify(): MediaGenerationError | undefined {
    if (this.userSignal.aborted) return cancelledError(this.userSignal.reason);
    if (this.timeoutCtl.signal.aborted) return timeoutError(this.timeoutMs);
    return undefined;
  }

  dispose(): void {
    clearTimeout(this.timer);
  }
}
