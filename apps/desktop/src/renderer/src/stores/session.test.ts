import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';

const goal = vi.fn<(cid: string) => Promise<string | null>>();
const contextStart = vi.fn<(cid: string) => Promise<string | null>>();
vi.mock('../lib/api', () => ({
  api: { conversations: { goal: (cid: string) => goal(cid), contextStart: (cid: string) => contextStart(cid) } },
}));

const { useSession } = await import('./session');
const { useChat } = await import('./chat');

const reply: CanonicalMessage = {
  id: 'm2',
  role: 'assistant',
  content: [],
  createdAt: 0,
  meta: { usage: { inputTokens: 900, outputTokens: 100 } },
};

describe('session store：别的窗口改了目标或 /clear 起点', () => {
  beforeEach(() => {
    goal.mockReset().mockResolvedValue(null);
    contextStart.mockReset().mockResolvedValue(null);
    useSession.setState({ goals: {}, starts: {}, estimates: {} });
    useChat.setState({ messages: { c: [reply] } });
  });

  it('读过的会话更新为新的目标，清除也同步', async () => {
    useSession.setState({ goals: { c: null }, starts: { c: null } });
    goal.mockResolvedValueOnce('新目标');
    await useSession.getState().sync('c');
    expect(useSession.getState().goals.c).toBe('新目标');
    await useSession.getState().sync('c');
    expect(useSession.getState().goals.c).toBeNull();
  });

  it('没读过的会话不去读取', async () => {
    await useSession.getState().sync('c');
    expect(goal).not.toHaveBeenCalled();
    expect(useSession.getState().goals.c).toBeUndefined();
  });

  it('/clear 后起点和用量估算一起变，撤销后一起恢复', async () => {
    useSession.setState({ goals: { c: null }, starts: { c: null } });
    contextStart.mockResolvedValueOnce('m2');
    await useSession.getState().sync('c');
    expect(useSession.getState().starts.c).toBe('m2');
    expect(useSession.getState().estimates.c).toEqual({ afterId: 'm2', tokens: 1000 });
    await useSession.getState().sync('c');
    expect(useSession.getState().starts.c).toBeNull();
    expect(useSession.getState().estimates.c).toBeUndefined();
  });

  it('只改了目标时，不动 /compact 留下的用量估算', async () => {
    const estimate = { afterId: 'm2', tokens: 300 };
    useSession.setState({ goals: { c: null }, starts: { c: 'm1' }, estimates: { c: estimate } });
    goal.mockResolvedValueOnce('新目标');
    contextStart.mockResolvedValueOnce('m1');
    await useSession.getState().sync('c');
    expect(useSession.getState().estimates.c).toEqual(estimate);
  });
});
