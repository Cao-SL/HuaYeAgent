import { isMemoryWriteTool, type MemoryNoteBlock, type ToolCallBlock, type ToolResultBlock } from '@huaye/shared';
import type { MessageKey } from '../../i18n/core';
import { toolId } from '../../lib/tool-call';
import type { ToolStatus } from '../../lib/tool-summary';

export type MemorySegment = { kind: 'memory'; call: ToolCallBlock } | { kind: 'calls'; calls: ToolCallBlock[] };

/** 去掉宿主前缀后仍带 mcp__ 的是第三方扩展里的同名工具，存的不是这里的记忆 */
const isOwnMemoryCall = (call: ToolCallBlock): boolean => isMemoryWriteTool(call.name) && !toolId(call.name).startsWith('mcp__');

/** 把存、删记忆从相邻的调用里拆出来：AI 不问就存，合进摘要的话用户不会知道它记了什么 */
export function splitMemoryNotes(calls: ToolCallBlock[]): MemorySegment[] {
  const out: MemorySegment[] = [];
  for (const call of calls) {
    const last = out.at(-1);
    if (isOwnMemoryCall(call)) out.push({ kind: 'memory', call });
    else if (last?.kind === 'calls') last.calls.push(call);
    else out.push({ kind: 'calls', calls: [call] });
  }
  return out;
}

export type MemoryPhase =
  | { kind: 'working' }
  | { kind: 'note'; note: MemoryNoteBlock }
  /** 失败了，或者做完了但结果还没到（要等同一批调用都做完），按普通工具调用显示 */
  | { kind: 'plain' };

export function memoryPhase(status: ToolStatus, result: ToolResultBlock | undefined): MemoryPhase {
  if (result && !result.isError) {
    const note = result.display?.find((b) => b.type === 'memory_note');
    return note ? { kind: 'note', note } : { kind: 'plain' };
  }
  return { kind: status === 'running' || status === 'pending' ? 'working' : 'plain' };
}

export const NOTE_LABELS: Record<MemoryNoteBlock['action'], MessageKey> = {
  created: 'memory.note.created',
  updated: 'memory.note.updated',
  deleted: 'memory.note.deleted',
};
