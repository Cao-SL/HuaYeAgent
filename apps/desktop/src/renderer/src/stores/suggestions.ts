import { create } from 'zustand';
import type { AgentEvent } from '@huaye/shared';
import { api } from '../lib/api';
import { useApp } from './app';
import { useChat } from './chat';

interface SuggestionsState {
  /** 会话 → 建议的下一条消息 */
  suggestions: Record<string, string>;
  request(conversationId: string): void;
  /** 去掉建议，并作废还没返回的请求 */
  clear(conversationId: string): void;
  /**
   * 输入框登记自己正显示着哪个会话。只给看得见、且还空着的输入框请求建议：
   * 后台会话的建议没人看，白花一次请求。返回注销函数。
   */
  watch(conversationId: string, isEmpty: () => boolean): () => void;
}

const watchers = new Map<string, Set<() => boolean>>();
/** 会话 → 最近一次请求的编号；对不上的结果已经过时 */
const pending = new Map<string, number>();
let seq = 0;

/** 有输入框显示着这个会话，而且都还没写东西 */
export function composerEmpty(conversationId: string): boolean {
  const set = watchers.get(conversationId);
  return !!set?.size && [...set].every((isEmpty) => isEmpty());
}

/** 只在一轮正常结束、没有排队消息（马上会开始下一轮）、输入框空着时才请求 */
export function shouldSuggest(e: AgentEvent, ctx: { enabled: boolean; queued: number; composerEmpty: boolean }): boolean {
  return e.type === 'run_end' && e.reason === 'done' && ctx.enabled && ctx.queued === 0 && ctx.composerEmpty;
}

export const useSuggestions = create<SuggestionsState>((set, get) => ({
  suggestions: {},

  request(cid) {
    const ticket = ++seq;
    pending.set(cid, ticket);
    void api.chat
      .suggestNext(cid)
      .catch(() => null)
      .then((text) => {
        if (pending.get(cid) !== ticket) return;
        pending.delete(cid);
        if (text && composerEmpty(cid)) set({ suggestions: { ...get().suggestions, [cid]: text } });
      });
  },

  clear(cid) {
    pending.delete(cid);
    if (!(cid in get().suggestions)) return;
    const next = { ...get().suggestions };
    delete next[cid];
    set({ suggestions: next });
  },

  watch(cid, isEmpty) {
    const group = watchers.get(cid) ?? new Set();
    watchers.set(cid, group.add(isEmpty));
    return () => {
      group.delete(isEmpty);
      if (group.size) return;
      watchers.delete(cid);
      get().clear(cid);
    };
  },
}));

/** 接在 App 的事件桥上，排在 useChat.handle 之后（要读更新过的排队数） */
export function handleSuggestionEvent(e: AgentEvent & { conversationId: string }): void {
  const cid = e.conversationId;
  if (e.type === 'run_start') useSuggestions.getState().clear(cid);
  else if (
    shouldSuggest(e, {
      enabled: useApp.getState().settings.inputSuggestions,
      queued: useChat.getState().queued[cid]?.length ?? 0,
      composerEmpty: composerEmpty(cid),
    })
  ) {
    useSuggestions.getState().request(cid);
  }
}
