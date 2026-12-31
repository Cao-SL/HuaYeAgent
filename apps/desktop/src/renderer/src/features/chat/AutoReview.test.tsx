import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import type { CallReviews } from '../../stores/call-reviews';
import type { LiveRun } from '../../stores/chat';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));

const { ToolGroup } = await import('./ToolGroup');

const call = (id: string, command: string): ToolCallBlock => ({ type: 'tool_call', id, name: 'shell', input: { command } });
const result = (callId: string, isError = false): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'shell', content: [], isError }];
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: {} };
const html = (calls: ToolCallBlock[], reviews: CallReviews, results: Array<[string, ToolResultBlock]> = [], live?: LiveRun): string =>
  renderToStaticMarkup(<ToolGroup calls={calls} tools={{ results: new Map(results), durations: Object.fromEntries(results.map(([id]) => [id, 1500])), reviews, ...(live ? { run: live } : {}) }} />);

const reviewing = { phase: 'reviewing', runId: 'r' } as const;
const block = { phase: 'block', reason: '会删除项目以外的文件' } as const;
const allow = { phase: 'allow', reason: '只查看状态' } as const;

describe('工具调用上的审核状态', () => {
  it('审核中显示文字，读屏不再另外读一遍「加载中」', () => {
    const out = html([call('a', 'npm publish')], { a: reviewing }, [], run);
    expect(out).toMatch(/<button.*正在审核….*<\/button>/s);
    expect(out).toMatch(/<svg[^>]*aria-hidden="true"[^>]*animate-spin|<svg[^>]*animate-spin[^>]*aria-hidden="true"/);
  });

  it('已有结果或运行已经停了，不再显示审核中', () => {
    expect(html([call('a', 'x')], { a: reviewing }, [result('a')], run)).not.toContain('正在审核');
    expect(html([call('a', 'x')], { a: reviewing })).not.toContain('正在审核');
  });

  it('自动放行：标记在展开按钮外面，能单独聚焦', () => {
    const out = html([call('a', 'git status')], { a: allow }, [result('a')], run);
    expect(out).toMatch(/<\/button><span[^>]*role="note"[^>]*tabindex="0"/i);
    expect(out).toContain('已自动放行');
    expect(html([call('a', 'x')], { a: { phase: 'allow', reason: '' } }, [result('a')])).not.toMatch(/tabindex/i);
  });

  it('拦下：结论一到就停止转圈，显示原因，不用失败的样式，也不显示耗时', () => {
    for (const results of [[], [result('a', true)]]) {
      const out = html([call('a', 'rm -rf ..')], { a: block }, results, run);
      expect(out).toContain('已拦下');
      expect(out).toContain('自动审核：会删除项目以外的文件');
      expect(out).not.toContain('animate-spin');
      expect(out).not.toContain('text-danger');
      expect(out).not.toContain('1.5s');
    }
  });

  it('合成摘要时：显示正在审核的那一步；拦下的单独计数，不算进失败', () => {
    const calls = [call('a', 'first'), call('b', 'second')];
    const busy = html(calls, { b: reviewing }, [], { ...run, running: { a: 1, b: 1 } });
    expect(busy).toContain('second');
    expect(busy).toContain('正在审核…');

    const done = html([...calls, call('c', 'third')], { a: block }, [result('a', true), result('b', true), result('c')]);
    expect(done).toContain('拦下 1 个');
    expect(done).toContain('1 个失败');
    expect(html(calls, { a: block }, [result('a', true), result('b')])).not.toContain('个失败');
  });
});
