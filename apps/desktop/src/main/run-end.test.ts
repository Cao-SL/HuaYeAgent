import { describe, expect, it } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';
import { placeRunEnd } from './run-end';

const assistant = (meta: CanonicalMessage['meta'] = {}): CanonicalMessage => ({
  id: 'm1',
  role: 'assistant',
  content: [{ type: 'text', text: '好' }],
  createdAt: 1,
  meta,
});

describe('placeRunEnd', () => {
  it('正常结束：写到最后一条助手消息上，保留原有 meta', () => {
    const r = placeRunEnd(assistant({ model: 'x' }), { reason: 'done', steps: 3 });
    expect(r).toEqual({ update: { ...assistant(), meta: { model: 'x', runEnd: { reason: 'done', steps: 3 } } } });
  });

  it('步数上限：提示随 runEnd 写到最后一条助手消息', () => {
    const r = placeRunEnd(assistant(), { reason: 'max_steps', error: '已达到单轮最大步数', steps: 100 });
    expect('update' in r && r.update.meta?.runEnd).toEqual({ reason: 'max_steps', error: '已达到单轮最大步数', steps: 100 });
  });

  it('流里的错误已显示在消息上：只补 runEnd', () => {
    const r = placeRunEnd(assistant({ error: '炸了' }), { reason: 'error', error: '炸了', steps: 1 });
    expect('update' in r).toBe(true);
  });

  it('错误没体现在消息上（压缩等环节抛错）：另起一条带错误的消息', () => {
    const r = placeRunEnd(assistant(), { reason: 'error', error: 'boom', steps: 2 });
    expect('append' in r && r.append.meta).toEqual({ error: 'boom', stopReason: 'error', runEnd: { reason: 'error', error: 'boom', steps: 2 } });
  });

  it('本轮没有助手消息（刚开始就停止）：另起一条只带 runEnd 的空消息', () => {
    const r = placeRunEnd(undefined, { reason: 'cancelled', steps: 1 });
    expect('append' in r && r.append).toMatchObject({ role: 'assistant', content: [], meta: { runEnd: { reason: 'cancelled', steps: 1 } } });
  });
});
