import type { CanonicalMessage } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { contextTone, currentContextTokens, usageTokens } from './context-usage';

const msg = (role: CanonicalMessage['role'], usage?: CanonicalMessage['meta']): CanonicalMessage => ({
  id: Math.random().toString(36),
  role,
  createdAt: 0,
  content: [{ type: 'text', text: 'x' }],
  meta: usage,
});

describe('context usage', () => {
  it('counts cache reads/writes and output as part of the context', () => {
    expect(
      usageTokens({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 50 }),
    ).toBe(1170);
  });

  it('uses the latest assistant usage, or live usage while running', () => {
    const messages = [
      msg('user'),
      msg('assistant', { usage: { inputTokens: 10, outputTokens: 5 } }),
      msg('user'),
      msg('assistant', { usage: { inputTokens: 40, outputTokens: 2 } }),
      msg('user'),
    ];
    expect(currentContextTokens(messages)).toBe(42);
    expect(currentContextTokens(messages, { inputTokens: 60, outputTokens: 1 })).toBe(61);
    expect(currentContextTokens([msg('user')])).toBeNull();
  });

  it('warns near the compaction trigger', () => {
    expect(contextTone(70, 100)).toBe('normal');
    expect(contextTone(80, 100)).toBe('warning');
    expect(contextTone(100, 100)).toBe('danger');
  });
});
