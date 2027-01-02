import {
  LOOP_MAX_AGE_MS,
  WAKEUP_MAX_SECONDS,
  WAKEUP_MIN_SECONDS,
  type LoopChange,
  type LoopEndReason,
  type LoopStartInput,
  type LoopState,
  type RunEndReason,
  type ThinkingEffort,
} from '@huaye/shared';

/** 到点时会话正忙，隔这么久再看一次 */
export const BUSY_RETRY_MS = 5000;
/**
 * 长等待拆成小段，每段醒来重新对时间：有的系统休眠时定时器不走，
 * 一次等到底的话，合盖一小时回来还要再等满剩下的时间
 */
const RECHECK_MS = 30_000;

export interface LoopDeps {
  now(): number;
  /** 替用户在这个会话里发一条消息；round 是第几轮。发不出去时抛错 */
  send(conversationId: string, text: string, round: number, opts: { thinking?: boolean; thinkingEffort?: ThinkingEffort }): Promise<void>;
  /** 会话正在运行（含停在等批准、等回答） */
  isBusy(conversationId: string): boolean;
  /** 会话还在、没有归档 */
  exists(conversationId: string): boolean;
  onChanged(change: LoopChange): void;
}

/** none 没有循环；fixed 间隔由应用控制；replaced 正在跑的这一轮属于已经被换掉的旧循环 */
export type WakeResult = { ok: true; seconds: number; clamped: boolean; nextAt: number } | { ok: false; error: 'none' | 'fixed' | 'replaced' };

interface Loop {
  state: LoopState;
  opts: { thinking?: boolean; thinkingEffort?: ThinkingEffort };
  /** 同一时刻只有一个：等下一轮、等会话空闲，或者盯着正在跑的这一轮 */
  timer?: ReturnType<typeof setTimeout>;
}

/** 写成人能读的间隔。只用整数单位，1 小时 30 分写成 90 分钟 */
function intervalText(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s % 86_400 === 0) return `${s / 86_400} 天`;
  if (s % 3600 === 0) return `${s / 3600} 小时`;
  if (s % 60 === 0) return `${s / 60} 分钟`;
  return `${s} 秒`;
}

/**
 * 会话内循环：到点时替用户把同一句话再发一次。只存在内存里——重启后自动恢复的话，
 * 用户一开应用就会有会话自己运行花 token，而他可能早忘了这件事。
 */
export class LoopService {
  private readonly loops = new Map<string, Loop>();
  /** 循环已经结束、它发起的那一轮还在跑的会话。那一轮里的工具调用不能算到后来新开的循环头上 */
  private readonly orphans = new Set<string>();

  constructor(private readonly d: LoopDeps) {}

  list(): LoopState[] {
    return [...this.loops.values()].map((l) => ({ ...l.state }));
  }

  get(conversationId: string): LoopState | null {
    const l = this.loops.get(conversationId);
    return l ? { ...l.state } : null;
  }

  start({ conversationId, prompt, intervalMs, thinking, thinkingEffort }: LoopStartInput): LoopState {
    const old = this.loops.get(conversationId);
    if (old) this.end(old, 'replaced');
    const now = this.d.now();
    const l: Loop = {
      state: { conversationId, prompt, intervalMs, startedAt: now, rounds: 0, running: false, nextAt: now },
      opts: { thinking, thinkingEffort },
    };
    this.loops.set(conversationId, l);
    this.changed(l);
    this.fire(l);
    return { ...l.state };
  }

  /** 用户停止。正在跑的那一轮照常跑完：要停它有「停止生成」 */
  stop(conversationId: string): void {
    this.endOf(conversationId, 'user');
  }

  /** 会话被删除或归档 */
  remove(conversationId: string): void {
    this.endOf(conversationId, 'removed');
  }

  /** AI 明确结束循环；没有循环时返回 false */
  finish(conversationId: string): boolean {
    // 旧循环的那一轮说「做完了」，指的是旧循环，它已经结束了；不能把用户刚开的新循环关掉
    if (this.orphans.has(conversationId)) return this.loops.has(conversationId);
    return this.endOf(conversationId, 'finished');
  }

  /** AI 说明多久之后回来 */
  wake(conversationId: string, delaySeconds: number, reason: string): WakeResult {
    const l = this.loops.get(conversationId);
    if (!l) return { ok: false, error: 'none' };
    if (this.orphans.has(conversationId)) return { ok: false, error: 'replaced' };
    if (l.state.intervalMs !== null) return { ok: false, error: 'fixed' };
    const seconds = Math.min(WAKEUP_MAX_SECONDS, Math.max(WAKEUP_MIN_SECONDS, delaySeconds));
    const nextAt = this.d.now() + seconds * 1000;
    l.state.nextAt = nextAt;
    l.state.reason = reason;
    // 循环自己的那一轮还没跑完时先记下，等 onRunEnd 再排
    if (!l.state.running) this.arm(l);
    this.changed(l);
    return { ok: true, seconds, clamped: seconds !== delaySeconds, nextAt };
  }

  /** 不等到点，现在就发起下一轮；会话正忙或没有循环时返回 null */
  runNow(conversationId: string): LoopState | null {
    const l = this.loops.get(conversationId);
    if (!l || l.state.running || this.d.isBusy(conversationId)) return null;
    this.fire(l);
    return this.get(conversationId);
  }

