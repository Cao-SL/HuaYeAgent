import type { GeneratedMedia, ImageGenRequest, MediaProgress, VideoGenRequest } from '@huaye/shared';
import { throwIfAborted, toMediaError } from './errors';
import { PLACEHOLDER_MP4_BASE64 } from './mock-assets';
import { listMediaModels } from './registry';
import { listSpeechModels } from './speech-registry';
import type {
  ImageGenerator,
  MediaGeneratorOptions,
  MediaModel,
  SleepFn,
  SpeechModel,
  Transcriber,
  TranscriberRequest,
  VideoGenerator,
} from './types';
import { clampInt, decodeBase64, defaultSleep, requireAudio, requirePrompt } from './util';

/** FNV-1a 32 位哈希：同一 prompt 得到同一张图，便于 E2E 断言与快照。 */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] ?? c);
}

function dimensions(req: ImageGenRequest): { w: number; h: number } {
  switch (req.size) {
    case '1536x1024':
      return { w: 1536, h: 1024 };
    case '1024x1536':
      return { w: 1024, h: 1536 };
    case '1024x1024':
      return { w: 1024, h: 1024 };
    default:
      break;
  }
  switch (req.aspectRatio) {
    case '16:9':
      return { w: 1024, h: 576 };
    case '9:16':
      return { w: 576, h: 1024 };
    case '4:3':
      return { w: 1024, h: 768 };
    case '3:4':
      return { w: 768, h: 1024 };
    default:
      return { w: 1024, h: 1024 };
  }
}

/** 生成确定性的占位 SVG：prompt 哈希决定渐变色，图上居中显示 prompt。 */
export function renderMockSvg(req: ImageGenRequest, index = 0): string {
  const prompt = req.prompt.trim();
  const h = hashString(`${prompt}#${index}`);
  const hue1 = h % 360;
  const hue2 = (hue1 + 40 + ((h >>> 9) % 140)) % 360;
  const { w, h: height } = dimensions(req);
  const label = prompt.length > 48 ? `${prompt.slice(0, 47)}…` : prompt;
  const fontSize = Math.round(Math.min(w, height) / 18);
  const refs = req.referenceImages?.length ?? 0;
  const sub = `mock · ${w}×${height}${refs ? ` · 参考图 ${refs}` : ''}${index ? ` · #${index + 1}` : ''}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${height}" viewBox="0 0 ${w} ${height}">`,
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">',
    `<stop offset="0" stop-color="hsl(${hue1},70%,58%)"/>`,
    `<stop offset="1" stop-color="hsl(${hue2},70%,42%)"/>`,
    '</linearGradient></defs>',
    `<rect width="${w}" height="${height}" fill="url(#g)"/>`,
    `<text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif" font-size="${fontSize}" fill="#fff">${escapeXml(label)}</text>`,
    `<text x="50%" y="${Math.round(height / 2 + fontSize * 1.6)}" text-anchor="middle" font-family="sans-serif" font-size="${Math.round(fontSize / 2)}" fill="#ffffffcc">${escapeXml(sub)}</text>`,
    '</svg>',
  ].join('');
}

export class MockImageGenerator implements ImageGenerator {
  constructor(readonly providerId: string) {}

  listModels(): MediaModel[] {
    return listMediaModels('mock', 'image');
  }

  async generate(req: ImageGenRequest, signal: AbortSignal): Promise<GeneratedMedia[]> {
    throwIfAborted(signal);
    const prompt = requirePrompt(req.prompt);
    const n = clampInt(req.n, 1, 4, 1);
    const enc = new TextEncoder();
    return Array.from({ length: n }, (_, i) => ({
      mimeType: 'image/svg+xml',
      data: enc.encode(renderMockSvg({ ...req, prompt }, i)),
      revisedPrompt: prompt,
    }));
  }
}

export class MockVideoGenerator implements VideoGenerator {
  private readonly sleep: SleepFn;
  private readonly stepMs: number;

  constructor(
    readonly providerId: string,
    opts: MediaGeneratorOptions = {},
  ) {
    this.sleep = opts.sleep ?? defaultSleep;
    this.stepMs = opts.pollIntervalMs ?? 300;
  }

  listModels(): MediaModel[] {
    return listMediaModels('mock', 'video');
  }

  async generate(
    req: VideoGenRequest,
    onProgress: (p: MediaProgress) => void,
    signal: AbortSignal,
  ): Promise<GeneratedMedia> {
    try {
      throwIfAborted(signal);
      const prompt = requirePrompt(req.prompt);
      const steps: MediaProgress[] = [
        { progress: 0, status: 'queued' },
        { progress: 0.5, status: 'in_progress' },
        { progress: 1, status: 'completed' },
      ];
      for (const step of steps) {
        await this.sleep(this.stepMs, signal);
        throwIfAborted(signal);
        onProgress(step);
      }
      return { mimeType: 'video/mp4', data: decodeBase64(PLACEHOLDER_MP4_BASE64), revisedPrompt: prompt };
    } catch (err) {
      throw toMediaError(err, signal);
    }
  }
}

export const MOCK_TRANSCRIPT = '这是一段语音转写的演示文字。';
/** 立即返回的话，界面上「转写中」一闪而过，没法看也没法测取消 */
const MOCK_TRANSCRIBE_MS = 800;

export class MockTranscriber implements Transcriber {
  private readonly sleep: SleepFn;

  constructor(
    readonly providerId: string,
    opts: MediaGeneratorOptions = {},
  ) {
    this.sleep = opts.sleep ?? defaultSleep;
  }

  listModels(): SpeechModel[] {
    return listSpeechModels('mock');
  }

  async transcribe(req: TranscriberRequest, signal: AbortSignal): Promise<{ text: string }> {
    try {
      throwIfAborted(signal);
      requireAudio(req.audio);
      await this.sleep(MOCK_TRANSCRIBE_MS, signal);
      throwIfAborted(signal);
      return { text: MOCK_TRANSCRIPT };
    } catch (err) {
      throw toMediaError(err, signal);
    }
  }
}
