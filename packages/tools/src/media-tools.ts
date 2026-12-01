import { z } from 'zod';
import { defineTool, textResult } from '@huaye/agent-core';
import { summaryOf, type MediaOutputBlock } from '@huaye/shared';
import type { ToolServices } from './services';

const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4'] as const;

function base64(data: Uint8Array): string {
  return Buffer.from(data).toString('base64');
}

export const generateImageTool = defineTool<
  { prompt: string; aspect_ratio?: (typeof ASPECTS)[number]; count?: number; reference_asset_ids?: string[] },
  ToolServices
>({
  name: 'generate_image',
  title: '生成图片',
  description:
    '根据文字描述生成图片，生成结果会直接展示给用户。prompt 要具体：主体、风格、构图、光线、色彩等，可以用英文以获得更好效果。如需基于用户上传的图片修改，传入 reference_asset_ids。',
  inputSchema: z.object({
    prompt: z.string().min(1).describe('详细的图片描述'),
    aspect_ratio: z.enum(ASPECTS).optional().describe('宽高比，默认 1:1'),
    count: z.number().int().min(1).max(4).optional().describe('生成数量，默认 1'),
    reference_asset_ids: z.array(z.string()).optional().describe('参考图的 asset ID'),
  }),
  kind: 'generate',
  loading: 'deferred',
  summary: '根据文字描述生成图片（也可基于参考图修改）',
  timeoutMs: 300_000,
  describe: (i) => ({ tool: 'generate_image', kind: 'generate', ...summaryOf('action.generateImage', { prompt: i.prompt.slice(0, 60) }) }),
  async execute(i, ctx) {
    const media = ctx.services.media;
    if (!media?.imageAvailable()) {
      return textResult('未配置图片生成模型。请告诉用户在「设置 → 图片与视频」中选择一个图片生成模型（需要 OpenAI 或 Gemini 服务）。', true);
    }
    const refs: Array<{ mimeType: string; data: string }> = [];
    for (const id of i.reference_asset_ids ?? []) {
      const a = await ctx.services.assets.read(id);
      if (a) refs.push({ mimeType: a.asset.mimeType, data: base64(a.data) });
    }
    ctx.progress('正在生成图片…');
    const sizeMap: Record<string, '1024x1024' | '1536x1024' | '1024x1536'> = {
      '1:1': '1024x1024',
      '16:9': '1536x1024',
      '4:3': '1536x1024',
      '9:16': '1024x1536',
      '3:4': '1024x1536',
    };
    const results = await media.generateImage(
      {
        prompt: i.prompt,
        aspectRatio: i.aspect_ratio,
        size: sizeMap[i.aspect_ratio ?? '1:1'],
        n: i.count ?? 1,
        referenceImages: refs.length ? refs : undefined,
      },
      ctx.signal,
    );
    if (!results.length) return textResult('图片生成没有返回结果', true);
    const display: MediaOutputBlock[] = [];
    for (const r of results) {
      const asset = await ctx.services.assets.save(r.data, { mimeType: r.mimeType, prompt: i.prompt, kind: 'image' });
      display.push({ type: 'media_output', kind: 'image', assetId: asset.id, mimeType: r.mimeType, prompt: i.prompt });
    }
    return {
      content: [
        {
          type: 'text',
          text: `已生成 ${display.length} 张图片并展示给用户（asset_id：${display.map((d) => d.assetId).join(', ')}）。可以在 PPT 中通过 { "assetId": "..." } 引用这些图片。`,
        },
      ],
      display,
    };
  },
});

export const generateVideoTool = defineTool<
  { prompt: string; aspect_ratio?: '16:9' | '9:16'; duration_seconds?: number; reference_asset_id?: string },
  ToolServices
>({
  name: 'generate_video',
  title: '生成视频',
  description:
    '根据文字描述生成短视频（通常需要 1~5 分钟），结果会直接展示给用户。prompt 应描述画面主体、动作、镜头运动、风格与氛围。可传入一张参考图作为首帧。',
  inputSchema: z.object({
    prompt: z.string().min(1),
    aspect_ratio: z.enum(['16:9', '9:16']).optional(),
    duration_seconds: z.number().int().min(2).max(20).optional(),
    reference_asset_id: z.string().optional(),
  }),
  kind: 'generate',
  loading: 'deferred',
  summary: '根据文字描述生成短视频（耗时较长）',
  timeoutMs: 15 * 60_000,
  describe: (i) => ({ tool: 'generate_video', kind: 'generate', ...summaryOf('action.generateVideo', { prompt: i.prompt.slice(0, 60) }) }),
  async execute(i, ctx) {
    const media = ctx.services.media;
    if (!media?.videoAvailable()) {
      return textResult('未配置视频生成模型。请告诉用户在「设置 → 图片与视频」中选择一个视频生成模型（Gemini Veo 或 OpenAI Sora）。', true);
    }
    let ref: { mimeType: string; data: string } | undefined;
    if (i.reference_asset_id) {
      const a = await ctx.services.assets.read(i.reference_asset_id);
      if (a) ref = { mimeType: a.asset.mimeType, data: base64(a.data) };
    }
    ctx.progress('已提交视频生成任务…');
    const r = await media.generateVideo(
      { prompt: i.prompt, aspectRatio: i.aspect_ratio, durationSeconds: i.duration_seconds, referenceImage: ref },
      (p) => ctx.progress(`${p.status}${p.progress !== undefined ? ` ${Math.round(p.progress * 100)}%` : ''}`),
      ctx.signal,
    );
    const asset = await ctx.services.assets.save(r.data, { mimeType: r.mimeType, prompt: i.prompt, kind: 'video' });
    const kind = r.mimeType.startsWith('video/') ? 'video' : 'image';
    return {
      content: [{ type: 'text', text: `视频已生成并展示给用户（asset_id：${asset.id}）。` }],
      display: [{ type: 'media_output', kind, assetId: asset.id, mimeType: r.mimeType, prompt: i.prompt }],
    };
  },
});
