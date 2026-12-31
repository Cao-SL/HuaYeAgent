import { describe, expect, it } from 'vitest';
import type { ToolResultBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import { shownReview, toolStatus } from './tool-status';

const run = (patch: Partial<LiveRun> = {}): LiveRun => ({ approvals: [], running: {}, ...patch }) as unknown as LiveRun;
const none = new Map<string, ToolResultBlock>();

describe('toolStatus', () => {
  it('结果已经写进消息：按结果判断成败', () => {
    const results = new Map<string, ToolResultBlock>([
      ['a', { type: 'tool_result', callId: 'a', name: 'read_file', content: [] }],
      ['b', { type: 'tool_result', callId: 'b', name: 'read_file', content: [], isError: true }],
    ]);
    expect(toolStatus('a', { results, durations: {} })).toBe('done');
    expect(toolStatus('b', { results, durations: {} })).toBe('error');
  });

  it('已执行完、在等同一批其他调用批准：算做完，不再显示成当前步骤', () => {
    const ctx = { results: none, durations: { a: 76, b: 30 }, failed: { b: true as const }, run: run({ approvals: [{ callId: 'c' }] as never }) };
    expect(toolStatus('a', ctx)).toBe('done');
    expect(toolStatus('b', ctx)).toBe('error');
    expect(toolStatus('c', ctx)).toBe('waiting');
  });

  it('正在执行、刚生成完参数、运行已结束却没有结果', () => {
    expect(toolStatus('a', { results: none, durations: {}, run: run({ running: { a: 1 } }) })).toBe('running');
    expect(toolStatus('a', { results: none, durations: {}, run: run({ live: { toolCalls: [{ id: 'a' }] } as never }) })).toBe('pending');
    expect(toolStatus('a', { results: none, durations: {} })).toBe('error');
  });
});

describe('自动模式的审核', () => {
  const reviewing = { phase: 'reviewing', runId: 'r' } as const;
  const block = { phase: 'block', reason: '' } as const;

  it('一拦下就算失败，不等结果；已有的结果优先', () => {
    const ctx = { results: none, durations: {}, reviews: { a: block }, run: run({ running: { a: 1 } }) };
    expect(toolStatus('a', ctx)).toBe('error');
    expect(toolStatus('a', { ...ctx, results: new Map([['a', { type: 'tool_result' as const, callId: 'a', name: 'x', content: [] }]]) })).toBe('done');
  });

  it('等批准或已经做完时不显示「正在审核」；结果成功时不显示「已拦下」', () => {
    expect(shownReview('a', 'pending', { a: reviewing })).toBe(reviewing);
    expect(shownReview('a', 'waiting', { a: reviewing })).toBeUndefined();
    expect(shownReview('a', 'done', { a: reviewing })).toBeUndefined();
    expect(shownReview('a', 'done', { a: block })).toBeUndefined();
    expect(shownReview('a', 'done', undefined)).toBeUndefined();
  });
});
