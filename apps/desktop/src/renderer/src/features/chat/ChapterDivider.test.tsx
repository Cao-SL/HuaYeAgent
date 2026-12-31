import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));

const { ToolGroup } = await import('./ToolGroup');

const call = (id: string, name: string, input: unknown = {}): ToolCallBlock => ({ type: 'tool_call', id, name, input });
const ok = (callId: string, patch: Partial<ToolResultBlock> = {}): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'x', content: [], ...patch }];
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: {} };
const html = (calls: ToolCallBlock[], results: Array<[string, ToolResultBlock]> = []): string =>
  renderToStaticMarkup(<ToolGroup calls={calls} tools={{ results: new Map(results), durations: {}, run }} />);

describe('对话里的章节分隔线', () => {
  it('不并进前后调用的摘要，带定位用的 id', () => {
    const out = html(
      [call('a', 'read_file'), call('b', 'read_file'), call('x', 'mcp__huaye__mark_chapter', { title: '改写权限检查' }), call('c', 'grep')],
      [ok('a'), ok('b'), ok('x', { display: [{ type: 'chapter', title: '改写权限检查' }] }), ok('c')],
    );
    expect(out).toContain('读取 2 个文件');
    expect(out).toMatch(/<h2[^>]*data-chapter-id="x"[^>]*aria-label="章节：改写权限检查"/);
    expect(out.indexOf('读取 2 个文件')).toBeLessThan(out.indexOf('<h2'));
  });

  it('结果没到就出现；有概括时才能聚焦', () => {
    expect(html([call('x', 'mark_chapter', { title: '验证', summary: '跑一遍测试' })])).toMatch(/<h2[^>]*tabindex="0"/);
    const plain = html([call('x', 'mark_chapter', { title: '验证' })]);
    expect(plain).toContain('<h2');
    expect(plain).not.toContain('tabindex');
  });

  it('失败的是普通的工具调用', () => {
    const out = html([call('x', 'mark_chapter', { title: '第十三章' })], [ok('x', { isError: true })]);
    expect(out).toContain('标记章节');
    expect(out).toContain('第十三章');
    expect(out).not.toContain('<h2');
  });
});
