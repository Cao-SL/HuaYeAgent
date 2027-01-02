import type { AgentEvent } from '@huaye/shared';

/**
 * 自动模式下一次工具调用的审核状态。只在内存里，刷新后就没有了；审计记录里另有一份。
 * 「判断不了」不留状态：随后的审批卡已经说明了情况
 */
export type CallReview = { phase: 'reviewing'; runId: string } | { phase: 'allow' | 'block'; reason: string };

/** 调用 id → 审核状态 */
export type CallReviews = Readonly<Record<string, CallReview>>;

function without(reviews: CallReviews, drop: (callId: string, review: CallReview) => boolean): CallReviews {
  const kept = Object.entries(reviews).filter(([id, r]) => !drop(id, r));
  return kept.length === Object.keys(reviews).length ? reviews : Object.fromEntries(kept);
}

/** 收到一个运行事件后的审核状态。没有变化时返回原对象：流式输出的每个字都会经过这里，换新对象会让整个对话重渲染 */
export function nextReviews(reviews: CallReviews, e: AgentEvent): CallReviews {
  switch (e.type) {
    case 'auto_review':
      if (!e.outcome) return { ...reviews, [e.callId]: { phase: 'reviewing', runId: e.runId } };
      if (e.outcome.verdict === 'unsure') return without(reviews, (id) => id === e.callId);
      return { ...reviews, [e.callId]: { phase: e.outcome.verdict, reason: e.outcome.reason.trim() } };
    case 'tool_result':
      // 审核途中被插话打断的调用等不到结论，只会等到一个取消的结果
      return without(reviews, (id, r) => id === e.result.callId && r.phase === 'reviewing');
    case 'run_end':
      // 停止或出错时不会再有结论；已经有结论的留着，跑完以后还能看到哪一步是自动放行的
      return without(reviews, (_, r) => r.phase === 'reviewing' && r.runId === e.runId);
    default:
      return reviews;
  }
}
