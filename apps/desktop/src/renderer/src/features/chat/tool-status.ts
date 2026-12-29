import type { ToolResultBlock } from '@huaye/shared';
import type { ToolStatus } from '../../lib/tool-summary';
import type { LiveRun } from '../../stores/chat';

export interface ToolContextInfo {
  results: Map<string, ToolResultBlock>;
  durations: Record<string, number>;
  /** 只给还有调用没做完的消息，其余消息不必跟着流式输出重渲染 */
  run?: LiveRun;
}

export function toolStatus(callId: string, { results, durations, run }: ToolContextInfo): ToolStatus {
  const r = results.get(callId);
  if (r) return r.isError ? 'error' : 'done';
  if (!run) return 'error';
  if (run.approvals.some((a) => a.callId === callId)) return 'waiting';
  if (run.running[callId]) return 'running';
  // 参数刚生成完还没开始执行，或已执行完、在等同一批的其他调用
  if (callId in durations || run.live?.toolCalls.some((c) => c.id === callId)) return 'pending';
  // CLI 引擎不发「开始执行」的事件，消息已落库而没有结果就是正在执行
  return 'running';
}
