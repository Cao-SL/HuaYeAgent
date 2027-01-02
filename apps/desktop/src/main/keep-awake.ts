import type { AgentEvent } from '@huaye/shared';

/** 系统的「别自动睡眠」开关。和 Electron 的 powerSaveBlocker 对应，测试里用替身 */
export interface SleepBlocker {
  start(): number;
  stop(id: number): void;
}

export interface KeepAwakeDeps {
  blocker: SleepBlocker;
  /** 用户有没有开着这项设置 */
  enabled(): boolean;
  /** 这个会话是不是停下来在等用户（等批准、等回答）：人不来就不会有进展，没必要让电脑一直醒着 */
  waitingForUser(conversationId: string): boolean;
}

/** 这些事件之后「在运行」或「在等用户」可能变了。流式输出的事件不在里面：每秒几十条，没必要每条都查一遍 */
const RELEVANT = new Set<AgentEvent['type']>(['run_start', 'run_end', 'approval_request', 'approval_resolved', 'tool_result', 'message_end']);

/**
 * 有任务在跑时不让电脑因为没人操作而自动睡眠：人走开了，睡眠会把跑到一半的任务断掉。
 * 只拦自动睡眠，屏幕照常可以关；合上盖子、手动睡眠拦不住。
 */
export class KeepAwake {
  private readonly running = new Set<string>();
  private blockId: number | null = null;

  constructor(private readonly d: KeepAwakeDeps) {}

  track(e: AgentEvent & { conversationId: string }): void {
    if (!RELEVANT.has(e.type)) return;
    if (e.type === 'run_start') this.running.add(e.conversationId);
    else if (e.type === 'run_end') this.running.delete(e.conversationId);
    this.refresh();
  }

  /** 重新判断该不该拦。运行事件之外的变化（设置改了、提问开始等用户）由外面调 */
  refresh(): void {
    const want = this.d.enabled() && [...this.running].some((cid) => !this.d.waitingForUser(cid));
    if (want && this.blockId === null) this.blockId = this.d.blocker.start();
    else if (!want && this.blockId !== null) {
      this.d.blocker.stop(this.blockId);
      this.blockId = null;
    }
  }

  /** 现在是不是拦着 */
  active(): boolean {
    return this.blockId !== null;
  }

  /** 退出应用时放开 */
  dispose(): void {
    this.running.clear();
    this.refresh();
  }
}
