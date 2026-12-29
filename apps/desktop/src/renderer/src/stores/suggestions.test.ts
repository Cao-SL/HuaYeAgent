import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '@huaye/shared';

const suggestNext = vi.fn(async (_cid: string): Promise<string | null> => null);
vi.mock('../lib/api', () => ({ api: { chat: { suggestNext: (cid: string) => suggestNext(cid) } } }));

const { handleSuggestionEvent, shouldSuggest, useSuggestions } = await import('./suggestions');

const end = (reason: 'done' | 'cancelled' | 'error' | 'max_steps' | 'incomplete'): AgentEvent => ({ type: 'run_end', runId: 'r', reason });
const ok = { enabled: true, queued: 0, composerEmpty: true };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('shouldSuggest', () => {
  it('只在一轮正常结束时', () => {
    expect(shouldSuggest(end('done'), ok)).toBe(true);
    for (const r of ['cancelled', 'error', 'max_steps', 'incomplete'] as const) expect(shouldSuggest(end(r), ok)).toBe(false);
    expect(shouldSuggest({ type: 'run_start', runId: 'r', conversationId: 'c' }, ok)).toBe(false);
  });

  it('关闭设置、有排队、输入框有内容时不请求', () => {
    expect(shouldSuggest(end('done'), { ...ok, enabled: false })).toBe(false);
    expect(shouldSuggest(end('done'), { ...ok, queued: 1 })).toBe(false);
    expect(shouldSuggest(end('done'), { ...ok, composerEmpty: false })).toBe(false);
  });
});

describe('suggestions store', () => {
  let empty = true;
  let unwatch: () => void;
  const current = () => useSuggestions.getState().suggestions.c;

  beforeEach(() => {
    unwatch?.();
    empty = true;
    suggestNext.mockReset().mockResolvedValue('跑一下测试');
    unwatch = useSuggestions.getState().watch('c', () => empty);
  });

  it('正常结束后给出建议，新一轮开始时去掉', async () => {
    handleSuggestionEvent({ type: 'run_end', runId: 'r', reason: 'done', conversationId: 'c' });
    await flush();
    expect(current()).toBe('跑一下测试');
    handleSuggestionEvent({ type: 'run_start', runId: 'r2', conversationId: 'c' });
    expect(current()).toBeUndefined();
  });

  it('没有输入框显示着的会话不请求', () => {
    handleSuggestionEvent({ type: 'run_end', runId: 'r', reason: 'done', conversationId: 'background' });
    expect(suggestNext).not.toHaveBeenCalled();
  });

  it('等结果期间开始打字、清除或切走时，结果作废', async () => {
    const { request, clear } = useSuggestions.getState();
    request('c');
    empty = false;
    await flush();
    expect(current()).toBeUndefined();

    empty = true;
    request('c');
    clear('c');
    await flush();
    expect(current()).toBeUndefined();

    request('c');
    unwatch();
    await flush();
    expect(current()).toBeUndefined();
  });

  it('请求失败时什么都不显示', async () => {
    suggestNext.mockRejectedValueOnce(new Error('x'));
    useSuggestions.getState().request('c');
    await flush();
    expect(current()).toBeUndefined();
  });
});
