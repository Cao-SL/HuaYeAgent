import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest, CanonicalMessage, ContentBlock } from '@huaye/shared';
import type { BackgroundTaskInfo } from '../../../shared/api';

const list = vi.fn<(cid: string) => Promise<BackgroundTaskInfo[]>>();
vi.mock('../lib/api', () => ({ api: { tasks: { list: (cid: string) => list(cid) } }, onEvent: () => () => undefined }));

const { runningSubagents, useTasks } = await import('./tasks');

const info = (id: string): BackgroundTaskInfo => ({ id, conversationId: 'c', command: 'x', status: 'running', startedAt: 0, tail: '' });

describe('tasks store', () => {
  beforeEach(() => {
    useTasks.setState({ tasks: {}, failed: {} });
    list.mockReset();
  });

  it('merges refreshes requested while one is in flight into a single follow-up', async () => {
    let release = (_: BackgroundTaskInfo[]): void => undefined;
    list.mockImplementationOnce(() => new Promise((r) => (release = r))).mockResolvedValue([info('bg_2')]);
    const { refresh } = useTasks.getState();
    const all = Promise.all([refresh('c'), refresh('c'), refresh('c')]);
    release([info('bg_1')]);
    await all;
    expect(list).toHaveBeenCalledTimes(2);
    expect(useTasks.getState().tasks.c?.map((t) => t.id)).toEqual(['bg_2']);
  });

  it('从没读到过时标记为失败，而不是当成没有任务；读到后清除', async () => {
    list.mockRejectedValueOnce(new Error('x'));
    await useTasks.getState().refresh('c');
    expect(useTasks.getState().tasks.c).toBeUndefined();
    expect(useTasks.getState().failed.c).toBe(true);
    list.mockResolvedValueOnce([]);
    await useTasks.getState().refresh('c');
    expect(useTasks.getState().tasks.c).toEqual([]);
    expect(useTasks.getState().failed.c).toBeUndefined();
  });

  it('读到过之后的失败不影响已有内容，也不标记失败', async () => {
    list.mockResolvedValueOnce([info('bg_1')]);
    await useTasks.getState().refresh('c');
    list.mockRejectedValueOnce(new Error('x'));
    await useTasks.getState().refresh('c');
    expect(useTasks.getState().tasks.c).toHaveLength(1);
    expect(useTasks.getState().failed.c).toBeUndefined();
  });
});

describe('runningSubagents', () => {
  const msg = (role: CanonicalMessage['role'], content: ContentBlock[], createdAt = 100): CanonicalMessage => ({ id: `${role}${createdAt}`, role, content, createdAt });
  const call = (id: string, name = 'task'): ContentBlock => ({ type: 'tool_call', id, name, input: { description: `做${id}` } });
  const done = (callId: string): ContentBlock => ({ type: 'tool_result', callId, name: 'task', content: [] });
  const none = { running: {}, approvals: [], durations: {} };

  it('lists unfinished task calls of the current turn in order, including CLI names', () => {
    const messages = [
      msg('user', [{ type: 'text', text: '旧' }]),
      msg('assistant', [call('interrupted')]),
      msg('user', [{ type: 'text', text: '新' }]),
      msg('assistant', [call('a'), call('b')]),
      msg('tool', [done('a'), done('b')]),
      msg('assistant', [call('c'), call('d', 'Agent'), call('e', 'shell'), call('f'), call('g')], 200),
    ];
    const approvals = [{ callId: 'f' } as ApprovalRequest];
    expect(runningSubagents({ messages, running: { c: 150 }, approvals, durations: { g: 5 } })).toEqual([
      { callId: 'c', description: '做c', startedAt: 150 },
      { callId: 'd', description: '做d', startedAt: 200 },
    ]);
  });

  it('is empty without messages', () => {
    expect(runningSubagents({ messages: [], ...none })).toEqual([]);
  });
});
