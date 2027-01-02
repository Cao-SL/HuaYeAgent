import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  newId,
  type AgentEvent,
  type ApprovalResponse,
  type CanonicalMessage,
  type ChatRequest,
  type Decision,
  type GuardedFs,
  type ModelProvider,
  type PermissionChecker,
  type StopReason,
  type StreamEvent,
} from '@huaye/shared';
import { looksLikeUnfinishedAnnouncement, runAgent, StepInterrupter, trimCutOff, type AgentDeps } from './loop';
import { defineTool, textResult, ToolRegistry, toToolSpec } from './tool';
import { compactIfNeeded, estimateTokens, findCutIndex } from './context';
import { buildSystemPrompt } from './prompt';
import { ANTHROPIC_STYLE, CODEX_STYLE } from './profile';
import { createTodoWriteTool, parseTodoInput, TODO_GOAL_MAX } from './harness-tools';
import { cleanTitle, fallbackTitle } from './title';
import { FileReadState } from './read-state';
import { GOAL_REMIND_EVERY } from './progress-reminders';

type Script = (req: ChatRequest, call: number) => StreamEvent[];

function fakeProvider(script: Script): ModelProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    requests,
    config: { id: 'fake', name: 'fake', protocol: 'mock', apiKey: '', enabled: true },
    listModels: async () => [],
    async *stream(req, signal) {
      requests.push(structuredClone(req));
      for (const ev of script(req, requests.length - 1)) {
        if (signal.aborted) {
          yield { type: 'error', error: { kind: 'cancelled', message: 'cancelled', retryable: false } };
          return;
        }
        await Promise.resolve();
        yield ev;
      }
    },
  };
}

const user = (text: string): CanonicalMessage => ({
  id: newId('msg'),
  role: 'user',
  content: [{ type: 'text', text }],
  createdAt: Date.now(),
});

const echo = defineTool({
  name: 'echo',
  title: '回显',
  description: 'echo back',
  inputSchema: z.object({ text: z.string() }),
  kind: 'read',
  readOnly: true,
  describe: (i) => ({ tool: 'echo', kind: 'read', summary: `echo ${i.text}` }),
  execute: async (i) => textResult(`echo:${i.text}`),
});

const writer = defineTool({
  name: 'write',
  title: '写入',
  description: 'write',
  inputSchema: z.object({ path: z.string() }),
  kind: 'write',
  describe: (i) => ({ tool: 'write', kind: 'write', summary: `写 ${i.path}`, paths: [i.path] }),
  execute: async () => textResult('written'),
});

function makeDeps(
  provider: ModelProvider,
  verdict: (kind: string) => Decision['verdict'],
  approval?: (signal: AbortSignal) => Promise<ApprovalResponse>,
) {
  const events: AgentEvent[] = [];
  const tools = new ToolRegistry().register(echo).register(writer);
  const permissions: PermissionChecker = { check: (a) => ({ verdict: verdict(a.kind), reason: 'test' }) };
  const deps: AgentDeps<unknown> = {
    provider,
    tools,
    permissions,
    permissionContext: () => ({ mode: 'ask', projectRoot: null, rules: [] }),
    requestApproval: (req, signal) => (approval ? approval(signal) : Promise.resolve({ requestId: req.id, choice: 'allow_once' })),
    toolContext: (call, signal, progress) => ({
      cwd: '/',
      projectRoot: null,
      conversationId: 'c',
      runId: 'r',
      callId: call.id,
      fs: {} as GuardedFs,
      exec: null,
      signal,
      progress,
      readState: new FileReadState(),
      services: {},
    }),
    describeContext: () => ({ cwd: '/', projectRoot: null, resolvePath: (p) => p }),
    emit: (e) => events.push(e),
  };
  return { deps, events };
}

const toolCall = (id: string, name: string, args: string): StreamEvent[] => [
  { type: 'tool_call_start', id, name },
  { type: 'tool_call_delta', id, argsJson: args.slice(0, 3) },
  { type: 'tool_call_delta', id, argsJson: args.slice(3) },
  { type: 'tool_call_end', id },
];

