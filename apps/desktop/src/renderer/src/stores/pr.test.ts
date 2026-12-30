import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrInfo, PrStatus } from '../../../shared/api';

const status = vi.fn<(pid: string) => Promise<PrStatus>>();
const autoFix = vi.fn<(cid: string) => Promise<boolean>>();
const saveAutoFix = vi.fn<(cid: string, on: boolean) => Promise<boolean>>();
vi.mock('../lib/api', () => ({
  api: {
    pr: {
      status: (pid: string) => status(pid),
      autoFix: (cid: string) => autoFix(cid),
      setAutoFix: (cid: string, on: boolean) => saveAutoFix(cid, on),
    },
  },
}));

const { observePr, usePr, watchPr } = await import('./pr');

const withPr = (extra: Partial<PrInfo> = {}): PrStatus => ({
  availability: 'ok',
  branch: 'feat/x',
  pr: { number: 7, title: 't', url: 'u', state: 'open', draft: false, branch: 'feat/x', base: 'main', mergeable: 'mergeable', autoMerge: false, checks: [], ...extra },
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
/** 一张卡片能看到的就是 store 里这一条，两张卡片读的是同一条 */
const entry = () => usePr.getState().entries.p;
const flush = () => vi.advanceTimersByTimeAsync(0);

type Seen = (entries: Array<{ isIntersecting: boolean }>) => void;
let onIntersect: Seen[];
let win: EventTarget;
let doc: { visibilityState: string };
const element = (visible: boolean) => ({ offsetParent: visible ? {} : null }) as unknown as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  onIntersect = [];
  win = new EventTarget();
  doc = { visibilityState: 'visible' };
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: Seen) {
        onIntersect.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  usePr.setState({ entries: {}, autoFix: {} });
  status.mockReset().mockResolvedValue(withPr());
  autoFix.mockReset().mockResolvedValue(false);
  saveAutoFix.mockReset().mockImplementation(async (_cid, on) => on);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PR 状态', () => {
  it('两处同时显示同一个项目：只取一次数、只有一个定时器，都关掉才停', async () => {
    const offA = watchPr('p');
    const offB = watchPr('p');
    await flush();
    expect(status).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(2);
    win.dispatchEvent(new Event('focus'));
    expect(status).toHaveBeenCalledTimes(3);

    offA();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(4);
    expect(entry()?.status?.pr?.number).toBe(7);
    offB();
    expect(vi.getTimerCount()).toBe(0);
    win.dispatchEvent(new Event('focus'));
    expect(status).toHaveBeenCalledTimes(4);
    // 期间可能切了分支，下次打开不能先显示旧的
    expect(entry()?.status).toBeNull();
  });

  it('不同项目各更新各的', async () => {
    const offs = [watchPr('p'), watchPr('q')];
    await flush();
    expect(status.mock.calls.map((c) => c[0])).toEqual(['p', 'q']);
    offs.forEach((off) => off());
  });

  it('有一处看得见就更新，都看不见或窗口隐藏时不更新；重新露出来时过时了才补一次', async () => {
    const off = watchPr('p');
    const offHidden = observePr('p', element(false));
    const offShown = observePr('p', element(true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(2);
    onIntersect[0]?.([{ isIntersecting: true }]);
    expect(status).toHaveBeenCalledTimes(2);

    offShown();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(status).toHaveBeenCalledTimes(2);
    onIntersect[0]?.([{ isIntersecting: true }]);
    expect(status).toHaveBeenCalledTimes(3);
    offHidden();
    doc.visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status).toHaveBeenCalledTimes(3);
    off();
  });

  it('合并或创建的结果直接写进共用的状态，比它早发出的刷新后到也不覆盖', async () => {
    const slow = deferred<PrStatus>();
    status.mockReturnValueOnce(slow.promise);
    const refreshing = usePr.getState().refresh('p');
    const merging = deferred<PrStatus>();
    const done = usePr.getState().run('p', 'merge', () => merging.promise);
    expect(entry()?.busy).toBe('merge');
    merging.resolve(withPr({ state: 'merged' }));
    expect((await done).pr?.state).toBe('merged');
    slow.resolve(withPr());
    await refreshing;
    expect(entry()).toEqual({ status: withPr({ state: 'merged' }), error: null, loading: false, busy: undefined });
  });

  it('操作失败时抛给调用方，状态不变，不再显示进行中', async () => {
    await usePr.getState().refresh('p');
    await expect(usePr.getState().run('p', 'create', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(entry()).toMatchObject({ status: withPr(), error: null, busy: undefined });
  });

  it('刷新出错时留着上次的结果并记下错误，下次成功后清掉', async () => {
    await usePr.getState().refresh('p');
    status.mockRejectedValueOnce(new Error('offline'));
    await usePr.getState().refresh('p');
    expect(entry()).toMatchObject({ status: withPr(), error: new Error('offline'), loading: false });
    await usePr.getState().refresh('p');
    expect(entry()?.error).toBeNull();
  });
});

describe('持续修复开关', () => {
  const on = () => usePr.getState().autoFix.c;

  it('一处打开，另一处立刻是开；保存失败时改回去并抛出', async () => {
    const saving = usePr.getState().setAutoFix('c', true);
    expect(on()).toBe(true);
    await saving;
    expect(saveAutoFix).toHaveBeenCalledWith('c', true);
    saveAutoFix.mockRejectedValueOnce(new Error('x'));
    await expect(usePr.getState().setAutoFix('c', false)).rejects.toThrow('x');
    expect(on()).toBe(true);
  });

  it('读取还没返回时用户点了开关，读到的旧值不覆盖', async () => {
    const slow = deferred<boolean>();
    autoFix.mockReturnValueOnce(slow.promise);
    const loading = usePr.getState().loadAutoFix('c');
    await usePr.getState().setAutoFix('c', true);
    slow.resolve(false);
    await loading;
    expect(on()).toBe(true);
  });

  it('主进程自动关闭后变成关，在途的旧读取不会又打开；别的会话不受影响', async () => {
    await usePr.getState().setAutoFix('c', true);
    await usePr.getState().setAutoFix('other', true);
    const slow = deferred<boolean>();
    autoFix.mockReturnValueOnce(slow.promise);
    const loading = usePr.getState().loadAutoFix('c');
    usePr.getState().autoFixStopped(['c']);
    expect(on()).toBe(false);
    slow.resolve(true);
    await loading;
    expect(on()).toBe(false);
    expect(usePr.getState().autoFix.other).toBe(true);
  });

  it('别的窗口切换了开关：跟着变，在途的旧读取不会盖回去；别的会话不受影响', async () => {
    await usePr.getState().setAutoFix('other', false);
    const slow = deferred<boolean>();
    autoFix.mockReturnValueOnce(slow.promise);
    const loading = usePr.getState().loadAutoFix('c');
    usePr.getState().autoFixChanged('c', true);
    expect(on()).toBe(true);
    slow.resolve(false);
    await loading;
    expect(on()).toBe(true);
    usePr.getState().autoFixChanged('c', false);
    expect(on()).toBe(false);
    expect(usePr.getState().autoFix.other).toBe(false);
  });

  it('读不到时标记为 unknown；已经知道的值不因此丢掉', async () => {
    autoFix.mockRejectedValue(new Error('x'));
    await usePr.getState().loadAutoFix('c');
    expect(on()).toBe('unknown');
    await usePr.getState().setAutoFix('c', true);
    await usePr.getState().loadAutoFix('c');
    expect(on()).toBe(true);
  });
});
