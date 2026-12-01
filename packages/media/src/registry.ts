import type { Protocol } from '@huaye/shared';
import type { MediaModel } from './types';

export type MediaProtocol = Extract<Protocol, 'openai' | 'gemini' | 'mock'>;

export interface MediaModelEntry extends MediaModel {
  protocol: MediaProtocol;
  /**
   * 官方已宣布在 Gemini API 下线（Imagen 4：2026-08-17；Veo 2/3.0：2026-06-30）。
   * 仍保留以兼容提供同名接口的中转服务；UI 可据此弱化显示。
   */
  deprecated?: boolean;
}

/** 内置媒体模型。每个协议下同类型的第一项是默认模型。 */
export const MEDIA_MODELS: readonly MediaModelEntry[] = [
  // OpenAI 图片
  { protocol: 'openai', kind: 'image', id: 'gpt-image-1', displayName: 'GPT Image 1', supportsReference: true },
  { protocol: 'openai', kind: 'image', id: 'dall-e-3', displayName: 'DALL·E 3', supportsReference: false },
  // OpenAI 视频
  { protocol: 'openai', kind: 'video', id: 'sora-2', displayName: 'Sora 2', supportsReference: true },
  { protocol: 'openai', kind: 'video', id: 'sora-2-pro', displayName: 'Sora 2 Pro', supportsReference: true },
  // Gemini 图片
  {
    protocol: 'gemini',
    kind: 'image',
    id: 'gemini-2.5-flash-image',
    displayName: 'Gemini 2.5 Flash Image',
    supportsReference: true,
  },
  {
    protocol: 'gemini',
    kind: 'image',
    id: 'imagen-4.0-generate-001',
    displayName: 'Imagen 4',
    supportsReference: false,
    deprecated: true,
  },
  {
    protocol: 'gemini',
    kind: 'image',
    id: 'imagen-4.0-ultra-generate-001',
    displayName: 'Imagen 4 Ultra',
    supportsReference: false,
    deprecated: true,
  },
  {
    protocol: 'gemini',
    kind: 'image',
    id: 'imagen-4.0-fast-generate-001',
    displayName: 'Imagen 4 Fast',
    supportsReference: false,
    deprecated: true,
  },
  // Gemini 视频
  { protocol: 'gemini', kind: 'video', id: 'veo-3.0-generate-001', displayName: 'Veo 3', supportsReference: true, deprecated: true },
  {
    protocol: 'gemini',
    kind: 'video',
    id: 'veo-3.0-fast-generate-001',
    displayName: 'Veo 3 Fast',
    supportsReference: true,
    deprecated: true,
  },
  { protocol: 'gemini', kind: 'video', id: 'veo-2.0-generate-001', displayName: 'Veo 2', supportsReference: true, deprecated: true },
  // mock
  { protocol: 'mock', kind: 'image', id: 'mock-image', displayName: 'Mock Image', supportsReference: true },
  { protocol: 'mock', kind: 'video', id: 'mock-video', displayName: 'Mock Video', supportsReference: true },
];

/** 列出某协议支持的媒体模型；不支持媒体生成的协议返回空数组。 */
export function listMediaModels(protocol: Protocol, kind?: 'image' | 'video'): MediaModel[] {
  return MEDIA_MODELS.filter((m) => m.protocol === protocol && (kind === undefined || m.kind === kind)).map(
    ({ id, displayName, kind: k, supportsReference }) => ({ id, displayName, kind: k, supportsReference }),
  );
}

export function defaultMediaModel(protocol: Protocol, kind: 'image' | 'video'): string | undefined {
  return MEDIA_MODELS.find((m) => m.protocol === protocol && m.kind === kind)?.id;
}
