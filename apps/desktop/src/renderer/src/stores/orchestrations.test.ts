import { describe, expect, it } from 'vitest';
import type { AgentEvent, CanonicalMessage, OrchestrationAgent, OrchestrationState, ToolResultBlock } from '@huaye/shared';
import { nextOrchestrations, NO_ORCHESTRATIONS, settleOrchestration, type Orchestrations } from './orchestrations';

const agent = (label: string, status: OrchestrationAgent['status'], patch: Partial<OrchestrationAgent> = {}): OrchestrationAgent => ({ label, type: 'explore', status, steps: 1, ...patch });
const plan = (...agents: OrchestrationAgent[]): OrchestrationState => ({ title: '计划', stages: [{ title: '一', agents }] });
const running = plan(agent('甲', 'done'), agent('乙', 'running'), agent('丙', 'pending'));
const stopped = plan(agent('甲', 'done'), agent('乙', 'cancelled'), agent('丙', 'cancelled'));
const final = plan(agent('甲', 'done', { result: '结论甲' }), agent('乙', 'failed', { error: '超时' }));

const progress = (state: OrchestrationState, runId = 'r', callId = 'c'): AgentEvent => ({ type: 'orchestration', runId, callId, state });
const block = (state?: OrchestrationState, callId = 'c'): ToolResultBlock => ({ type: 'tool_result', callId, name: 'orchestrate', content: [], ...(state ? { display: [{ type: 'orchestration', state }] } : { isError: true }) });
const result = (state?: OrchestrationState, runId = 'r', callId = 'c'): AgentEvent => ({ type: 'tool_result', runId, result: block(state, callId), durationMs: 5 });
const stored = (b: ToolResultBlock): AgentEvent => ({ type: 'message_end', runId: 'r', message: { id: 'm', role: 'tool', createdAt: 0, content: [b] } satisfies CanonicalMessage });
const after = (...events: AgentEvent[]): Orchestrations => events.reduce(nextOrchestrations, NO_ORCHESTRATIONS);

describe('编排的进度', () => {
  it('留最新的一份，各次调用互不影响', () => {
    const s = after(progress(plan(agent('甲', 'running'))), progress(running), progress(final, 'r', 'd'));
    expect(s.c).toEqual({ runId: 'r', ended: false, state: running });
    expect(s.d?.state).toBe(final);
  });

  it('结果到了、还没写进消息：先显示结果里的那一份；写进去之后内存里的清掉', () => {
    const arrived = after(progress(running), result(final));
    expect(arrived.c).toEqual({ runId: 'r', ended: true, state: final });
    expect(nextOrchestrations(arrived, stored(block(final))).c).toEqual({ runId: 'r', ended: true });
  });

  it('窗口中途打开，只等到了结果也认', () => {
    expect(after(result(final)).c?.state).toBe(final);
  });

  it('停止：结果里没有最终状态时，没做完的算已取消，消息落库后仍留着', () => {
    const s = after(progress(running), result());
    expect(s.c).toEqual({ runId: 'r', ended: true, state: stopped });
    expect(nextOrchestrations(s, stored(block()))).toBe(s);
  });

  it('运行结束而没有结果：没做完的算已取消；别的运行的不动', () => {
    const s = after(progress(running), progress(running, 'other', 'd'), { type: 'run_end', runId: 'r', reason: 'cancelled' });
    expect(s.c).toEqual({ runId: 'r', ended: true, state: stopped });
    expect(s.d).toEqual({ runId: 'other', ended: false, state: running });
  });

  it('主进程自己标好了已取消：照原样显示', () => {
    const s = after(progress(running), progress(stopped), { type: 'run_end', runId: 'r', reason: 'cancelled' });
    expect(s.c?.state).toBe(stopped);
  });

  it('晚到的进度不会让已经结束的又转起来；换了一次运行是新的编排', () => {
    const s = after(progress(running), result(final), stored(block(final)));
    expect(nextOrchestrations(s, progress(running))).toBe(s);
    expect(nextOrchestrations(s, progress(running, 'r2')).c).toEqual({ runId: 'r2', ended: false, state: running });
  });

  it('没有变化时返回原对象', () => {
    const s = after(progress(running));
    expect(nextOrchestrations(s, { type: 'text_delta', runId: 'r', messageId: 'm', text: '字' })).toBe(s);
    expect(nextOrchestrations(s, result(undefined, 'r', 'other'))).toBe(s);
    expect(nextOrchestrations(s, { type: 'run_end', runId: 'other', reason: 'done' })).toBe(s);
    expect(after({ type: 'run_end', runId: 'r', reason: 'done' })).toBe(NO_ORCHESTRATIONS);
    expect(settleOrchestration(final)).toBe(final);
  });
});
