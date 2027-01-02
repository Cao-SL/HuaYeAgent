import { create } from 'zustand';
import { toast } from '@huaye/ui';
import type { LoopChange, LoopEndReason, LoopState } from '@huaye/shared';
import { t } from '../i18n/core';
import { api } from '../lib/api';
import { displayTitle } from '../lib/format';
import { useApp } from './app';

/** 各会话正在进行的循环。状态在主进程，这里只是跟着事件走的一份副本 */

type Loops = Readonly<Record<string, LoopState>>;

export interface LoopNotice {
  conversationId: string;
  /** 用户自己停止、换成新循环的不用告诉他 */
  reason: Exclude<LoopEndReason, 'user' | 'replaced'>;
  /** 会话已经删掉、标题查不到时，靠这句话认出是哪个循环 */
  prompt?: string;
}

/** 事件 → 新状态，以及要不要告诉用户 */
export function applyLoopChange(loops: Loops, change: LoopChange): { loops: Loops; notice: LoopNotice | null } {
  const { conversationId, state, ended } = change;
  if (state) return { loops: { ...loops, [conversationId]: state }, notice: null };
  const { [conversationId]: old, ...rest } = loops;
  const notice = !ended || ended === 'user' || ended === 'replaced' ? null : { conversationId, reason: ended, ...(old ? { prompt: old.prompt } : {}) };
  return { loops: rest, notice };
}

/** 正看着的会话不用说是哪个；分屏时另一侧也算「别的会话」，两侧同时可见，不写标题分不清 */
export function noticeDescription(
  notice: LoopNotice,
  app: { activeId: string | null; view: string; conversations: ReadonlyArray<{ id: string; title: string }> },
): string | undefined {
  if (app.view === 'chat' && app.activeId === notice.conversationId) return undefined;
  const conv = app.conversations.find((c) => c.id === notice.conversationId);
  return conv ? t('loop.ended.session', { title: displayTitle(conv.title) }) : notice.prompt;
}

function show(notice: LoopNotice): void {
  const description = noticeDescription(notice, useApp.getState());
  const options = description ? { description } : undefined;
  const text = t(`loop.ended.${notice.reason}`);
  if (notice.reason === 'error') toast.error(text, options);
  else toast(text, options);
}

interface LoopsStore {
  loops: Loops;
  load(): Promise<void>;
  handle(change: LoopChange): void;
  stop(conversationId: string): Promise<void>;
  runNow(conversationId: string): Promise<void>;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 读取列表期间收到过事件的会话：列表里它们的内容可能更旧，以事件为准 */
let changedWhileLoading = new Set<string>();

export const useLoops = create<LoopsStore>((set, get) => ({
  loops: {},

  async load() {
    const changed = (changedWhileLoading = new Set());
    try {
      const listed = await api.loops.list();
      const kept = Object.entries(get().loops).filter(([id]) => changed.has(id));
      set({ loops: { ...Object.fromEntries(listed.filter((l) => !changed.has(l.conversationId)).map((l) => [l.conversationId, l])), ...Object.fromEntries(kept) } });
    } catch {
      // 没读到时不打扰用户：循环有任何变化都会再发事件补上
    }
  },

  handle(change) {
    changedWhileLoading.add(change.conversationId);
    const { loops, notice } = applyLoopChange(get().loops, change);
    set({ loops });
    if (notice) show(notice);
  },

  async stop(conversationId) {
    try {
      await api.loops.stop(conversationId);
    } catch (e) {
      toast.error(t('loop.stopFailed'), { description: message(e) });
    }
  },

  async runNow(conversationId) {
    try {
      // 按钮按下到主进程收到之间，会话可能刚好开始运行，或循环刚好结束
      if (!(await api.loops.runNow(conversationId)) && get().loops[conversationId]) toast(t('loop.runNow.busy'));
    } catch (e) {
      toast.error(t('loop.runNow.failed'), { description: message(e) });
    }
  },
}));
