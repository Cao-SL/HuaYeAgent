import type { Asset, DeckRecord, GeneratedMedia, ImageGenRequest, MediaProgress, VideoGenRequest } from '@huaye/shared';

/**
 * 工具需要的宿主服务。由 Electron 主进程实现并注入 ToolContext.services。
 * 每项都可缺省：缺省时对应工具会返回友好的错误提示。
 */
export interface ToolServices {
  assets: {
    save(
      data: Uint8Array,
      meta: { mimeType: string; name?: string; prompt?: string; kind?: Asset['kind'] },
    ): Promise<Asset>;
    read(id: string): Promise<{ asset: Asset; data: Uint8Array } | null>;
  };
  media?: {
    imageAvailable(): boolean;
    videoAvailable(): boolean;
    generateImage(req: ImageGenRequest, signal: AbortSignal): Promise<GeneratedMedia[]>;
    generateVideo(req: VideoGenRequest, onProgress: (p: MediaProgress) => void, signal: AbortSignal): Promise<GeneratedMedia>;
  };
  decks?: {
    get(id: string): DeckRecord | undefined;
    save(input: { id?: string; title: string; deck: unknown }): DeckRecord;
    /** 本会话最近的演示文稿 */
    latest?(): DeckRecord | undefined;
  };
  web?: {
    fetch(url: string, signal: AbortSignal): Promise<{ status: number; contentType: string; body: string; finalUrl: string }>;
    search?(query: string, signal: AbortSignal): Promise<Array<{ title: string; url: string; snippet: string }>>;
  };
}
