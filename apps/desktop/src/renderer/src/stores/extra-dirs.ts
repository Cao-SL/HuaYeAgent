import { create } from 'zustand';
import { toast, toastUndo } from '@huaye/ui';
import type { ConversationRecord } from '@huaye/shared';
import { api } from '../lib/api';
import { t } from '../i18n/core';
import { useApp } from './app';

/**
 * 会话的额外文件夹。已有会话存在会话记录上；草稿还没有会话，先按项目记在这里，创建会话时带过去。
 */
interface ExtraDirsDraftState {
  /** 草稿所在项目 → 要带上的文件夹 */
  dirs: Record<string, string[] | undefined>;
  set(projectId: string, dirs: string[]): void;
}

export const useExtraDirsDraft = create<ExtraDirsDraftState>((set, get) => ({
  dirs: {},
  set: (projectId, dirs) => set({ dirs: { ...get().dirs, [projectId]: dirs.length ? dirs : undefined } }),
}));

export const draftExtraDirs = (projectId: string | null): string[] | undefined =>
  projectId ? useExtraDirsDraft.getState().dirs[projectId] : undefined;

export function clearDraftExtraDirs(projectId: string | null): void {
  if (projectId) useExtraDirsDraft.getState().set(projectId, []);
}

export interface ExtraDirsTarget {
  projectId: string;
  /** 没有表示还是草稿 */
  conversationId: string | undefined;
}

// 选择器要返回稳定的引用，不能每次新建空数组
const NONE: readonly string[] = [];

export function useExtraDirs(projectId: string | undefined, conversationId: string | undefined): readonly string[] {
  const saved = useApp((s) => (conversationId ? s.conversations.find((c) => c.id === conversationId)?.extraDirs : undefined));
  const draft = useExtraDirsDraft((s) => (!conversationId && projectId ? s.dirs[projectId] : undefined));
  return saved ?? draft ?? NONE;
}

export const folderName = (dir: string): string => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

async function add(work: () => Promise<ConversationRecord | null | void>): Promise<void> {
  try {
    const conv = await work();
    if (conv) useApp.getState().upsertConversation(conv);
  } catch (e) {
    toast.error(t('folders.addFailed'), { description: (e as Error).message });
  }
}

function addToDraft(projectId: string, dir: string): void {
  const dirs = draftExtraDirs(projectId) ?? [];
  if (!dirs.includes(dir)) useExtraDirsDraft.getState().set(projectId, [...dirs, dir]);
}

/** 弹出选择文件夹的对话框并添加；路径不合规时说明原因 */
export async function addExtraDir({ projectId, conversationId }: ExtraDirsTarget): Promise<void> {
  await add(async () => {
    if (conversationId) return api.conversations.addDir(conversationId);
    const dir = await api.projects.pickDir({ projectId, dirs: draftExtraDirs(projectId) ?? [] });
    if (dir) addToDraft(projectId, dir);
  });
}

export async function removeExtraDir({ projectId, conversationId }: ExtraDirsTarget, dir: string): Promise<void> {
  try {
    if (conversationId) useApp.getState().upsertConversation(await api.conversations.removeDir(conversationId, dir));
    else useExtraDirsDraft.getState().set(projectId, (draftExtraDirs(projectId) ?? []).filter((d) => d !== dir));
  } catch (e) {
    toast.error(t('common.actionFailed'), { description: (e as Error).message });
    return;
  }
  toastUndo(t('folders.removed', { name: folderName(dir) }), () => {
    void add(async () => {
      if (conversationId) return api.conversations.addDir(conversationId, dir);
      addToDraft(projectId, dir);
    });
  });
}
