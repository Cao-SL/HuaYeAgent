import { describe, expect, it } from 'vitest';
import type { ApprovalRequest } from '@huaye/shared';
import { PendingApprovals } from './pending-approvals';

const request = (id: string): ApprovalRequest => ({
  id,
  runId: 'r',
  conversationId: 'c1',
  callId: `call-${id}`,
  action: { tool: 'bash', kind: 'execute', summary: id },
  reason: '',
});

describe('PendingApprovals', () => {
  it('lists what is still waiting, per conversation', () => {
    const p = new PendingApprovals();
    p.track({ type: 'approval_request', runId: 'r', conversationId: 'c1', request: request('a') });
    p.track({ type: 'approval_request', runId: 'r', conversationId: 'c1', request: request('b') });
    expect(p.of('c2')).toEqual([]);
    p.track({ type: 'approval_resolved', runId: 'r', conversationId: 'c1', requestId: 'a', choice: 'allow_once' });
    expect(p.of('c1').map((r) => r.id)).toEqual(['b']);
  });

  it('forgets everything when the run ends', () => {
    const p = new PendingApprovals();
    p.track({ type: 'approval_request', runId: 'r', conversationId: 'c1', request: request('a') });
    p.track({ type: 'run_end', runId: 'r', conversationId: 'c1', reason: 'cancelled' });
    expect(p.of('c1')).toEqual([]);
  });
});
