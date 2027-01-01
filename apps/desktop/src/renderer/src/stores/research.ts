import type { AgentEvent, CanonicalMessage, ResearchSummary } from '@huaye/shared';

/** 正在进行的研究读过哪些来源。一个会话同时只有一次运行，所以每个会话只留一份 */
export interface LiveResearch {
  runId: string;
  summary: ResearchSummary;
}

/**
 * 收到一个运行事件后的研究进度。没有变化时返回原对象：流式输出的每个字都会经过这里。
 *
 * 运行结束就清掉，不管是做完、停止还是出错：最终的来源由主进程存进最后一条回复，
 * 再留一份，两边对不上时就会显示两块，而且刷新后会消失。
 */
export function nextResearch(before: LiveResearch | undefined, e: AgentEvent): LiveResearch | undefined {
  switch (e.type) {
    case 'research':
      return { runId: e.runId, summary: e.summary };
    case 'run_start':
      return undefined;
    case 'run_end':
      return before?.runId === e.runId ? undefined : before;
    default:
      return before;
  }
}

/**
 * 对话末尾要显示的进行中的来源；没有读过任何网页时不显示。
 *
 * @param messages 当前这一轮的消息。来源已经存进其中一条时以它为准，不再显示这一份
 */
export function activeResearch(live: LiveResearch | undefined, runId: string | undefined, messages: readonly CanonicalMessage[]): LiveResearch | undefined {
  // 节流后发的进度可能比运行结束还晚到，对不上正在进行的运行就不显示
  if (!live || live.runId !== runId) return undefined;
  if (!live.summary.sources.some((s) => s.status === 'read')) return undefined;
  return messages.some((m) => m.meta?.sources) ? undefined : live;
}
