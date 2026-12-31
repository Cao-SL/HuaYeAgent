import type { SandboxExecutor } from '@huaye/shared';
import type { BackgroundTaskInfo } from '../shared/api';

export const MAX_RUNNING = 8;
export const MAX_ENDED = 20;
/** 每个任务保留的最近输出（字符） */
export const BUFFER_CHARS = 200_000;
/** 超出这么多才裁一次：每来一小段输出就整块复制缓冲，输出很快时太费 */
const TRIM_SLACK = 50_000;
const TAIL_CHARS = 4000;
const MAX_RUN_MS = 6 * 3_600_000;

type Status = BackgroundTaskInfo['status'];

export interface StartInput {
  conversationId: string;
  command: string;
  description?: string;
  exec: SandboxExecutor;
  cwd: string;
}

export interface ReadResult {
  output: string;
  /** 有没读过的输出已被缓冲丢弃 */
  dropped: boolean;
  /** 下次从这里接着读 */
  next: number;
  task: BackgroundTaskInfo;
}

interface Task {
  id: string;
  conversationId: string;
  command: string;
  description?: string;
  status: Status;
  exitCode?: number | null;
  startedAt: number;
  endedAt?: number;
  buffer: string;
  /** buffer 开头在完整输出中的位置 */
  offset: number;
  /** 模型已读到的位置（完整输出中的） */
  cursor: number;
  /** 模型已经知道它结束了 */
  endSeen: boolean;
  /** 两路输出各自可能在转义序列中间断开，剩下的半截等下一块 */
  pending: { stdout: string; stderr: string };
  ctrl: AbortController;
  killing: boolean;
  /** 输出增长或结束时唤醒等待者 */
  wake: Set<() => void>;
  done: Promise<void>;
}

/* eslint-disable no-control-regex -- 需要匹配 ANSI 转义序列 */
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][0-9A-Za-z]|[0-9=>@-Z\\^_a-z])/g;
const PARTIAL = /(?:\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[()])?|\r)$/;
/* eslint-enable no-control-regex */
/** 半截转义序列不会这么长；超过说明不是，不能一直扣着不显示 */
const MAX_PENDING = 4096;

const end = (t: Task): number => t.offset + t.buffer.length;

function info(t: Task): BackgroundTaskInfo {
  return {
    id: t.id,
    conversationId: t.conversationId,
    command: t.command,
    ...(t.description ? { description: t.description } : {}),
    status: t.status,
    ...(t.exitCode !== undefined ? { exitCode: t.exitCode } : {}),
    startedAt: t.startedAt,
    ...(t.endedAt !== undefined ? { endedAt: t.endedAt } : {}),
    tail: t.buffer.slice(-TAIL_CHARS),
  };
}

export function statusText(t: Pick<BackgroundTaskInfo, 'status' | 'exitCode'>): string {
  switch (t.status) {
    case 'running':
      return '正在运行';
    case 'exited':
      return `已结束，退出码 ${t.exitCode ?? 0}`;
    case 'failed':
      return `已失败，退出码 ${t.exitCode ?? '未知'}`;
    case 'killed':
      return '已被停止';
    case 'timed-out':
      return '运行超过时限，已终止';
  }
}

/**
 * AI 放到后台运行的命令。不属于某一轮运行：一轮结束、被停止后命令继续跑，
 * 直到自己结束、被停止、会话被删除或应用退出。只存在内存里，重启应用后清空。
 */
export class BackgroundTasks {
  private readonly tasks = new Map<string, Map<string, Task>>();
  /** 与 tasks 分开：会话删除后又撤销时，编号不能从头再来，历史里的 bg_1 会指到别的命令上 */
  private readonly seq = new Map<string, number>();

  /** @param onChanged 有命令开始或结束 */
  constructor(private readonly onChanged: (conversationId: string) => void = () => undefined) {}

  start(input: StartInput): BackgroundTaskInfo {
    const { conversationId: cid, command, description } = input;
    const running = this.of(cid).filter((t) => t.status === 'running');
    if (running.length >= MAX_RUNNING) {
      throw new Error(`后台命令最多同时运行 ${MAX_RUNNING} 个，请先停掉不需要的：${running.map((t) => t.id).join('、')}。`);
    }
    const n = (this.seq.get(cid) ?? 0) + 1;
    this.seq.set(cid, n);
    const task: Task = {
      id: `bg_${n}`,
      conversationId: cid,
      command,
      ...(description ? { description } : {}),
      status: 'running',
      startedAt: Date.now(),
      buffer: '',
      offset: 0,
      cursor: 0,
      endSeen: false,
      pending: { stdout: '', stderr: '' },
      ctrl: new AbortController(),
      killing: false,
      wake: new Set(),
      done: Promise.resolve(),
    };
    const group = this.tasks.get(cid) ?? new Map<string, Task>();
    group.set(task.id, task);
    this.tasks.set(cid, group);
    task.done = this.run(task, input);
    this.onChanged(cid);
    return info(task);
  }

  get(conversationId: string, id: string): BackgroundTaskInfo | null {
    const t = this.find(conversationId, id);
    return t ? info(t) : null;
  }

  /** 按开始时间排列；不给会话时列出全部 */
  list(conversationId?: string): BackgroundTaskInfo[] {
    return this.of(conversationId).map(info);
  }

