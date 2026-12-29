import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SideAskInput } from '../../../shared/api';

const ask = vi.fn(async (_input: SideAskInput) => undefined);
const cancel = vi.fn(async (_id: string) => undefined);
vi.mock('../lib/api', () => ({ api: { side: { ask: (i: SideAskInput) => ask(i), cancel: (id: string) => cancel(id) } } }));

const { sideHistory, useSideChat } = await import('./side-chat');

const turns = (cid = 'c') => useSideChat.getState().threads[cid] ?? [];

describe('side chat store', () => {
  beforeEach(() => {
    useSideChat.setState({ threads: {}, drafts: {} });
    ask.mockReset().mockResolvedValue(undefined);
    cancel.mockClear();
  });

  it('按会话存放，流式拼接；回答没结束时不受理新问题', () => {
    const s = useSideChat.getState();
    expect(s.ask('c', ' 为什么？ ')).toBe(true);
    const id = turns()[0]!.id;
    expect(s.ask('c', '再问')).toBe(false);
    expect(s.ask('other', '别的会话不受影响')).toBe(true);
    s.handle({ requestId: id, type: 'delta', text: '因' });
    s.handle({ requestId: id, type: 'delta', text: '为' });
    s.handle({ requestId: id, type: 'done' });
    expect(turns()).toEqual([{ id, question: '为什么？', answer: '因为', status: 'done' }]);
    expect(s.ask('c', '再问')).toBe(true);
    expect(ask.mock.lastCall![0].history).toEqual([{ role: 'user', text: '为什么？' }, { role: 'assistant', text: '因为' }]);
  });

  it('停止后保留已有部分，忽略迟到的事件', () => {
    const s = useSideChat.getState();
    s.ask('c', 'q');
    const id = turns()[0]!.id;
    s.handle({ requestId: id, type: 'delta', text: '一半' });
    s.stop('c');
    s.handle({ requestId: id, type: 'delta', text: '多余' });
    s.handle({ requestId: id, type: 'done' });
    expect(cancel).toHaveBeenCalledWith(id);
    expect(turns()[0]).toMatchObject({ answer: '一半', status: 'stopped' });
  });

  it('出错后可以在原位重试', async () => {
    ask.mockRejectedValueOnce(new Error('断网'));
    const s = useSideChat.getState();
    s.ask('c', 'q');
    await vi.waitFor(() => expect(turns()[0]).toMatchObject({ status: 'error', error: '断网' }));
    const old = turns()[0]!.id;
    expect(s.retry('c', old)).toBe(true);
    expect(turns()).toHaveLength(1);
    expect(turns()[0]).toMatchObject({ question: 'q', status: 'streaming' });
    expect(turns()[0]!.id).not.toBe(old);
  });

  it('清空可以撤销', () => {
    const s = useSideChat.getState();
    s.ask('c', 'q');
    const removed = s.clear('c');
    expect(turns()).toEqual([]);
    s.restore('c', removed);
    expect(turns()).toHaveLength(1);
    expect(turns()[0]!.status).toBe('stopped');
  });

  it('带回去的历史最多 10 轮，跳过出错和空的', () => {
    const list = Array.from({ length: 12 }, (_, i) => ({ id: `${i}`, question: `q${i}`, answer: `a${i}`, status: 'done' as const }));
    const h = sideHistory([...list, { id: 'e', question: 'x', answer: '半', status: 'error' }, { id: 'n', question: 'y', answer: ' ', status: 'done' }]);
    expect(h).toHaveLength(20);
    expect(h[0]).toEqual({ role: 'user', text: 'q2' });
    expect(h.at(-1)).toEqual({ role: 'assistant', text: 'a11' });
  });
});
