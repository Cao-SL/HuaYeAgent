import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AskUserInput, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';
import type { ToolContextInfo } from './tool-status';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));

const { ToolGroup } = await import('./ToolGroup');

const input: AskUserInput = {
  questions: [
    { question: '用哪个数据库？', header: '数据库', options: [{ label: 'SQLite', description: '不用部署' }, { label: 'PostgreSQL' }] },
    { question: '要哪些测试？', options: [{ label: '单元' }, { label: '集成' }], multiSelect: true },
  ],
};
const call = (id: string, name: string, args: unknown): ToolCallBlock => ({ type: 'tool_call', id, name, input: args });
const read = (id: string): ToolCallBlock => call(id, 'read_file', { path: `${id}.ts` });
const ask = call('q', 'mcp__huaye__ask_user', input);
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: {} };
const ok = (callId: string, patch: Partial<ToolResultBlock> = {}): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'x', content: [], ...patch }];
const html = (calls: ToolCallBlock[], results: Array<[string, ToolResultBlock]> = [], live?: LiveRun): string => {
  const tools: ToolContextInfo = { results: new Map(results), durations: {}, ...(live ? { run: live } : {}) };
  return renderToStaticMarkup(<ToolGroup calls={calls} tools={tools} />);
};
const count = (out: string, s: string): number => out.split(s).length - 1;

describe('对话里的提问卡', () => {
  it('等待中：不并进前面调用的摘要，单选、多选各用各的语义，没答完不能提交', () => {
    const out = html([read('a'), read('b'), ask], [ok('a'), ok('b')], run);
    expect(out).toContain('读取 2 个文件');
    expect(out).toContain('用哪个数据库？');
    expect(out).toContain('不用部署');
    // 两个选项加「其他」
    expect(count(out, 'role="radio"')).toBe(3);
    expect(count(out, 'role="checkbox"')).toBe(3);
    expect(count(out, 'role="radiogroup"')).toBe(1);
    // 每个问题的选项只占一个 Tab 位
    expect(count(out, 'tabindex="0"')).toBe(2);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>提交/);
    expect(out).toContain('还有 2 个问题没有回答');
  });

  it('已回答：一个问题一行，没有可操作的选项', () => {
    const out = html([ask], [ok('q', { display: [{ type: 'question_result', answers: [{ selected: ['SQLite'] }, { selected: ['单元'], other: '压测' }] }] })]);
    expect(out).toContain('title="SQLite"');
    expect(out).toContain('title="单元、压测"');
    expect(out).not.toContain('role="radio"');
    expect(out).not.toContain('提交');
  });

  it('停止后、出错后：没有回答', () => {
    for (const out of [html([ask]), html([ask], [ok('q', { isError: true })])]) {
      expect(out).toContain('没有回答');
      expect(out).not.toContain('role="radio"');
    }
  });

  it('参数不合格：退回普通的工具调用', () => {
    const out = html([call('q', 'ask_user', { questions: [] })], [], run);
    expect(out).toContain('正在等你回答');
    expect(out).not.toContain('role="radio"');
  });
});
