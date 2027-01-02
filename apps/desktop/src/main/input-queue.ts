import { newId, type RunEndReason } from '@huaye/shared';

export type RunReason = RunEndReason;

export type Queued<T> = T & { id: string };

export type Settlement<T> =
  | { action: 'none' }
  /** 正常答完后才到的排队项：接着开一轮，用最后一条的运行选项 */
  | { action: 'restart'; last: T }
  /** 被停止 / 出错 / 步数用尽 / 回复不完整：退回输入框，不自动发送 */
  | { action: 'return'; items: Array<Queued<T>> };

/**
 * 运行中用户补充的输入，按会话排队。只做簿记，不碰存储和事件，便于单测；
 * 何时取走、如何转成消息由 AgentService 决定。
 */
export class InputQueue<T extends object> {
  private readonly lists = new Map<string, Array<Queued<T>>>();

  constructor(private readonly limit: number) {}

  /** 满了返回 null，由调用方报错 */
  add(conversationId: string, item: T): string | null {
    const list = this.lists.get(conversationId) ?? [];
    if (list.length >= this.limit) return null;
    const id = newId('q');
    list.push({ ...item, id });
    this.lists.set(conversationId, list);
    return id;
  }

  /** 已被取走时返回 false：那条消息已经交给模型，撤回不了 */
  remove(conversationId: string, id: string): boolean {
    const list = this.lists.get(conversationId);
    const idx = list?.findIndex((q) => q.id === id) ?? -1;
    if (!list || idx < 0) return false;
    list.splice(idx, 1);
    if (!list.length) this.lists.delete(conversationId);
    return true;
  }

  items(conversationId: string): ReadonlyArray<Queued<T>> {
    return this.lists.get(conversationId) ?? [];
  }

  size(conversationId: string): number {
    return this.lists.get(conversationId)?.length ?? 0;
  }

  /** 从最早的起取走 count 条，默认全部，保持发送顺序 */
  take(conversationId: string, count = Infinity): Array<Queued<T>> {
    const list = this.lists.get(conversationId) ?? [];
    const taken = list.splice(0, count);
    if (!list.length) this.lists.delete(conversationId);
    return taken;
  }

  /**
   * 运行结束时处理残留。restart 时队列原样保留，由新一轮开跑时取走；
   * 这样新一轮开始前到达的输入也会一起进去，而不是被拆成两轮。
   */
  settle(conversationId: string, reason: RunReason | undefined): Settlement<T> {
    const list = this.lists.get(conversationId);
    if (!list?.length) return { action: 'none' };
    if (reason === 'done') return { action: 'restart', last: list[list.length - 1]! };
    this.lists.delete(conversationId);
    return { action: 'return', items: list };
  }
}
