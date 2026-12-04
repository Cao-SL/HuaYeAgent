import { describe, expect, it } from 'vitest';
import { newId, type CanonicalMessage } from '@huaye/shared';
import { cumulativeToRequestUsage } from './usage-migration';
import { Store } from './store';

describe('cumulativeToRequestUsage', () => {
  it('diffs within a run and restarts at user messages', () => {
    const out = cumulativeToRequestUsage([
      { role: 'user' },
      { role: 'assistant', usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0 } },
      { role: 'tool' },
      { role: 'assistant', usage: { inputTokens: 130, outputTokens: 25, cacheReadTokens: 90 } },
      { role: 'user' },
      { role: 'assistant', usage: { inputTokens: 40, outputTokens: 4 } },
    ]);
    expect(out).toEqual([
      undefined,
      undefined,
      undefined,
      { inputTokens: 30, outputTokens: 15, cacheReadTokens: 90 },
      undefined,
      undefined,
    ]);
  });

  it('treats a decrease as a new run instead of going negative', () => {
    const out = cumulativeToRequestUsage([
      { role: 'assistant', usage: { inputTokens: 100, outputTokens: 10 } },
      { role: 'assistant', usage: { inputTokens: 50, outputTokens: 20 } },
    ]);
    expect(out).toEqual([undefined, undefined]);
  });
});

describe('Store request-usage migration', () => {
  const msg = (role: CanonicalMessage['role'], usage?: CanonicalMessage['meta']): CanonicalMessage => ({
    id: newId('msg'),
    role,
    content: [{ type: 'text', text: 'x' }],
    createdAt: 1,
    ...(usage ? { meta: usage } : {}),
  });

  it('converts legacy rows once and keeps other meta', () => {
    const s = new Store(':memory:');
    const c = s.createConversation({ title: 't' });
    s.appendMessage(c.id, msg('user'));
    s.appendMessage(c.id, msg('assistant', { model: 'm', usage: { inputTokens: 100, outputTokens: 10 } }));
    s.appendMessage(c.id, msg('tool'));
    s.appendMessage(c.id, msg('assistant', { model: 'm', usage: { inputTokens: 150, outputTokens: 30 } }));
    // 模拟旧版本：清掉标记再跑一次迁移
    s.setKv('migration:requestUsage', false);
    (s as unknown as { migrateRequestUsage(): void }).migrateRequestUsage();
    const usages = s.listMessages(c.id).map((m) => m.meta?.usage);
    expect(usages[3]).toEqual({ inputTokens: 50, outputTokens: 20 });
    expect(s.listMessages(c.id)[3]!.meta?.model).toBe('m');
    // 第二次不会再减
    (s as unknown as { migrateRequestUsage(): void }).migrateRequestUsage();
    expect(s.listMessages(c.id)[3]!.meta?.usage).toEqual({ inputTokens: 50, outputTokens: 20 });
  });
});
