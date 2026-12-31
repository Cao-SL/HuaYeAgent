import type { Protocol } from '@huaye/shared';
import type { MediaProtocol } from './registry';
import type { SpeechModel } from './types';

export interface SpeechModelEntry extends SpeechModel {
  protocol: MediaProtocol;
}

/**
 * 语音转写模型。每个协议下第一项是默认模型。
 * 不并进 MEDIA_MODELS：那张表的 kind 牵着图片 / 视频的设置、工具和界面，转写用不到那些。
 */
export const SPEECH_MODELS: readonly SpeechModelEntry[] = [
  { protocol: 'openai', id: 'gpt-4o-mini-transcribe', displayName: 'GPT-4o mini Transcribe' },
  { protocol: 'openai', id: 'gpt-4o-transcribe', displayName: 'GPT-4o Transcribe' },
  // 很多 OpenAI 兼容的中转服务只有这一个
  { protocol: 'openai', id: 'whisper-1', displayName: 'Whisper' },
  // Gemini 没有专门的转写模型，用能听音频的对话模型；id 取自 packages/providers 的模型登记表。
  // 更便宜的 2.5 Flash-Lite 不作默认：官方只对用过 2.5 系列的项目开放，新用户会直接报错
  { protocol: 'gemini', id: 'gemini-3-flash-preview', displayName: 'Gemini 3 Flash' },
  { protocol: 'gemini', id: 'gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite' },
  { protocol: 'gemini', id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
  { protocol: 'mock', id: 'mock-transcribe', displayName: 'Mock Transcribe' },
];

/** 列出某协议的转写模型；不支持转写的协议返回空数组。 */
export function listSpeechModels(protocol: Protocol): SpeechModel[] {
  return SPEECH_MODELS.filter((m) => m.protocol === protocol).map(({ id, displayName }) => ({ id, displayName }));
}

export function defaultSpeechModel(protocol: Protocol): string | undefined {
  return SPEECH_MODELS.find((m) => m.protocol === protocol)?.id;
}