  /** 会话里任何一轮结束时都会调用；用户自己发起的那些轮不归循环管 */
  onRunEnd(conversationId: string, reason: RunEndReason): void {
    this.orphans.delete(conversationId);
    const l = this.loops.get(conversationId);
    if (!l?.state.running) return;
    l.state.running = false;
    if (reason === 'cancelled' || reason === 'error') return this.end(l, reason);
    // 固定间隔的总有 nextAt；这里为空说明 AI 没有说多久后回来，也就是不用再看了
    if (l.state.nextAt === null) return this.end(l, 'finished');
    this.arm(l);
    this.changed(l);
  }

  /**
   * 给模型的说明，随每轮的环境信息带上。只有变化时才会重发，
   * 所以不能写第几轮、下次时间这些每轮都变的内容。
   */
  reminder(conversationId: string, toolName: string): string | null {
    const l = this.loops.get(conversationId);
    if (!l) return null;
    const { intervalMs } = l.state;
    if (intervalMs !== null) {
      return (
        `本会话有一个由用户开启的循环：应用每隔 ${intervalText(intervalMs)}会替用户把同一句话再发一次。` +
        '每一轮只做这一轮该做的检查或推进，简短说明有没有变化。下一轮由应用按间隔发起，不用自己安排，也不要在这一轮里等待。' +
        `事情已经做完、不需要再重复时，调用 ${toolName} 并传 stop: true 结束循环。`
      );
    }
    return (
      '本会话有一个由用户开启的循环：应用会替用户把同一句话再发一次，间隔由你决定。' +
      '每一轮只做这一轮该做的检查或推进，简短说明有没有变化。' +
      `做完后如果还需要回来检查，在这一轮结束前调用 ${toolName}，说明多少秒之后回来（${WAKEUP_MIN_SECONDS} 到 ${WAKEUP_MAX_SECONDS}）和在等什么；不调用就表示循环结束。` +
      '事情做完就直接结束，不要为了保持循环而安排回来。用户中途另外发来的消息照常处理，已经安排好的下一轮不受影响。'
    );
  }

  /** 应用退出：之后不再发起新的一轮，也不再通知界面 */
  dispose(): void {
    for (const l of this.loops.values()) clearTimeout(l.timer);
    this.loops.clear();
    this.orphans.clear();
  }

  // ───────────── 内部 ─────────────

  private changed(l: Loop): void {
    this.d.onChanged({ conversationId: l.state.conversationId, state: { ...l.state } });
  }

  private isCurrent(l: Loop): boolean {
    return this.loops.get(l.state.conversationId) === l;
  }

  private endOf(conversationId: string, ended: LoopEndReason): boolean {
    const l = this.loops.get(conversationId);
    if (l) this.end(l, ended);
    return !!l;
  }

  private end(l: Loop, ended: LoopEndReason): void {
    const { conversationId, running } = l.state;
    clearTimeout(l.timer);
    this.loops.delete(conversationId);
    if (running) this.orphans.add(conversationId);
    this.d.onChanged({ conversationId, state: null, ended });
  }

  private setTimer(l: Loop, fn: () => void, ms: number): void {
    clearTimeout(l.timer);
    l.timer = setTimeout(fn, ms);
  }

  /**
   * 按 nextAt 排下一轮。已经过点的也经过一次定时器：run_end 广播时对话服务还没把这一轮
   * 从运行列表里去掉，当场发起会被当成「正忙」，白等几秒。
   */
  private arm(l: Loop): void {
    const wait = Math.max(0, (l.state.nextAt ?? 0) - this.d.now());
    this.setTimer(l, () => (this.d.now() < (l.state.nextAt ?? 0) ? this.arm(l) : this.fire(l)), Math.min(wait, RECHECK_MS));
  }

  private fire(l: Loop): void {
    const { state } = l;
    const cid = state.conversationId;
    clearTimeout(l.timer);
    const now = this.d.now();
    if (!this.d.exists(cid)) return this.end(l, 'removed');
    if (now - state.startedAt >= LOOP_MAX_AGE_MS) return this.end(l, 'expired');
    if (this.d.isBusy(cid)) return this.setTimer(l, () => this.fire(l), BUSY_RETRY_MS);
    // 会话空闲，说明旧循环的那一轮早已结束
    this.orphans.delete(cid);
    state.rounds += 1;
    state.running = true;
    if (state.intervalMs === null) {
      state.nextAt = null;
      delete state.reason;
    } else {
      state.nextAt = now + state.intervalMs;
    }
    this.changed(l);
    void this.send(l, state.rounds);
  }

  private async send(l: Loop, round: number): Promise<void> {
    const { conversationId, prompt } = l.state;
    try {
      await this.d.send(conversationId, prompt, round, l.opts);
    } catch (e) {
      console.error('[loops] send failed', e);
      // 等待期间循环可能已经被停止或换掉
      if (!this.isCurrent(l)) return void this.orphans.delete(conversationId);
      l.state.running = false;
      return this.end(l, 'error');
    }
    if (this.isCurrent(l) && l.state.running && l.state.rounds === round) this.watch(l);
  }

  /**
   * 对话服务在准备阶段（建目录、检测 CLI 等）抛错时没有 run_end，循环会一直停在「运行中」。
   * run_end 总在会话变为空闲之前到，所以空闲了还没收到，就是这种情况，按出错处理。
   */
  private watch(l: Loop): void {
    this.setTimer(
      l,
      () => {
        if (this.d.isBusy(l.state.conversationId)) return this.watch(l);
        l.state.running = false;
        this.end(l, 'error');
      },
      RECHECK_MS,
    );
  }
}
