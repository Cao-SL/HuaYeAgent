import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { newId, type AgentEvent, type ApprovalResponse, type GuardedFs, type ModelProvider, type ToolResultBlock } from '@huaye/shared';
import type { ReviewOutcome } from './auto-review';
import { runAgent, StepInterrupter, type AgentDeps } from './loop';
import { FileReadState } from './read-state';
import type { AskReviewer } from './review-ask';
import { defineTool, textResult, ToolRegistry } from './tool';

const executed = vi.fn();
const danger = defineTool({
  name: 'danger',
  title: '危险',
  description: '',
  inputSchema: z.object({}),
  kind: 'execute',
  describe: () => ({ tool: 'danger', kind: 'execute', summary: '危险' }),
  execute: async () => {
    executed();
    return textResult('做了');
  },
});

/** 模型先调一次工具，再收尾 */
function provider(): ModelProvider {
  let n = 0;
  return {
    config: { id: 'f', name: 'f', protocol: 'mock', apiKey: '', enabled: true },
    listModels: async () => [],
    async *stream() {
      if (n++ === 0) {
        yield { type: 'tool_call_start', id: 't1', name: 'danger' };
        yield { type: 'tool_call_delta', id: 't1', argsJson: '{}' };
        yield { type: 'done', stopReason: 'tool_use' };
      } else {
        yield { type: 'text_delta', text: '好了' };
        yield { type: 'done', stopReason: 'end' };
      }
    },
  };
}

type Reviewed = ReviewOutcome | ((signal: AbortSignal) => Promise<ReviewOutcome>);
const reviewerOf = (r: Reviewed): AskReviewer & { userApproved: ReturnType<typeof vi.fn> } => ({
  next: () => ({ by: 'reviewer' }),
  review: (_req, signal) => (typeof r === 'function' ? r(signal) : Promise.resolve(r)),
  userApproved: vi.fn(),
});

async function run(o: { reviewer?: AskReviewer; verdict?: 'allow' | 'ask' | 'deny'; choice?: ApprovalResponse['choice']; signal?: AbortSignal; interrupter?: StepInterrupter } = {}) {
  executed.mockClear();
  const events: AgentEvent[] = [];
  const audits: Array<ReviewOutcome | undefined> = [];
  const outcomes: string[] = [];
  const deps: AgentDeps<unknown> = {
    provider: provider(),
    tools: new ToolRegistry().register(danger),
    permissions: { check: () => ({ verdict: o.verdict ?? 'ask', reason: '规则的原因', reasonRef: { key: 'decision.execAsk' } }) },
    permissionContext: () => ({ mode: 'smart', projectRoot: null, rules: [] }),
    requestApproval: async (req) => ({ requestId: req.id, choice: o.choice ?? 'allow_once' }),
    ...(o.reviewer ? { reviewer: o.reviewer } : {}),
    toolContext: (call, signal, progress) => ({ cwd: '/', projectRoot: null, conversationId: 'c', runId: 'r', callId: call.id, fs: {} as GuardedFs, exec: null, signal, progress, readState: new FileReadState(), services: {} }),
    describeContext: () => ({ cwd: '/', projectRoot: null, resolvePath: (p) => p }),
    audit: (_a, _d, _c, review) => audits.push(review),
    auditOutcome: (_id, outcome) => outcomes.push(outcome),
    emit: (e) => events.push(e),
  };
  const r = await runAgent(deps, {
    conversationId: 'c',
    model: 'm',
    history: [{ id: newId('msg'), role: 'user', content: [{ type: 'text', text: '做' }], createdAt: 0 }],
    signal: o.signal ?? new AbortController().signal,
    ...(o.interrupter ? { interrupter: o.interrupter } : {}),
  });
  const result = r.messages.flatMap((m) => m.content).find((b): b is ToolResultBlock => b.type === 'tool_result');
  return {
    r,
    audits,
    outcomes,
    isError: !!result?.isError,
    text: result?.content.map((c) => (c.type === 'text' ? c.text : '')).join('') ?? '',
    steps: events.flatMap((e) => (e.type === 'auto_review' ? [e.outcome?.verdict ?? 'start'] : e.type.startsWith('approval_') ? [e.type] : [])),
    request: events.flatMap((e) => (e.type === 'approval_request' ? [e.request] : []))[0],
  };
}

