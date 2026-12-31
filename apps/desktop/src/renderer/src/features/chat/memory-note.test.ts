import { describe, expect, it } from 'vitest';
import type { MemoryNoteBlock, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import { memoryPhase, splitMemoryNotes } from './memory-note';

const call = (id: string, name: string): ToolCallBlock => ({ type: 'tool_call', id, name, input: {} });
const note: MemoryNoteBlock = { type: 'memory_note', action: 'created', memoryId: 'm', scope: 'global', memoryType: 'user', title: '标题', content: '正文' };
const result = (patch: Partial<ToolResultBlock> = {}): ToolResultBlock => ({ type: 'tool_result', callId: 'c', name: 'memory_save', content: [], display: [note], ...patch });

describe('拆出存、删记忆的调用', () => {
  it('两种引擎的名字都认，前后的调用各自成组', () => {
    const segments = splitMemoryNotes([call('a', 'read_file'), call('b', 'grep'), call('s', 'memory_save'), call('d', 'mcp__huaye__memory_delete'), call('c', 'shell')]);
    expect(segments.map((s) => (s.kind === 'memory' ? s.call.id : s.calls.map((c) => c.id)))).toEqual([['a', 'b'], 's', 'd', ['c']]);
  });

  it('读记忆照常合并；第三方扩展的同名工具不算', () => {
    expect(splitMemoryNotes([call('a', 'memory_read'), call('b', 'mcp__notes__memory_save')])).toMatchObject([{ kind: 'calls', calls: [{ id: 'a' }, { id: 'b' }] }]);
  });
});

describe('那一行显示什么', () => {
  it('成功并带着内容：记住了', () => {
    expect(memoryPhase('done', result())).toEqual({ kind: 'note', note });
  });
  it('进行中', () => {
    expect(memoryPhase('pending', undefined).kind).toBe('working');
    expect(memoryPhase('running', undefined).kind).toBe('working');
  });
  it('失败、停止、结果还没到、结果里没有内容：按普通工具调用显示', () => {
    expect(memoryPhase('error', result({ isError: true })).kind).toBe('plain');
    expect(memoryPhase('error', undefined).kind).toBe('plain');
    expect(memoryPhase('done', undefined).kind).toBe('plain');
    expect(memoryPhase('done', result({ display: undefined })).kind).toBe('plain');
  });
});
