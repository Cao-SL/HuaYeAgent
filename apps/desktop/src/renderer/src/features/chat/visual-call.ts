import { isVisualTool, type ChartBlock, type ToolCallBlock, type ToolResultBlock, type WidgetBlock } from '@huaye/shared';
import { toolId } from '../../lib/tool-call';
import type { ToolStatus } from '../../lib/tool-summary';

export type VisualSegment = { kind: 'visual'; call: ToolCallBlock } | { kind: 'calls'; calls: ToolCallBlock[] };

/** 去掉宿主前缀后仍带 mcp__ 的是第三方扩展里的同名工具，结果里没有能画的内容 */
const isOwnVisualCall = (call: ToolCallBlock): boolean => isVisualTool(call.name) && !toolId(call.name).startsWith('mcp__');

/** 把画图的调用从相邻的调用里拆出来：图是回复的一部分，要出现在它该在的位置，不能收进摘要 */
export function splitVisuals(calls: ToolCallBlock[]): VisualSegment[] {
  const out: VisualSegment[] = [];
  for (const call of calls) {
    const last = out.at(-1);
    if (isOwnVisualCall(call)) out.push({ kind: 'visual', call });
    else if (last?.kind === 'calls') last.calls.push(call);
    else out.push({ kind: 'calls', calls: [call] });
  }
  return out;
}

export type VisualPhase =
  | { kind: 'working' }
  | { kind: 'visual'; block: ChartBlock | WidgetBlock }
  /** 失败、停止、等批准，或结果里没有图，按普通工具调用显示 */
  | { kind: 'plain' };

export function visualPhase(status: ToolStatus, result: ToolResultBlock | undefined): VisualPhase {
  if (result && !result.isError) {
    const block = result.display?.find((b) => b.type === 'chart' || b.type === 'widget');
    return block ? { kind: 'visual', block } : { kind: 'plain' };
  }
  // done 而没有结果：已经画完，在等同一批的其他调用。图还没出来，对用户来说仍然是正在画
  return { kind: status === 'error' || status === 'waiting' ? 'plain' : 'working' };
}
