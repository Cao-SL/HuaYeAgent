import { lastDue, newId, nextRun, type AppSettings, type ScheduledRun, type ScheduledTask } from '@huaye/shared';
import type { Store } from '@huaye/storage';
import type { ScheduledTaskInfo, ScheduledTaskInput } from '../shared/api';

const TICK_MS = 60_000;
/** 晚于计划时间这么久才开始的算补跑：正常情况下错开启动加检查间隔最多三分钟 */
const LATE_MS = 5 * 60_000;
const CATCH_UP_MS = 7 * 86_400_000;
const MAX_STAGGER_SECONDS = 120;

/** 主进程词典（main/i18n）没有这几条，数量少，直接放在用到的地方 */
const TEXT: Record<AppSettings['language'], { catchUp: string; missing: string }> = {
  'zh-CN': { catchUp: '补跑错过的定时任务', missing: '定时任务不存在，可能已被删除' },
  'en-US': { catchUp: 'Running a missed scheduled task', missing: 'This scheduled task no longer exists' },
};

export interface SchedulerDeps {
  store: Pick<
    Store,
    | 'getSettings'
    | 'getProject'
    | 'listScheduledTasks'
    | 'getScheduledTask'
    | 'upsertScheduledTask'
    | 'deleteScheduledTask'
    | 'setScheduledTaskLastRun'
    | 'addScheduledRun'
    | 'listScheduledRuns'
    | 'lastStartedRun'
    | 'lastHandledSchedule'
  >;
  now(): number;
  isRunning(conversationId: string): boolean;
  /** 新建会话并发送提示词，返回会话 ID */
  startRun(task: ScheduledTask): Promise<string>;
  notify(title: string, body: string): void;
  /** 任务或运行历史有变化，通知界面刷新 */
  onChanged(): void;
}

interface Pending {
  scheduledFor: number;
  runAt: number;
  /** 发现这次到点时，从哪一刻算起没处理过；补跑时据此判断还有没有更早的也错过了 */
  since: number;
}

/** 按任务 ID 固定错开 0–120 秒，免得同一分钟的任务一起启动 */
export function staggerMs(taskId: string): number {
  let h = 2166136261;
  for (let i = 0; i < taskId.length; i++) h = Math.imul(h ^ taskId.charCodeAt(i), 16777619);
  return ((h >>> 0) % (MAX_STAGGER_SECONDS + 1)) * 1000;
}

/**
 * 本地定时任务的调度。「处理到哪一次了」全部从数据库推出（上次运行、历史里的计划时间、任务修改时间），
 * 所以不必区分启动、唤醒和平时的检查：每次都是找最近七天内还没处理的最近一次。
 */
export class SchedulerService {
  private timer: ReturnType<typeof setInterval> | undefined;
  /** 已到点、正在等错开时间的任务 */
  private readonly pending = new Map<string, Pending>();
  /** 正在启动的任务：会话 ID 还没拿到，isRunning 查不出来 */
  private readonly starting = new Set<string>();
  /** 修改时间晚于现在的任务 → 第一次发现时的时间 */
  private readonly rolledBack = new Map<string, number>();

  constructor(private readonly d: SchedulerDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }

  async tick(): Promise<void> {
    try {
      this.collectDue();
      const now = this.d.now();
      for (const [taskId, p] of [...this.pending]) {
        // 上一次检查可能还在等会话启动，这一项已经被它处理了
        if (p.runAt > now || this.pending.get(taskId) !== p) continue;
        this.pending.delete(taskId);
        await this.runDue(taskId, p);
      }
    } catch (e) {
      // 一次检查失败不能让定时器停下，下一分钟会重试
      console.error('[scheduler] tick failed', e);
    }
  }

  // ───────────── 给 IPC 用 ─────────────

  list(): ScheduledTaskInfo[] {
    return this.d.store.listScheduledTasks().map((t) => this.info(t));
  }

  upsert(input: ScheduledTaskInput): ScheduledTaskInfo {
    // 先按修改前的设置收下已经到点的那次：修改时间会成为新的起点，之后就找不回来了
    this.collectDue();
    const enabled = input.enabled ?? (input.id ? this.d.store.getScheduledTask(input.id)?.enabled : undefined) ?? true;
    const task = this.d.store.upsertScheduledTask({ ...input, enabled });
    if (!task.enabled) this.pending.delete(task.id);
    this.d.onChanged();
    return this.info(task);
  }

  setEnabled(id: string, enabled: boolean): ScheduledTaskInfo {
    return this.upsert({ ...this.require(id), enabled });
  }

  delete(id: string): void {
    this.pending.delete(id);
    this.rolledBack.delete(id);
    this.d.store.deleteScheduledTask(id);
    this.d.onChanged();
  }

  runs(id: string): ScheduledRun[] {
    return this.d.store.listScheduledRuns(id);
  }