describe('runAgent', () => {
  it('plain text conversation', async () => {
    const p = fakeProvider(() => [
      { type: 'text_delta', text: '你' },
      { type: 'text_delta', text: '好' },
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } },
      { type: 'done', stopReason: 'end' },
    ]);
    const { deps, events } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('hi')], signal: new AbortController().signal });
    expect(r.reason).toBe('done');
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]!.content).toEqual([{ type: 'text', text: '你好' }]);
    expect(r.usage).toMatchObject({ inputTokens: 3, outputTokens: 2 });
    expect(events.map((e) => e.type)).toEqual(['run_start', 'message_start', 'text_delta', 'text_delta', 'usage', 'message_end', 'run_end']);
  });

  it('long runs carry the goal reminder inside the tool result sent to the model (M6-25)', async () => {
    const p = fakeProvider((_req, n) =>
      n < GOAL_REMIND_EVERY
        ? [...toolCall(`t${n}`, 'echo', `{"text":"${n}"}`), { type: 'done', stopReason: 'tool_use' }]
        : [{ type: 'text_delta', text: '完成' }, { type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], goal: '查清 echo 的行为', signal: new AbortController().signal });
    expect(r.reason).toBe('done');
    const sent = JSON.stringify(p.requests[GOAL_REMIND_EVERY]!.messages);
    expect(sent).toContain('本次目标：查清 echo 的行为');
    expect(JSON.stringify(p.requests[GOAL_REMIND_EVERY - 1]!.messages)).not.toContain('本次目标');
    // 提醒只在请求里，不写进会话记录
    expect(JSON.stringify(r.messages)).not.toContain('本次目标');
  });

  it('records each request own usage on its message and the run total on the result', async () => {
    const p = fakeProvider((_req, n) =>
      n === 0
        ? [...toolCall('t1', 'echo', '{"text":"abc"}'), { type: 'usage', usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50 } }, { type: 'done', stopReason: 'tool_use' }]
        : [{ type: 'text_delta', text: '完成' }, { type: 'usage', usage: { inputTokens: 20, outputTokens: 5, cacheReadTokens: 150 } }, { type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    const assistants = r.messages.filter((m) => m.role === 'assistant');
    expect(assistants.map((m) => m.meta?.usage)).toEqual([
      { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50 },
      { inputTokens: 20, outputTokens: 5, cacheReadTokens: 150 },
    ]);
    expect(r.usage).toEqual({ inputTokens: 120, outputTokens: 15, cacheReadTokens: 200, cacheWriteTokens: 0 });
  });

  it('executes tool calls and loops until done', async () => {
    const p = fakeProvider((_req, n) =>
      n === 0
        ? [{ type: 'text_delta', text: '我来查' }, ...toolCall('t1', 'echo', '{"text":"abc"}'), { type: 'done', stopReason: 'tool_use' }]
        : [{ type: 'text_delta', text: '完成' }, { type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(r.reason).toBe('done');
    expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'assistant']);
    const tr = r.messages[1]!.content[0]!;
    expect(tr).toMatchObject({ type: 'tool_result', callId: 't1', content: [{ type: 'text', text: 'echo:abc' }] });
    // 第二次请求包含工具结果
    expect(p.requests[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool']);
    expect(p.requests[0]!.tools?.map((t) => t.name)).toEqual(['echo', 'write']);
  });

  it('treats tool calls as tool_use even when provider says end', async () => {
    const p = fakeProvider((_r, n) =>
      n === 0 ? [...toolCall('t1', 'echo', '{"text":"x"}'), { type: 'done', stopReason: 'end' }] : [{ type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(r.messages[1]!.role).toBe('tool');
  });

  it('reports validation errors and unknown tools back to the model', async () => {
    const p = fakeProvider((_r, n) =>
      n === 0
        ? [...toolCall('a', 'echo', '{"text":1}'), ...toolCall('b', 'nope', '{}'), ...toolCall('c', 'echo', '{bad'), { type: 'done', stopReason: 'tool_use' }]
        : [{ type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    const results = r.messages[1]!.content as Array<{ isError?: boolean; content: Array<{ text: string }> }>;
    expect(results.every((x) => x.isError)).toBe(true);
    expect(results[0]!.content[0]!.text).toContain('参数校验失败');
    expect(results[1]!.content[0]!.text).toContain('没有名为 nope 的工具');
    expect(results[2]!.content[0]!.text).toContain('不是合法 JSON');
  });

  it('asks for approval and handles denial with feedback', async () => {
    const p = fakeProvider((_r, n) =>
      n === 0 ? [...toolCall('w', 'write', '{"path":"a.txt"}'), { type: 'done', stopReason: 'tool_use' }] : [{ type: 'done', stopReason: 'end' }],
    );
    const { deps, events } = makeDeps(
      p,
      (k) => (k === 'write' ? 'ask' : 'allow'),
      async () => ({ requestId: 'x', choice: 'deny', feedback: '不要改这个文件' }),
    );
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(events.some((e) => e.type === 'approval_request')).toBe(true);
    const res = r.messages[1]!.content[0] as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('不要改这个文件');
  });

  it('denied by policy never executes', async () => {
    const exec = vi.spyOn(writer, 'execute');
    const p = fakeProvider((_r, n) =>
      n === 0 ? [...toolCall('w', 'write', '{"path":"a"}'), { type: 'done', stopReason: 'tool_use' }] : [{ type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'deny');
    await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(exec).not.toHaveBeenCalled();
    exec.mockRestore();
  });

  it('cancellation while awaiting approval fills pending tool results', async () => {
    const ctrl = new AbortController();
    const p = fakeProvider(() => [...toolCall('w', 'write', '{"path":"a"}'), { type: 'done', stopReason: 'tool_use' }]);
    const { deps, events } = makeDeps(
      p,
      () => 'ask',
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
          setTimeout(() => ctrl.abort(), 5);
        }),
    );
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: ctrl.signal });
    expect(r.reason).toBe('cancelled');
    expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'tool']);
    expect(events[events.length - 1]).toMatchObject({ type: 'run_end', reason: 'cancelled' });
  });

  it('provider error ends run with error message saved', async () => {
    const p = fakeProvider(() => [
      { type: 'text_delta', text: 'partial' },
      { type: 'error', error: { kind: 'server', message: '服务器错误', retryable: true } },
    ]);
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(r.reason).toBe('error');
    expect(r.error).toBe('服务器错误');
    expect(r.messages[0]!.meta?.error).toBe('服务器错误');
  });

  it('injects queued user messages after a batch of tool results', async () => {
    const queue: CanonicalMessage[] = [];
    const p = fakeProvider((_req, n) => {
      // 模型发起工具调用时用户补了一句：应在这批工具结束后、下一次请求前进入历史
      if (n === 0) queue.push(user('顺便看看 b'));
      return n === 0
        ? [...toolCall('t1', 'echo', '{"text":"a"}'), { type: 'done', stopReason: 'tool_use' }]
        : [{ type: 'text_delta', text: '都看了' }, { type: 'done', stopReason: 'end' }];
    });
    const { deps, events } = makeDeps(p, () => 'allow');
    const takeQueued = vi.fn(async () => queue.splice(0));
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('看 a')], takeQueued, signal: new AbortController().signal });
    expect(r.reason).toBe('done');
    expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
    expect(p.requests[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    // 插入的消息也走 message_end，调用方据此落库
    const ends = events.filter((e) => e.type === 'message_end').map((e) => (e.type === 'message_end' ? e.message.role : ''));
    expect(ends).toEqual(['assistant', 'tool', 'user', 'assistant']);
  });

  it('continues the same run when messages are queued as the model finishes', async () => {
    const queue: CanonicalMessage[] = [];
    const p = fakeProvider((_req, n) => {
      if (n === 0) queue.push(user('再补充一点'));
      return [{ type: 'text_delta', text: `答${n}` }, { type: 'done', stopReason: 'end' }];
    });
    const { deps, events } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, {
      conversationId: 'c',
      model: 'm',
      history: [user('问')],
      takeQueued: async () => queue.splice(0),
      signal: new AbortController().signal,
    });
    expect(r.reason).toBe('done');
    expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'user', 'assistant']);
    expect(p.requests).toHaveLength(2);
    expect(events.filter((e) => e.type === 'run_start' || e.type === 'run_end')).toHaveLength(2);
  });

  it('does not take queued messages while an approval is pending, nor after cancellation', async () => {
    const ctrl = new AbortController();
    const takeQueued = vi.fn(async () => [user('插话')]);
    const p = fakeProvider(() => [...toolCall('t1', 'write', '{"path":"a"}'), { type: 'done', stopReason: 'tool_use' }]);
    const { deps } = makeDeps(
      p,
      () => 'ask',
      (signal) =>
        new Promise((_, reject) => {
          expect(takeQueued).not.toHaveBeenCalled();
          signal.addEventListener('abort', () => reject(new Error('aborted')));
          ctrl.abort();
        }),
    );
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('写')], takeQueued, signal: ctrl.signal });
    expect(r.reason).toBe('cancelled');
    expect(takeQueued).not.toHaveBeenCalled();
    expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'tool']);
  });

  it('timeoutMs 为 0 的工具不限时，其他工具默认 120 秒超时', async () => {
    vi.useFakeTimers();
    try {
      const run = async (timeoutMs?: number) => {
        let finish = () => undefined as void;
        const wait = defineTool({
          name: 'wait',
          title: '等',
          description: 'wait',
          inputSchema: z.object({}),
          kind: 'meta',
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          describe: () => ({ tool: 'wait', kind: 'meta', summary: 'wait' }),
          execute: () => new Promise((resolve) => (finish = () => resolve(textResult('等到了')))),
        });
        const p = fakeProvider((_r, n) =>
          n === 0 ? [...toolCall('t1', 'wait', '{}'), { type: 'done', stopReason: 'tool_use' }] : [{ type: 'text_delta', text: '好' }, { type: 'done', stopReason: 'end' }],
        );
        const { deps } = makeDeps(p, () => 'allow');
        deps.tools.register(wait);
        const running = runAgent(deps, { conversationId: 'c', model: 'm', history: [user('问')], signal: new AbortController().signal });
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        finish();
        return JSON.stringify((await running).messages[1]);
      };
      expect(await run(0)).toContain('等到了');
      expect(await run()).toContain('工具执行超时（120 秒）');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('steer (立即插话)', () => {
    it('interrupts streaming output, keeps the partial text and drops unfinished tool calls', async () => {
      const interrupter = new StepInterrupter();
      const queue: CanonicalMessage[] = [];
      const requests: ChatRequest[] = [];
      const provider: ModelProvider = {
        config: { id: 'fake', name: 'fake', protocol: 'mock', apiKey: '', enabled: true },
        listModels: async () => [],
        async *stream(req, signal) {
          requests.push(structuredClone(req));
          if (requests.length === 1) {
            yield { type: 'text_delta', text: '写到一半' };
            yield { type: 'tool_call_start', id: 't1', name: 'write' };
            yield { type: 'tool_call_delta', id: 't1', argsJson: '{"pa' };
            queue.push(user('换个方向'));
            interrupter.interrupt();
            await Promise.resolve();
            if (signal.aborted) {
              yield { type: 'error', error: { kind: 'cancelled', message: 'cancelled', retryable: false } };
              return;
            }
          }
          yield { type: 'text_delta', text: '好的，换方向' };
          yield { type: 'done', stopReason: 'end' };
        },
      };
      const { deps, events } = makeDeps(provider, () => 'allow');
      const r = await runAgent(deps, {
        conversationId: 'c',
        model: 'm',
        history: [user('写文件')],
        takeQueued: async () => queue.splice(0),
        interrupter,
        signal: new AbortController().signal,
      });
      expect(r.reason).toBe('done');
      expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'user', 'assistant']);
      const partial = r.messages[0]!;
      expect(partial.meta?.interrupted).toBe(true);
      expect(partial.content).toEqual([{ type: 'text', text: '写到一半' }]);
      expect(requests[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
      // 同一轮：只有一对 run_start / run_end
      expect(events.filter((e) => e.type === 'run_end')).toHaveLength(1);
    });

    it('interrupts a running tool and gives every tool call a result', async () => {
      const interrupter = new StepInterrupter();
      const queue: CanonicalMessage[] = [];
      const slow = defineTool({
        name: 'slow',
        title: '慢',
        description: 'slow',
        inputSchema: z.object({}),
        kind: 'execute',
        describe: () => ({ tool: 'slow', kind: 'execute', summary: 'slow' }),
        execute: (_i, ctx) =>
          new Promise((_, reject) => {
            ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
            queue.push(user('别跑了'));
            interrupter.interrupt();
          }),
      });
      const p = fakeProvider((_r, n) =>
        n === 0
          ? [...toolCall('t1', 'slow', '{}'), ...toolCall('t2', 'echo', '{"text":"x"}'), { type: 'done', stopReason: 'tool_use' }]
          : [{ type: 'text_delta', text: '已停' }, { type: 'done', stopReason: 'end' }],
      );
      const { deps } = makeDeps(p, () => 'allow');
      deps.tools.register(slow);
      const r = await runAgent(deps, {
        conversationId: 'c',
        model: 'm',
        history: [user('跑')],
        takeQueued: async () => queue.splice(0),
        interrupter,
        signal: new AbortController().signal,
      });
      expect(r.reason).toBe('done');
      expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
      const results = r.messages[1]!.content;
      expect(results).toHaveLength(2);
      for (const b of results) {
        expect(b.type === 'tool_result' && b.isError).toBe(true);
        expect(JSON.stringify(b)).toContain('用户插话');
      }
    });

    it('treats an interrupted approval as denied', async () => {
      const interrupter = new StepInterrupter();
      const queue: CanonicalMessage[] = [];
      const p = fakeProvider((_r, n) =>
        n === 0
          ? [...toolCall('t1', 'write', '{"path":"a"}'), { type: 'done', stopReason: 'tool_use' }]
          : [{ type: 'text_delta', text: '收到' }, { type: 'done', stopReason: 'end' }],
      );
      const { deps, events } = makeDeps(
        p,
        () => 'ask',
        (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
            queue.push(user('先别写'));
            interrupter.interrupt();
          }),
      );
      const r = await runAgent(deps, {
        conversationId: 'c',
        model: 'm',
        history: [user('写')],
        takeQueued: async () => queue.splice(0),
        interrupter,
        signal: new AbortController().signal,
      });
      expect(r.reason).toBe('done');
      expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'tool', 'user', 'assistant']);
      expect(JSON.stringify(r.messages[1]!.content)).toContain('用户插话');
      expect(events.some((e) => e.type === 'approval_resolved' && e.choice === 'deny')).toBe(true);
    });

    it('applies an interrupt that arrives between steps to the next step', async () => {
      const interrupter = new StepInterrupter();
      const queue: CanonicalMessage[] = [user('插话')];
      interrupter.interrupt();
      const p = fakeProvider(() => [{ type: 'text_delta', text: '答' }, { type: 'done', stopReason: 'end' }]);
      const { deps } = makeDeps(p, () => 'allow');
      const r = await runAgent(deps, {
        conversationId: 'c',
        model: 'm',
        history: [user('问')],
        takeQueued: async () => queue.splice(0),
        interrupter,
        signal: new AbortController().signal,
      });
      expect(r.reason).toBe('done');
      // 第一次请求一开始就被打断、没有内容，不落库
      expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(p.requests).toHaveLength(2);
    });

    it('trims a dangling list marker left at the cut-off point', () => {
      expect(trimCutOff('- 一\n- 二\n- ')).toBe('- 一\n- 二');
      expect(trimCutOff('段落\n-')).toBe('段落');
      expect(trimCutOff('列表\n2. ')).toBe('列表');
      expect(trimCutOff('写到一半  ')).toBe('写到一半');
      expect(trimCutOff('- 完整的一项')).toBe('- 完整的一项');
    });

    it('still cancels the whole run on the run signal', async () => {
      const interrupter = new StepInterrupter();
      const ctrl = new AbortController();
      const p = fakeProvider(() => {
        ctrl.abort();
        return [{ type: 'text_delta', text: '答' }, { type: 'done', stopReason: 'end' }];
      });
      const { deps } = makeDeps(p, () => 'allow');
      const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('问')], interrupter, signal: ctrl.signal });
      expect(r.reason).toBe('cancelled');
    });
  });

  it('stops at max steps', async () => {
    const p = fakeProvider((_r, n) => [...toolCall(`t${n}`, 'echo', '{"text":"x"}'), { type: 'done', stopReason: 'tool_use' }]);
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], maxSteps: 3, signal: new AbortController().signal });
    expect(r.reason).toBe('max_steps');
    expect(p.requests).toHaveLength(3);
  });

  it('nudges once when the reply is thinking-only, without saving the nudge', async () => {
    const p = fakeProvider((_r, n) =>
      n === 0
        ? [{ type: 'thinking_delta', text: '想一想' }, { type: 'done', stopReason: 'end' }]
        : [{ type: 'text_delta', text: '完成' }, { type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(r.reason).toBe('done');
    expect(p.requests).toHaveLength(2);
    const last = p.requests[1]!.messages.at(-1)!;
    expect(last.role).toBe('user');
    expect(JSON.stringify(last.content)).toContain('system-reminder');
    // 催促不进入会话记录
    expect(r.messages.every((m) => m.role === 'assistant')).toBe(true);
  });

  it('continues after a max_tokens truncation', async () => {
    const p = fakeProvider((_r, n) =>
      n === 0
        ? [{ type: 'text_delta', text: '写到一半' }, { type: 'done', stopReason: 'max_tokens' }]
        : [{ type: 'text_delta', text: '写完了' }, { type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(r.reason).toBe('done');
    expect(p.requests).toHaveLength(2);
    expect(JSON.stringify(p.requests[1]!.messages.at(-1)!.content)).toContain('截断');
  });

  it('gives up with an error after repeated empty replies', async () => {
    const p = fakeProvider(() => [{ type: 'done', stopReason: 'end' }]);
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(r.reason).toBe('error');
    expect(p.requests).toHaveLength(3);
  });

  it('keeps thinking signature and tool call signature', async () => {
    const p = fakeProvider((_r, n) =>
      n === 0
        ? [
            { type: 'thinking_delta', text: '想' },
            { type: 'thinking_signature', signature: 'sig1' },
            { type: 'tool_call_start', id: 'g', name: 'echo', signature: 'gsig' },
            { type: 'tool_call_delta', id: 'g', argsJson: '{"text":"y"}' },
            { type: 'done', stopReason: 'tool_use' },
          ]
        : [{ type: 'done', stopReason: 'end' }],
    );
    const { deps } = makeDeps(p, () => 'allow');
    const r = await runAgent(deps, { conversationId: 'c', model: 'm', history: [user('go')], signal: new AbortController().signal });
    expect(r.messages[0]!.content[0]).toEqual({ type: 'thinking', text: '想', signature: 'sig1' });
    expect(r.messages[0]!.content[1]).toMatchObject({ type: 'tool_call', signature: 'gsig' });
  });
});

describe('context', () => {
  it('estimates CJK and latin tokens', () => {
    expect(estimateTokens('你好世界')).toBe(4);
    expect(estimateTokens('abcdefgh')).toBe(2);
  });

  it('findCutIndex never splits tool pairs', () => {
    const msgs: CanonicalMessage[] = [
      user('a'),
      { id: '1', role: 'assistant', createdAt: 0, content: [{ type: 'tool_call', id: 'x', name: 'echo', input: {} }] },
      { id: '2', role: 'tool', createdAt: 0, content: [{ type: 'tool_result', callId: 'x', name: 'echo', content: [] }] },
      user('b'),
      { id: '3', role: 'assistant', createdAt: 0, content: [{ type: 'text', text: 'ok' }] },
    ];
    expect(findCutIndex(msgs, 2)).toBe(3);
  });

  it('compacts long history with summary', async () => {
    const long = 'x'.repeat(4000);
    const history = [user(long), { ...user('ok'), role: 'assistant' as const }, user(long), { ...user('ok'), role: 'assistant' as const }, user('最新问题')];
    const p = fakeProvider(() => [{ type: 'text_delta', text: '摘要内容' }, { type: 'done', stopReason: 'end' }]);
    const r = await compactIfNeeded({ messages: history, provider: p, model: 'm', contextWindow: 1000, keepRecent: 1, signal: new AbortController().signal });
    expect(r.compacted).toBe(true);
    expect(r.messages[0]!.content[0]).toMatchObject({ type: 'text' });
    expect(JSON.stringify(r.messages[0])).toContain('摘要内容');
    expect(r.messages[r.messages.length - 1]!.content[0]).toEqual({ type: 'text', text: '最新问题' });
    // 再次调用复用摘要，不再请求
    const again = await compactIfNeeded({ messages: history, provider: p, model: 'm', contextWindow: 100000, previous: r.state, signal: new AbortController().signal });
    expect(again.compacted).toBe(false);
    expect(JSON.stringify(again.messages[0])).toContain('摘要内容');
    expect(p.requests).toHaveLength(1);
  });

  it('triggerTokens takes precedence over the context-window ratio', async () => {
    const long = 'x'.repeat(4000);
    const history = [user(long), { ...user('ok'), role: 'assistant' as const }, user('最新问题')];
    const p = fakeProvider(() => [{ type: 'text_delta', text: '摘要' }, { type: 'done', stopReason: 'end' }]);
    const base = { messages: history, provider: p, model: 'm', contextWindow: 1_000_000, keepRecent: 1, signal: new AbortController().signal };
    // 约 1000 tokens 的历史：按比例远没到，但低于用户设的上限就该压缩
    expect((await compactIfNeeded({ ...base, triggerTokens: 5000 })).compacted).toBe(false);
    expect((await compactIfNeeded({ ...base, triggerTokens: 500 })).compacted).toBe(true);
  });
});

describe('misc', () => {
  it('toToolSpec produces JSON schema without $schema', () => {
    const spec = toToolSpec(echo as never);
    expect(spec.inputSchema).toMatchObject({ type: 'object', properties: { text: { type: 'string' } } });
    expect(spec.inputSchema.$schema).toBeUndefined();
  });

  it('system prompt is static: no date or mode, project memory last', () => {
    const s = buildSystemPrompt({ platform: 'win32', projectRoot: 'D:/p', projectName: 'p', projectMemory: '使用 pnpm', profile: ANTHROPIC_STYLE });
    expect(s).not.toContain('2026');
    expect(s).not.toContain('计划模式');
    expect(s).toContain('D:/p');
    expect(s).toContain('TodoWrite');
    expect(s.trim().endsWith('使用 pnpm')).toBe(true);
    expect(buildSystemPrompt({ platform: 'linux' })).toContain('没有打开项目');
  });

  it('work boundary section only appears with a project, and names the todo tool per profile (M6-25)', () => {
    const s = buildSystemPrompt({ platform: 'win32', projectRoot: 'D:/p', projectName: 'p', profile: ANTHROPIC_STYLE });
    expect(s).toContain('## 工作边界');
    expect(s).toMatch(/TodoWrite 的 goal/);
    expect(buildSystemPrompt({ platform: 'win32', projectRoot: 'D:/p', projectName: 'p', profile: CODEX_STYLE })).toMatch(/update_plan 的 goal/);
    expect(buildSystemPrompt({ platform: 'linux' })).not.toContain('工作边界');
  });

  it('记忆的用法说明：开启时才有，用对外的工具名', () => {
    const base = { platform: 'win32', profile: ANTHROPIC_STYLE };
    expect(buildSystemPrompt(base)).not.toContain('记忆');
    expect(buildSystemPrompt({ ...base, memory: false })).toBe(buildSystemPrompt(base));
    expect(buildSystemPrompt({ ...base, memory: true })).toMatch(/## 记忆[\s\S]*memory_save[\s\S]*memory_delete/);
    const renamed = { ...ANTHROPIC_STYLE, toolNames: { memory_save: 'Remember' } };
    const s = buildSystemPrompt({ ...base, profile: renamed, memory: true });
    expect(s).toContain('Remember');
    expect(s).not.toContain('memory_save');
  });

  it('额外的文件夹：列出路径，Docker 下说明命令里的路径；没有时提示词不变', () => {
    const base = { platform: 'win32', projectRoot: 'D:/p', projectName: 'p', profile: ANTHROPIC_STYLE };
    const s = buildSystemPrompt({ ...base, extraDirs: [{ path: 'D:/lib' }, { path: 'D:/docs', commandPath: '/extra/2' }] });
    expect(s).toContain('- D:/lib\n- D:/docs（在命令里的路径是 /extra/2）');
    expect(buildSystemPrompt({ ...base, extraDirs: [] })).toBe(buildSystemPrompt(base));
  });

  it('todo_write accepts an optional goal, trims it and caps its length (M6-25)', async () => {
    const tool = createTodoWriteTool<unknown>();
    const todos = [{ content: '改解析器', status: 'in_progress' as const }];
    expect(tool.inputSchema.safeParse({ todos }).success).toBe(true);
    expect(tool.inputSchema.safeParse({ todos, goal: 'x'.repeat(TODO_GOAL_MAX + 1) }).success).toBe(false);
    expect(parseTodoInput({ todos, goal: '  支持\n注释  ' })).toEqual({ todos, goal: '支持 注释' });
    expect(parseTodoInput({ todos, goal: '   ' })).toEqual({ todos });
  });

  it('title helpers', () => {
    expect(cleanTitle('标题：「如何学习 Rust」。')).toBe('如何学习 Rust');
    expect(cleanTitle('## **演示回复**')).toBe('演示回复');
    expect(fallbackTitle('  ')).toBe('新对话');
    expect(fallbackTitle('a'.repeat(30))).toHaveLength(21);
  });
});

describe('runAgent 结束原因（M6-23）', () => {
  const run = (deps: AgentDeps<unknown>, extra: Partial<Parameters<typeof runAgent>[1]> = {}) =>
    runAgent(deps, { conversationId: 'c', model: 'm', history: [user('hi')], signal: new AbortController().signal, ...extra });
  const tool = (): StreamEvent[] => [...toolCall(newId('t'), 'echo', '{"text":"a"}'), { type: 'done', stopReason: 'tool_use' }];
  const say = (text: string, stopReason: StopReason = 'end'): StreamEvent[] => [
    { type: 'text_delta', text },
    { type: 'done', stopReason },
  ];
  const nudgeText = (req: ChatRequest) => JSON.stringify(req.messages.at(-1));

  it('run_end 与结果带本轮请求次数', async () => {
    const p = fakeProvider((_r, i) => (i === 0 ? tool() : say('好了')));
    const { deps, events } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r).toMatchObject({ reason: 'done', steps: 2 });
    expect(events.at(-1)).toMatchObject({ type: 'run_end', reason: 'done', steps: 2 });
  });

  it('用过工具后说「接下来我会…」却没调工具：催促一次，模型接着调工具', async () => {
    const seq = [tool(), say('读完了。接下来我会修改 foo.ts。'), tool(), say('已经完成修改。')];
    const p = fakeProvider((_r, i) => seq[i]!);
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('done');
    expect(p.requests).toHaveLength(4);
    expect(nudgeText(p.requests[2]!)).toContain('没有调用任何工具');
    // 催促不入库
    expect(r.messages.some((m) => m.role === 'user')).toBe(false);
  });

  it('宣告催促每轮只催一次', async () => {
    const seq = [tool(), say('接下来我会修改 foo.ts。'), say('接下来我会修改 foo.ts。')];
    const p = fakeProvider((_r, i) => seq[i]!);
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('done');
    expect(p.requests).toHaveLength(3);
  });

  it('没用过工具的纯聊天不催促', async () => {
    const p = fakeProvider(() => say('我会尽力帮你。接下来我会解释一下。'));
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('done');
    expect(p.requests).toHaveLength(1);
  });

  it('流没有 done 就结束：按中断处理，催促后恢复', async () => {
    const seq: StreamEvent[][] = [[{ type: 'text_delta', text: '我先看一下目录，然' }], say('目录看完了，结论如下。')];
    const p = fakeProvider((_r, i) => seq[i]!);
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('done');
    expect(r.messages[0]!.meta?.stopReason).toBe('incomplete');
    expect(nudgeText(p.requests[1]!)).toContain('连接中断');
  });

  it('一直中断：重试用尽后以 incomplete 结束而不是 done', async () => {
    const p = fakeProvider(() => say('写到一半', 'incomplete'));
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('incomplete');
    expect(r.error).toContain('中途断开');
    expect(p.requests).toHaveLength(3);
  });

  it('连续截断重试用尽 → incomplete', async () => {
    const p = fakeProvider(() => say('写到一半', 'max_tokens'));
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('incomplete');
    expect(r.error).toContain('截断');
  });

  it('重试计数为「连续」：中间有工具步时不累计', async () => {
    const trunc = say('写到一半', 'max_tokens');
    const seq = [trunc, tool(), trunc, tool(), trunc, tool(), say('都完成了。')];
    const p = fakeProvider((_r, i) => seq[i]!);
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('done');
    expect(p.requests).toHaveLength(7);
  });

  it('内容策略中止且带文字 → incomplete', async () => {
    const p = fakeProvider(() => say('部分内容', 'refusal'));
    const { deps } = makeDeps(p, () => 'allow');
    const r = await run(deps);
    expect(r.reason).toBe('incomplete');
  });
});

describe('looksLikeUnfinishedAnnouncement', () => {
  it.each([
    ['读完了。接下来我会修改 foo.ts。', true],
    ['改完了，接下来我会运行测试。', true],
    ['好的，让我先看看配置文件：', true],
    ["Found it. Let me fix the import.", true],
    ['已经完成修改，测试全部通过。', false],
    ['接下来我会运行测试。如有需要请告诉我。', false],
    ['要我接下来修改 foo.ts 吗？', false],
    ['这是结果。', false],
  ])('%s → %s', (text, expected) => {
    expect(looksLikeUnfinishedAnnouncement(text)).toBe(expected);
  });
});
