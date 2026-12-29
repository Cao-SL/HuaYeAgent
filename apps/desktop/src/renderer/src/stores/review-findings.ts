import { create } from 'zustand';

/** 审查卡片里每个问题的处理情况。只是界面状态，不持久化：重开应用后可以再处理一次 */
export type FindingStatus = 'sent' | 'ignored';

interface ReviewFindingsState {
  status: Record<string, FindingStatus>;
  mark(ids: readonly string[], status: FindingStatus | null): void;
}

export const useReviewFindings = create<ReviewFindingsState>((set, get) => ({
  status: {},
  mark(ids, status) {
    const next = { ...get().status };
    for (const id of ids) {
      if (status) next[id] = status;
      else delete next[id];
    }
    set({ status: next });
  },
}));
