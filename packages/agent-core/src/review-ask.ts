import { actionText, lt, type ActionDescriptor, type AgentEvent, type ApprovalRequest, type Decision, type LocalizedText, type ToolCallBlock } from '@huaye/shared';
import type { ReviewOutcome } from './auto-review';

/** 自动模式下替用户回答「询问」的一方，由宿主提供；上下文从哪来、用哪个模型、计数都是它的事 */
export interface AskReviewer {
  /**
   * 现在的「询问」该谁来答。user：照常弹审批卡，reason 是换上去的原因（连续被拦而暂停时说明为什么又来问了）。
   * 每次都现问：模式和暂停状态在一轮里会变
   */
  next(): { by: 'reviewer' } | { by: 'user'; reason?: LocalizedText };
  review(req: { call: ToolCallBlock; action: ActionDescriptor; askReason: string }, signal: AbortSignal): Promise<ReviewOutcome>;
  /** 用户在审批卡上批准了一次 */
  userApproved(): void;
}

export type AskStep =
  | { kind: 'allow'; outcome: ReviewOutcome }
  /** text 是给模型看的失败原因 */
  | { kind: 'block'; outcome: ReviewOutcome; text: string }
  /** 审核期间被停止或插话打断，结论作废 */
  | { kind: 'interrupted' }
  /** 弹审批卡；reason 有值时代替规则给的原因 */
  | { kind: 'ask'; outcome?: ReviewOutcome; reason?: LocalizedText };

/** 审批卡上放得下的长度；判断器出错时带的原始报错可能很长 */
const DETAIL_MAX = 120;

const blockedText = (reason: string): string =>
  `自动审核拦下了这个操作，没有执行。原因：${reason}\n不要换一种写法来达到同样的效果；如果这一步确实需要，向用户说明情况，由用户决定。`;

/** 判断器的网络请求不一定马上响应取消，不能让「停止」等它。被打断时返回 null */
async function orAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T | null> {
  let stop: (() => void) | undefined;
  const aborted = new Promise<null>((resolve) => {
    stop = () => resolve(null);
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([p, aborted]);
  } finally {
    if (stop) signal.removeEventListener('abort', stop);
  }
}

/**
 * 规则给出「询问」之后、弹审批卡之前的一步，两种引擎共用。
 * 只有明确的放行结论才返回 allow：判断器抛错、被打断都不会变成放行。
 */
export async function reviewAsk(
  deps: { reviewer?: AskReviewer; emit(e: AgentEvent): void },
  runId: string,
  req: { call: ToolCallBlock; action: ActionDescriptor; decision: Decision },
  signal: AbortSignal,
): Promise<AskStep> {
  const { reviewer } = deps;
  if (!reviewer) return { kind: 'ask' };
  const next = reviewer.next();
  if (next.by === 'user') return { kind: 'ask', ...(next.reason ? { reason: next.reason } : {}) };
  if (signal.aborted) return { kind: 'interrupted' };

  const callId = req.call.id;
  deps.emit({ type: 'auto_review', runId, callId });
  const reviewed = reviewer
    .review({ call: req.call, action: req.action, askReason: req.decision.reason }, signal)
    .catch((e: unknown): ReviewOutcome => ({ verdict: 'unsure', reason: e instanceof Error ? e.message : String(e) }));
  const outcome = await orAborted(reviewed, signal);
  // 结论和打断同时到达时以打断为准：用户刚说了别的，放行的依据可能已经变了
  if (!outcome || signal.aborted) return { kind: 'interrupted' };
  deps.emit({ type: 'auto_review', runId, callId, outcome: { verdict: outcome.verdict, reason: outcome.reason } });

  switch (outcome.verdict) {
    case 'allow':
      return { kind: 'allow', outcome };
    case 'block':
      return { kind: 'block', outcome, text: blockedText(outcome.reason) };
    case 'unsure': {
      const flat = outcome.reason.replace(/\s+/g, ' ').trim();
      const detail = flat.length > DETAIL_MAX ? `${flat.slice(0, DETAIL_MAX)}…` : flat;
      return { kind: 'ask', outcome, reason: lt('decision.reviewUnsure', { mode: lt('decision.mode.smart'), detail }) };
    }
  }
}

/** 审批卡上写的原因：判断器给了就用它的，否则是规则的 */
export function askReason(step: AskStep, decision: Decision): Pick<ApprovalRequest, 'reason' | 'reasonRef'> {
  if (step.kind === 'ask' && step.reason) return { reason: actionText(step.reason), reasonRef: step.reason };
  return { reason: decision.reason, ...(decision.reasonRef ? { reasonRef: decision.reasonRef } : {}) };
}
