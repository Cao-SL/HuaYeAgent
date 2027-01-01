import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CanonicalMessage, HookNote, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import type { CallHooks } from '../../stores/hook-notes';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));

const { ToolGroup } = await import('./ToolGroup');
const { HookMessage, TurnHookNotes } = await import('./HookNotes');

const call = (id: string): ToolCallBlock => ({ type: 'tool_call', id, name: 'shell', input: { command: `run ${id}` } });
const result = (callId: string, isError = false): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'shell', content: [], isError }];
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: {} };
const note = (outcome: HookNote['outcome'], detail = ''): HookNote => ({ event: 'before_tool', command: 'check.sh', outcome, detail });
const hooks = (id: string, ...notes: HookNote[]): CallHooks => ({ [id]: { runId: 'r', notes } });
const html = (calls: ToolCallBlock[], h: CallHooks, results: Array<[string, ToolResultBlock]> = [], live?: LiveRun): string =>
  renderToStaticMarkup(
    <ToolGroup calls={calls} tools={{ results: new Map(results), durations: Object.fromEntries(results.map(([id]) => [id, 1500])), hooks: h, ...(live ? { run: live } : {}) }} />,
  );

describe('工具行上的钩子', () => {
  it('拦下：结果没到也不转圈，显示输出的第一行，不用失败的样式', () => {
    for (const results of [[], [result('a', true)]]) {
      const out = html([call('a')], hooks('a', note('blocked', '\n不要推送\n第二行')), results, { ...run, running: { a: 1 } });
      expect(out).toContain('钩子拦下');
      expect(out).toContain('钩子：不要推送</p>');
      expect(out).not.toContain('animate-spin');
      expect(out).not.toContain('text-danger');
      expect(out).not.toContain('1.5s');
    }
  });

  it('有反馈和出错各一个标记，在展开按钮外面，能单独聚焦', () => {
    const out = html([call('a')], hooks('a', note('feedback'), note('failed'), note('failed')), [result('a')]);
    expect(out.match(/role="note"/g)).toHaveLength(2);
    expect(out).toMatch(/<\/button><span[^>]*role="note"[^>]*tabindex="0"[^>]*>.*钩子有反馈/is);
    expect(out).toContain('钩子出错');
    expect(out).toContain('text-success');
  });

  it('合成摘要时：拦下的不算失败，出错的单独计数', () => {
    const calls = [call('a'), call('b'), call('c')];
    const out = html(calls, { ...hooks('a', note('blocked')), ...hooks('b', note('failed')) }, [result('a', true), result('b'), result('c')]);
    expect(out).toContain('拦下 1 个');
    expect(out).toContain('钩子出错 1 次');
    expect(out).not.toContain('个失败');
  });
});

describe('对话里的钩子提示', () => {
  const message: CanonicalMessage = { id: 'm', role: 'user', content: [{ type: 'text', text: '没有通过' }], createdAt: 0, meta: { hook: { command: 'npm test' } } };

  it('一轮结束时的反馈是一行可展开的说明，没有编辑和复制', () => {
    const out = renderToStaticMarkup(<HookMessage message={message} />);
    expect(out).toMatch(/<button[^>]*aria-expanded="false".*钩子没有通过，AI 接着处理.*npm test.*<\/button>/s);
    expect(out.match(/<button/g)).toHaveLength(1);
  });

  it('一轮末尾：出错写明命令，达到上限写明次数', () => {
    const turnEnd = (n: HookNote): HookNote => ({ ...n, event: 'turn_end' });
    const out = renderToStaticMarkup(<TurnHookNotes runId="r" notes={[turnEnd(note('failed', '超时')), turnEnd(note('capped')), note('blocked')]} />);
    expect(out).toMatch(/钩子出错：.*check\.sh/s);
    expect(out).toContain('钩子拦下了子代理的操作：');
    expect(out).toContain('钩子已经让 AI 接着做了 3 次，这一轮到此为止');
  });
});
