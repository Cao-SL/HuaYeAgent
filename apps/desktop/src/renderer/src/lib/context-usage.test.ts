import type { CanonicalMessage } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { baselineTokens, compactedTokens, contextTone, currentContextTokens, estimatedContextTokens, usageTokens } from './context-usage';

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

describe('context estimate after /compact and /clear', () => {
  const u = (n: number) => ({ usage: { inputTokens: n, outputTokens: 0 } });
  const hist = [msg('user'), msg('assistant', u(3000)), msg('user'), msg('assistant', u(9000))];

  it('baseline is the first request', () => {
    expect(baselineTokens(hist)).toBe(3000);
    expect(baselineTokens([msg('user')])).toBe(0);
  });

  it('compacted estimate subtracts the saved tokens but never drops below the summary', () => {
    expect(compactedTokens(hist, 6000, 1000)).toBe(4000);
    expect(compactedTokens(hist, 20000, 1000)).toBe(1000);
  });

  it('estimate only applies until the conversation moves on or a run reports usage', () => {
    const est = { afterId: hist.at(-1)!.id, tokens: 123 };
    expect(estimatedContextTokens(hist, undefined, est)).toBe(123);
    expect(estimatedContextTokens([...hist, msg('user')], undefined, est)).toBe(9000);
    expect(estimatedContextTokens(hist, { inputTokens: 50, outputTokens: 0 }, est)).toBe(50);
  });
});
