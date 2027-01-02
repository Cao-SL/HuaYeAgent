import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { newId, type AgentEvent, type CanonicalMessage, type ChatRequest, type GuardedFs, type ModelProvider, type StreamEvent, type ToolResultBlock, type Verdict } from '@huaye/shared';
import { hookBlockText, hookFeedbackText, hookTurnEndMessage, type ToolHooks } from './hooks';
import { runAgent, StepInterrupter, type AgentDeps, type AgentRunParams } from './loop';
import { FileReadState } from './read-state';
import type { AskReviewer } from './review-ask';
import { defineTool, textResult, ToolRegistry } from './tool';

const executed = vi.fn();
const save = defineTool({
  name: 'save',
  title: '保存',
  description: '',
  inputSchema: z.object({ fail: z.boolean().optional() }),
  kind: 'write',
  describe: () => ({ tool: 'save', kind: 'write', summary: '保存', paths: ['/a.ts'] }),
  execute: async (i) => {
    executed();
    return textResult(i.fail ? '没存上' : '存好了', !!i.fail);
  },
});

const callSave = (input = '{}'): StreamEvent[] => [
  { type: 'tool_call_start', id: 't1', name: 'save' },
  { type: 'tool_call_delta', id: 't1', argsJson: input },
  { type: 'done', stopReason: 'tool_use' },
];
const say = (text: string): StreamEvent[] => [
  { type: 'text_delta', text },
  { type: 'done', stopReason: 'end' },
];
const user = (text: string): CanonicalMessage => ({ id: newId('msg'), role: 'user', content: [{ type: 'text', text }], createdAt: 0 });

interface Options {
  hooks?: Partial<ToolHooks>;
  verdict?: Verdict;
  reviewer?: AskReviewer;
  /** 每次请求的回复；用完后重复最后一个 */
  replies?: StreamEvent[][];
  params?: Partial<AgentRunParams>;
}

async function run(o: Options = {}) {
  executed.mockClear();
  const replies = o.replies ?? [callSave(), say('好了')];
  const requests: ChatRequest[] = [];
  const provider: ModelProvider = {
    config: { id: 'f', name: 'f', protocol: 'mock', apiKey: '', enabled: true },
    listModels: async () => [],
    async *stream(req) {
      requests.push(structuredClone(req));
      yield* replies[Math.min(requests.length, replies.length) - 1]!;
    },
  };
  const events: AgentEvent[] = [];
  const outcomes: string[] = [];
  const audit = vi.fn(() => 1);
  const deps: AgentDeps<unknown> = {
    provider,
    tools: new ToolRegistry().register(save),
    permissions: { check: () => ({ verdict: o.verdict ?? 'allow', reason: '规则的原因' }) },
    permissionContext: () => ({ mode: 'smart', projectRoot: null, rules: [] }),
    requestApproval: async (req) => ({ requestId: req.id, choice: 'allow_once' }),
    ...(o.reviewer ? { reviewer: o.reviewer } : {}),
    ...(o.hooks ? { hooks: { beforeTool: async () => ({}), afterTool: async () => ({}), ...o.hooks } } : {}),
    toolContext: (call, signal, progress) => ({ cwd: '/', projectRoot: null, conversationId: 'c', runId: 'r', callId: call.id, fs: {} as GuardedFs, exec: null, signal, progress, readState: new FileReadState(), services: {} }),
    describeContext: () => ({ cwd: '/', projectRoot: null, resolvePath: (p) => p }),
    audit,
    auditOutcome: (_id, outcome) => outcomes.push(outcome),
    emit: (e) => events.push(e),
  };
  const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('做')], signal: new AbortController().signal, ...o.params });
  const result = r.messages.flatMap((m) => m.content).find((b): b is ToolResultBlock => b.type === 'tool_result');
  return { r, requests, events, outcomes, audit, result, texts: result?.content.map((c) => (c.type === 'text' ? c.text : '')) ?? [], roles: r.messages.map((m) => m.role) };
}

