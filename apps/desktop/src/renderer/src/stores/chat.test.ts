import { beforeEach, describe, expect, it, vi } from 'vitest';

const unqueue = vi.fn(async (_cid: string, _id: string) => true);
vi.mock('../lib/api', () => ({ api: { chat: { unqueue: (cid: string, id: string) => unqueue(cid, id) } } }));

const { useChat } = await import('./chat');

const item = (id: string, text = id) => ({ id, text, attachments: [] });

describe('chat store queue', () => {
  beforeEach(() => {
    useChat.setState({ queued: {}, returned: {} });
    unqueue.mockReset().mockResolvedValue(true);
  });

  it('queue_updated drops taken items and moves returned ones aside', () => {
    const s = useChat.getState();
    s.addQueued('c', item('q1'));
    s.addQueued('c', item('q2'));
    s.addQueued('c', item('q3'));
    s.addQueued('c', item('q1'));
    expect(useChat.getState().queued.c?.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);

    s.handle({ type: 'queue_updated', runId: 'r', ids: ['q2', 'q3'], conversationId: 'c' });
    expect(useChat.getState().queued.c?.map((q) => q.id)).toEqual(['q2', 'q3']);

    s.handle({ type: 'queue_updated', runId: 'r', ids: [], returned: ['q2', 'q3'], conversationId: 'c' });
    expect(useChat.getState().queued.c).toEqual([]);
    expect(useChat.getState().takeReturned('c').map((q) => q.text)).toEqual(['q2', 'q3']);
    expect(useChat.getState().takeReturned('c')).toEqual([]);
  });

  it('unqueue keeps the item when the main process already handed it to the model', async () => {
    const s = useChat.getState();
    s.addQueued('c', item('q1', '补充'));
    unqueue.mockResolvedValueOnce(false);
    expect(await s.unqueue('c', 'q1')).toBeNull();
    expect(useChat.getState().queued.c).toHaveLength(1);

    expect(await s.unqueue('c', 'q1')).toMatchObject({ text: '补充' });
    expect(useChat.getState().queued.c).toEqual([]);
    expect(await s.unqueue('c', 'missing')).toBeNull();
    expect(unqueue).toHaveBeenCalledTimes(2);
  });
});
