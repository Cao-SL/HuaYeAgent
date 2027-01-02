import type { ProviderConfig } from '@huaye/shared';
import OpenAI, { toFile } from 'openai';
import { MediaGenerationError, throwIfAborted, toMediaError } from './errors';
import { createOpenAIClient } from './openai-image';
import { defaultSpeechModel, listSpeechModels } from './speech-registry';
import type { MediaGeneratorOptions, SpeechModel, Transcriber, TranscriberRequest } from './types';
import { asRecord, asString, requireAudio } from './util';

/** OpenAI 语音转写：POST {base}/audio/transcriptions（multipart） */
export class OpenAITranscriber implements Transcriber {
  private readonly client: OpenAI;

  constructor(
    private readonly config: ProviderConfig,
    opts: MediaGeneratorOptions = {},
  ) {
    this.client = createOpenAIClient(config, opts);
  }

  get providerId(): string {
    return this.config.id;
  }

  listModels(): SpeechModel[] {
    return listSpeechModels('openai');
  }

  async transcribe(req: TranscriberRequest, signal: AbortSignal): Promise<{ text: string }> {
    try {
      throwIfAborted(signal);
      const audio = requireAudio(req.audio);
      const model = req.model || defaultSpeechModel('openai') || 'gpt-4o-mini-transcribe';
      // 服务商靠文件名的扩展名认格式，不能省
      const file = await toFile(audio, `speech.${extOf(req.mimeType)}`, { type: req.mimeType });
      // json 是几个模型都支持的唯一格式（gpt-4o 系列不接受 text）
      const res: unknown = await this.client.audio.transcriptions.create({ model, file, response_format: 'json' }, { signal });
      const text = asString(asRecord(res).text);
      // 地址填错时中转服务常以 200 返回一整页 HTML，不能把它当成转写结果
      if (text === undefined) throw new MediaGenerationError('server', '服务商没有返回转写结果');
      return { text: text.trim() };
    } catch (err) {
      throw toMediaError(err, signal);
    }
  }
}

/** audio/wav → wav、audio/webm;codecs=opus → webm */
function extOf(mimeType: string): string {
  return /^audio\/(?:x-)?([a-z0-9]+)/i.exec(mimeType)?.[1]?.toLowerCase() ?? 'wav';
}
