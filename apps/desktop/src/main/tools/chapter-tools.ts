import { defineTool, textResult } from '@huaye/agent-core';
import { ChapterInputSchema, MARK_CHAPTER_TOOL, summaryOf, type ChapterInput } from '@huaye/shared';
import type { ToolServices } from '@huaye/tools';
import type { HostTool, HostToolFactory } from './index';
import { RunQuota } from './run-quota';

/** 一轮里标这么多章，多半是模型每调一次工具就标一次，目录会失去意义 */
export const MAX_CHAPTERS_PER_RUN = 12;

/**
 * 章节标记。只是在会话里留一个记号：不动文件、不联网，所以 kind 是 meta，任何权限模式下都不用批准。
 * 章节不另存：界面从这条工具调用和它的结果里读出分隔线和目录。
 */
export function chapterTools(): HostToolFactory {
  const quota = new RunQuota(MAX_CHAPTERS_PER_RUN);
  return ({ conversationId }) => [
    defineTool<ChapterInput, ToolServices>({
      name: MARK_CHAPTER_TOOL,
      title: '标记章节',
      description:
        '标记会话进入新的一章。用户会在对话里看到一条带标题的分隔线，并能从目录跳到各章。' +
        '用在：工作转到明显不同的阶段时，例如从了解情况转到动手实现、改完转到验证、用户换了一个不相关的话题。在新阶段的第一步之前调用。' +
        '少用：一章对应一段连贯的工作，一次会话通常 3 到 8 章，不要每调一次工具就标一次；简短的问答不需要章节，会话的第一条消息也不用标（开头本身就是第一章）。' +
        '标记之后直接继续工作，不用向用户说明标了章节。',
      inputSchema: ChapterInputSchema,
      kind: 'meta',
      readOnly: true,
      // 子代理的过程不显示在主对话里，标了也没有地方显示
      mainAgentOnly: true,
      describe: (i) => ({ tool: MARK_CHAPTER_TOOL, kind: 'meta', ...summaryOf('action.markChapter', { title: i.title }) }),
      execute: (i, ctx) =>
        Promise.resolve(
          quota.take(conversationId, ctx.runId)
            ? { ...textResult(`已标记章节「${i.title}」。`), display: [{ type: 'chapter' as const, title: i.title, ...(i.summary ? { summary: i.summary } : {}) }] }
            : textResult(`这一轮已经标了 ${MAX_CHAPTERS_PER_RUN} 个章节，不再标新的。章节只在工作阶段明显变化时标。`, true),
        ),
    }) as HostTool,
  ];
}
