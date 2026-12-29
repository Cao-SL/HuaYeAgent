import { create } from 'zustand';
import { api } from '../../lib/api';
import { callsByRun, type TurnChange } from '../../lib/turn-changes';
import { useChat } from '../../stores/chat';

/** 审计记录一次最多取这么多条（主进程的上限）；更早的轮次对应不上，就不显示汇总 */
const AUDIT_LIMIT = 5000;

interface TurnChangesState {
  /** 会话 → 每轮的改动，从旧到新 */
  turns: Record<string, TurnChange[] | undefined>;
  refresh(conversationId: string): Promise<void>;
}

/** 会话 → 最近一次刷新的序号，先发后到的旧结果直接丢掉 */
const latest = new Map<string, number>();

export const useTurnChanges = create<TurnChangesState>((set, get) => ({
  turns: {},
  async refresh(cid) {
    const seq = (latest.get(cid) ?? 0) + 1;
    latest.set(cid, seq);
    try {
      const all = await api.checkpoints.list(cid);
      // 刷新途中可能已经开始了新的一轮，它还没改完，等它结束再算
      const running = useChat.getState().runs[cid]?.runId;
      const list = all.filter((c) => c.runId !== running);
      const known = new Map((get().turns[cid] ?? []).map((x) => [x.runId, x]));
      const missing = new Set(list.map((c) => c.runId).filter((id) => !known.has(id)));
      // 检查点上没有记消息 ID，靠审计记录里的调用 ID 找到它属于哪条回复
      const calls = missing.size ? callsByRun(await api.permissions.audit({ conversationId: cid, limit: AUDIT_LIMIT }), missing) : new Map<string, string[]>();
      const turns: TurnChange[] = [];
      for (const [i, ck] of list.entries()) {
        const prev = known.get(ck.runId);
        const hasLater = i < all.length - 1;
        // 之后又有改动的轮次不会再变；最后一轮是跟磁盘现状比的，每次都重算
        const summary = prev && hasLater ? prev.summary : await api.checkpoints.summary(cid, ck.runId);
        turns.push({ runId: ck.runId, checkpointId: ck.id, summary, hasLater, callIds: prev?.callIds ?? calls.get(ck.runId) ?? [] });
      }
      if (latest.get(cid) === seq) set({ turns: { ...get().turns, [cid]: turns } });
    } catch {
      // 汇总只是附带信息，取不到就不显示，下次刷新再试
    }
  },
}));
