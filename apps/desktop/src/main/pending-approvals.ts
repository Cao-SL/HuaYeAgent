import type { AgentEvent, ApprovalRequest } from '@huaye/shared';

/**
 * 正在等用户批准的请求。审批只随事件发一次，之后才打开的窗口（或刷新过的窗口）收不到，
 * 不补给它的话，那个窗口里只看到「运行中」，没有地方批准。
 */
export class PendingApprovals {
  private readonly byConversation = new Map<string, ApprovalRequest[]>();

  track(e: AgentEvent & { conversationId: string }): void {
    const cid = e.conversationId;
    const cur = this.byConversation.get(cid) ?? [];
    if (e.type === 'approval_request') this.byConversation.set(cid, [...cur, e.request]);
    else if (e.type === 'approval_resolved') this.byConversation.set(cid, cur.filter((r) => r.id !== e.requestId));
    else if (e.type === 'run_end') this.byConversation.delete(cid);
  }

  of(conversationId: string): ApprovalRequest[] {
    return this.byConversation.get(conversationId) ?? [];
  }
}
