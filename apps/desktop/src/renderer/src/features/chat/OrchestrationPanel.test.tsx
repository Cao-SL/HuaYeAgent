import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrchestrationAgent, OrchestrationState, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import type { Orchestrations } from '../../stores/orchestrations';
import { translate } from '../../i18n/core';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));
// 服务端渲染读的是 zustand 的初始状态，改不动，所以展开状态、当前会话和进度直接换掉
let opened: string[] = [];
let orchestrations: Record<string, Orchestrations> = {};
vi.mock('./expanded', () => ({ useExpanded: (key: string) => [opened.includes(key), () => undefined] }));
vi.mock('../../stores/app', async (original) => ({ ...(await original<object>()), useScopedConversationId: () => 'conv' }));
vi.mock('../../stores/chat', async (original) => ({ ...(await original<object>()), useChat: (pick: (s: object) => unknown) => pick({ orchestrations }) }));

const { ToolGroup } = await import('./ToolGroup');

const agent = (label: string, status: OrchestrationAgent['status'], patch: Partial<OrchestrationAgent> = {}): OrchestrationAgent => ({ label, type: 'explore', status, steps: 0, ...patch });
const running: OrchestrationState = {
  title: '排查启动慢',
  stages: [
    { title: '查资料', agents: [agent('主进程', 'done', { durationMs: 12_000 }), agent('渲染层', 'running', { steps: 3, action: '读取 app.ts' }), agent('依赖', 'running')] },
    { title: '动手改', agents: [agent('修复', 'pending', { type: 'general' })] },
  ],
};
const final: OrchestrationState = {
  title: '排查启动慢',
  stages: [{ title: '查资料', agents: [agent('主进程', 'done', { durationMs: 12_000, result: '**慢在**读配置' }), agent('渲染层', 'failed', { durationMs: 900, error: '超时了' })] }],
};
const call = (id: string, name = 'orchestrate'): ToolCallBlock => ({ type: 'tool_call', id, name, input: { title: '排查启动慢' } });
const ok = (callId: string, state?: OrchestrationState): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'x', content: [], ...(state ? { display: [{ type: 'orchestration', state }] } : {}) }];
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: { o: '总览那一行' }, approvals: [], asking: [], running: { o: 1 } };
const html = (calls: ToolCallBlock[], results: Array<[string, ToolResultBlock]> = [], live?: LiveRun): string =>
  renderToStaticMarkup(<ToolGroup calls={calls} tools={{ results: new Map(results), durations: {}, ...(live ? { run: live } : {}) }} />);
/** 每个子代理那一行里的文字 */
const rows = (out: string): string[] => [...out.matchAll(/<li[ >].*?<\/li>/gs)].map((m) => m[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
const track = (state: OrchestrationState, conversationId = 'conv'): void => {
  orchestrations = { [conversationId]: { o: { runId: 'r', ended: false, state } } };
};

describe('编排的进度块', () => {
  beforeEach(() => {
    opened = [];
    orchestrations = {};
  });

  it('运行中：总体进度、各阶段、每个子代理的状态和正在做的事', () => {
    track(running);
    const out = html([call('o')], [], run);
    expect(out).toContain('aria-label="编排进度：排查启动慢"');
    expect(out).toContain('1 / 4 个子代理已完成');
    expect(out).toContain('aria-label="阶段 2：动手改"');
    expect(rows(out)).toEqual(['主进程 只读 完成 12s', '渲染层 只读 进行中 第 3 步 · 读取 app.ts', '依赖 只读 进行中 正在开始', '修复 可改文件 等待']);
    expect(out).not.toContain('aria-label="结论：');
    expect(out).not.toContain('总览那一行');
  });

  it('和别的调用相邻时不并进摘要', () => {
    track(running);
    const out = html([call('a', 'read_file'), call('b', 'read_file'), call('o', 'mcp__huaye__orchestrate'), call('c', 'grep')], [ok('a'), ok('b'), ok('c')], run);
    expect(out).toContain('读取 2 个文件');
    expect(out).toContain('正在编排');
    expect(rows(out)).toHaveLength(4);
  });

  it('跑完后以存下来的为准；失败写明原因和个数', () => {
    track(running);
    const out = html([call('o')], [ok('o', final)]);
    expect(out).toContain('1 / 2 个子代理已完成');
    expect(out).toContain('1 个失败');
    expect(rows(out)).toEqual(['主进程 只读 完成 12s 结论', '渲染层 只读 失败 900ms 超时了']);
  });

  it('结论默认收起，点开才显示', () => {
    const closed = html([call('o')], [ok('o', final)]);
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-label="结论：主进程"/);
    expect(closed).not.toContain('读配置');
    opened = ['orchestration:o:主进程'];
    const out = html([call('o')], [ok('o', final)]);
    const button = /<button[^>]*aria-expanded="true"[^>]*aria-label="结论：主进程"[^>]*>/.exec(out)![0];
    expect(out).toContain(`<div id="${/aria-controls="([^"]+)"/.exec(button)![1]}"`);
    expect(out).toMatch(/<strong[^>]*>慢在<\/strong>读配置/);
  });

  it('停下后没等到最终状态：没做完的显示已取消，不再转圈', () => {
    track(running);
    const out = html([call('o')]);
    expect(out).toContain('3 个已取消');
    expect(rows(out).filter((r) => r.includes('已取消'))).toHaveLength(3);
    expect(out).not.toContain('animate-spin');
  });

  it('别的会话里编号相同的调用不显示到这里；没有状态时只有工具行', () => {
    track(running, 'other');
    const out = html([call('o')], [], run);
    expect(out).toContain('总览那一行');
    expect(out).not.toContain('<section');
  });

  it('英文', () => {
    // 服务端渲染不跟着切换语言，只看文案
    expect(translate('en-US', 'orchestration.done', { done: 1, count: 4 })).toBe('1 of 4 subagents done');
    expect(translate('en-US', 'orchestration.done', { done: 0, count: 1 })).toBe('0 of 1 subagent done');
  });
});
