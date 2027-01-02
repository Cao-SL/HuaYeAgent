import { createTranscriber, defaultSpeechModel, isMediaGenerationError, listSpeechModels, type MediaGenerationError, type Transcriber } from '@huaye/media';
import { SPEECH_MIME, type ProviderConfig, type SpeechModelOption, type SpeechTarget, type TranscribeResult } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import { mt } from './i18n';

/**
 * 能拿来转写的服务商：启用、填了 key（演示模型不需要）、协议支持转写。
 * 「自动」、手动选中的和设置里列出来的用同一个条件，否则会出现能选中却要到转写时才报错的服务商
 */
function usable(p: { enabled: boolean; hasKey: boolean; protocol: ProviderConfig['protocol'] }): boolean {
  return p.enabled && (p.hasKey || p.protocol === 'mock') && defaultSpeechModel(p.protocol) !== undefined;
}

/** 按设置中选定的服务与模型把录音转成文字；设置变化后无需重建，调用时实时读取 */
export class SpeechService {
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly store: Store,
    private readonly create: (config: ProviderConfig) => Transcriber | null = createTranscriber,
  ) {}

  target(): SpeechTarget | null {
    const { speechProviderId, speechModel } = this.store.getSettings();
    if (speechProviderId && speechModel) {
      const p = this.store.getProvider(speechProviderId);
      // 选过之后服务商的协议可能被改成不支持转写的，这时按没选处理
      if (p && usable(p)) return { providerId: p.id, providerName: p.name, model: speechModel };
    }
    for (const p of this.store.listProviders()) {
      const model = usable(p) && defaultSpeechModel(p.protocol);
      if (model) return { providerId: p.id, providerName: p.name, model };
    }
    return null;
  }

  options(): SpeechModelOption[] {
    return this.store
      .listProviders()
      .filter(usable)
      .flatMap((p) => listSpeechModels(p.protocol).map((m) => ({ ...m, providerId: p.id, providerName: p.name })));
  }

  async transcribe(id: string, audio: Uint8Array): Promise<TranscribeResult> {
    const target = this.target();
    const config = target && this.store.getProviderConfig(target.providerId);
    const transcriber = config && this.create(config);
    if (!transcriber) throw new Error(mt('error.speechNoService'));
    const ctl = new AbortController();
    this.running.set(id, ctl);
    try {
      return await transcriber.transcribe({ audio, mimeType: SPEECH_MIME, model: target.model }, ctl.signal);
    } catch (e) {
      throw isMediaGenerationError(e) ? new Error(errorText(e, target), { cause: e }) : e;
    } finally {
      if (this.running.get(id) === ctl) this.running.delete(id);
    }
  }

  cancel(id: string): void {
    this.running.get(id)?.abort();
  }
}

/** media 包的错误文案是中文，而且说的是生成图片、视频，所以按种类另给一份 */
function errorText(e: MediaGenerationError, { providerName: name, model }: SpeechTarget): string {
  switch (e.kind) {
    case 'cancelled':
      return mt('error.speechCancelled');
    case 'auth':
      return mt('error.speechAuth', { name });
    case 'rate_limit':
      return mt('error.speechRateLimit', { name });
    case 'content_policy':
      return mt('error.speechBlocked', { name });
    case 'network':
      return mt('error.speechNetwork', { name });
    case 'timeout':
      return mt('error.speechTimeout', { name });
    case 'invalid_request':
    case 'server': {
      const reason = e.providerMessage?.slice(0, 300) ?? (e.status ? `HTTP ${e.status}` : mt('error.speechNoResult'));
      return mt('error.speechFailed', { name, model, reason });
    }
  }
}
