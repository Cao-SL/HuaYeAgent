import { toast, toastUndo } from '@huaye/ui';
import type { ConversationRecord, ProjectRecord } from '@huaye/shared';
import type { KeptWorktree } from '../../../../shared/api';
import { api, isMac } from '../../lib/api';
import { displayTitle } from '../../lib/format';
import { keptText } from '../../lib/worktree-notice';
import { t } from '../../i18n/core';
import { useApp } from '../../stores/app';
import { useChat } from '../../stores/chat';
import { attempt } from '../panel/shared';

/** 会话级操作：侧栏、标题栏菜单、命令面板共用，保证行为和提示一致 */

/** 已删除、还能撤销的会话：撤销令牌 → 所在项目。撤销后要接着用原来的独立副本，这期间不能被别处清理掉 */
const undoableDeletes = new Map<string, string | undefined>();

export async function deleteConversation(c: ConversationRecord): Promise<void> {
  const { projects, conversations } = useApp.getState();
  const ownsCopy = projects.some((p) => p.id === c.projectId && p.parentId) && !conversations.some((x) => x.id !== c.id && x.projectId === c.projectId);
  const token = await api.conversations.delete(c.id);
  useApp.getState().removeConversation(c.id);
  // 空令牌：会话已经在别处删掉了，没有可撤销的
  if (!token) return;
  undoableDeletes.set(token, c.projectId);
  const settle = (): void => {
    if (undoableDeletes.delete(token)) void finalizeDelete(token);
  };
  toastUndo(
    t('sidebar.deleted', { title: displayTitle(c.title) }),
    () => {
      if (!undoableDeletes.delete(token)) return;
      void api.conversations.undoDelete(token).then((restored) => {
        if (restored) useApp.getState().upsertConversation(restored);
      });
    },
    // 跟着提示走而不是另设定时器，理由同 use-delayed-delete。
    // 关窗口、重新加载时走不到这里，由主进程发现窗口不在了再收尾，见 finishDeletes
    { ...(ownsCopy ? { description: t('worktree.delete.hint') } : {}), onAutoClose: settle, onDismiss: settle },
  );
}

async function finalizeDelete(token: string): Promise<void> {
  const kept = await attempt(() => api.conversations.finalizeDelete(token), t('worktree.removeFailed'));
  if (kept) noticeKeptCopies([kept]);
}

/**
 * 收尾提示已经不在了的删除。窗口刚加载时调用一次（fresh），别的窗口带着提示关掉时由剩下的窗口调用。
 * 后台进行的，失败了不打扰：主进程记着没做完的，下次启动会再试
 */
export function finishDeletes(fresh: boolean): void {
  void api.conversations.finishDeletes(fresh).then(noticeKeptCopies, () => undefined);
}

/** 没清理的独立副本：里面可能有还没提交的工作，告诉用户在哪，由用户自己处理 */
export function noticeKeptCopies(kept: readonly KeptWorktree[]): void {
  const [first] = kept;
  if (!first) return;
  const { title, description } = keptText(kept);
  toast(title, {
    description,
    // 之后界面上没有别的地方能找到它，给足时间
    duration: 15_000,
    // 排版理由同 askAboutChanges；路径中间没有空格，要允许断开
    classNames: { toast: 'flex-wrap justify-end', content: 'basis-full!', description: 'break-words' },
    action: { label: t(isMac ? 'common.showInFinder' : 'common.showInExplorer'), onClick: () => void api.system.showItemInFolder(first.path) },
  });
}

/** 归档：从侧栏收起，内容都还在；马上可以撤销，之后在「已归档」里恢复 */
export async function archiveConversation(c: ConversationRecord): Promise<void> {
  const copy = useApp.getState().projects.find((p) => p.id === c.projectId && p.parentId);
  if (!copy) return archive(c);
  // 还有别人在用这个副本：只归档会话，留给最后一个用它的会话来收尾
  if (copyInUse(copy, c.id)) return archive(c, { copy, description: t('worktree.archive.kept') });
  // 查不出状态就不敢删，按保留处理
  const status = await api.worktrees.status(copy.id).catch(() => null);
  if (!status) return archive(c, { copy, description: t('worktree.archive.kept') });
  if (status.dirty || status.detachedCommits) return askAboutChanges(c, copy, status.changedFiles + (status.detachedCommits ?? 0));
  const description = status.unpushed
    ? t('worktree.archive.removingKeepBranch', { count: status.unpushed, branch: copy.branch ?? '' })
    : t('worktree.archive.removing');
  return archive(c, { copy, description, onSettled: () => void removeCleanCopy(c.id, copy) });
}

