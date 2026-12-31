import { create } from 'zustand';
import type { ChangeSummary } from '../../../shared/api';
import { api } from '../lib/api';

interface ChangesState {
  /** 各会话至今的改动合计；没有改动的会话不留条目 */
  summaries: Record<string, ChangeSummary>;
  /** 统计过的会话：true 读到了，false 读取失败。没有条目表示还没读过 */
  loaded: Record<string, boolean>;
  /** 重新统计一个会话。短时间内的多次调用合并成一次：一轮工具调用会连续触发好几回 */
  refresh(conversationId: string): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useChanges = create<ChangesState>((set, get) => ({
  summaries: {},
  loaded: {},
  refresh(conversationId) {
    clearTimeout(timers.get(conversationId));
    timers.set(
      conversationId,
      setTimeout(() => {
        timers.delete(conversationId);
        void api.checkpoints
          .summary(conversationId)
          .then((summary) => {
            const next = { ...get().summaries };
            if (summary.files.length) next[conversationId] = summary;
            else delete next[conversationId];
            set({ summaries: next, loaded: { ...get().loaded, [conversationId]: true } });
          })
          // 统计失败不值得弹提示打扰用户，但要记下来：详情面板不能把「没读到」显示成「没有改动」
          .catch(() => set({ loaded: { ...get().loaded, [conversationId]: false } }));
      }, 250),
    );
  },
}));
