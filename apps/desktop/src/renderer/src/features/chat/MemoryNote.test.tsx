import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryNoteBlock, MemoryRecord, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import type { ToolContextInfo } from './tool-status';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));
// 服务端渲染读的是 zustand 的初始状态，改不动，所以展开状态和记忆列表直接换掉
let open = false;
vi.mock('./expanded', () => ({ useExpanded: () => [open, () => undefined] }));
let records: MemoryRecord[] | null = null;
let loadFailed = false;
vi.mock('../../stores/memory', () => ({ useMemory: () => ({ records, loadFailed, load: async () => undefined, remove: async () => undefined }) }));

const { ToolGroup } = await import('./ToolGroup');

const note: MemoryNoteBlock = { type: 'memory_note', action: 'created', memoryId: 'm', scope: 'project', memoryType: 'feedback', title: '提交前跑检查', content: '先跑 verify\n再提交' };
const record: MemoryRecord = { id: 'm', scope: 'project', projectId: 'p', type: 'feedback', title: '提交前跑检查', description: '', content: '', source: 'ai', createdAt: 0, updatedAt: 0 };
const call = (id: string, name: string): ToolCallBlock => ({ type: 'tool_call', id, name, input: { title: '提交前跑检查' } });
const ok = (callId: string, patch: Partial<ToolResultBlock> = {}): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'x', content: [], ...patch }];
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: {} };
const html = (calls: ToolCallBlock[], results: Array<[string, ToolResultBlock]> = [], live?: LiveRun): string => {
  const tools: ToolContextInfo = { results: new Map(results), durations: {}, ...(live ? { run: live } : {}) };
  return renderToStaticMarkup(<ToolGroup calls={calls} tools={tools} />);
};
const saved = (action: MemoryNoteBlock['action'] = 'created'): string => html([call('s', 'memory_save')], [ok('s', { display: [{ ...note, action }] })]);

describe('对话里的记忆', () => {
  beforeEach(() => {
    open = false;
    records = [record];
    loadFailed = false;
  });

  it('不并进前面调用的摘要，收起时只有一行', () => {
    const out = html([call('a', 'read_file'), call('b', 'read_file'), call('s', 'mcp__huaye__memory_save')], [ok('a'), ok('b'), ok('s', { display: [note] })]);
    expect(out).toContain('读取 2 个文件');
    expect(out).toContain('记住了：提交前跑检查');
    expect(out).not.toContain('先跑 verify');
  });

  it('修改和删除各有各的说法', () => {
    expect(saved('updated')).toContain('更新了记忆：提交前跑检查');
    expect(saved('deleted')).toContain('忘掉了：提交前跑检查');
  });

  it('点开：正文、删除、在设置里查看', () => {
    open = true;
    const out = saved();
    expect(out).toContain('先跑 verify\n再提交');
    expect(out).toMatch(/<button[^>]*aria-label="删除记忆「提交前跑检查」"/);
    expect(out).toContain('在设置里查看');
    expect(out).not.toContain('已删除');
  });

  it('已经不在了：显示已删除，没有删除按钮', () => {
    open = true;
    records = [];
    const out = saved();
    expect(out).toContain('已删除');
    expect(out).not.toContain('aria-label="删除记忆');
  });

  it('还没读到列表时删除不可用；没读到可以重试', () => {
    open = true;
    records = null;
    expect(saved()).toMatch(/<button[^>]*disabled=""[^>]*aria-label="删除记忆/);
    loadFailed = true;
    const out = saved();
    expect(out).toContain('没有读到记忆');
    expect(out).toContain('重试');
  });

  it('进行中有简短状态；失败的是普通的工具调用', () => {
    expect(html([call('s', 'memory_save')], [], run)).toContain('正在记…');
    const failed = html([call('s', 'memory_save')], [ok('s', { isError: true })]);
    expect(failed).toContain('存记忆');
    expect(failed).not.toContain('记住了');
  });
});
