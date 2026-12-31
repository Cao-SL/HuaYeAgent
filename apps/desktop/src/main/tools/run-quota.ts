/**
 * 限制一个工具在同一轮运行里能用几次。按会话只记最近一轮：
 * 同一会话同时只有一轮在跑，换了 runId 旧计数就没用了，不必另外清理。
 */
export class RunQuota {
  private readonly used = new Map<string, { runId: string; count: number }>();

  constructor(private readonly max: number) {}

  /** 占用一次；用完了返回 false */
  take(conversationId: string, runId: string): boolean {
    const cur = this.used.get(conversationId);
    const count = cur?.runId === runId ? cur.count : 0;
    if (count >= this.max) return false;
    this.used.set(conversationId, { runId, count: count + 1 });
    return true;
  }

  /** 占用之后没做成，退回这一次 */
  refund(conversationId: string, runId: string): void {
    const cur = this.used.get(conversationId);
    if (cur?.runId === runId && cur.count > 0) cur.count--;
  }
}