  /** 给模型读：从上次读到的地方（或 since）往后，并记下读到了哪里。没有这个任务时返回 null */
  read(conversationId: string, id: string, opts: { since?: number } = {}): ReadResult | null {
    const t = this.find(conversationId, id);
    if (!t) return null;
    const from = opts.since ?? t.cursor;
    t.cursor = end(t);
    if (t.status !== 'running') t.endSeen = true;
    return { output: t.buffer.slice(Math.max(0, from - t.offset)), dropped: from < t.offset, next: t.cursor, task: info(t) };
  }

  /** 缓冲里的全部输出，给界面用，不影响模型读到哪里 */
  output(conversationId: string, id: string): string {
    return this.find(conversationId, id)?.buffer ?? '';
  }

  /** 等到任务结束、超时或取消；output 为 true 时有未读输出也返回 */
  wait(conversationId: string, id: string, opts: { ms: number; signal?: AbortSignal; output?: boolean }): Promise<void> {
    const t = this.find(conversationId, id);
    const ready = (): boolean => !t || t.status !== 'running' || (!!opts.output && end(t) > t.cursor);
    if (!t || ready() || opts.signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        t.wake.delete(check);
        opts.signal?.removeEventListener('abort', finish);
        resolve();
      };
      const check = (): void => {
        if (ready()) finish();
      };
      const timer = setTimeout(finish, opts.ms);
      t.wake.add(check);
      opts.signal?.addEventListener('abort', finish, { once: true });
    });
  }

  /** 结束整个进程树，等它真正结束后返回。已经结束或不存在时什么也不做 */
  async kill(conversationId: string, id: string): Promise<void> {
    const t = this.find(conversationId, id);
    if (t) await this.stop(t);
  }

  async stopAll(conversationId?: string): Promise<void> {
    await Promise.all(this.of(conversationId).map((t) => this.stop(t)));
  }

  /** 会话被删除：停掉它的命令，并丢掉记录 */
  async forget(conversationId: string): Promise<void> {
    const stopped = this.stopAll(conversationId);
    this.tasks.delete(conversationId);
    await stopped;
  }

  /**
   * 一轮开始时告诉模型哪些命令还在后台跑、哪些结束了它还不知道；没有则返回 null。
   * 不写运行了多久：状态不变时文本也不变，注入方才能靠对比避免重复提醒。
   */
  reminderFor(conversationId: string): string | null {
    const lines = this.of(conversationId)
      .filter((t) => t.status === 'running' || !t.endSeen)
      .map((t) => {
        const flat = t.command.replace(/\s+/g, ' ').trim();
        return `- ${t.id}（${flat.length > 100 ? `${flat.slice(0, 100)}…` : flat}）：${statusText(t)}`;
      });
    if (!lines.length) return null;
    return `本会话在后台运行的命令：\n${lines.join('\n')}\n用 shell_output 查看输出，用 shell_kill 停止。`;
  }

  private of(conversationId?: string): Task[] {
    if (conversationId !== undefined) return [...(this.tasks.get(conversationId)?.values() ?? [])];
    return [...this.tasks.values()].flatMap((g) => [...g.values()]);
  }

  private find(conversationId: string, id: string): Task | undefined {
    return this.tasks.get(conversationId)?.get(id);
  }

  private stop(t: Task): Promise<void> {
    if (t.status === 'running' && !t.killing) {
      t.killing = true;
      t.ctrl.abort();
    }
    return t.done;
  }

  private async run(t: Task, { exec, cwd }: StartInput): Promise<void> {
    let status: Status = 'failed';
    let exitCode: number | null = null;
    try {
      // 执行器到达输出上限后会丢掉后面的内容；后台命令要的是最近的输出，由这里的缓冲负责取舍
      const opts = { cwd, timeoutMs: MAX_RUN_MS, network: true, maxOutputBytes: Number.MAX_SAFE_INTEGER };
      for await (const ev of exec.run(t.command, opts, t.ctrl.signal)) {
        if (ev.type !== 'exit') {
          this.append(t, ev.type, ev.data);
          continue;
        }
        exitCode = ev.code;
        // 停止的同时它可能刚好自己结束了，有退出码就以退出码为准
        if (ev.timedOut) status = 'timed-out';
        else if (t.killing && ev.code === null) status = 'killed';
        else status = ev.code === 0 ? 'exited' : 'failed';
      }
    } catch (e) {
      if (t.killing) status = 'killed';
      this.append(t, 'stderr', `${e instanceof Error ? e.message : String(e)}\n`);
    }
    t.status = status;
    t.exitCode = exitCode;
    t.endedAt = Date.now();
    this.prune(t.conversationId);
    this.wake(t);
    this.onChanged(t.conversationId);
  }

  private append(t: Task, stream: 'stdout' | 'stderr', data: string): void {
    let text = t.pending[stream] + data;
    const partial = PARTIAL.exec(text);
    t.pending[stream] = partial && partial[0].length <= MAX_PENDING ? partial[0] : '';
    if (t.pending[stream]) text = text.slice(0, partial!.index);
    text = text.replace(ANSI, '').replace(/\r\n/g, '\n');
    if (!text) return;
    t.buffer += text;
    if (t.buffer.length > BUFFER_CHARS + TRIM_SLACK) {
      const cut = t.buffer.length - BUFFER_CHARS;
      t.buffer = t.buffer.slice(cut);
      t.offset += cut;
    }
    this.wake(t);
  }

  private wake(t: Task): void {
    for (const f of [...t.wake]) f();
  }

  private prune(conversationId: string): void {
    const ended = this.of(conversationId)
      .filter((t) => t.status !== 'running')
      .sort((a, b) => a.endedAt! - b.endedAt!);
    for (const t of ended.slice(0, -MAX_ENDED)) this.tasks.get(conversationId)?.delete(t.id);
  }
}
