import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest, ComputerAccessRequest, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import type { LiveRun } from '../../stores/chat';

// vitest 没有接 React 插件，JSX 编译成 React.createElement，要有全局的 React
vi.stubGlobal('React', React);
vi.mock('../../lib/api', () => ({ api: {}, onEvent: () => () => undefined, assetUrl: () => '', isMac: false }));
let opened: string[] = [];
vi.mock('./expanded', () => ({ useExpanded: (key: string) => [opened.includes(key), () => undefined] }));
vi.mock('../../stores/app', async (original) => ({ ...(await original<object>()), useScopedConversationId: () => 'conv', useIsFocusedSide: () => true }));

const { accessKey, useComputer } = await import('../../stores/computer');
const { ToolGroup } = await import('./ToolGroup');

const app = (name: string, exe: string) => ({ id: `c:\\${exe.toLowerCase()}`, name, exe, path: `C:\\${exe}`, access: 'view' as 'view' | 'control' });
const excel = app('Microsoft Excel', 'EXCEL.EXE');
const notepad = app('记事本', 'notepad.exe');
const call = (id: string, name: string, input: unknown): ToolCallBlock => ({ type: 'tool_call', id, name, input });
const ask = call('a', 'mcp__huaye__computer_request_access', { apps: ['表格', '笔记'], reason: '看一下报表' });
const run: LiveRun = { runId: 'r', startedAt: 0, live: null, progress: {}, approvals: [], asking: [], running: { a: 1 } };
const res = (callId: string, patch: Partial<ToolResultBlock> = {}): [string, ToolResultBlock] => [callId, { type: 'tool_result', callId, name: 'x', content: [], ...patch }];
const html = (calls: ToolCallBlock[], results: Array<[string, ToolResultBlock]> = [], live?: LiveRun): string =>
  renderToStaticMarkup(<ToolGroup calls={calls} tools={{ results: new Map(results), durations: {}, ...(live ? { run: live } : {}) }} />);
/** 服务端渲染读的是 zustand 的初始状态，所以改它而不是 setState */
const setStore = (request: ComputerAccessRequest | null, unchecked: string[] = [], conversationId = 'conv'): void => {
  Object.assign(useComputer.getInitialState(), { pending: { [conversationId]: request }, unchecked: { [accessKey('conv', 'a')]: unchecked } });
};
const count = (out: string, s: string): number => out.split(s).length - 1;
const allowButton = (out: string): string => /<button[^>]*>允许 /.exec(out)![0];

