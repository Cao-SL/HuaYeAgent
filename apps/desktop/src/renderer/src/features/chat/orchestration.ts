import { ORCHESTRATE_TOOL, type OrchestrationState, type ToolCallBlock, type ToolResultBlock } from '@huaye/shared';
import { toolId } from '../../lib/tool-call';
import type { ToolStatus } from '../../lib/tool-summary';
import { savedOrchestration, settleOrchestration, type LiveOrchestration } from '../../stores/orchestrations';

export type OrchestrationSegment = { kind: 'orchestration'; call: ToolCallBlock } | { kind: 'calls'; calls: ToolCallBlock[] };

/** 把编排从相邻的调用里拆出来：一次要跑几分钟，收进摘要的话就看不到各个子代理做到哪了 */
export function splitOrchestrations(calls: ToolCallBlock[]): OrchestrationSegment[] {
  const out: OrchestrationSegment[] = [];
  for (const call of calls) {
    const last = out.at(-1);
    // 第三方扩展里的同名工具仍带 mcp__ 前缀，不会和自己的混淆
    if (toolId(call.name) === ORCHESTRATE_TOOL) out.push({ kind: 'orchestration', call });
    else if (last?.kind === 'calls') last.calls.push(call);
    else out.push({ kind: 'calls', calls: [call] });
  }
  return out;
}

/** 进度块要显示的状态：存下来的优先，其次是内存里的。都没有（计划不合格、刚开始、刷新前就停了）则不显示 */
export function shownOrchestration(status: ToolStatus, result: ToolResultBlock | undefined, live: LiveOrchestration | undefined): OrchestrationState | undefined {
  const saved = savedOrchestration(result);
  if (saved) return settleOrchestration(saved);
  // 事件可能丢（插话打断、窗口刷新）：工具行已经停下时，进度块不能还在转
  return live?.state && (status === 'done' || status === 'error') ? settleOrchestration(live.state) : live?.state;
}

export interface OrchestrationTally {
  total: number;
  done: number;
  failed: number;
  cancelled: number;
}

export function tallyOrchestration({ stages }: OrchestrationState): OrchestrationTally {
  const agents = stages.flatMap((s) => s.agents);
  const count = (status: (typeof agents)[number]['status']): number => agents.filter((a) => a.status === status).length;
  return { total: agents.length, done: count('done'), failed: count('failed'), cancelled: count('cancelled') };
}
