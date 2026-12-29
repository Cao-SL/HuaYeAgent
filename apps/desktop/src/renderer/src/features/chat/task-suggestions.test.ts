import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRecord, ProjectRecord, TaskSuggestionBlock } from '@huaye/shared';
import type { SendInput, SendResult } from '../../../../shared/api';

const kv = new Map<string, unknown>();
const create = vi.fn(async (input: Partial<ConversationRecord>) => conv('new', input));
const send = vi.fn(async (i: SendInput): Promise<SendResult> => ({ conversationId: i.conversationId, runId: 'r' }));
const remove = vi.fn(async (_id: string) => 'undo');
vi.mock('../../lib/api', () => ({
  onEvent: () => () => undefined,
  api: {
    settings: { getKv: async (k: string) => kv.get(k) ?? null, setKv: async (k: string, v: unknown) => void kv.set(k, v) },
    conversations: { create: (i: Partial<ConversationRecord>) => create(i), delete: (id: string) => remove(id) },
    chat: { send: (i: SendInput) => send(i) },
  },
}));

const { useApp } = await import('../../stores/app');
const { useChat } = await import('../../stores/chat');
const { doHere, startInNewSession, suggestionKey, useTaskSuggestions } = await import('./task-suggestions');

function conv(id: string, p: Partial<ConversationRecord> = {}): ConversationRecord {
  return { id, title: id, mode: 'ask', pinned: false, unread: false, createdAt: 0, updatedAt: 0, ...p };
}
const project = (id: string, parentId?: string) => ({ id, name: id, ...(parentId ? { parentId } : {}) }) as ProjectRecord;
const block: TaskSuggestionBlock = { type: 'task_suggestion', title: '修 README', prompt: '修正安装步骤' };

describe('task suggestions', () => {
  beforeEach(() => {
    kv.clear();
    create.mockClear();
    send.mockClear();
    remove.mockClear();
    useApp.setState({ conversations: [], projects: [project('p'), project('copy', 'p')], activeId: 'a' });
    useChat.setState({ queued: {} });
    useTaskSuggestions.setState({ outcomes: {} });
  });

  it('starts in the parent project with the same model and mode, without leaving the session', async () => {
    const id = await startInNewSession(conv('a', { projectId: 'copy', providerId: 'x', model: 'm', mode: 'auto' }), block);
    expect(id).toBe('new');
    expect(create).toHaveBeenCalledWith({ title: '修 README', projectId: 'p', providerId: 'x', model: 'm', mode: 'auto' });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'new', text: '修正安装步骤' }));
    expect(useApp.getState().activeId).toBe('a');
    expect(useApp.getState().conversations.map((c) => c.id)).toEqual(['new']);
  });

  it('leaves defaults to the main process when the session has no model, and cleans up when sending fails', async () => {
    send.mockRejectedValueOnce(new Error('失败'));
    await expect(startInNewSession(conv('a'), block)).rejects.toThrow('失败');
    expect(create).toHaveBeenCalledWith({ title: '修 README', mode: 'ask' });
    expect(remove).toHaveBeenCalledWith('new');
    expect(useApp.getState().conversations).toEqual([]);
  });

  it('shows the message in the queue when the current session is running', async () => {
    await doHere('a', block);
    expect(useChat.getState().queued.a).toBeUndefined();
    send.mockResolvedValueOnce({ conversationId: 'a', runId: 'r', queuedId: 'q1' });
    await doHere('a', block);
    expect(useChat.getState().queued.a).toEqual([{ id: 'q1', text: '修正安装步骤', attachments: [] }]);
  });

  it('remembers outcomes per session and content, and can restore a dismissed one', () => {
    const key = suggestionKey('a', block);
    expect(suggestionKey('b', block)).not.toBe(key);
    expect(suggestionKey('a', { ...block, prompt: '别的' })).not.toBe(key);
    const s = useTaskSuggestions.getState();
    s.setOutcome(key, { kind: 'dismissed' });
    expect(kv.get('ui.taskSuggestions')).toEqual({ [key]: { kind: 'dismissed' } });
    s.setOutcome(key, null);
    expect(kv.get('ui.taskSuggestions')).toEqual({});
  });

  it('drops stored entries it does not recognise', async () => {
    kv.set('ui.taskSuggestions', { a: { kind: 'started', conversationId: 'n' }, b: { kind: 'started' }, c: { kind: 'later' }, d: 1, e: { kind: 'here' } });
    await useTaskSuggestions.getState().load();
    expect(useTaskSuggestions.getState()).toMatchObject({ loaded: true, outcomes: { a: { kind: 'started', conversationId: 'n' }, e: { kind: 'here' } } });
    expect(Object.keys(useTaskSuggestions.getState().outcomes)).toEqual(['a', 'e']);
  });
});
