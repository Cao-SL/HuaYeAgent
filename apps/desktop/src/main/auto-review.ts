import { reviewAction, reviewEvents, type AskReviewer, type ReviewEvent, type ReviewOutcome } from '@huaye/agent-core';
import {
  lt,
  REVIEW_MAX_BLOCKS_PER_RUN,
  REVIEW_MAX_CONSECUTIVE_BLOCKS,
  type AppSettings,
  type CanonicalMessage,
  type ModelProvider,
  type PermissionMode,
  type ToolCallBlock,
} from '@huaye/shared';

/** 本轮发起过的工具调用，按先后 */
export type CallLog = Array<Pick<ToolCallBlock, 'id' | 'name' | 'input'>>;

export interface RunReviewerDeps {
  mode(): PermissionMode;
  /** 当前这条线上存下来的原始消息（/clear 之后的部分）。不能给压缩过的历史：摘要是 AI 写的 */
  messages(): CanonicalMessage[];
  /** 引擎每判定一次调用就追加一条。子代理的调用不落库，只有这里有 */
  calls: Readonly<CallLog>;
  settings(): Pick<AppSettings, 'reviewProviderId' | 'reviewModel'>;
  isEnabled(providerId: string): boolean;
  /** 不可用时抛错，错误信息会显示在审批卡上 */
  provider(providerId: string): ModelProvider;
  /** 这一轮对话用的服务商和模型 */
  current: { providerId: string; model: string };
  projectRoot: string | null;
  platform: string;
}

/** 判断器能看的上下文：存下来的消息里用户的话和调用，加上本轮已经发起、但不在消息里的调用 */
export function runReviewEvents(messages: readonly CanonicalMessage[], calls: Readonly<CallLog>, current: Pick<ToolCallBlock, 'id' | 'name'>): ReviewEvent[] {
  // 有的服务商每次请求都从头编号，子代理的调用会和主代理的撞号，所以连工具名一起认。
  // 不比入参：CLI 执行前会改写路径，同一次调用两边看到的可能不一样
  const key = (c: Pick<ToolCallBlock, 'id' | 'name'>): string => `${c.id} ${c.name}`;
  const stored = new Set(messages.flatMap((m) => m.content.flatMap((b) => (b.type === 'tool_call' ? [key(b)] : []))));
  return [
    ...reviewEvents(messages, stored.has(key(current)) ? current.id : undefined),
    ...calls.filter((c) => key(c) !== key(current) && !stored.has(key(c))).map((c): ReviewEvent => ({ type: 'call', tool: c.name, input: c.input })),
  ];
}

/** 选中的服务商被删掉或停用时退回对话的模型，不会因为一项过时的设置让每一步都来问人 */
export function reviewTarget(d: Pick<RunReviewerDeps, 'settings' | 'isEnabled' | 'current'>): { providerId: string; model: string } {
  const { reviewProviderId, reviewModel } = d.settings();
  return reviewProviderId && reviewModel && d.isEnabled(reviewProviderId) ? { providerId: reviewProviderId, model: reviewModel } : d.current;
}

/** 一轮运行里的自动审核。计数只在这一轮内有效，每轮新建一个 */
export function createRunReviewer(d: RunReviewerDeps): AskReviewer {
  let streak = 0;
  let total = 0;
  const mode = lt('decision.mode.smart');

  const review = async (req: Parameters<AskReviewer['review']>[0], signal: AbortSignal): Promise<ReviewOutcome> => {
    const { providerId, model } = reviewTarget(d);
    let provider: ModelProvider;
    try {
      provider = d.provider(providerId);
    } catch (e) {
      return { verdict: 'unsure', reason: `审核用的模型不可用：${e instanceof Error ? e.message : String(e)}` };
    }
    return reviewAction(
      {
        action: req.action,
        input: req.call.input,
        askReason: req.askReason,
        events: runReviewEvents(d.messages(), d.calls, req.call),
        projectRoot: d.projectRoot,
        platform: d.platform,
      },
      { provider, model, signal },
    );
  };

  return {
    next() {
      if (d.mode() !== 'smart') return { by: 'user' };
      // 累计的先判断：它不会因为用户批准而解除，说「连续」会让人以为批准一次就好
      if (total >= REVIEW_MAX_BLOCKS_PER_RUN) return { by: 'user', reason: lt('decision.reviewPausedTotal', { mode, count: total }) };
      if (streak >= REVIEW_MAX_CONSECUTIVE_BLOCKS) return { by: 'user', reason: lt('decision.reviewPausedStreak', { mode, count: streak }) };
      return { by: 'reviewer' };
    },
    async review(req, signal) {
      const outcome = await review(req, signal);
      // 被打断的审核结论作废，也不该计数
      if (signal.aborted) return outcome;
      if (outcome.verdict === 'allow') streak = 0;
      else if (outcome.verdict === 'block') {
        streak++;
        total++;
      }
      return outcome;
    },
    userApproved() {
      streak = 0;
    },
  };
}
