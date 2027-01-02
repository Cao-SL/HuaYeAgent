import { z } from 'zod';

export const MARK_CHAPTER_TOOL = 'mark_chapter';

export const CHAPTER_TITLE_MAX = 40;
export const CHAPTER_SUMMARY_MAX = 150;

/** CLI 引擎里自有工具的名字带 mcp__huaye__ 前缀 */
export const isChapterTool = (name: string): boolean => name === MARK_CHAPTER_TOOL || name.endsWith(`__${MARK_CHAPTER_TOOL}`);

export const ChapterInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, '章节标题不能为空')
    .max(CHAPTER_TITLE_MAX, `章节标题最多 ${CHAPTER_TITLE_MAX} 个字，用短的名词短语`)
    .describe('短的名词短语，如「排查登录失败」「改写权限检查」，不是句子'),
  summary: z.string().trim().max(CHAPTER_SUMMARY_MAX, `概括最多 ${CHAPTER_SUMMARY_MAX} 个字`).optional().describe('一句话说这一章做什么，显示在目录里'),
});
export type ChapterInput = z.infer<typeof ChapterInputSchema>;

/** 工具结果里的展示块：这次标记成立了。界面的分隔线和目录都认它 */
export interface ChapterBlock {
  type: 'chapter';
  title: string;
  summary?: string;
}
