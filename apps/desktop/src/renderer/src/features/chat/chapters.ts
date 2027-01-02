import { ChapterInputSchema, isChapterTool, type CanonicalMessage, type ChapterBlock, type ToolCallBlock, type ToolResultBlock } from '@huaye/shared';
import { toolId } from '../../lib/tool-call';
import type { ToolStatus } from '../../lib/tool-summary';
import { indexToolResults } from '../../stores/chat';

export type ChapterSegment = { kind: 'chapter'; call: ToolCallBlock } | { kind: 'calls'; calls: ToolCallBlock[] };

/** 去掉宿主前缀后仍带 mcp__ 的是第三方扩展里的同名工具，标的不是这里的章节 */
const isOwnChapterCall = (call: ToolCallBlock): boolean => isChapterTool(call.name) && !toolId(call.name).startsWith('mcp__');

/** 把章节标记从相邻的调用里拆出来：它是对话的分段，收进摘要就看不到了 */
export function splitChapters(calls: ToolCallBlock[]): ChapterSegment[] {
  const out: ChapterSegment[] = [];
  for (const call of calls) {
    const last = out.at(-1);
    if (isOwnChapterCall(call)) out.push({ kind: 'chapter', call });
    else if (last?.kind === 'calls') last.calls.push(call);
    else out.push({ kind: 'calls', calls: [call] });
  }
  return out;
}

const chapterBlock = (result: ToolResultBlock | undefined): ChapterBlock | undefined =>
  result && !result.isError ? result.display?.find((b) => b.type === 'chapter') : undefined;

export type ChapterPhase =
  | { kind: 'chapter'; title: string; summary?: string | undefined }
  /** 失败、停止、等批准、标题不合法，按普通工具调用显示 */
  | { kind: 'plain' };

export function chapterPhase(status: ToolStatus, call: ToolCallBlock, result: ToolResultBlock | undefined): ChapterPhase {
  if (result) {
    const block = chapterBlock(result);
    return block ? { kind: 'chapter', title: block.title, summary: block.summary } : { kind: 'plain' };
  }
  if (status === 'error' || status === 'waiting') return { kind: 'plain' };
  // 结果要等同一批的调用都做完才到，等它的话分隔线会出现在这一章的内容之后
  const input = ChapterInputSchema.safeParse(call.input);
  return input.success ? { kind: 'chapter', title: input.data.title, summary: input.data.summary } : { kind: 'plain' };
}

export interface Chapter {
  /** 标记它的那次工具调用，分隔线上的 data-chapter-id 与它相同 */
  id: string;
  title: string;
  summary?: string | undefined;
}

/** 会话的目录：只收已经标成的章节，按出现的顺序 */
export function chaptersOf(messages: CanonicalMessage[]): Chapter[] {
  const results = indexToolResults(messages);
  const out: Chapter[] = [];
  for (const m of messages) {
    for (const b of m.content) {
      if (b.type !== 'tool_call' || !isOwnChapterCall(b)) continue;
      const block = chapterBlock(results.get(b.id));
      if (block) out.push({ id: b.id, title: block.title, summary: block.summary });
    }
  }
  return out;
}

/** 跳过去之后分隔线停在视口顶部下方一点（scroll-mt-4，16px），也要算已经到了；多留几像素容纳缩放的舍入 */
const REACHED = 24;

/**
 * 正在看的是哪一章；还没到第一章时返回 null。
 *
 * @param dividers 各分隔线的上沿离视口顶部的距离，从上到下
 */
export function currentChapter(dividers: ReadonlyArray<{ id: string; top: number }>, view: { height: number; atEnd: boolean }): string | null {
  const inView = dividers.filter((d) => d.top < view.height);
  // 滚到底时，靠后的短章节到不了顶部，按「滚过顶部」算的话最后几章永远标不上
  if (view.atEnd) return inView.at(-1)?.id ?? null;
  return (inView.findLast((d) => d.top <= REACHED) ?? inView[0])?.id ?? null;
}
