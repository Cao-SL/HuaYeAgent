import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalMessage, InboundMessage } from '@huaye/shared';
import type { BranchInfo, RunState } from '../../../shared/api';

const unqueue = vi.fn(async (_cid: string, _id: string) => true);
const activeRuns = vi.fn<() => Promise<RunState[]>>(async () => []);
const fetchMessages = vi.fn<(cid: string) => Promise<CanonicalMessage[]>>();
const fetchBranches = vi.fn<(cid: string) => Promise<Record<string, BranchInfo>>>();
vi.mock('../lib/api', () => ({
  api: {
    chat: { unqueue: (cid: string, id: string) => unqueue(cid, id), activeRuns: () => activeRuns() },
    conversations: { messages: (cid: string) => fetchMessages(cid), branches: (cid: string) => fetchBranches(cid) },
  },
}));

const { isUserTurn, useChat } = await import('./chat');

const inbound = (id: string): InboundMessage => ({ id, text: `来源说明\n${id}`, from: { conversationId: 'x', title: '别的会话', message: id } });

const item = (id: string, text = id) => ({ id, text, attachments: [] });

describe('chat store queue', () => {
  beforeEach(() => {
    useChat.setState({ queued: {}, returned: {}, queueLive: {}, queueGone: {} });
    unqueue.mockReset().mockResolvedValue(true);
  });

  it('已取走的通告先到、发送请求的返回值后到：不把已经发出去的消息当成还在排队', () => {
    const s = useChat.getState();
    // 主进程：入队 → 通告 [q1] → 立即插话取走 → 通告 []；返回值走另一条通道，可能最后才到
    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q1'], conversationId: 'c' });
    s.handle({ type: 'queue_updated', runId: 'r', ids: [], conversationId: 'c' });
    s.addQueued('c', item('q1'));
    expect(useChat.getState().queued.c ?? []).toEqual([]);

    // 正常顺序不受影响：通告 [q2] → 返回值 → 仍在排队
    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q2'], conversationId: 'c' });
    s.addQueued('c', item('q2'));
    expect(useChat.getState().queued.c?.map((q) => q.id)).toEqual(['q2']);
    // 返回值先到、通告后到也不受影响
    s.addQueued('c', item('q3'));
    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q2', 'q3'], conversationId: 'c' });
    expect(useChat.getState().queued.c?.map((q) => q.id)).toEqual(['q2', 'q3']);
  });

  it('queue_updated drops taken items and moves returned ones aside', () => {
    const s = useChat.getState();
    s.addQueued('c', item('q1'));
    s.addQueued('c', item('q2'));
    s.addQueued('c', item('q3'));
    s.addQueued('c', item('q1'));
    expect(useChat.getState().queued.c?.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);

    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q2', 'q3'], conversationId: 'c' });
    expect(useChat.getState().queued.c?.map((q) => q.id)).toEqual(['q2', 'q3']);

    s.handle({ type: 'queue_updated', runId: 'r', ids: [], returned: ['q2', 'q3'], conversationId: 'c' });
    expect(useChat.getState().queued.c).toEqual([]);
    expect(useChat.getState().takeReturned('c').map((q) => q.text)).toEqual(['q2', 'q3']);
    expect(useChat.getState().takeReturned('c')).toEqual([]);
  });

  it('shows messages from other sessions with their source, once, and lets them be withdrawn', async () => {
    const s = useChat.getState();
    s.addQueued('c', item('q1'));
    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q1', 'q2'], inbound: [inbound('q2')], conversationId: 'c' });
    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q1', 'q2', 'q3'], inbound: [inbound('q2')], conversationId: 'c' });
    expect(useChat.getState().queued.c).toEqual([item('q1'), { ...inbound('q2'), attachments: [] }]);

    expect(await s.unqueue('c', 'q2')).toMatchObject({ text: '来源说明\nq2', from: { title: '别的会话' } });
    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q1'], conversationId: 'c' });
    expect(useChat.getState().queued.c).toEqual([item('q1')]);
  });

  it('messages from other sessions wait for the composer after the run is stopped', () => {
    const s = useChat.getState();
    s.addQueued('c', item('q1'));
    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q1', 'q2'], inbound: [inbound('q2')], conversationId: 'c' });
    s.handle({ type: 'queue_updated', runId: 'r', ids: [], returned: ['q1'], conversationId: 'c' });
    s.returnInbound('c', [inbound('q2')]);
    expect(useChat.getState().queued.c).toEqual([]);
    expect(useChat.getState().takeReturned('c').map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(useChat.getState().takeReturned('c')).toEqual([]);
  });

  it('a window opened during a run picks up what is already queued', async () => {
    activeRuns.mockResolvedValue([{ conversationId: 'c', runId: 'r', inbound: [inbound('q2')] }, { conversationId: 'd', runId: 'r2' }]);
    await useChat.getState().syncActiveRuns();
    await useChat.getState().syncActiveRuns();
    expect(useChat.getState().queued).toEqual({ c: [{ ...inbound('q2'), attachments: [] }] });
    expect(Object.keys(useChat.getState().runs)).toEqual(['c', 'd']);
  });

  it('unqueue keeps the item when the main process already handed it to the model', async () => {
    const s = useChat.getState();
    s.addQueued('c', item('q1', '补充'));
    unqueue.mockResolvedValueOnce(false);
    expect(await s.unqueue('c', 'q1')).toBeNull();
    expect(useChat.getState().queued.c).toHaveLength(1);

    expect(await s.unqueue('c', 'q1')).toMatchObject({ text: '补充' });
    expect(useChat.getState().queued.c).toEqual([]);
    expect(await s.unqueue('c', 'missing')).toBeNull();
    expect(unqueue).toHaveBeenCalledTimes(2);
  });
});

describe('回复分支在窗口之间同步', () => {
  const msg = (id: string): CanonicalMessage => ({ id, role: 'user', content: [], createdAt: 0 });
  const ids = (): string[] | undefined => useChat.getState().messages.c?.map((m) => m.id);

  beforeEach(() => {
    useChat.setState({ messages: {}, branches: {}, runs: {}, loading: {} });
    fetchMessages.mockReset().mockResolvedValue([msg('a'), msg('b2')]);
    fetchBranches.mockReset().mockResolvedValue({ a: { count: 2, active: 1 } });
  });

  it('别的窗口切换了分支：换成新的消息和分支编号', async () => {
    useChat.setState({ messages: { c: [msg('a'), msg('b1')] }, branches: { c: { a: { count: 2, active: 0 } } } });
    await useChat.getState().reload('c');
    expect(ids()).toEqual(['a', 'b2']);
    await vi.waitFor(() => expect(useChat.getState().branches.c).toEqual({ a: { count: 2, active: 1 } }));
  });

  it('没打开过的会话不拉取', async () => {
    await useChat.getState().reload('c');
    expect(fetchMessages).not.toHaveBeenCalled();
    expect(ids()).toBeUndefined();
  });

  it('别的窗口编辑重发：收到 run_start 后去掉被替换的消息，并更新分支', async () => {
    useChat.setState({ messages: { c: [msg('a'), msg('b1')] } });
    useChat.getState().handle({ type: 'run_start', runId: 'r', conversationId: 'c' });
    await vi.waitFor(() => expect(ids()).toEqual(['a', 'b2']));
    await vi.waitFor(() => expect(useChat.getState().branches.c).toEqual({ a: { count: 2, active: 1 } }));
  });
});

describe('等待回答提问的会话', () => {
  const ask = (id: string, name = 'ask_user') => ({ type: 'tool_call' as const, id, name, input: { questions: [] } });
  const asking = (): string[] => useChat.getState().runs.q?.asking ?? [];

  beforeEach(() => {
    useChat.setState({ runs: {}, messages: {} });
    fetchMessages.mockReset().mockResolvedValue([]);
    fetchBranches.mockReset().mockResolvedValue({});
    activeRuns.mockReset().mockResolvedValue([]);
  });

  it('自研引擎：提问随整条消息到达，记为等待；结果回来后清掉', () => {
    const s = useChat.getState();
    s.handle({ type: 'run_start', runId: 'r', conversationId: 'q' });
    s.handle({ type: 'message_start', runId: 'r', messageId: 'm1', model: 'x', conversationId: 'q' });
    s.handle({ type: 'message_end', runId: 'r', message: { id: 'm1', role: 'assistant', content: [ask('c1')], createdAt: 1 }, conversationId: 'q' });
    expect(asking()).toEqual(['c1']);
    s.handle({ type: 'tool_result', runId: 'r', result: { type: 'tool_result', callId: 'c1', name: 'ask_user', content: [] }, durationMs: 5, conversationId: 'q' });
    expect(asking()).toEqual([]);
  });

  it('CLI 引擎：工具名带 MCP 前缀，单独的 tool_call 事件和随后的整条消息只记一次', () => {
    const s = useChat.getState();
    s.handle({ type: 'run_start', runId: 'r', conversationId: 'q' });
    s.handle({ type: 'message_start', runId: 'r', messageId: 'm1', model: 'x', conversationId: 'q' });
    s.handle({ type: 'tool_call', runId: 'r', messageId: 'm1', call: ask('c2', 'mcp__huaye__ask_user'), conversationId: 'q' });
    s.handle({ type: 'message_end', runId: 'r', message: { id: 'm1', role: 'assistant', content: [ask('c2', 'mcp__huaye__ask_user')], createdAt: 1 }, conversationId: 'q' });
    expect(asking()).toEqual(['c2']);
  });

  it('别的工具调用不算', () => {
    const s = useChat.getState();
    s.handle({ type: 'run_start', runId: 'r', conversationId: 'q' });
    s.handle({ type: 'message_end', runId: 'r', message: { id: 'm1', role: 'assistant', content: [ask('c3', 'read_file')], createdAt: 1 }, conversationId: 'q' });
    expect(asking()).toEqual([]);
  });

  it('等用户的调用：别的会话里同编号的调用留下的耗时和失败不算在它头上', () => {
    const s = useChat.getState();
    s.handle({ type: 'tool_result', runId: 'x', result: { type: 'tool_result', callId: 'call_5', name: 'computer_screenshot', content: [], isError: true }, durationMs: 3, conversationId: 'other' });
    expect(useChat.getState().failedCalls.call_5).toBe(true);
    s.handle({ type: 'run_start', runId: 'r', conversationId: 'q' });
    s.handle({ type: 'tool_call', runId: 'r', messageId: 'm1', call: ask('call_5', 'computer_request_access'), conversationId: 'q' });
    const after = useChat.getState();
    expect('call_5' in after.durations).toBe(false);
    expect(after.failedCalls.call_5).toBeUndefined();
    // 自研引擎不单独发 tool_call，调用随整条消息到达
    s.handle({ type: 'tool_result', runId: 'x', result: { type: 'tool_result', callId: 'call_9', name: 'shell', content: [], isError: true }, durationMs: 3, conversationId: 'other' });
    s.handle({ type: 'message_end', runId: 'r', message: { id: 'm2', role: 'assistant', content: [ask('call_9', 'computer_request_access')], createdAt: 1 }, conversationId: 'q' });
    expect('call_9' in useChat.getState().durations).toBe(false);
    expect(useChat.getState().failedCalls.call_9).toBeUndefined();
    // 不等用户的调用很快就有结果，不去动
    s.handle({ type: 'tool_result', runId: 'x', result: { type: 'tool_result', callId: 'call_6', name: 'shell', content: [], isError: false }, durationMs: 7, conversationId: 'other' });
    s.handle({ type: 'tool_call', runId: 'r', messageId: 'm1', call: ask('call_6', 'shell'), conversationId: 'q' });
    expect(useChat.getState().durations.call_6).toBe(7);
  });

  it('申请查看程序窗口也算等用户，两种引擎的名字都认', () => {
    const s = useChat.getState();
    s.handle({ type: 'run_start', runId: 'r', conversationId: 'q' });
    const content = [ask('c5', 'computer_request_access'), ask('c6', 'mcp__huaye__computer_request_access'), ask('c7', 'computer_screenshot')];
    s.handle({ type: 'message_end', runId: 'r', message: { id: 'm1', role: 'assistant', content, createdAt: 1 }, conversationId: 'q' });
    expect(asking()).toEqual(['c5', 'c6']);
  });

  it('后打开的窗口从 activeRuns 得知会话停在提问上', async () => {
    activeRuns.mockResolvedValue([{ conversationId: 'q', runId: 'r', asking: 'c4' }]);
    await useChat.getState().syncActiveRuns();
    expect(asking()).toEqual(['c4']);
  });
});

describe('自动模式的审核', () => {
  it('停止运行后不留下「正在审核」，结论留着', () => {
    fetchMessages.mockResolvedValue([]);
    fetchBranches.mockResolvedValue({});
    const s = useChat.getState();
    s.handle({ type: 'run_start', runId: 'r', conversationId: 'v' });
    s.handle({ type: 'auto_review', runId: 'r', callId: 'v1', outcome: { verdict: 'allow', reason: '只读' }, conversationId: 'v' });
    s.handle({ type: 'auto_review', runId: 'r', callId: 'v2', conversationId: 'v' });
    expect(useChat.getState().reviews.v?.v2).toEqual({ phase: 'reviewing', runId: 'r' });
    s.handle({ type: 'run_end', runId: 'r', reason: 'cancelled', conversationId: 'v' });
    expect(useChat.getState().reviews.v).toEqual({ v1: { phase: 'allow', reason: '只读' } });
  });

  it('调用编号在别的会话里用过：结论不串到这个会话，旧的耗时也不算在新调用头上', () => {
    fetchMessages.mockResolvedValue([]);
    fetchBranches.mockResolvedValue({});
    const s = useChat.getState();
    s.handle({ type: 'run_start', runId: 'r1', conversationId: 'w1' });
    s.handle({ type: 'auto_review', runId: 'r1', callId: 'call_1', outcome: { verdict: 'allow', reason: '只读' }, conversationId: 'w1' });
    s.handle({ type: 'tool_result', runId: 'r1', result: { type: 'tool_result', callId: 'call_1', name: 'shell', content: [], isError: true }, durationMs: 846, conversationId: 'w1' });
    s.handle({ type: 'run_start', runId: 'r2', conversationId: 'w2' });
    expect(useChat.getState().reviews.w2).toBeUndefined();
    s.handle({ type: 'auto_review', runId: 'r2', callId: 'call_1', conversationId: 'w2' });
    const after = useChat.getState();
    expect(after.reviews.w2).toEqual({ call_1: { phase: 'reviewing', runId: 'r2' } });
    expect(after.reviews.w1).toEqual({ call_1: { phase: 'allow', reason: '只读' } });
    expect('call_1' in after.durations).toBe(false);
    expect(after.failedCalls.call_1).toBeUndefined();
  });
});

describe('编排的进度', () => {
  it('按会话分开存；别的会话里同编号的耗时不让它显示成做完了；晚到的进度不算在执行', () => {
    fetchMessages.mockResolvedValue([]);
    fetchBranches.mockResolvedValue({});
    const s = useChat.getState();
    const state = { title: '计划', stages: [{ title: '一', agents: [{ label: '甲', type: 'explore', status: 'running', steps: 0 }] }] } as const;
    const progress = { type: 'orchestration', runId: 'o', callId: 'call_1', state: { ...state, stages: state.stages.map((x) => ({ ...x, agents: [...x.agents] })) }, conversationId: 'o1' } as const;
    s.handle({ type: 'tool_result', runId: 'x', result: { type: 'tool_result', callId: 'call_1', name: 'shell', content: [], isError: true }, durationMs: 9, conversationId: 'o2' });
    s.handle({ type: 'run_start', runId: 'o', conversationId: 'o1' });
    s.handle(progress);
    const after = useChat.getState();
    expect(after.orchestrations.o1?.call_1).toMatchObject({ ended: false });
    expect(after.orchestrations.o2).toBeUndefined();
    expect('call_1' in after.durations).toBe(false);
    expect(after.failedCalls.call_1).toBeUndefined();
    expect(after.runs.o1?.running).toHaveProperty('call_1');
    s.handle({ type: 'text_delta', runId: 'o', messageId: 'm', text: '字', conversationId: 'o1' });
    expect(useChat.getState().orchestrations).toBe(after.orchestrations);

    s.handle({ type: 'tool_result', runId: 'o', result: { type: 'tool_result', callId: 'call_1', name: 'orchestrate', content: [], isError: true }, durationMs: 9, conversationId: 'o1' });
    s.handle(progress);
    expect(useChat.getState().orchestrations.o1?.call_1?.state?.stages[0]?.agents[0]?.status).toBe('cancelled');
    expect(useChat.getState().runs.o1?.running).toEqual({});
    expect(useChat.getState().durations.call_1).toBe(9);
  });
});

describe('钩子的结果', () => {
  it('按会话分开存；流式输出时对象不变', () => {
    fetchMessages.mockResolvedValue([]);
    fetchBranches.mockResolvedValue({});
    const s = useChat.getState();
    const note = { event: 'before_tool', command: 'check', outcome: 'blocked', detail: '' } as const;
    s.handle({ type: 'run_start', runId: 'h', conversationId: 'h1' });
    s.handle({ type: 'hook', runId: 'h', callId: 'call_1', note, conversationId: 'h1' });
    const { hookNotes } = useChat.getState();
    expect(hookNotes.h1?.calls.call_1?.notes).toEqual([note]);
    expect(hookNotes.h2).toBeUndefined();
    s.handle({ type: 'text_delta', runId: 'h', messageId: 'm', text: '字', conversationId: 'h1' });
    s.handle({ type: 'text_delta', runId: 'h', messageId: 'm', text: '字', conversationId: 'h2' });
    expect(useChat.getState().hookNotes).toBe(hookNotes);
  });

  it('钩子的输出和工具结果都不算用户说的话', () => {
    const message = (patch: Partial<CanonicalMessage>): CanonicalMessage => ({ id: 'm', role: 'user', createdAt: 0, content: [{ type: 'text', text: 'x' }], ...patch });
    expect(isUserTurn(message({}))).toBe(true);
    expect(isUserTurn(message({ meta: { hook: { command: 'npm test' } } }))).toBe(false);
    expect(isUserTurn(message({ meta: { check: { kind: 'citations', urls: [] } } }))).toBe(false);
    expect(isUserTurn(message({ content: [{ type: 'tool_result', callId: 'c', name: 'shell', content: [] }] }))).toBe(false);
    expect(isUserTurn(message({ role: 'assistant' }))).toBe(false);
  });
});

describe('研究的来源', () => {
  it('按会话分开存；流式输出时对象不变；运行结束就清掉', () => {
    fetchMessages.mockResolvedValue([]);
    fetchBranches.mockResolvedValue({});
    const s = useChat.getState();
    const summary = { sources: [{ url: 'https://a.com', status: 'read', cited: false } as const], checks: 0 };
    s.handle({ type: 'run_start', runId: 'r', conversationId: 's1' });
    s.handle({ type: 'run_start', runId: 'r', conversationId: 's2' });
    s.handle({ type: 'research', runId: 'r', summary, conversationId: 's1' });
    const { research } = useChat.getState();
    expect(research.s1).toEqual({ runId: 'r', summary });
    expect(research.s2).toBeUndefined();
    s.handle({ type: 'text_delta', runId: 'r', messageId: 'm', text: '字', conversationId: 's1' });
    s.handle({ type: 'run_end', runId: 'r', reason: 'done', conversationId: 's2' });
    expect(useChat.getState().research).toBe(research);
    s.handle({ type: 'run_end', runId: 'r', reason: 'cancelled', conversationId: 's1' });
    expect(useChat.getState().research.s1).toBeUndefined();
  });
});
