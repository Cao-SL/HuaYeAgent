import { createImageGenerator, createVideoGenerator, defaultMediaModel, listMediaModels } from '@huaye/media';
import type { GeneratedMedia, ImageGenRequest, MediaProgress, VideoGenRequest } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { MediaModelOption } from '../shared/api';

/** 按设置中选定的服务与模型生成图片 / 视频；设置变化后无需重建，调用时实时读取 */
export class MediaService {
  constructor(private readonly store: Store) {}

  private target(kind: 'image' | 'video'): { providerId: string; model: string } | null {
    const s = this.store.getSettings();
    const providerId = kind === 'image' ? s.imageProviderId : s.videoProviderId;
    const model = kind === 'image' ? s.imageModel : s.videoModel;
    if (providerId && model) {
      const p = this.store.getProvider(providerId);
      if (p?.enabled) return { providerId, model };
    }
    // 未显式选择时自动使用第一个支持该能力的已配置服务：填好 OpenAI / Gemini Key 即可生成图片
    for (const p of this.store.listProviders()) {
      if (!p.enabled || (!p.hasKey && p.protocol !== 'mock')) continue;
      const m = defaultMediaModel(p.protocol, kind);
      if (m) return { providerId: p.id, model: m };
    }
    return null;
  }

  imageAvailable(): boolean {
    return this.target('image') !== null;
  }

  videoAvailable(): boolean {
    return this.target('video') !== null;
  }

  /** 所有已配置服务可用的媒体模型，供设置页选择 */
  listOptions(kind: 'image' | 'video'): MediaModelOption[] {
    const out: MediaModelOption[] = [];
    for (const p of this.store.listProviders()) {
      if (!p.enabled) continue;
      for (const m of listMediaModels(p.protocol, kind)) out.push({ ...m, providerId: p.id, providerName: p.name });
    }
    return out;
  }

  async generateImage(req: ImageGenRequest, signal: AbortSignal): Promise<GeneratedMedia[]> {
    const t = this.target('image');
    if (!t) throw new Error('未配置图片生成模型');
    const cfg = this.store.getProviderConfig(t.providerId);
    if (!cfg) throw new Error('图片生成服务不存在');
    const gen = createImageGenerator(cfg);
    if (!gen) throw new Error(`${cfg.protocol} 协议不支持图片生成`);
    return gen.generate({ ...req, model: req.model ?? t.model }, signal);
  }

  async generateVideo(req: VideoGenRequest, onProgress: (p: MediaProgress) => void, signal: AbortSignal): Promise<GeneratedMedia> {
    const t = this.target('video');
    if (!t) throw new Error('未配置视频生成模型');
    const cfg = this.store.getProviderConfig(t.providerId);
    if (!cfg) throw new Error('视频生成服务不存在');
    const gen = createVideoGenerator(cfg);
    if (!gen) throw new Error(`${cfg.protocol} 协议不支持视频生成`);
    return gen.generate({ ...req, model: req.model ?? t.model }, onProgress, signal);
  }
}
