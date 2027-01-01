import { create } from 'zustand';
import type { ComputerAccessRequest, ComputerAccessResultBlock, ComputerApp } from '@huaye/shared';
import { api, onEvent } from '../lib/api';

/**
 * 电脑操作的授权（ADR 0005）。授权和申请都在主进程的内存里，这里只是给界面看的副本：
 * 对话里的授权卡、会话详情里的授权列表共用一份。
 */

interface ComputerStore {
  /** 这台电脑上能不能用；null：还没问到 */
  supported: boolean | null;
  /** 会话 → 正在等用户决定的申请 */
  pending: Record<string, ComputerAccessRequest | null | undefined>;
  /** 会话 → 已经授权的程序 */
  grants: Record<string, ComputerApp[] | undefined>;
  /** 授权卡上取消了勾选的程序。不放在组件里：去看别的会话再回来，取消过的不能又勾上 */
  unchecked: Record<string, readonly string[] | undefined>;
  /** 这个窗口刚提交的决定。工具结果要等一会儿才写进消息，这期间靠它显示选了什么 */
  decided: Record<string, ComputerAccessResultBlock | undefined>;
  loadSupported(): Promise<void>;
  refresh(conversationId: string): Promise<void>;
  toggle(conversationId: string, callId: string, appId: string): void;
  /** allowed 是用户同意的那几个，空数组就是不允许 */
  answer(conversationId: string, request: ComputerAccessRequest, allowed: readonly ComputerApp[]): Promise<'ok' | 'expired' | 'failed'>;
  /** 失败时抛出，由界面提示 */
  revoke(conversationId: string, appId: string): Promise<void>;
}

/** 有的服务商每个会话的调用编号都从头开始，只用编号会和别的会话混在一起 */
export const accessKey = (conversationId: string, callId: string): string => `${conversationId}:${callId}`;

/** 会话 → 最近一次读取的序号：先发出的读取可能后回来，带着已经过时的内容 */
const reads = new Map<string, number>();

export const useComputer = create<ComputerStore>((set, get) => ({
  supported: null,
  pending: {},
  grants: {},
  unchecked: {},
  decided: {},

  async loadSupported() {
    if (get().supported !== null) return;
    try {
      set({ supported: await api.computer.supported() });
    } catch {
      // 问不到就当没有，不显示一个不知道能不能用的开关；下次打开设置再问
    }
  },

  async refresh(conversationId) {
    const mine = (reads.get(conversationId) ?? 0) + 1;
    reads.set(conversationId, mine);
    try {
      const [pending, grants] = await Promise.all([api.computer.pending(conversationId), api.computer.grants(conversationId)]);
      if (reads.get(conversationId) !== mine) return;
      set({ pending: { ...get().pending, [conversationId]: pending }, grants: { ...get().grants, [conversationId]: grants } });
    } catch {
      // 留着读到过的；有任何变化主进程会再发事件
    }
  },

  toggle(conversationId, callId, appId) {
    const key = accessKey(conversationId, callId);
    const old = get().unchecked[key] ?? [];
    set({ unchecked: { ...get().unchecked, [key]: old.includes(appId) ? old.filter((id) => id !== appId) : [...old, appId] } });
  },

  async answer(conversationId, request, allowed) {
    const { callId } = request;
    let ok: boolean;
    try {
      // 总是写明是哪几个：同意的必须正好是卡片上勾着的
      ok = await api.computer.answer({ conversationId, callId, allow: allowed.length > 0, ...(allowed.length ? { appIds: allowed.map((a) => a.id) } : {}) });
    } catch {
      return 'failed';
    }
    const key = accessKey(conversationId, callId);
    const { [key]: _done, ...unchecked } = get().unchecked;
    set({
      unchecked,
      // 卡片马上收起，不等重新读取
      pending: { ...get().pending, [conversationId]: null },
      ...(ok
        ? {
            decided: {
              ...get().decided,
              [key]: { type: 'computer_access_result', apps: request.apps.map(({ name, exe, access }) => ({ name, exe, access })), allowed: allowed.map((a) => a.exe) },
            },
          }
        : {}),
    });
    // 失效时会话里可能已经换成了另一个申请
    void get().refresh(conversationId);
    return ok ? 'ok' : 'expired';
  },

  async revoke(conversationId, appId) {
    await api.computer.revoke(conversationId, appId);
    await get().refresh(conversationId);
  },
}));

onEvent('computer:changed', ({ conversationId }) => void useComputer.getState().refresh(conversationId));
