import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputerAccessRequest, ComputerApp } from '@huaye/shared';

const computer = { supported: vi.fn(), pending: vi.fn(), answer: vi.fn(), grants: vi.fn(), revoke: vi.fn() };
let changed: (e: { conversationId: string }) => void = () => undefined;
vi.mock('../lib/api', () => ({
  api: { computer },
  onEvent: (_name: string, cb: typeof changed) => {
    changed = cb;
    return () => undefined;
  },
}));

const { accessKey, useComputer } = await import('./computer');

const app = (exe: string): ComputerApp => ({ id: `c:\\${exe}`, name: exe, exe, path: `C:\\${exe}`, access: 'view' });
const request: ComputerAccessRequest = { callId: 'a', reason: 'r', apps: [app('a.exe'), app('b.exe')] };
const key = accessKey('c', 'a');
const state = () => useComputer.getState();

describe('电脑操作的授权', () => {
  beforeEach(() => {
    useComputer.setState({ supported: null, pending: {}, grants: {}, unchecked: {}, decided: {} });
    for (const fn of Object.values(computer)) fn.mockReset();
    computer.pending.mockResolvedValue(null);
    computer.grants.mockResolvedValue([]);
  });

  it('收到变化就重新读取；先发后到的旧结果不用', async () => {
    let finish: (r: ComputerAccessRequest | null) => void = () => undefined;
    computer.pending.mockReturnValueOnce(new Promise((r) => (finish = r)));
    const slow = state().refresh('c');
    computer.pending.mockResolvedValue(request);
    changed({ conversationId: 'c' });
    await vi.waitFor(() => expect(state().pending.c).toEqual(request));
    finish(null);
    await slow;
    expect(state().pending.c).toEqual(request);
  });

  it('同意：只交出勾着的那几个，卡片马上收起', async () => {
    useComputer.setState({ pending: { c: request } });
    state().toggle('c', 'a', request.apps[1]!.id);
    expect(state().unchecked[key]).toEqual([request.apps[1]!.id]);
    computer.answer.mockResolvedValue(true);
    expect(await state().answer('c', request, [request.apps[0]!])).toBe('ok');
    expect(computer.answer).toHaveBeenCalledWith({ conversationId: 'c', callId: 'a', allow: true, appIds: [request.apps[0]!.id] });
    expect(state().pending.c).toBeNull();
    expect(state().unchecked[key]).toBeUndefined();
    expect(state().decided[key]).toMatchObject({ allowed: ['a.exe'] });
  });

  it('不允许：不带程序', async () => {
    computer.answer.mockResolvedValue(true);
    await state().answer('c', request, []);
    expect(computer.answer).toHaveBeenCalledWith({ conversationId: 'c', callId: 'a', allow: false });
    expect(state().decided[key]).toMatchObject({ allowed: [] });
  });

  it('申请已经不在了：收起卡片，不记成决定过', async () => {
    useComputer.setState({ pending: { c: request } });
    computer.answer.mockResolvedValue(false);
    expect(await state().answer('c', request, request.apps)).toBe('expired');
    expect(state().pending.c).toBeNull();
    expect(state().decided[key]).toBeUndefined();
  });

  it('没送到主进程：申请还在，可以再点', async () => {
    useComputer.setState({ pending: { c: request } });
    computer.answer.mockRejectedValue(new Error('x'));
    expect(await state().answer('c', request, request.apps)).toBe('failed');
    expect(state().pending.c).toEqual(request);
  });

  it('撤回后重新读取；失败时抛给界面', async () => {
    computer.grants.mockResolvedValue([app('b.exe')]);
    await state().revoke('c', 'c:\\a.exe');
    expect(state().grants.c?.map((a) => a.exe)).toEqual(['b.exe']);
    computer.revoke.mockRejectedValue(new Error('x'));
    await expect(state().revoke('c', 'c:\\b.exe')).rejects.toThrow('x');
  });

  it('问不到支不支持时当没有，下次再问', async () => {
    computer.supported.mockRejectedValueOnce(new Error('x')).mockResolvedValue(true);
    await state().loadSupported();
    expect(state().supported).toBeNull();
    await state().loadSupported();
    expect(state().supported).toBe(true);
  });
});
