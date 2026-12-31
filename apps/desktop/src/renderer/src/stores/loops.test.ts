import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoopChange, LoopEndReason, LoopState } from '@huaye/shared';

const list = vi.fn<() => Promise<LoopState[]>>();
const stop = vi.fn<(id: string) => Promise<void>>();
const runNow = vi.fn<(id: string) => Promise<LoopState | null>>();
vi.mock('../lib/api', () => ({ api: { loops: { list: () => list(), stop: (id: string) => stop(id), runNow: (id: string) => runNow(id) } } }));
const toast = Object.assign(vi.fn(), { error: vi.fn() });
vi.mock('@huaye/ui', () => ({ toast }));
const app = { activeId: 'a' as string | null, view: 'chat', conversations: [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }] };
vi.mock('./app', () => ({ useApp: { getState: () => app } }));

const { applyLoopChange, noticeDescription, useLoops } = await import('./loops');

const loop = (conversationId: string, patch: Partial<LoopState> = {}): LoopState => ({
  conversationId,
  prompt: `检查 ${conversationId}`,
  intervalMs: 300_000,
  startedAt: 0,
  rounds: 1,
  running: false,
  nextAt: 300_000,
  ...patch,
});
const end = (conversationId: string, ended?: LoopEndReason): LoopChange => ({ conversationId, state: null, ...(ended ? { ended } : {}) });

beforeEach(() => {
  vi.clearAllMocks();
  useLoops.setState({ loops: {} });
  Object.assign(app, { activeId: 'a', view: 'chat' });
});

describe('循环事件', () => {
  it('开始和进入下一轮：换成新状态，不提示，别的会话不变', () => {
    const before = { b: loop('b') };
    const { loops, notice } = applyLoopChange(before, { conversationId: 'a', state: loop('a', { rounds: 2 }) });
    expect(loops).toEqual({ a: loop('a', { rounds: 2 }), b: loop('b') });
    expect(notice).toBeNull();
    expect(before).toEqual({ b: loop('b') });
  });

  it('结束：移除；用户停止和被替换不提示，其余提示原因', () => {
    const loops = { a: loop('a') };
    for (const ended of ['user', 'replaced', undefined] as const) expect(applyLoopChange(loops, end('a', ended))).toEqual({ loops: {}, notice: null });
    for (const ended of ['finished', 'cancelled', 'error', 'expired', 'removed'] as const) {
      expect(applyLoopChange(loops, end('a', ended))).toEqual({ loops: {}, notice: { conversationId: 'a', reason: ended, prompt: '检查 a' } });
    }
  });

  it('正看着的会话不带标题；别的会话、或当前不在对话页时带；会话已经没了就用那句话', () => {
    expect(noticeDescription({ conversationId: 'a', reason: 'finished' }, app)).toBeUndefined();
    expect(noticeDescription({ conversationId: 'a', reason: 'finished' }, { ...app, view: 'works' })).toBe('会话「甲」');
    expect(noticeDescription({ conversationId: 'b', reason: 'finished' }, app)).toBe('会话「乙」');
    expect(noticeDescription({ conversationId: 'gone', reason: 'removed', prompt: '检查部署' }, app)).toBe('检查部署');
  });
});

describe('循环的状态', () => {
  it('出错结束用错误样式提示，其余用普通提示', () => {
    useLoops.getState().handle({ conversationId: 'b', state: loop('b') });
    useLoops.getState().handle(end('b', 'error'));
    expect(toast.error).toHaveBeenCalledWith('循环已结束：那一轮出错了', { description: '会话「乙」' });
    useLoops.getState().handle(end('a', 'expired'));
    expect(toast).toHaveBeenCalledExactlyOnceWith('循环已结束：已运行满 7 天', undefined);
  });

  it('读取列表期间收到的事件比列表新：开始的不丢，结束的不会回来', async () => {
    let answer!: (l: LoopState[]) => void;
    list.mockReturnValue(new Promise((r) => (answer = r)));
    const loading = useLoops.getState().load();
    useLoops.getState().handle({ conversationId: 'a', state: loop('a', { rounds: 5 }) });
    useLoops.getState().handle(end('b', 'user'));
    answer([loop('a'), loop('b'), loop('c')]);
    await loading;
    expect(useLoops.getState().loops).toEqual({ a: loop('a', { rounds: 5 }), c: loop('c') });
  });

  it('立即运行没成：循环还在时说明会话正忙，已经结束的不提示', async () => {
    runNow.mockResolvedValue(null);
    await useLoops.getState().runNow('a');
    expect(toast).not.toHaveBeenCalled();
    useLoops.setState({ loops: { a: loop('a') } });
    await useLoops.getState().runNow('a');
    expect(toast).toHaveBeenCalledWith('会话正在运行，等它结束后再试');
  });

  it('停止失败时提示，循环还在', async () => {
    useLoops.setState({ loops: { a: loop('a') } });
    stop.mockRejectedValue(new Error('x'));
    await useLoops.getState().stop('a');
    expect(toast.error).toHaveBeenCalledWith('没能停止循环', { description: 'x' });
    expect(useLoops.getState().loops.a).toBeDefined();
  });
});