describe('对话里的授权卡', () => {
  beforeEach(() => {
    opened = [];
    setStore(null);
  });

  it('等待中：列出主进程对上的程序，默认全选，原因按普通文字显示', () => {
    setStore({ callId: 'a', reason: '看 **报表** <b>', apps: [excel, notepad] });
    const out = html([call('x', 'read_file', {}), call('y', 'read_file', {}), ask], [res('x'), res('y')], run);
    expect(out).toContain('允许 AI 查看这些程序的窗口吗？');
    expect(out).toContain('看 **报表** &lt;b&gt;');
    for (const text of ['Microsoft Excel', 'EXCEL.EXE', '记事本', 'notepad.exe', '可以在会话详情里撤回']) expect(out).toContain(text);
    expect(count(out, 'role="checkbox" aria-checked="true"')).toBe(2);
    expect(allowButton(out)).not.toContain('disabled=""');
    expect(count(out, '<kbd')).toBe(2);
    expect(out).not.toContain('role="dialog"');
  });

  it('一个都没勾：不能点允许，仍然可以不允许', () => {
    setStore({ callId: 'a', reason: 'r', apps: [excel, notepad] }, [excel.id, notepad.id]);
    const out = html([ask], [], run);
    expect(allowButton(out)).toContain('disabled=""');
    expect(/<button[^>]*>不允许 /.exec(out)![0]).not.toContain('disabled=""');
    expect(out).toContain('至少勾选一个程序才能允许');
  });

  it('只有一个程序时不用勾选；同时有审批卡时 Y / N 归审批卡', () => {
    setStore({ callId: 'a', reason: 'r', apps: [excel] });
    const out = html([ask], [], { ...run, approvals: [{ id: 'p' } as ApprovalRequest] });
    expect(out).not.toContain('role="checkbox"');
    expect(out).toContain('EXCEL.EXE');
    expect(out).not.toContain('<kbd');
  });

  it('没有可点的申请时没有按钮：还没读到、是别的调用或别的会话的、已经停止', () => {
    const request = { callId: 'a', reason: 'r', apps: [excel] };
    const waiting = [
      () => setStore(null),
      () => setStore({ ...request, callId: 'b' }),
      () => setStore(request, [], 'other'),
    ].map((set) => {
      set();
      return html([ask], [], run);
    });
    for (const out of waiting) expect(out).toContain('正在申请使用程序');
    setStore(request);
    const stopped = html([ask]);
    expect(stopped).toContain('使用程序的申请已取消');
    expect(stopped).toContain('表格、笔记');
    for (const out of [...waiting, stopped]) expect(out).not.toMatch(/允许/);
  });

  it('申请操作：标题和说明写明会点击、输入、不再逐次询问；只能看的标出来', () => {
    setStore({ callId: 'a', reason: 'r', apps: [{ ...excel, access: 'control' }, notepad] });
    const out = html([ask], [], run);
    for (const text of ['允许 AI 操作这些程序吗？', '在里面点击、输入，不再逐次询问', '可以随时停止']) expect(out).toContain(text);
    expect(count(out, '只能看')).toBe(1);
    // 全都只能看：就是一次查看申请
    setStore({ callId: 'a', reason: 'r', apps: [notepad] });
    expect(html([ask], [], run)).not.toContain('操作这些程序');
  });

  it('决定过的操作申请：能操作的和只能看的分开说', () => {
    const decided = (allowed: string[]): string =>
      html([ask], [res('a', { display: [{ type: 'computer_access_result', apps: [{ name: 'Microsoft Excel', exe: 'EXCEL.EXE', access: 'control' }, { name: '记事本', exe: 'notepad.exe', access: 'view' }], allowed }] })]);
    expect(decided(['EXCEL.EXE', 'notepad.exe'])).toContain('title="已允许操作：Microsoft Excel；已允许查看：记事本"');
    expect(decided(['EXCEL.EXE'])).toContain('title="已允许操作：Microsoft Excel；没有允许：记事本"');
  });

  it('决定过：一行写明同意了哪些', () => {
    const decided = (allowed: string[]): string =>
      html([ask], [res('a', { display: [{ type: 'computer_access_result', apps: [excel, notepad].map(({ name, exe }) => ({ name, exe })), allowed }] })]);
    expect(decided(['EXCEL.EXE', 'notepad.exe'])).toContain('title="已允许查看：Microsoft Excel、记事本"');
    expect(decided(['EXCEL.EXE'])).toContain('title="已允许查看：Microsoft Excel；没有允许：记事本"');
    expect(decided([])).toContain('title="没有允许查看：Microsoft Excel、记事本"');
    expect(decided([])).not.toContain('<button');
  });

  it('工具行展开后不出现原始参数；失败时看得到原因', () => {
    opened = ['a', 's'];
    const failed = html([ask], [res('a', { isError: true, content: [{ type: 'text', text: '没有对上正在运行的程序' }] })]);
    expect(failed).toContain('申请使用程序');
    expect(failed).toContain('没有对上正在运行的程序');
    const shot = html([call('s', 'computer_screenshot', { app: 'Excel', window: '报表.xlsx' })], [res('s', { content: [{ type: 'text', text: '窗口 800 × 600' }] })]);
    expect(shot).toContain('看了程序窗口');
    expect(shot).toContain('Excel · 报表.xlsx');
    expect(shot).toContain('窗口 800 × 600');
    for (const out of [failed, shot]) expect(out).not.toContain('&quot;');
  });
});
