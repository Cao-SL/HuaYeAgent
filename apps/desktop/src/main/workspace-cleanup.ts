import { z } from 'zod';
import { newId, type CanonicalMessage, type ConversationRecord, type ExtraUsageInput, type ProjectRecord } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { KeptWorktree } from '../shared/api';
import { releaseWorktree } from './worktree';

/** 最多能撤销最近这么多次删除：消息内容都留在内存里，不能无限攒 */
const UNDO_LIMIT = 20;
/** 会话已经删掉、但还没收尾的独立副本（项目 ID）。提示还在时就退出应用的话，下次启动靠它接着处理 */
const PENDING_KEY = 'worktrees.pendingCleanup';
const Ids = z.array(z.string()).catch([]);

interface Deleted {
  conv: ConversationRecord;
  messages: CanonicalMessage[];
  /** 不产生消息的请求的用量：随会话级联删除，撤销时一起放回去 */
  extraUsage: ExtraUsageInput[];
  /** 显示着撤销提示的窗口 */
  windowId?: number;
}

export interface WorkspaceCleanupDeps {
  store: Store;
  activeRuns(): ReadonlyArray<{ conversationId: string }>;
  /** 停掉项目里的开发服务器 */
  stopServers(projectId: string): Promise<void>;
  /** 停掉会话的后台命令 */
  stopTasks(conversationId: string): Promise<void>;
  /** 关掉项目里的终端 */
  closeTerminals(projectId: string): void;
  isWindowOpen(windowId: number): boolean;
  onProjectsChanged(): void;
}

/**
 * 删除会话（可撤销）和移除项目，以及它们留下的独立副本。
 * 副本要等撤销不了了才清理：恢复的会话还要在里面继续工作。
 */
export class WorkspaceCleanup {
  private readonly deleted = new Map<string, Deleted>();
  /** 上次运行没来得及收尾的，以及正在收尾的 */
  private readonly unfinished: Set<string>;
  private leftovers: string[];

  constructor(private readonly d: WorkspaceCleanupDeps) {
    this.leftovers = Ids.parse(d.store.getKv<unknown>(PENDING_KEY, []));
    this.unfinished = new Set(this.leftovers);
  }

  /** 从库里删掉会话，返回撤销令牌。windowId：在哪个窗口里能撤销 */
  deleteConversation(conv: ConversationRecord, windowId?: number): string {
    const { store } = this.d;
    const token = newId('undo');
    // 流水里的用量会随会话一起被级联删掉，撤销时要放回去
    this.deleted.set(token, { conv, messages: store.listMessages(conv.id), extraUsage: store.listExtraUsage(conv.id), windowId });
    store.deleteConversation(conv.id);
    if (this.deleted.size > UNDO_LIMIT) this.deleted.delete(this.deleted.keys().next().value!);
    this.savePending();
    return token;
  }

  undoDelete(token: string): ConversationRecord | null {
    const { store } = this.d;
    const hit = this.deleted.get(token);
    if (!hit) return null;
    this.deleted.delete(token);
    // 这期间项目可能被移除了，带着旧的项目 ID 会写不进库，整个会话就找不回来了
    const projectId = hit.conv.projectId && store.getProject(hit.conv.projectId) ? hit.conv.projectId : undefined;
    store.restoreConversation({ ...hit.conv, projectId }, hit.messages, hit.extraUsage);
    this.savePending();
    return store.getConversation(hit.conv.id) ?? null;
  }

  /** 不能再撤销了：最后一个用着独立副本的会话没了，就清理副本。返回没清理的副本 */
  async finalizeDelete(token: string): Promise<KeptWorktree | null> {
    const conv = this.deleted.get(token)?.conv;
    this.deleted.delete(token);
    return conv?.projectId ? this.finish(conv.projectId, [conv.id]) : null;
  }

