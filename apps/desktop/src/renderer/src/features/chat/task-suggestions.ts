import { create } from 'zustand';
import type { ConversationRecord, TaskSuggestionBlock } from '@huaye/shared';
import { api } from '../../lib/api';
import { homeProject } from '../../lib/worktree';
import { useApp } from '../../stores/app';
import { useChat } from '../../stores/chat';

export type SuggestionOutcome = { kind: 'started'; conversationId: string } | { kind: 'here' } | { kind: 'dismissed' };

const KV_KEY = 'ui.taskSuggestions';
/** 只留最近处理过的，免得这条记录无限变大 */
const MAX_KEPT = 500;

/** 卡片拿不到工具调用 ID，用内容区分；范围只在一个会话内，32 位散列足够 */
export function suggestionKey(conversationId: string, block: Pick<TaskSuggestionBlock, 'title' | 'prompt'>): string {
  let h = 5381;
  for (const ch of `${block.title}\n${block.prompt}`) h = (Math.imul(h, 33) ^ ch.codePointAt(0)!) >>> 0;
  return `${conversationId}:${h.toString(36)}`;
}

/** 存储里的内容可能来自别的版本，认不出的项丢掉，卡片恢复成未处理 */
function parseOutcomes(raw: unknown): Record<string, SuggestionOutcome> {
  const out: Record<string, SuggestionOutcome> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const { kind, conversationId } = v as { kind?: unknown; conversationId?: unknown };
    if (kind === 'started' && typeof conversationId === 'string') out[key] = { kind, conversationId };
    else if (kind === 'here' || kind === 'dismissed') out[key] = { kind };
  }
  return out;
}

interface SuggestionState {
  /** 读到之前不能显示按钮，否则处理过的任务会被再点一次 */
  loaded: boolean;
  outcomes: Record<string, SuggestionOutcome>;
  load(): Promise<void>;
  /** 传 null 恢复成未处理 */
  setOutcome(key: string, outcome: SuggestionOutcome | null): void;
}

let loading: Promise<void> | null = null;

export const useTaskSuggestions = create<SuggestionState>((set, get) => ({
  loaded: false,
  outcomes: {},

  load() {
    loading ??= api.settings
      .getKv<unknown>(KV_KEY)
      .catch(() => null)
      .then((raw) => set({ loaded: true, outcomes: parseOutcomes(raw) }));
    return loading;
  },

  setOutcome(key, outcome) {
    const rest = Object.entries(get().outcomes).filter(([k]) => k !== key);
    const outcomes = Object.fromEntries([...rest, ...(outcome ? [[key, outcome] as const] : [])].slice(-MAX_KEPT));
    set({ outcomes });
    void api.settings.setKv(KV_KEY, outcomes);
  },
}));

function thinkingOptions(): { thinking: boolean; thinkingEffort: ReturnType<typeof useApp.getState>['settings']['thinkingEffort'] } {
  const { thinkingEnabled, thinkingEffort } = useApp.getState().settings;
  return { thinking: thinkingEnabled, thinkingEffort };
}

/** 在后台的新会话里开始；沿用当前会话的模型和权限模式，不切换过去 */
export async function startInNewSession(from: ConversationRecord, block: TaskSuggestionBlock): Promise<string> {
  const app = useApp.getState();
  // 当前会话在独立副本里时回到原项目：副本只属于那一个会话
  const project = homeProject(app.projects, app.projects.find((p) => p.id === from.projectId));
  const created = await api.conversations.create({
    title: block.title,
    mode: from.mode,
    ...(project ? { projectId: project.id } : {}),
    ...(from.providerId && from.model ? { providerId: from.providerId, model: from.model } : {}),
  });
  try {
    await api.chat.send({ conversationId: created.id, text: block.prompt, ...thinkingOptions() });
  } catch (e) {
    // 没发出去就不留空会话
    await api.conversations.delete(created.id).catch(() => undefined);
    throw e;
  }
  // 发送期间主进程可能已经广播过更新的记录，不要用创建时的旧记录盖掉
  if (!useApp.getState().conversations.some((c) => c.id === created.id)) useApp.getState().upsertConversation(created);
  return created.id;
}

/** 发到当前会话；正在运行时进入排队，和用户自己发送一样显示在排队条里 */
export async function doHere(conversationId: string, block: TaskSuggestionBlock): Promise<void> {
  const r = await api.chat.send({ conversationId, text: block.prompt, ...thinkingOptions() });
  if (r.queuedId) useChat.getState().addQueued(conversationId, { id: r.queuedId, text: block.prompt, attachments: [] });
}