  /** 不管计划立即运行，暂停中的任务也可以；上一次还在跑时同样跳过 */
  runNow(taskId: string): Promise<ScheduledRun> {
    return this.execute(this.require(taskId));
  }

  // ───────────── 内部 ─────────────

  private require(id: string): ScheduledTask {
    const task = this.d.store.getScheduledTask(id);
    if (!task) throw new Error(TEXT[this.d.store.getSettings().language].missing);
    return task;
  }

  private info(task: ScheduledTask): ScheduledTaskInfo {
    return {
      ...task,
      nextRunAt: task.enabled ? nextRun(task.schedule, this.d.now()) : null,
      running: this.isTaskRunning(task.id),
    };
  }

  private isTaskRunning(taskId: string): boolean {
    if (this.starting.has(taskId)) return true;
    const last = this.d.store.lastStartedRun(taskId);
    return !!last?.conversationId && this.d.isRunning(last.conversationId);
  }

  /**
   * 这个任务从哪一刻算起没处理过。晚于现在的时间说明系统时间被往回调过，一律不算，
   * 否则任务要等到时间重新追上才会再运行。
   */
  private unhandledSince(task: ScheduledTask, now: number): number {
    // 跳过的运行不改 lastRunAt，但它对应的那次计划已经处理过了，不能再补一遍
    const known = [now - CATCH_UP_MS, task.createdAt, task.updatedAt, task.lastRunAt ?? 0, this.d.store.lastHandledSchedule(task.id, now) ?? 0];
    if (task.updatedAt <= now) {
      this.rolledBack.delete(task.id);
    } else {
      // 不知道现在的设置是什么时候定的，更早的计划就谈不上错过：从第一次发现时算起，不补以前的
      const seen = this.rolledBack.get(task.id);
      const from = seen !== undefined && seen <= now ? seen : now;
      this.rolledBack.set(task.id, from);
      known.push(from);
    }
    return Math.max(...known.filter((t) => t <= now));
  }

  private collectDue(): void {
    const now = this.d.now();
    for (const task of this.d.store.listScheduledTasks()) {
      if (!task.enabled || this.starting.has(task.id)) continue;
      const since = this.unhandledSince(task, now);
      const due = lastDue(task.schedule, since, now);
      if (due === null || this.pending.get(task.id)?.scheduledFor === due) continue;
      // 已经晚了的从现在开始错开：否则打开应用时所有错过的任务会同时启动
      const from = now - due > LATE_MS ? now : due;
      this.pending.set(task.id, { scheduledFor: due, runAt: from + staggerMs(task.id), since });
    }
  }

  private async runDue(taskId: string, p: Pending): Promise<void> {
    const task = this.d.store.getScheduledTask(taskId);
    // 等待期间任务可能被删除、暂停、改了频率，或已经手动运行过
    if (!task?.enabled) return;
    const now = this.d.now();
    const last = task.lastRunAt ?? 0;
    if (last >= p.scheduledFor && last <= now) return;
    if (lastDue(task.schedule, p.scheduledFor - 1, p.scheduledFor) === null) return;
    const late = now - p.scheduledFor > LATE_MS;
    const dropped = late ? lastDue(task.schedule, p.since, p.scheduledFor - 1) : null;
    if (dropped !== null) {
      // 更早错过的不补跑，只记最近的一条：每小时的任务停一周会错过一百多次，逐条列出没有意义
      this.record({ taskId, status: 'skipped', reason: 'asleep', scheduledFor: dropped, startedAt: now });
    }
    const run = await this.execute(task, p.scheduledFor);
    if (late && run.status === 'started') this.d.notify(TEXT[this.d.store.getSettings().language].catchUp, task.name);
  }

  private async execute(task: ScheduledTask, scheduledFor?: number): Promise<ScheduledRun> {
    const base = { taskId: task.id, startedAt: this.d.now(), ...(scheduledFor === undefined ? {} : { scheduledFor }) };
    const skip = (reason: string): ScheduledRun => {
      const run = this.record({ ...base, status: 'skipped', reason });
      this.d.onChanged();
      return run;
    };
    if (this.isTaskRunning(task.id)) return skip('previous-running');
    if (task.projectId && !this.d.store.getProject(task.projectId)) return skip('disabled-project');

    this.starting.add(task.id);
    let run: ScheduledRun;
    try {
      const conversationId = await this.d.startRun(task);
      run = this.record({ ...base, status: 'started', conversationId });
    } catch (e) {
      run = this.record({ ...base, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
    } finally {
      this.starting.delete(task.id);
    }
    this.d.store.setScheduledTaskLastRun(task.id, base.startedAt);
    this.d.onChanged();
    return run;
  }

  private record(run: Omit<ScheduledRun, 'id'>): ScheduledRun {
    // 启动过程中任务可能被删掉，历史也就没地方挂了；会话照常保留
    if (!this.d.store.getScheduledTask(run.taskId)) return { ...run, id: newId('srun') };
    return this.d.store.addScheduledRun(run);
  }
}
