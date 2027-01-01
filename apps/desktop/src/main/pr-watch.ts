import { resolve } from 'node:path';
import { z } from 'zod';
import { isHostCheckMessage, messageText } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { PrCheck, PrFailedCheck, PrInfo, PrStatus } from '../shared/api';
import { actionsRunId, buildPrFixMessage, checksSummary } from '../shared/pr';
import type { AgentService } from './agent-service';
import * as gh from './gh';
import { mt } from './i18n';
import { localProjectRootOrNull, remoteLocationOf } from './remote-projects';

const ENABLED_KEY = 'pr.autofix';
const SENT_KEY = 'pr.autofix.sent';
const ATTEMPTS_KEY = 'pr.autofix.attempts';
const INTERVAL_MS = 60_000;
/** 只为避免重复发送，保留最近的就够；不设上限会随使用无限增长 */
const MAX_SENT = 500;
const MAX_TRACKED_PRS = 200;
/** 连续修这么多次还不通过，多半不是再试一次能解决的，继续下去只会不停花钱 */
export const MAX_ATTEMPTS = 3;

const StringList = z.array(z.string()).catch([]);
/** PR 链接 → 连续自动修复的次数 */
const Attempts = z.record(z.string(), z.number()).catch({});

/** 一次失败的标识。用 PR 链接而不是编号：不同仓库的编号会重复。重跑后完成时间会变，算新的一次失败 */
export function failureKey(pr: Pick<PrInfo, 'url'>, check: PrCheck): string {
  return [pr.url, check.name, check.completedAt ?? check.url ?? ''].join('|');
}

/**
 * 现在应该发给 AI 的失败检查：没发过，并且所在的 Actions 运行已经整体结束。
 * 运行没结束时 gh 取不到日志，而且同一次运行里随后可能还有别的任务失败，等齐了一起发。
 */
export function pendingFailures(pr: PrInfo, sent: ReadonlySet<string>): PrCheck[] {
  if (pr.state !== 'open') return [];
  const running = new Set(pr.checks.filter((c) => c.state === 'pending').map((c) => actionsRunId(c.url)));
  return pr.checks.filter((c) => {
    if (c.state !== 'failure' || sent.has(failureKey(pr, c))) return false;
    const run = actionsRunId(c.url);
    return !run || !running.has(run);
  });
}

export interface PrWatchDeps {
  getKv(key: string): unknown;
  setKv(key: string, value: unknown): void;
  /** 会话所在的项目目录；会话已删除、已归档或没有项目时返回 undefined，跳过 */
  projectPath(conversationId: string): string | undefined;
  /** 这个目录上的所有会话，包括已归档的：归档的会话也可能还在运行 */
  conversationsAt(projectPath: string): string[];
  isRunning(conversationId: string): boolean;
  /** 用户已经手动把这次失败发给 AI 了（「让 AI 修复」按钮不经过这里） */
  alreadyInChat(conversationId: string, check: PrCheck): boolean;
  status(projectPath: string): Promise<PrStatus>;
  logs(projectPath: string, pr: PrInfo): Promise<PrFailedCheck[]>;
  send(conversationId: string, text: string): Promise<unknown>;
  notify(title: string, body: string): void;
}

