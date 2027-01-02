import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartBlock, ChartSpec, ToolCallBlock, ToolResultBlock, WidgetBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import type { ToolContextInfo } from './tool-status';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));
// 图表怎么画由 packages/ui 自己测，这里只看有没有把数据交给它
vi.mock('@huaye/ui', async (original) => ({ ...(await original<object>()), Chart: ({ spec }: { spec: ChartSpec }) => <figure>图表：{spec.title}</figure> }));
// 服务端渲染读的是 zustand 的初始状态，改不动，所以展开状态直接换掉
let open = false;
vi.mock('./expanded', () => ({ useExpanded: () => [open, () => undefined] }));

const { ToolGroup } = await import('./ToolGroup');

const chart: ChartBlock = { type: 'chart', spec: { type: 'bar', title: '季度收入', labels: ['Q1'], series: [{ name: '收入', values: [1] }] } };
const widget: WidgetBlock = { type: 'widget', title: '利息计算器', kind: 'html', code: '<button>算一下</button>' };
const call = (id: string, name: string, title = '利息计算器'): ToolCallBlock => ({ type: 'tool_call', id, name, input: { title } });
const ok = (callId: string, patch: Partial<ToolResultBlock> = {}): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'x', content: [], ...patch }];
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: {} };
const html = (calls: ToolCallBlock[], results: Array<[string, ToolResultBlock]> = [], live?: LiveRun): string => {
  const tools: ToolContextInfo = { results: new Map(results), durations: {}, ...(live ? { run: live } : {}) };
  return renderToStaticMarkup(<ToolGroup calls={calls} tools={tools} />);
};
const shown = (block: WidgetBlock = widget): string => html([call('w', 'show_widget')], [ok('w', { display: [block] })]);

describe('对话里的图表和小页面', () => {
  beforeEach(() => {
    open = false;
  });

  it('图直接显示，不并进前面调用的摘要，也没有工具调用那一行', () => {
    const out = html([call('a', 'read_file'), call('b', 'read_file'), call('c', 'mcp__huaye__show_chart')], [ok('a'), ok('b'), ok('c', { display: [chart] })]);
    expect(out).toContain('读取 2 个文件');
    expect(out).toContain('<figure>图表：季度收入</figure>');
    expect(out).not.toContain('画图表');
  });

  it('小页面的框只允许脚本，有名称', () => {
    const frame = /<iframe[^>]*>/.exec(shown())![0];
    expect(frame).toContain('title="利息计算器"');
    expect(frame).toContain('sandbox="allow-scripts"');
    expect(frame).toMatch(/referrerpolicy="no-referrer"/i);
    expect(frame).toMatch(/srcdoc="&lt;!doctype html&gt;&lt;html&gt;&lt;head&gt;&lt;meta http-equiv=&quot;Content-Security-Policy&quot;/i);
    expect(frame).toContain('算一下');
  });

  it('每个框的标识不同', () => {
    const ids = [shown(), shown()].map((out) => /var id=&quot;([^&]+)&quot;/.exec(out)![1]);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('工具条：查看代码、复制代码；展开后显示代码，且没有能联网的预览', () => {
    const closed = shown();
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?查看代码<\/button>/);
    expect(closed).toContain('复制代码</button>');
    expect(closed).not.toContain('<pre>');
    open = true;
    const out = shown();
    expect(out).toMatch(/<button[^>]*aria-expanded="true"[^>]*>.*?收起代码<\/button>/);
    expect(out).toContain('<pre><code>&lt;button&gt;算一下&lt;/button&gt;</code></pre>');
    expect(out).not.toContain('预览');
  });

  it('进行中只有一行状态', () => {
    const out = html([call('w', 'show_widget')], [], run);
    expect(out).toContain('正在画…');
    expect(out).not.toContain('<iframe');
  });

  it('失败的是普通的工具调用', () => {
    const out = html([call('w', 'show_widget')], [ok('w', { isError: true })]);
    expect(out).toContain('画小页面');
    expect(out).toContain('利息计算器');
    expect(out).not.toContain('<iframe');
    expect(out).not.toContain('正在画…');
  });

  it('第三方扩展的同名工具照常显示', () => {
    expect(html([call('w', 'mcp__other__show_widget')], [ok('w')])).not.toContain('<iframe');
  });
});