describe('自研循环：规则给出「询问」后先审核', () => {
  it('放行：不弹审批卡，直接执行，结论写进审计', async () => {
    const reviewer = reviewerOf({ verdict: 'allow', reason: '正常操作' });
    const x = await run({ reviewer });
    expect(x.steps).toEqual(['start', 'allow']);
    expect(executed).toHaveBeenCalledTimes(1);
    expect(x.audits).toEqual([{ verdict: 'allow', reason: '正常操作' }]);
    expect(x.outcomes).toEqual(['ok']);
    expect(reviewer.userApproved).not.toHaveBeenCalled();
  });

  it('拦下：不执行也不弹卡，原因和「不要换写法」交给模型，审计按拒绝记，运行继续', async () => {
    const x = await run({ reviewer: reviewerOf({ verdict: 'block', reason: '会删掉用户的照片' }) });
    expect(x.steps).toEqual(['start', 'block']);
    expect(executed).not.toHaveBeenCalled();
    expect(x.isError).toBe(true);
    for (const part of ['自动审核', '会删掉用户的照片', '不要换一种写法来达到同样的效果', '由用户决定']) expect(x.text).toContain(part);
    expect(x.outcomes).toEqual(['denied']);
    expect(x.r.reason).toBe('done');
  });

  it('判断不了：弹审批卡，写明没能判断，过长的报错截短；批准后执行', async () => {
    const reviewer = reviewerOf({ verdict: 'unsure', reason: `判断器出错：\n${'x'.repeat(500)}` });
    const x = await run({ reviewer });
    expect(x.steps).toEqual(['start', 'unsure', 'approval_request', 'approval_resolved']);
    expect(x.request?.reasonRef?.key).toBe('decision.reviewUnsure');
    expect(x.request?.reason).toMatch(/^自动模式：没能判断.*判断器出错： x+…/);
    expect(x.request!.reason.length).toBeLessThan(200);
    expect(executed).toHaveBeenCalledTimes(1);
    expect(reviewer.userApproved).toHaveBeenCalledTimes(1);
  });

  it('判断器抛错：同样是判断不了，不会放行', async () => {
    const x = await run({ reviewer: reviewerOf(() => Promise.reject(new Error('坏了'))), choice: 'deny' });
    expect(x.steps).toEqual(['start', 'unsure', 'approval_request', 'approval_resolved']);
    expect(x.request?.reason).toContain('坏了');
    expect(executed).not.toHaveBeenCalled();
  });

  it('暂停时直接弹审批卡，原因换成暂停的说明；拒绝不算批准', async () => {
    const reviewer = { ...reviewerOf({ verdict: 'allow', reason: '' }), next: () => ({ by: 'user' as const, reason: { key: 'decision.reviewPausedStreak' as const, params: { mode: '自动模式', count: 3 } } }) };
    const x = await run({ reviewer, choice: 'deny' });
    expect(x.steps).toEqual(['approval_request', 'approval_resolved']);
    expect(x.request?.reason).toBe('自动模式：已经连续拦下 3 次，这一轮余下的操作改为由你确认');
    expect(x.request?.reasonRef?.key).toBe('decision.reviewPausedStreak');
    expect(reviewer.userApproved).not.toHaveBeenCalled();
  });

  it('没有审核者、或它说不审核：和原来一样弹卡，用规则的原因', async () => {
    const plain = { ...reviewerOf({ verdict: 'allow', reason: '' }), next: () => ({ by: 'user' as const }) };
    for (const x of [await run(), await run({ reviewer: plain })]) {
      expect(x.steps).toEqual(['approval_request', 'approval_resolved']);
      expect(x.request).toMatchObject({ reason: '规则的原因', reasonRef: { key: 'decision.execAsk' } });
      expect(x.audits).toEqual([undefined]);
    }
  });

  it('规则已经放行或拒绝的不审核', async () => {
    for (const verdict of ['allow', 'deny'] as const) {
      const x = await run({ verdict, reviewer: reviewerOf({ verdict: 'allow', reason: '' }) });
      expect(x.steps).toEqual([]);
      expect(executed).toHaveBeenCalledTimes(verdict === 'allow' ? 1 : 0);
    }
  });

  it('审核期间停止：不等判断器响应，也不执行，按取消记审计', async () => {
    const ctrl = new AbortController();
    const x = await run({
      signal: ctrl.signal,
      reviewer: reviewerOf(() => {
        setTimeout(() => ctrl.abort());
        return new Promise(() => undefined);
      }),
    });
    expect(x.r.reason).toBe('cancelled');
    expect(x.steps).toEqual(['start']);
    expect(x.outcomes).toEqual(['cancelled']);
    expect(executed).not.toHaveBeenCalled();
  });

  it('审核期间插话：即使同时得出放行也作废，运行继续', async () => {
    const interrupter = new StepInterrupter();
    let seen: AbortSignal | undefined;
    const x = await run({
      interrupter,
      reviewer: reviewerOf(async (signal) => {
        seen = signal;
        interrupter.interrupt();
        return { verdict: 'allow', reason: '' };
      }),
    });
    expect(seen?.aborted).toBe(true);
    expect(x.steps).toEqual(['start']);
    expect(x.text).toContain('用户插话');
    expect(x.outcomes).toEqual(['cancelled']);
    expect(executed).not.toHaveBeenCalled();
    expect(x.r.reason).toBe('done');
  });
});
