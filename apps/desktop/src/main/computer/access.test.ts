import { describe, expect, it, vi } from 'vitest';
import type { ComputerAccessRequest, ComputerApp } from '@huaye/shared';
import { ComputerAccess } from './access';

const app = (exe: string, name = exe): ComputerApp => ({ id: `c:\\apps\\${exe}`.toLowerCase(), name, exe, path: `C:\\Apps\\${exe}`, access: 'view' });
const excel = app('EXCEL.EXE', 'Microsoft Excel');
const notepad = app('notepad.exe', '记事本');
const req = (callId: string, ...apps: ComputerApp[]): ComputerAccessRequest => ({ callId, apps, reason: '看一下表格' });

describe('ComputerAccess', () => {
  it('用户点了允许才有授权；只在那个会话里有效', async () => {
    const changed = vi.fn();
    const waiting = vi.fn();
    const a = new ComputerAccess(changed, waiting);
    const p = a.request('c1', req('call1', excel), new AbortController().signal);
    expect(a.current('c1')).toEqual(req('call1', excel));
    expect(a.current('c2')).toBeNull();
    expect(a.isGranted('c1', excel.id)).toBe(false);
    expect(waiting).toHaveBeenCalledWith('c1', req('call1', excel));
    expect(a.answer({ conversationId: 'c1', callId: 'call1', allow: true })).toBe(true);
    expect(await p).toEqual([excel]);
    expect(a.current('c1')).toBeNull();
    expect(a.grants('c1')).toEqual([excel]);
    expect(a.isGranted('c2', excel.id)).toBe(false);
    expect(a.grants('c2')).toEqual([]);
    // 出现申请、有了结果各通知一次
    expect(changed.mock.calls).toEqual([['c1'], ['c1']]);
  });

  it('不允许：没有授权；答错了调用、答了两次都不算', async () => {
    const a = new ComputerAccess();
    const p = a.request('c1', req('call1', excel), new AbortController().signal);
    expect(a.answer({ conversationId: 'c1', callId: '别的调用', allow: true })).toBe(false);
    expect(a.answer({ conversationId: 'c2', callId: 'call1', allow: true })).toBe(false);
    expect(a.answer({ conversationId: 'c1', callId: 'call1', allow: false })).toBe(true);
    expect(await p).toEqual([]);
    expect(a.grants('c1')).toEqual([]);
    expect(a.answer({ conversationId: 'c1', callId: 'call1', allow: true })).toBe(false);
    expect(a.grants('c1')).toEqual([]);
  });

  it('只同意其中几个；卡上没有的程序同意不了', async () => {
    const a = new ComputerAccess();
    const p = a.request('c1', req('call1', excel, notepad), new AbortController().signal);
    a.answer({ conversationId: 'c1', callId: 'call1', allow: true, appIds: [notepad.id, 'c:\\windows\\system32\\cmd.exe'] });
    expect(await p).toEqual([notepad]);
    expect(a.grants('c1')).toEqual([notepad]);

    const q = a.request('c1', req('call2', excel), new AbortController().signal);
    a.answer({ conversationId: 'c1', callId: 'call2', allow: true, appIds: [] });
    expect(await q).toEqual([]);
    expect(a.grants('c1')).toEqual([notepad]);
  });

  it('一个会话同一时间只有一张卡', async () => {
    const a = new ComputerAccess();
    const p = a.request('c1', req('call1', excel), new AbortController().signal);
    await expect(a.request('c1', req('call2', notepad), new AbortController().signal)).rejects.toThrow('已经有一个授权申请');
    // 别的会话不受影响
    const q = a.request('c2', req('call3', notepad), new AbortController().signal);
    a.answer({ conversationId: 'c1', callId: 'call1', allow: false });
    a.answer({ conversationId: 'c2', callId: 'call3', allow: false });
    await Promise.all([p, q]);
  });

  it('运行被停止：申请撤掉，以 AbortError 结束，之后再点没有用', async () => {
    const changed = vi.fn();
    const a = new ComputerAccess(changed);
    const ac = new AbortController();
    const p = a.request('c1', req('call1', excel), ac.signal);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(a.current('c1')).toBeNull();
    expect(a.answer({ conversationId: 'c1', callId: 'call1', allow: true })).toBe(false);
    expect(a.grants('c1')).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);

    const done = new AbortController();
    done.abort();
    await expect(a.request('c1', req('call2', excel), done.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(a.current('c1')).toBeNull();
  });

  it('撤回：只撤那一个，并通知界面；撤没有的不通知', async () => {
    const changed = vi.fn();
    const a = new ComputerAccess(changed);
    const p = a.request('c1', req('call1', excel, notepad), new AbortController().signal);
    a.answer({ conversationId: 'c1', callId: 'call1', allow: true });
    await p;
    changed.mockClear();
    a.revoke('c1', excel.id);
    expect(a.grants('c1')).toEqual([notepad]);
    expect(changed).toHaveBeenCalledTimes(1);
    a.revoke('c1', excel.id);
    a.revoke('c9', notepad.id);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('clear：一个会话或全部的授权作废，等着的申请按拒绝处理', async () => {
    const changed = vi.fn();
    const a = new ComputerAccess(changed);
    const p1 = a.request('c1', req('call1', excel), new AbortController().signal);
    a.answer({ conversationId: 'c1', callId: 'call1', allow: true });
    await p1;
    const p2 = a.request('c2', req('call2', notepad), new AbortController().signal);
    a.answer({ conversationId: 'c2', callId: 'call2', allow: true });
    await p2;

    a.clear('c1');
    expect(a.grants('c1')).toEqual([]);
    expect(a.grants('c2')).toEqual([notepad]);

    const waiting = a.request('c3', req('call3', excel), new AbortController().signal);
    changed.mockClear();
    a.clear();
    expect(await waiting).toEqual([]);
    expect(a.grants('c2')).toEqual([]);
    expect(a.grants('c3')).toEqual([]);
    expect(changed.mock.calls.map((c) => c[0]).sort()).toEqual(['c2', 'c3']);
  });
});