/** onSettled：撤销提示消失、用户没有撤销 */
async function archive(
  c: ConversationRecord,
  opts: { copy?: ProjectRecord; description?: string; onSettled?(): void } = {},
): Promise<void> {
  const app = useApp.getState();
  app.upsertConversation(await api.conversations.setArchived(c.id, true));
  // 离开副本时回到父项目：副本可能马上被删，新会话不该留在里面
  if (useApp.getState().activeId === c.id) app.newConversation(opts.copy?.parentId);
  let settled = false;
  const settle = (): void => {
    if (settled) return;
    settled = true;
    opts.onSettled?.();
  };
  toastUndo(
    t('sidebar.archived', { title: displayTitle(c.title) }),
    () => {
      settled = true;
      void unarchiveConversation(c);
    },
    // 跟着提示走而不是另设定时器，理由同 use-delayed-delete
    { description: opts.description, onAutoClose: settle, onDismiss: settle },
  );
}

/** 副本里还有别的未归档会话、有会话正在运行、刚删除的会话还能撤销，或者正在里面写新会话 */
function copyInUse(copy: ProjectRecord, exceptId: string): boolean {
  const { conversations, activeId, draftProjectId } = useApp.getState();
  const { runs } = useChat.getState();
  if (activeId === null && draftProjectId === copy.id) return true;
  if ([...undoableDeletes.values()].includes(copy.id)) return true;
  return conversations.some((c) => c.projectId === copy.id && (!!runs[c.id] || (c.id !== exceptId && !c.archivedAt)));
}

function askAboutChanges(c: ConversationRecord, copy: ProjectRecord, count: number, confirming = false): void {
  toast(t(confirming ? 'worktree.archive.confirmDiscard' : 'worktree.archive.dirty', { count }), {
    // 重复点归档时更新同一条，不叠加。确认那一步另用一个 id：上一条正在收起，同 id 会被一起收掉
    id: `worktree-archive${confirming ? '-confirm' : ''}:${c.id}`,
    description: displayTitle(c.title),
    // 两个按钮的字都不短，给足时间看清再选；什么都不点就不归档
    duration: 15_000,
    // 说明占满第一行，按钮换到第二行，否则文字会被挤成一个字一行
    classNames: { toast: 'flex-wrap justify-end', content: 'basis-full!' },
    action: {
      label: t('worktree.archive.keep'),
      onClick: () => void attempt(() => archive(c, { copy, description: t('worktree.archive.kept') }), t('common.actionFailed')),
    },
    cancel: {
      label: t(confirming ? 'worktree.archive.discardConfirm' : 'worktree.archive.discard'),
      onClick: () => {
        // 丢弃的改动找不回来，不弹对话框，但要再点一次才执行
        if (!confirming) return askAboutChanges(c, copy, count, true);
        void attempt(async () => {
          // 先删再归档：删不掉时会话还留在侧栏里，用户能看到并重试
          await removeCopy(copy, true);
          await archive(c, { copy, description: t('worktree.archive.discarded') });
        }, t('worktree.removeFailed'));
      },
    },
  });
}

async function removeCleanCopy(conversationId: string, copy: ProjectRecord): Promise<void> {
  // 提示还在的时候，可能已经从别处取消归档，或者有会话又用上了这个副本。
  // 会话被删掉时也不动：删除还能撤销，恢复时要用到这条项目记录
  const c = useApp.getState().conversations.find((x) => x.id === conversationId);
  if (!c?.archivedAt || copyInUse(copy, conversationId)) return;
  await attempt(() => removeCopy(copy, false), t('worktree.removeFailed'));
}

async function removeCopy(copy: ProjectRecord, force: boolean): Promise<void> {
  await api.worktrees.remove(copy.id, force);
  const app = useApp.getState();
  // 用过这个副本的会话在库里已经不再指向它，界面上的记录也要跟着更新
  await Promise.all([app.refreshProjects(), app.refreshConversations()]);
  if (useApp.getState().draftProjectId === copy.id) useApp.setState({ draftProjectId: copy.parentId ?? null });
}

export async function unarchiveConversation(c: ConversationRecord): Promise<void> {
  useApp.getState().upsertConversation(await api.conversations.setArchived(c.id, false));
}

export async function openProjectFolder(): Promise<ProjectRecord | null> {
  try {
    const p = await api.projects.add();
    if (!p) return null;
    await useApp.getState().refreshProjects();
    useApp.getState().newConversation(p.id);
    return p;
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}
