import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type ConversationRecord, type MemoryRecord, type ProjectRecord } from '@huaye/shared';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, isMac: false }));
let records: MemoryRecord[] | null = null;
let loadFailed = false;
vi.mock('../../stores/memory', () => ({ useMemory: () => ({ records, loadFailed, load: async () => undefined }) }));

const { useApp } = await import('../../stores/app');
const { MemoryPane } = await import('./MemoryPane');

const memo = (id: string, patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  id,
  scope: 'global',
  type: 'user',
  title: `标题 ${id}`,
  description: `摘要 ${id}`,
  content: '正文',
  source: 'user',
  createdAt: 0,
  updatedAt: Date.now(),
  ...patch,
});
/** 服务端渲染读的是 zustand 的初始状态，所以改它而不是 setState */
const setApp = (memoryEnabled: boolean): void => {
  Object.assign(useApp.getInitialState(), {
    settings: { ...DEFAULT_SETTINGS, memoryEnabled },
    projects: [{ id: 'p', name: '花叶', path: '/p' } as ProjectRecord],
    conversations: [{ id: 'c', title: '改配色' } as ConversationRecord],
  });
};
const html = (): string => renderToStaticMarkup(<MemoryPane />);

describe('设置里的记忆页', () => {
  beforeEach(() => {
    records = null;
    loadFailed = false;
    setApp(true);
  });

  it('按范围分组，每行有类型、来源和时间；会话还在的才能回去', () => {
    records = [
      memo('g'),
      memo('a', { scope: 'project', projectId: 'p', type: 'feedback', source: 'ai', conversationId: 'c' }),
      memo('x', { scope: 'project', projectId: 'gone', source: 'ai', conversationId: 'deleted' }),
    ];
    const out = html();
    for (const text of ['全局', '花叶', '已移除的项目', '做法', '摘要 a', 'AI 存的 · 刚刚', '自己写的 · 刚刚']) expect(out).toContain(text);
    expect(out).toContain('aria-label="回到会话「改配色」"');
    expect(out.split('回到会话').length - 1).toBe(1);
    expect(out).toContain('aria-label="删除记忆「标题 g」"');
    expect(out).not.toContain('记忆已关闭');
  });

  it('关掉总开关：列表还在，并说明现在不会带上', () => {
    setApp(false);
    records = [memo('g')];
    const out = html();
    expect(out).toContain('记忆已关闭');
    expect(out).toContain('标题 g');
  });

  it('没有记忆时说明怎么开始；没读到时可以重试', () => {
    records = [];
    expect(html()).toContain('在对话里说「记住……」');
    records = null;
    expect(html()).not.toContain('还没有记忆');
    loadFailed = true;
    expect(html()).toContain('重试');
  });
});