  /**
   * 收尾那些已经没有地方可以撤销的删除：撤销提示所在的窗口关掉了，或者应用上次在提示还在时就退出了。
   * freshWindowId：刚加载完的窗口，它之前页面上的提示同样不在了。返回没清理的副本，由调用的窗口告诉用户。
   */
  async finishDeletes(freshWindowId?: number): Promise<KeptWorktree[]> {
    const gone = (x: Deleted): boolean => x.windowId === undefined || x.windowId === freshWindowId || !this.d.isWindowOpen(x.windowId);
    const tokens = [...this.deleted].filter(([, x]) => gone(x)).map(([token]) => token);
    const { leftovers } = this;
    this.leftovers = [];
    const kept: Array<KeptWorktree | null> = [];
    // 逐个来，理由同 removeProject
    for (const id of leftovers) kept.push(await this.finish(id, []));
    for (const token of tokens) kept.push(await this.finalizeDelete(token));
    return kept.filter((k) => k !== null);
  }

  private async finish(projectId: string, conversationIds: readonly string[]): Promise<KeptWorktree | null> {
    // 清理要好几秒，这期间退出的话下次还要接着做，所以做完才划掉
    this.unfinished.add(projectId);
    try {
      return await this.releaseUnused(projectId, conversationIds);
    } finally {
      this.unfinished.delete(projectId);
      this.savePending();
    }
  }

  private savePending(): void {
    const { store } = this.d;
    const ids = new Set(this.unfinished);
    for (const { conv } of this.deleted.values()) if (conv.projectId && store.getProject(conv.projectId)?.parentId) ids.add(conv.projectId);
    const next = [...ids];
    if (next.join() !== Ids.parse(store.getKv<unknown>(PENDING_KEY, [])).join()) store.setKv(PENDING_KEY, next);
  }

  private async releaseUnused(projectId: string, conversationIds: readonly string[]): Promise<KeptWorktree | null> {
    const { store } = this.d;
    const copy = store.getProject(projectId);
    const parent = copy?.parentId ? store.getProject(copy.parentId) : undefined;
    if (!copy || !parent) return null;
    // 归档的会话也算：取消归档后还要用。删了但还能撤销的，由它自己到期时来收尾
    const shared =
      store.listConversations({ projectId: copy.id, limit: 1 }).length > 0 || [...this.deleted.values()].some((x) => x.conv.projectId === copy.id);
    if (shared) return null;

    const kept = await this.release(copy, parent, conversationIds);
    // 保留时项目记录也留着：以后移除父项目会再检查一次，那时分支可能已经合并了
    if (kept) return kept;
    store.removeProject(copy.id);
    this.d.onProjectsChanged();
    return null;
  }

  /** 从列表移除项目，它的独立副本一起收尾。返回没清理的副本 */
  async removeProject(projectId: string): Promise<KeptWorktree[]> {
    const { store } = this.d;
    const parent = store.getProject(projectId);
    // 移除项目会清空会话的项目 ID，之后就查不出哪些会话用过副本
    const copies = store
      .listProjects()
      .filter((p) => p.parentId === projectId)
      .map((copy) => ({ copy, conversationIds: store.listConversations({ projectId: copy.id }).map((c) => c.id) }));
    // 先移除再清理：副本里文件多时要删好几秒，不该让列表等着
    store.removeProject(projectId);
    this.d.onProjectsChanged();
    const kept: KeptWorktree[] = [];
    if (!parent) return kept;
    // 逐个来：git 的 worktree 操作要锁同一个仓库
    for (const { copy, conversationIds } of copies) {
      const r = await this.release(copy, parent, conversationIds);
      if (r) kept.push(r);
    }
    return kept;
  }

  private async release(copy: ProjectRecord, parent: ProjectRecord, conversationIds: readonly string[]): Promise<KeptWorktree | null> {
    // AI 还在里面改文件时不能抽走目录
    if (this.d.activeRuns().some((r) => conversationIds.includes(r.conversationId))) return { path: copy.path, reason: 'busy' };
    // 已经没有会话能管到它的服务器，留不留副本都要停；还在运行的话，Windows 上也删不掉目录
    await this.d.stopServers(copy.id).catch((e: unknown) => console.warn('[worktree] 没有停掉副本里的服务器：', copy.path, e));
    return releaseWorktree({
      projectPath: parent.path,
      path: copy.path,
      branch: copy.branch,
      // 后台命令只在确定要删时才停：移除项目后会话还在，副本保留的话命令可以继续跑
      beforeRemove: async () => {
        // 终端停在副本里时，Windows 上删不掉目录
        this.d.closeTerminals(copy.id);
        await Promise.all(conversationIds.map((id) => this.d.stopTasks(id)));
      },
    });
  }
}