describe('工具调用前的钩子', () => {
  it('拦下：不执行、不审核、不出审批卡，输出交给模型，审计按拒绝记，运行继续', async () => {
    const next = vi.fn(() => ({ by: 'user' as const }));
    const beforeTool = vi.fn(async () => ({ block: '别动 a.ts' }));
    const x = await run({ verdict: 'ask', hooks: { beforeTool }, reviewer: { next, review: vi.fn(), userApproved: vi.fn() } });
    expect(beforeTool.mock.calls[0]).toMatchObject([{ callId: 't1', action: { tool: 'save', kind: 'write', paths: ['/a.ts'] } }, expect.any(AbortSignal)]);
    expect(executed).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(x.events.some((e) => e.type === 'approval_request')).toBe(false);
    expect(x.result?.isError).toBe(true);
    expect(x.texts).toEqual([hookBlockText('别动 a.ts')]);
    expect(x.audit).toHaveBeenCalledTimes(1);
    expect(x.outcomes).toEqual(['denied']);
    expect(x.r.reason).toBe('done');
  });

  it('规则拒绝的不运行钩子；没拦的照常审批、执行', async () => {
    const beforeTool = vi.fn(async () => ({}));
    const denied = await run({ verdict: 'deny', hooks: { beforeTool } });
    expect(beforeTool).not.toHaveBeenCalled();
    expect(denied.texts[0]).toContain('规则的原因');
    const asked = await run({ verdict: 'ask', hooks: { beforeTool } });
    expect(asked.events.some((e) => e.type === 'approval_request')).toBe(true);
    expect(executed).toHaveBeenCalledTimes(1);
    expect(asked.outcomes).toEqual(['ok']);
  });

  it('运行期间停止：不等钩子，也不执行', async () => {
    const ctrl = new AbortController();
    const x = await run({ params: { signal: ctrl.signal }, hooks: { beforeTool: () => (setTimeout(() => ctrl.abort()), new Promise(() => undefined)) } });
    expect(x.r.reason).toBe('cancelled');
    expect(x.outcomes).toEqual(['cancelled']);
    expect(executed).not.toHaveBeenCalled();
    expect(x.roles).toEqual(['assistant', 'tool']);
  });

  it('运行期间插话：即使同时放行也作废，运行继续', async () => {
    const interrupter = new StepInterrupter();
    const x = await run({ params: { interrupter }, hooks: { beforeTool: async () => (interrupter.interrupt(), {}) } });
    expect(executed).not.toHaveBeenCalled();
    expect(x.texts[0]).toContain('用户插话');
    expect(x.outcomes).toEqual(['cancelled']);
    expect(x.r.reason).toBe('done');
  });
});

describe('工具成功之后的钩子', () => {
  it('反馈附在结果后面，结果仍算成功', async () => {
    const x = await run({ hooks: { afterTool: async () => ({ feedback: '格式不对' }) } });
    expect(x.texts).toEqual(['存好了', hookFeedbackText('格式不对')]);
    expect(x.result?.isError).toBeUndefined();
    expect(x.outcomes).toEqual(['ok']);
    expect(JSON.stringify(x.requests[1]?.messages)).toContain('格式不对');
  });

  it('工具失败、被拦下时不运行', async () => {
    const afterTool = vi.fn(async () => ({ feedback: 'x' }));
    const failed = await run({ replies: [callSave('{"fail":true}'), say('好')], hooks: { afterTool } });
    expect(failed.texts).toEqual(['没存上']);
    await run({ hooks: { afterTool, beforeTool: async () => ({ block: '' }) } });
    expect(afterTool).not.toHaveBeenCalled();
  });

  it('运行期间被打断：操作已经生效，结果照实返回，不说成没做完', async () => {
    const interrupter = new StepInterrupter();
    const steered = await run({ params: { interrupter }, hooks: { afterTool: async () => (interrupter.interrupt(), { feedback: 'x' }) } });
    expect(steered.texts).toEqual(['存好了']);
    expect(steered.r.reason).toBe('done');
    // 只剩一步时停止，也算停止而不是达到步数上限
    const ctrl = new AbortController();
    const stopped = await run({ params: { signal: ctrl.signal, maxSteps: 1 }, hooks: { afterTool: () => (setTimeout(() => ctrl.abort()), new Promise(() => undefined)) } });
    expect(stopped.texts).toEqual(['存好了']);
    expect(stopped.outcomes).toEqual(['ok']);
    expect(stopped.r.reason).toBe('cancelled');
  });
});