/** 持续修复：定时检查开着的会话，检查失败且会话空闲时把失败信息发给 AI */
export class PrWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** 自动关掉了这些会话的持续修复。界面据此立刻更新开关，不用等下次刷新 */
  onStopped?: (conversationIds: string[]) => void;

  constructor(private readonly d: PrWatchDeps) {}

  isEnabled(conversationId: string): boolean {
    return this.enabled().includes(conversationId);
  }

  setEnabled(conversationId: string, enabled: boolean): boolean {
    const rest = this.enabled().filter((id) => id !== conversationId);
    this.d.setKv(ENABLED_KEY, enabled ? [...rest, conversationId] : rest);
    return enabled;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.tick(), INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    // gh 慢的时候一轮可能超过一分钟，重叠执行会把同一次失败发两遍
    if (this.busy) return;
    this.busy = true;
    try {
      for (const id of this.enabled()) {
        try {
          await this.check(id);
        } catch (e) {
          // 断网、gh 退出登录等：后台任务不打扰用户，下一轮再试（卡片上会显示原因）
          console.warn('[pr-watch]', id, e instanceof Error ? e.message : e);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async check(id: string): Promise<void> {
    const path = this.d.projectPath(id);
    // 同一个目录上有别的会话在改文件时也不能插进去，两边会互相覆盖
    if (!path || this.isBusy(path)) return;
    const { pr } = await this.d.status(path);
    if (!pr) return;
    const attempts = Attempts.parse(this.d.getKv(ATTEMPTS_KEY))[pr.url] ?? 0;
    if (attempts && (pr.state !== 'open' || checksSummary(pr.checks) === 'passed')) this.setAttempts(pr.url, 0);
    const sent = StringList.parse(this.d.getKv(SENT_KEY));
    const chats = this.d.conversationsAt(path);
    const failed = pendingFailures(pr, new Set(sent)).filter((c) => !chats.some((chat) => this.d.alreadyInChat(chat, c)));
    if (!failed.length || !this.isEnabled(id)) return;
    if (attempts >= MAX_ATTEMPTS) return this.giveUp(path, pr, attempts);

    const names = new Set(failed.map((c) => c.name));
    const logs = await this.d.logs(path, { ...pr, checks: pr.checks.filter((c) => names.has(c.name)) });
    // 取日志要几秒，期间用户可能已经关掉开关或自己发了消息
    if (!this.isEnabled(id) || this.d.projectPath(id) !== path || this.isBusy(path)) return;
    await this.d.send(id, buildPrFixMessage(pr, logs));
    // 记录不分会话：同一个目录开着两个会话时只让一个去修，否则会互相覆盖改动
    this.d.setKv(SENT_KEY, [...sent, ...failed.map((c) => failureKey(pr, c))].slice(-MAX_SENT));
    this.setAttempts(pr.url, attempts + 1);
  }

  private isBusy(path: string): boolean {
    return this.d.conversationsAt(path).some((id) => this.d.isRunning(id));
  }

  /** 同一目录上开着的会话修的是同一个 PR，只关一个的话另一个会接着修下去 */
  private giveUp(path: string, pr: PrInfo, count: number): void {
    const chats = new Set(this.d.conversationsAt(path));
    const enabled = this.enabled();
    this.d.setKv(ENABLED_KEY, enabled.filter((id) => !chats.has(id)));
    // 用户看过之后重新打开，就从头算
    this.setAttempts(pr.url, 0);
    this.onStopped?.(enabled.filter((id) => chats.has(id)));
    this.d.notify(mt('pr.autoFixStopped'), mt('pr.autoFixStoppedBody', { number: pr.number, title: pr.title, count }));
  }

  private setAttempts(url: string, count: number): void {
    const rest = Object.entries(Attempts.parse(this.d.getKv(ATTEMPTS_KEY))).filter(([k]) => k !== url);
    this.d.setKv(ATTEMPTS_KEY, Object.fromEntries(count ? [...rest, [url, count]].slice(-MAX_TRACKED_PRS) : rest));
  }

  private enabled(): string[] {
    return StringList.parse(this.d.getKv(ENABLED_KEY));
  }
}

/** 同一目录可能以不同写法登记成两个项目 */
const pathKey = (p: string): string => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));

export function conversationsAt(store: Pick<Store, 'listProjects' | 'listConversations'>, path: string): string[] {
  return store
    .listProjects()
    .filter((p) => !remoteLocationOf(p) && pathKey(p.path) === pathKey(path))
    .flatMap((p) => store.listConversations({ projectId: p.id, limit: -1 }).map((c) => c.id));
}

export function createPrWatcher(store: Store, agent: AgentService, notify: PrWatchDeps['notify']): PrWatcher {
  return new PrWatcher({
    getKv: (key) => store.getKv<unknown>(key, []),
    setKv: (key, value) => store.setKv(key, value),
    projectPath: (id) => {
      const conv = store.getConversation(id);
      // 远程项目没有本机目录，不看 PR
      return (conv?.projectId && !conv.archivedAt ? localProjectRootOrNull(store.getProject(conv.projectId)) : null) ?? undefined;
    },
    conversationsAt: (path) => conversationsAt(store, path),
    isRunning: (id) => agent.activeRuns().some((r) => r.conversationId === id),
    alreadyInChat: (id, check) => {
      // 只有 Actions 的任务链接每次运行都不同；其他 CI 的链接可能固定不变，出现过不代表是这一次
      const url = check.url;
      if (!url || !actionsRunId(url)) return false;
      return store.listMessages(id).some((m) => m.role === 'user' && !isHostCheckMessage(m) && messageText(m).split('\n').some((l) => l.trim() === url || l.endsWith(`：${url}`)));
    },
    status: gh.status,
    logs: gh.logsForFailed,
    send: (id, text) => agent.send({ conversationId: id, text }),
    notify,
  });
}
