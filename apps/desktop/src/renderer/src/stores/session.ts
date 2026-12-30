import { create } from 'zustand';
import { toast, toastUndo } from '@huaye/ui';
import { api } from '../lib/api';
import { baselineTokens, compactedTokens, type ContextEstimate } from '../lib/context-usage';
import { formatTokens } from '../lib/format';
import { t } from '../i18n';
import { useChat } from './chat';

/**
 * 会话级命令（/goal、/clear、/compact）的状态。独立于 chat store：
 * 这些值只在命令和目标条里用到，不必跟流式事件搅在一起。
 */

/** 草稿会话（还没创建）的目标先记在这个键下，首条消息创建会话时再保存 */
export const DRAFT_GOAL = '';

interface SessionState {
  /** 会话 → 目标；undefined 表示还没加载 */
  goals: Record<string, string | null | undefined>;
  /** 会话 → /clear 的起点消息 ID */
  starts: Record<string, string | null | undefined>;
  /** 会话 → /compact、/clear 之后、下一次请求前的用量估算 */
  estimates: Record<string, ContextEstimate | undefined>;
  compacting: Record<string, boolean | undefined>;

  load(conversationId: string): Promise<void>;
  /** 别的窗口改了目标或 /clear 的起点：这个窗口读过的话重新读取 */
  sync(conversationId: string): Promise<void>;
  /** conversationId 为 null 时设置草稿目标 */
  setGoal(conversationId: string | null, goal: string | null): Promise<void>;
  /** 首条消息创建会话后，把草稿目标存到新会话 */
  adoptDraftGoal(conversationId: string): Promise<void>;
  clearContext(conversationId: string): Promise<void>;
  restoreContext(conversationId: string): Promise<void>;
  compact(conversationId: string): Promise<void>;
}

const isRunning = (cid: string) => !!useChat.getState().runs[cid];

export const useSession = create<SessionState>((set, get) => {
  const patch = <K extends 'goals' | 'starts' | 'estimates' | 'compacting'>(key: K, cid: string, value: SessionState[K][string]) => {
    const next: Partial<SessionState> = {};
    (next as Record<K, SessionState[K]>)[key] = { ...get()[key], [cid]: value };
    set(next);
  };

  const writeStart = async (cid: string, messageId: string | null): Promise<boolean> => {
    if (!(await api.conversations.setContextStart(cid, messageId))) {
      toast.error(t(isRunning(cid) ? 'slash.busy' : 'common.actionFailed'));
      return false;
    }
    patch('starts', cid, messageId);
    return true;
  };

  return {
    goals: {},
    starts: {},
    estimates: {},
    compacting: {},

    async load(cid) {
      const [goal, start] = await Promise.all([api.conversations.goal(cid), api.conversations.contextStart(cid)]);
      set({ goals: { ...get().goals, [cid]: goal }, starts: { ...get().starts, [cid]: start } });
    },

    async sync(cid) {
      const { goals, starts, load } = get();
      // 还没读过的会话打开时自然是最新的
      if (goals[cid] === undefined && starts[cid] === undefined) return;
      const before = starts[cid] ?? null;
      await load(cid);
      const start = get().starts[cid] ?? null;
      if (start === before) return;
      // 用量估算跟着起点走，否则这边的圆环还停在清空之前（或之后）的数
      const msgs = useChat.getState().messages[cid] ?? [];
      patch('estimates', cid, start && msgs.at(-1)?.id === start ? { afterId: start, tokens: baselineTokens(msgs) } : undefined);
    },

    async setGoal(cid, goal) {
      const key = cid ?? DRAFT_GOAL;
      const prev = get().goals[key] ?? null;
      const next = cid ? await api.conversations.setGoal(cid, goal) : goal?.trim() || null;
      patch('goals', key, next);
      if (next) toast.success(t('goal.set'));
      // 清除是唯一会丢东西的操作，给撤销
      else if (prev) toastUndo(t('goal.cleared'), () => void get().setGoal(cid, prev));
    },

    async adoptDraftGoal(cid) {
      const goal = get().goals[DRAFT_GOAL];
      if (!goal) return;
      patch('goals', DRAFT_GOAL, null);
      patch('goals', cid, await api.conversations.setGoal(cid, goal));
    },

    async clearContext(cid) {
      if (isRunning(cid)) return void toast(t('slash.busy'));
      const msgs = useChat.getState().messages[cid] ?? [];
      const last = msgs.at(-1);
      if (!last || get().starts[cid] === last.id) return void toast(t('clear.nothing'));
      const prev = get().starts[cid] ?? null;
      if (!(await writeStart(cid, last.id))) return;
      patch('estimates', cid, { afterId: last.id, tokens: baselineTokens(msgs) });
      toastUndo(t('clear.done'), () => void writeStart(cid, prev).then((ok) => ok && patch('estimates', cid, undefined)));
    },

    async restoreContext(cid) {
      if (await writeStart(cid, null)) patch('estimates', cid, undefined);
    },

    async compact(cid) {
      if (isRunning(cid)) return void toast(t('slash.busy'));
      if (get().compacting[cid]) return;
      patch('compacting', cid, true);
      const id = toast.loading(t('compact.running'));
      try {
        const r = await api.conversations.compact(cid);
        if (r.status === 'compacted') {
          const msgs = useChat.getState().messages[cid] ?? [];
          const last = msgs.at(-1);
          if (last) patch('estimates', cid, { afterId: last.id, tokens: compactedTokens(msgs, r.before, r.after) });
          toast.success(t('compact.done', { before: formatTokens(r.before), after: formatTokens(r.after) }), { id });
        } else if (r.status === 'nothing') {
          toast(t('compact.nothing'), { id });
        } else if (r.status === 'running') {
          toast(t('slash.busy'), { id });
        } else {
          toast.error(t('compact.failed'), { id, description: r.message });
        }
      } finally {
        patch('compacting', cid, undefined);
      }
    },
  };
});
