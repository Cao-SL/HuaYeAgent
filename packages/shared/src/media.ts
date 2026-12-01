export interface Asset {
  id: string;
  kind: 'image' | 'video' | 'file' | 'pptx';
  mimeType: string;
  /** 数据目录 assets/ 下的文件名 */
  path: string;
  size: number;
  name?: string;
  conversationId?: string;
  prompt?: string;
  createdAt: number;
}

export interface ImageGenRequest {
  prompt: string;
  model?: string;
  /** 以图生图 / 编辑的参考图（base64） */
  referenceImages?: Array<{ mimeType: string; data: string }>;
  size?: '1024x1024' | '1536x1024' | '1024x1536' | 'auto';
  aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  n?: number;
  quality?: 'low' | 'medium' | 'high' | 'auto';
}

export interface GeneratedMedia {
  mimeType: string;
  data: Uint8Array;
  revisedPrompt?: string;
}

export interface VideoGenRequest {
  prompt: string;
  model?: string;
  referenceImage?: { mimeType: string; data: string };
  aspectRatio?: '16:9' | '9:16';
  durationSeconds?: number;
  resolution?: '720p' | '1080p';
}

export interface MediaProgress {
  /** 0..1，未知时为 undefined */
  progress?: number;
  status: string;
}
