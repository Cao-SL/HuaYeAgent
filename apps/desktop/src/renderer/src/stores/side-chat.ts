import { create } from 'zustand';
import { newId } from '@huaye/shared';
import { SIDE_HISTORY_LIMIT, SIDE_HISTORY_MAX_CHARS, type HuayeEvents, type SideAskInput } from '../../../shared/api';
import { api } from '../lib/api';
import { useApp } from './app';

/** 旁聊的一问一答。只存在内存里：它是随手一问，不属于会话记录 */
export interface SideTurn {
  /** 同时是请求 ID；重试会换新的 */
  id: string;
  question: string;
  answer: string;
  status: 'streaming' | 'done' | 'stopped' | 'error';
  error?: string;
}

interface SideChatState {
  /** 会话 → 旁聊记录 */
  threads: Record<string, SideTurn[]>;
  /** 会话 → 还没发出的问题 */
  drafts: Record<string, string>;
  /** 提问；上一个回答还没结束时不受理，返回 false */
  ask(conversationId: string, question: string): boolean;
  retry(conversationId: string, turnId: string): boolean;
  /** 停止正在生成的回答，已收到的部分保留 */
  stop(conversationId: string): void;
  /** 清空并返回原来的记录，供撤销 */
  clear(conversationId: string): SideTurn[];
  restore(conversationId: string, turns: SideTurn[]): void;
  setDraft(conversationId: string, text: string): void;
  handle(e: HuayeEvents['side:event']): void;
}

/** 随下一个问题带回去的问答：只要有内容的回答，出错的不算 */
export function sideHistory(turns: readonly SideTurn[]): SideAskInput['history'] {
  return turns
    .filter((x) => (x.status === 'done' || x.status === 'stopped') && x.answer.trim())
    .slice(-SIDE_HISTORY_LIMIT / 2)
    .flatMap((x) => [
      { role: 'user' as const, text: x.question },
      { role: 'assistant' as const, text: x.answer.slice(0, SIDE_HISTORY_MAX_CHARS) },
    ]);
}

export const isSideBusy = (turns: readonly SideTurn[] | undefined): boolean => !!turns?.some((x) => x.status === 'streaming');

/** 进行中的请求属于哪个会话；停止或清空后移除，迟到的事件就不会再写进来 */
const owners = new Map<string, string>();

export const useSideChat = create<SideChatState>((set, get) => {
  const write = (cid: string, turns: SideTurn[]) => set({ threads: { ...get().threads, [cid]: turns } });
  const patch = (requestId: string, fn: (turn: SideTurn) => SideTurn) => {
    const cid = owners.get(requestId);
    if (cid) write(cid, (get().threads[cid] ?? []).map((x) => (x.id === requestId ? fn(x) : x)));
  };
  const fail = (requestId: string, message: string) => {
    patch(requestId, (x) => ({ ...x, status: 'error', error: message }));
    owners.delete(requestId);
  };

  /** before 之后的那一条由新的提问取代（重试），其余保持 */
  const start = (cid: string, question: string, before: SideTurn[], after: SideTurn[]) => {
    const id = newId('side');
    owners.set(id, cid);
    write(cid, [...before, { id, question, answer: '', status: 'streaming' }, ...after]);
    api.side
      .ask({ requestId: id, conversationId: cid, question, history: sideHistory(before) })
      .catch((e: unknown) => fail(id, e instanceof Error ? e.message : String(e)));
  };

  return {
    threads: {},
    drafts: {},

    ask(cid, question) {
      const turns = get().threads[cid] ?? [];
      const q = question.trim();
      if (!q || isSideBusy(turns)) return false;
      start(cid, q, turns, []);
      return true;
    },

    retry(cid, turnId) {
      const turns = get().threads[cid] ?? [];
      const i = turns.findIndex((x) => x.id === turnId);
      if (i < 0 || isSideBusy(turns)) return false;
      start(cid, turns[i]!.question, turns.slice(0, i), turns.slice(i + 1));
      return true;
    },

    stop(cid) {
      for (const turn of get().threads[cid] ?? []) {
        if (turn.status !== 'streaming') continue;
        patch(turn.id, (x) => ({ ...x, status: 'stopped' }));
        owners.delete(turn.id);
        void api.side.cancel(turn.id).catch(() => undefined);
      }
    },

    clear(cid) {
      get().stop(cid);
      const turns = get().threads[cid] ?? [];
      write(cid, []);
      return turns;
    },

    restore(cid, turns) {
      // 清空后又问了新的：旧的接在前面，不覆盖
      write(cid, [...turns, ...(get().threads[cid] ?? [])]);
    },

    setDraft(cid, text) {
      set({ drafts: { ...get().drafts, [cid]: text } });
    },

    handle(e) {
      if (e.type === 'delta') patch(e.requestId, (x) => ({ ...x, answer: x.answer + e.text }));
      else if (e.type === 'error') fail(e.requestId, e.message);
      else {
        patch(e.requestId, (x) => ({ ...x, status: 'done' }));
        owners.delete(e.requestId);
      }
    },
  };
});

export const FOCUS_SIDE_CHAT_EVENT = 'huaye:focus-side-chat';

/** 打开旁聊面板并聚焦输入框。用事件而不是「面板一显示就聚焦」：重启后恢复面板、Ctrl+J 展开时不该抢走主输入框的焦点 */
export function openSideChat(): void {
  useApp.getState().openPanel('side');
  requestAnimationFrame(() => window.dispatchEvent(new Event(FOCUS_SIDE_CHAT_EVENT)));
}
