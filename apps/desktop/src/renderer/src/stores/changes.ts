import { create } from 'zustand';
import type { ChangeSummary } from '../../../shared/api';
import { api } from '../lib/api';

interface ChangesState {
  /** 各会话至今的改动合计；没有改动的会话不留条目 */
  summaries: Record<string, ChangeSummary>;
  /** 重新统计一个会话。短时间内的多次调用合并成一次：一轮工具调用会连续触发好几回 */
  refresh(conversationId: string): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useChanges = create<ChangesState>((set, get) => ({
  summaries: {},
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
            set({ summaries: next });
          })
          // 统计失败不值得打扰用户：标题栏少一个数字而已，下次改动会再试
          .catch(() => undefined);
      }, 250),
    );
  },
}));
