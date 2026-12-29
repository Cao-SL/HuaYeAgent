import { create } from 'zustand';
import { toast } from '@huaye/ui';
import { api } from '../lib/api';
import { t } from '../i18n/core';
import { useApp } from './app';

interface WorktreeDraftState {
  /** 草稿所在项目 → 首条消息是否要先建一个独立副本 */
  enabled: Record<string, boolean | undefined>;
  setEnabled(projectId: string, on: boolean): void;
}

export const useWorktreeDraft = create<WorktreeDraftState>((set, get) => ({
  enabled: {},
  setEnabled: (projectId, on) => set({ enabled: { ...get().enabled, [projectId]: on } }),
}));

/**
 * 新会话该建在哪个项目下。开着「独立副本」时先建好副本再返回它的 ID；失败时抛错，由发送方提示并保留输入。
 * 开关不在这里关：会话还没建成就关掉的话，用户重试时会不知不觉改到主目录里去。
 */
export async function resolveDraftProject(projectId: string | null, text: string): Promise<string | undefined> {
  if (!projectId) return undefined;
  if (!useWorktreeDraft.getState().enabled[projectId]) return projectId;
  // 大仓库签出要好几秒，得让人知道在做什么
  const toastId = toast.loading(t('worktree.creating'));
  try {
    const copy = await api.worktrees.create(projectId, text.trim().split('\n')[0]!.slice(0, 80));
    await useApp.getState().refreshProjects();
    return copy.id;
  } finally {
    toast.dismiss(toastId);
  }
}
