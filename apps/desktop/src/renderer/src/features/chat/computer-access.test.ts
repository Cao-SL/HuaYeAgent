import { describe, expect, it } from 'vitest';
import type { ComputerAccessRequest, ComputerAccessResultBlock, ToolCallBlock, ToolResultBlock } from '@huaye/shared';
import { accessPhase, accessShortcut, checkedApps, decisionNames, requestedNames, splitAccess, type AccessFacts } from './computer-access';

const app = (name: string, exe: string) => ({ id: `c:\\${exe.toLowerCase()}`, name, exe, path: `C:\\${exe}`, access: 'view' as 'view' | 'control' });
const request: ComputerAccessRequest = { callId: 'a', reason: '看报表', apps: [app('Microsoft Excel', 'EXCEL.EXE'), app('记事本', 'notepad.exe')] };
const block = (allowed: string[]): ComputerAccessResultBlock => ({ type: 'computer_access_result', apps: request.apps.map(({ name, exe }) => ({ name, exe })), allowed });
const call = (id: string, name: string): ToolCallBlock => ({ type: 'tool_call', id, name, input: {} });
const result = (patch: Partial<ToolResultBlock>): ToolResultBlock => ({ type: 'tool_result', callId: 'a', name: 'x', content: [], ...patch });
const phase = (patch: Partial<AccessFacts>): string => accessPhase({ callId: 'a', status: 'running', live: true, ...patch }).kind;

describe('授权申请的拆分', () => {
  it('两种引擎的名字都单独拆出来，别的扩展里的同名工具不算', () => {
    const calls = [call('1', 'read_file'), call('2', 'computer_request_access'), call('3', 'mcp__huaye__computer_request_access'), call('4', 'computer_screenshot'), call('5', 'mcp__other__computer_request_access')];
    expect(splitAccess(calls).map((s) => (s.kind === 'access' ? s.call.id : s.calls.map((c) => c.id)))).toEqual([['1'], '2', '3', ['4', '5']]);
  });
});

describe('授权卡处在哪一步', () => {
  it('只有主进程正在等的就是这一次调用，才有可点的卡片', () => {
    expect(phase({ pending: request })).toBe('waiting');
    expect(phase({ pending: request, status: 'pending' })).toBe('waiting');
    expect(phase({})).toBe('plain');
    expect(phase({ pending: null })).toBe('plain');
    expect(phase({ pending: { ...request, callId: 'b' } })).toBe('plain');
  });

  it('决定过的按结果显示；结果没到之前先用刚提交的', () => {
    expect(accessPhase({ callId: 'a', status: 'done', live: false, result: result({ display: [block(['EXCEL.EXE'])] }) })).toEqual({ kind: 'decided', block: block(['EXCEL.EXE']) });
    expect(phase({ decided: block([]) })).toBe('decided');
    expect(phase({ decided: block([]), status: 'done' })).toBe('decided');
    // 编号和以前某次调用重复：主进程还在等，就不能拿以前的决定盖住它
    expect(phase({ decided: block([]), pending: request })).toBe('waiting');
  });

  it('被停止的是已取消，不管申请的记录清没清掉；别的失败按普通调用显示原因', () => {
    expect(phase({ status: 'error', live: false, pending: request })).toBe('cancelled');
    for (const text of ['用户中断了操作。', '用户插话，操作已中断（未完成）。请先阅读用户的新消息再决定下一步。', '操作已取消', '工具执行出错：已取消']) {
      expect(phase({ status: 'error', result: result({ isError: true, content: [{ type: 'text', text }] }) })).toBe('cancelled');
    }
    expect(phase({ status: 'error', result: result({ isError: true, content: [{ type: 'text', text: '没有对上正在运行的程序' }] }) })).toBe('plain');
    // 钩子拦下：运行还在继续
    expect(phase({ status: 'error' })).toBe('plain');
  });
});

describe('选了哪些、决定了什么', () => {
  it('默认全选，取消过的去掉', () => {
    expect(checkedApps(request)).toHaveLength(2);
    expect(checkedApps(request, [request.apps[0]!.id]).map((a) => a.name)).toEqual(['记事本']);
  });

  it('同意的和没同意的分开列', () => {
    expect(decisionNames(block(['notepad.exe']))).toEqual({ allowed: ['记事本'], refused: ['Microsoft Excel'] });
    expect(decisionNames(block([]))).toEqual({ allowed: [], refused: ['Microsoft Excel', '记事本'] });
  });

  it('参数不合格时没有名字可写', () => {
    expect(requestedNames({ input: { apps: ['Excel'], reason: '看报表' } })).toEqual(['Excel']);
    expect(requestedNames({ input: { apps: 'Excel' } })).toEqual([]);
  });
});

describe('快捷键', () => {
  const key = (k: string, patch: Partial<KeyboardEvent> = {}) => accessShortcut({ key: k, ctrlKey: false, metaKey: false, altKey: false, repeat: false, defaultPrevented: false, ...patch });

  it('Y 允许，N 不允许；带修饰键、按住不放、别处处理过的不算', () => {
    expect([key('y'), key('Y'), key('n'), key('a')]).toEqual(['allow', 'allow', 'deny', null]);
    for (const patch of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }, { defaultPrevented: true }]) expect(key('y', patch)).toBeNull();
  });
});
