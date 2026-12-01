import type { ProviderConfig } from '@huaye/shared';
import { GeminiImageGenerator } from './gemini-image';
import { GeminiVideoGenerator } from './gemini-video';
import { MockImageGenerator, MockVideoGenerator } from './mock';
import { OpenAIImageGenerator } from './openai-image';
import { SoraVideoGenerator } from './sora-video';
import type { ImageGenerator, MediaGeneratorOptions, VideoGenerator } from './types';

/** 按协议创建图片生成器；协议不支持图片生成（如 anthropic）时返回 null。 */
export function createImageGenerator(config: ProviderConfig, opts: MediaGeneratorOptions = {}): ImageGenerator | null {
  switch (config.protocol) {
    case 'openai':
      return new OpenAIImageGenerator(config, opts);
    case 'gemini':
      return new GeminiImageGenerator(config, opts);
    case 'mock':
      return new MockImageGenerator(config.id);
    default:
      return null;
  }
}

/** 按协议创建视频生成器；协议不支持视频生成时返回 null。 */
export function createVideoGenerator(config: ProviderConfig, opts: MediaGeneratorOptions = {}): VideoGenerator | null {
  switch (config.protocol) {
    case 'openai':
      return new SoraVideoGenerator(config, opts);
    case 'gemini':
      return new GeminiVideoGenerator(config, opts);
    case 'mock':
      return new MockVideoGenerator(config.id, opts);
    default:
      return null;
  }
}
