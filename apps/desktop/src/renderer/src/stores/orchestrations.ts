import type { AgentEvent, OrchestrationAgent, OrchestrationState, ToolResultBlock } from '@huaye/shared';

/** 一次编排的最新状态。跑完后的那一份随工具结果存下来，这里只管它落库之前、以及没有等到结果的 */
export interface LiveOrchestration {
  runId: string;
  /** 不会再有新进度：结果到了，或者那次运行已经结束 */
  ended: boolean;
  /** 最终状态已经存进消息里时没有：一份可能有十几篇结论，不必留两份 */
  state?: OrchestrationState;
}

/** 调用 id → 编排的状态 */
export type Orchestrations = Readonly<Record<string, LiveOrchestration>>;

/** 没有编排过的会话共用同一个空对象 */
export const NO_ORCHESTRATIONS: Orchestrations = {};

const unfinished = (a: OrchestrationAgent): boolean => a.status === 'pending' || a.status === 'running';

/** 不会再有进度了：还没做完的都算已取消，否则会一直转圈。都做完了就返回原对象 */
export function settleOrchestration(state: OrchestrationState): OrchestrationState {
  if (!state.stages.some((s) => s.agents.some(unfinished))) return state;
  return {
    ...state,
    stages: state.stages.map((s) => ({ ...s, agents: s.agents.map((a) => (unfinished(a) ? { ...a, status: 'cancelled' as const } : a)) })),
  };
}

/** 工具结果里存下来的最终状态 */
export const savedOrchestration = (result: ToolResultBlock | undefined): OrchestrationState | undefined =>
  result?.display?.find((b) => b.type === 'orchestration')?.state;

const end = (o: LiveOrchestration): LiveOrchestration => ({ ...o, ended: true, ...(o.state ? { state: settleOrchestration(o.state) } : {}) });

/** 收到一个运行事件后的编排状态。没有变化时返回原对象：流式输出的每个字都会经过这里 */
export function nextOrchestrations(all: Orchestrations, e: AgentEvent): Orchestrations {
  switch (e.type) {
    case 'orchestration': {
      const before = all[e.callId];
      // 进度是节流后发的，可能比结果晚到，不能让已经结束的又转起来。换了一次运行则是编号重复，算新的
      if (before?.ended && before.runId === e.runId) return all;
      return { ...all, [e.callId]: { runId: e.runId, ended: false, state: e.state } };
    }
    case 'tool_result': {
      const { callId } = e.result;
      // 同一批调用都做完，结果才会写进消息，在那之前先显示这一份
      const saved = savedOrchestration(e.result);
      if (saved) return { ...all, [callId]: { runId: e.runId, ended: true, state: saved } };
      const before = all[callId];
      return before && !before.ended && before.runId === e.runId ? { ...all, [callId]: end(before) } : all;
    }
    case 'message_end': {
      const stored = e.message.content.flatMap((b) => (b.type === 'tool_result' && all[b.callId]?.state && savedOrchestration(b) ? [b.callId] : []));
      if (!stored.length) return all;
      return { ...all, ...Object.fromEntries(stored.map((id) => [id, { runId: e.runId, ended: true }])) };
    }
    case 'run_end': {
      const open = Object.entries(all).filter(([, o]) => o.runId === e.runId && !o.ended);
      return open.length ? { ...all, ...Object.fromEntries(open.map(([id, o]) => [id, end(o)])) } : all;
    }
    default:
      return all;
  }
}
