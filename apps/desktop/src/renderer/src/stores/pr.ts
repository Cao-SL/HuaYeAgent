import { create } from 'zustand';
import type { PrStatus } from '../../../shared/api';
import { api } from '../lib/api';

const REFRESH_MS = 60_000;

export interface PrEntry {
  /** null：还没取到结果 */
  status: PrStatus | null;
  error: unknown;
  loading: boolean;
  /** 正在创建或合并。共享它，免得在另一张卡片上又点一次 */
  busy?: 'create' | 'merge';
}

const EMPTY: PrEntry = { status: null, error: null, loading: false };

interface PrState {
  /** 按项目存：主进程只按项目目录取当前分支的 PR */
  entries: Record<string, PrEntry>;
  /** 各会话的持续修复开关。没有条目：还没读到；unknown：读取失败 */
  autoFix: Record<string, boolean | 'unknown'>;
  refresh(projectId: string): Promise<void>;
  /** 执行创建或合并，用它返回的状态更新；失败时原样抛出 */
  run(projectId: string, busy: 'create' | 'merge', op: () => Promise<PrStatus>): Promise<PrStatus>;
  loadAutoFix(conversationId: string): Promise<void>;
  /** 先改界面再保存；保存失败时改回去并抛出 */
  setAutoFix(conversationId: string, enabled: boolean): Promise<void>;
  /** 主进程多次修不好，自己关掉了 */
  autoFixStopped(conversationIds: readonly string[]): void;
  /** 用户在别的窗口里切换了开关 */
  autoFixChanged(conversationId: string, enabled: boolean): void;
}

/** 只认最后一次请求：刚执行完操作时，早先发出的请求可能后到，不能盖掉新结果 */
class Latest {
  private readonly seq = new Map<string, number>();
  next(key: string): number {
    const n = (this.seq.get(key) ?? 0) + 1;
    this.seq.set(key, n);
    return n;
  }
  is(key: string, n: number): boolean {
    return this.seq.get(key) === n;
  }
}

const statusSeq = new Latest();
const autoFixSeq = new Latest();
const fetchedAt = new Map<string, number>();

export const usePr = create<PrState>((set, get) => {
  const patch = (projectId: string, next: Partial<PrEntry>): void =>
    set((s) => ({ entries: { ...s.entries, [projectId]: { ...EMPTY, ...s.entries[projectId], ...next } } }));
  const setOn = (conversationId: string, value: boolean | 'unknown'): void =>
    set((s) => ({ autoFix: { ...s.autoFix, [conversationId]: value } }));

  return {
    entries: {},
    autoFix: {},

    async refresh(projectId) {
      const mine = statusSeq.next(projectId);
      fetchedAt.set(projectId, Date.now());
      patch(projectId, { loading: true });
      try {
        const status = await api.pr.status(projectId);
        if (statusSeq.is(projectId, mine)) patch(projectId, { status, error: null, loading: false });
      } catch (error) {
        if (statusSeq.is(projectId, mine)) patch(projectId, { error, loading: false });
      }
    },

    async run(projectId, busy, op) {
      patch(projectId, { busy });
      try {
        const status = await op();
        statusSeq.next(projectId);
        fetchedAt.set(projectId, Date.now());
        patch(projectId, { status, error: null, loading: false });
        return status;
      } finally {
        patch(projectId, { busy: undefined });
      }
    },

    async loadAutoFix(conversationId) {
      const mine = autoFixSeq.next(conversationId);
      try {
        const on = await api.pr.autoFix(conversationId);
        if (autoFixSeq.is(conversationId, mine)) setOn(conversationId, on);
      } catch {
        if (autoFixSeq.is(conversationId, mine) && get().autoFix[conversationId] === undefined) setOn(conversationId, 'unknown');
      }
    },

    async setAutoFix(conversationId, enabled) {
      const mine = autoFixSeq.next(conversationId);
      setOn(conversationId, enabled);
      try {
        await api.pr.setAutoFix(conversationId, enabled);
      } catch (e) {
        if (autoFixSeq.is(conversationId, mine)) setOn(conversationId, !enabled);
        throw e;
      }
    },

    autoFixStopped(conversationIds) {
      // 让在途的读取作废：它可能是关闭之前读到的
      for (const id of conversationIds) autoFixSeq.next(id);
      set((s) => ({ autoFix: { ...s.autoFix, ...Object.fromEntries(conversationIds.map((id) => [id, false])) } }));
    },

    autoFixChanged(conversationId, enabled) {
      // 同上：在途的读取可能是切换之前读到的
      autoFixSeq.next(conversationId);
      setOn(conversationId, enabled);
    },
  };
});

interface Watch {
  count: number;
  /** 显示这个 PR 的各处元素，用来判断有没有看得见的 */
  els: Set<HTMLElement>;
  observer: IntersectionObserver;
  stop(): void;
}

const watches = new Map<string, Watch>();

function startWatch(projectId: string): Watch {
  const refresh = (): void => void usePr.getState().refresh(projectId);
  const els = new Set<HTMLElement>();
  // 面板关掉后组件仍然挂载，看不见时不必反复启动 gh
  const refreshIfVisible = (): void => {
    if (document.visibilityState === 'visible' && (!els.size || [...els].some((el) => el.offsetParent !== null))) refresh();
  };
  const timer = setInterval(refreshIfVisible, REFRESH_MS);
  window.addEventListener('focus', refreshIfVisible);
  // 重新打开面板时，隐藏期间没更新过的内容已经过时
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && Date.now() - (fetchedAt.get(projectId) ?? 0) >= REFRESH_MS) refresh();
  });
  refresh();
  return {
    count: 0,
    els,
    observer,
    stop() {
      clearInterval(timer);
      window.removeEventListener('focus', refreshIfVisible);
      observer.disconnect();
    },
  };
}

/**
 * 保持一个项目的 PR 状态更新：开始时、窗口重新获得焦点时、可见期间每分钟一次。
 * 同一个项目有几处在显示都只更新一份，不会多启动 gh。返回值用来停止。
 */
export function watchPr(projectId: string): () => void {
  const watch = watches.get(projectId) ?? startWatch(projectId);
  watches.set(projectId, watch);
  watch.count++;
  return () => {
    if (--watch.count > 0) return;
    watch.stop();
    watches.delete(projectId);
    // 没人看着的期间可能切了分支，下次打开时不能先闪一下旧分支的 PR
    statusSeq.next(projectId);
    usePr.setState((s) => ({ entries: { ...s.entries, [projectId]: { ...EMPTY, busy: s.entries[projectId]?.busy } } }));
  };
}

/** 登记显示 PR 的元素。要在 watchPr 之后调用 */
export function observePr(projectId: string, el: HTMLElement): () => void {
  const watch = watches.get(projectId);
  if (!watch) return () => undefined;
  watch.els.add(el);
  watch.observer.observe(el);
  return () => {
    watch.els.delete(el);
    watch.observer.unobserve(el);
  };
}