it('钩子抛错不影响调用', async () => {
  const boom = async () => Promise.reject(new Error('boom'));
  const x = await run({ hooks: { beforeTool: boom, afterTool: boom }, params: { beforeEnd: boom } });
  expect(x.texts).toEqual(['存好了']);
  expect(x.r.reason).toBe('done');
});

describe('一轮结束时的钩子', () => {
  const failed = hookTurnEndMessage('npm test', '1 failed');

  it('返回消息：并入本轮再请求一次模型，消息落库', async () => {
    const beforeEnd = vi.fn<NonNullable<AgentRunParams['beforeEnd']>>().mockResolvedValueOnce(failed).mockResolvedValue(null);
    const x = await run({ replies: [say('做完了'), say('修好了')], params: { beforeEnd } });
    expect(x.r.reason).toBe('done');
    expect(x.roles).toEqual(['assistant', 'user', 'assistant']);
    expect(x.r.messages[1]).toBe(failed);
    expect(x.events.flatMap((e) => (e.type === 'message_end' ? [e.message.role] : []))).toEqual(x.roles);
    expect(JSON.stringify(x.requests[1]?.messages.at(-1))).toContain('1 failed');
    expect(beforeEnd).toHaveBeenCalledTimes(2);
    // 每次给的都是最新的那段回答
    expect(beforeEnd.mock.calls.map(([, last]) => last.text)).toEqual(['做完了', '修好了']);
  });

  it('不传时（子代理）照常结束', async () => {
    const x = await run({ hooks: {}, replies: [say('做完了')] });
    expect(x.r.reason).toBe('done');
    expect(x.requests).toHaveLength(1);
  });

  it('先处理排队消息、再催促，都没有了才调用；出错的一轮不调用', async () => {
    const queue = [[user('再加一条')]];
    const seen: number[] = [];
    const requests = { n: 0 };
    const x = await run({
      replies: [callSave(), say('答完'), say('接下来我会修改 b.ts。'), say('都做完了')],
      params: {
        takeQueued: async () => (requests.n++ === 1 ? (queue.pop() ?? []) : []),
        beforeEnd: async () => (seen.push(1), null),
      },
    });
    expect(x.requests).toHaveLength(4);
    expect(seen).toHaveLength(1);
    const beforeEnd = vi.fn(async () => null);
    const bad = await run({ replies: [[{ type: 'error', error: { kind: 'server', message: '坏了', retryable: false } }]], params: { beforeEnd } });
    expect(bad.r.reason).toBe('error');
    expect(beforeEnd).not.toHaveBeenCalled();
  });

  it('运行期间用户插话：不等钩子，接着处理用户的话', async () => {
    const interrupter = new StepInterrupter();
    const queue: CanonicalMessage[] = [];
    let n = 0;
    const x = await run({
      replies: [say('做完了'), say('好的')],
      params: {
        interrupter,
        takeQueued: async () => queue.splice(0),
        beforeEnd: () => {
          if (n++) return Promise.resolve(null);
          queue.push(user('等等'));
          setTimeout(() => interrupter.interrupt());
          return new Promise(() => undefined);
        },
      },
    });
    expect(x.r.reason).toBe('done');
    expect(x.roles).toEqual(['assistant', 'user', 'assistant']);
    expect(x.r.messages[1]?.content).toEqual([{ type: 'text', text: '等等' }]);
  });

  it('运行期间停止：按停止结束，不再请求模型', async () => {
    const ctrl = new AbortController();
    const x = await run({ replies: [say('做完了')], params: { signal: ctrl.signal, beforeEnd: async () => (ctrl.abort(), failed) } });
    expect(x.r.reason).toBe('cancelled');
    expect(x.roles).toEqual(['assistant']);
    expect(x.requests).toHaveLength(1);
  });
});
