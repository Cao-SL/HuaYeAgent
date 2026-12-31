import { describe, expect, it } from 'vitest';
import type { ToolCallBlock, ToolResultBlock, WidgetBlock } from '@huaye/shared';
import { splitVisuals, visualPhase } from './visual-call';

const call = (id: string, name: string): ToolCallBlock => ({ type: 'tool_call', id, name, input: {} });
const block: WidgetBlock = { type: 'widget', title: '标题', kind: 'html', code: '<p>1</p>' };
const result = (patch: Partial<ToolResultBlock> = {}): ToolResultBlock => ({ type: 'tool_result', callId: 'c', name: 'show_widget', content: [], display: [block], ...patch });

describe('拆出画图的调用', () => {
  it('两种引擎的名字都认，前后的调用各自成组', () => {
    const segments = splitVisuals([call('a', 'read_file'), call('b', 'grep'), call('v', 'show_chart'), call('w', 'mcp__huaye__show_widget'), call('c', 'shell')]);
    expect(segments.map((s) => (s.kind === 'visual' ? s.call.id : s.calls.map((c) => c.id)))).toEqual([['a', 'b'], 'v', 'w', ['c']]);
  });

  it('第三方扩展的同名工具不算', () => {
    expect(splitVisuals([call('a', 'read_file'), call('b', 'mcp__other__show_chart')])).toMatchObject([{ kind: 'calls', calls: [{ id: 'a' }, { id: 'b' }] }]);
  });
});

describe('那个位置显示什么', () => {
  it('成功并带着图：显示图', () => {
    expect(visualPhase('done', result())).toEqual({ kind: 'visual', block });
  });
  it('进行中，以及画完了在等同一批的其他调用：正在画', () => {
    for (const status of ['pending', 'running', 'done'] as const) expect(visualPhase(status, undefined).kind).toBe('working');
  });
  it('失败、停止、等批准、结果里没有图：按普通工具调用显示', () => {
    expect(visualPhase('error', result({ isError: true })).kind).toBe('plain');
    expect(visualPhase('error', undefined).kind).toBe('plain');
    expect(visualPhase('waiting', undefined).kind).toBe('plain');
    expect(visualPhase('done', result({ display: undefined })).kind).toBe('plain');
  });
});
