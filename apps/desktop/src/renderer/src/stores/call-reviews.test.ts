import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@huaye/shared';
import { nextReviews, type CallReviews } from './call-reviews';

const start = (callId: string, runId = 'r'): AgentEvent => ({ type: 'auto_review', runId, callId });
const verdict = (callId: string, v: 'allow' | 'block' | 'unsure', reason = '因为'): AgentEvent => ({ type: 'auto_review', runId: 'r', callId, outcome: { verdict: v, reason } });
const result = (callId: string, isError = false): AgentEvent => ({ type: 'tool_result', runId: 'r', result: { type: 'tool_result', callId, name: 'shell', content: [], isError }, durationMs: 5 });
const after = (...events: AgentEvent[]): CallReviews => events.reduce(nextReviews, {});

describe('自动模式的审核状态', () => {
  it('开始审核，放行或拦下后换成结论和原因', () => {
    expect(after(start('a'))).toEqual({ a: { phase: 'reviewing', runId: 'r' } });
    expect(after(start('a'), verdict('a', 'allow', ' 只读命令 '))).toEqual({ a: { phase: 'allow', reason: '只读命令' } });
    expect(after(start('a'), verdict('a', 'block'))).toEqual({ a: { phase: 'block', reason: '因为' } });
  });

  it('判断不了：不留状态，由审批卡接手；不影响别的调用', () => {
    expect(after(start('a'), start('b'), verdict('a', 'unsure'))).toEqual({ b: { phase: 'reviewing', runId: 'r' } });
  });

  it('没等到开始事件（窗口中途刷新）也认结论', () => {
    expect(after(verdict('a', 'allow'))).toEqual({ a: { phase: 'allow', reason: '因为' } });
  });

  it('结果到了：结论留着，没等到结论的清掉', () => {
    expect(after(start('a'), verdict('a', 'block'), result('a', true))).toHaveProperty('a.phase', 'block');
    expect(after(start('a'), result('a', true))).toEqual({});
  });

  it('运行结束或被停止：只清掉这次运行里还在审核的', () => {
    const end: AgentEvent = { type: 'run_end', runId: 'r', reason: 'cancelled' };
    expect(after(start('a'), verdict('a', 'allow'), start('b'), start('c', 'other'), end)).toEqual({
      a: { phase: 'allow', reason: '因为' },
      c: { phase: 'reviewing', runId: 'other' },
    });
  });

  it('不相关的事件返回原对象', () => {
    const before = after(start('a'), verdict('a', 'allow'));
    expect(nextReviews(before, { type: 'text_delta', runId: 'r', messageId: 'm', text: '字' })).toBe(before);
    expect(nextReviews(before, result('a'))).toBe(before);
    expect(nextReviews(before, { type: 'run_end', runId: 'r', reason: 'done' })).toBe(before);
  });
});
