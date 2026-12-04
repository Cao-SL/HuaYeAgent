import { describe, expect, it } from 'vitest';
import { parseTokenCount } from '@huaye/shared';
import { formatTokenDraft } from './format';

describe('formatTokenDraft', () => {
  it('整千、整百万用简写，其余原样', () => {
    expect(formatTokenDraft(undefined)).toBe('');
    expect(formatTokenDraft(300_000)).toBe('300k');
    expect(formatTokenDraft(1_000_000)).toBe('1M');
    expect(formatTokenDraft(1_500_000)).toBe('1.5M');
    expect(formatTokenDraft(1_048_576)).toBe('1048576');
    expect(formatTokenDraft(500)).toBe('500');
  });

  it('简写能被解析回原值', () => {
    for (const n of [8_000, 256_000, 1_000_000, 1_500_000, 1_048_576, 20_000_000]) {
      expect(parseTokenCount(formatTokenDraft(n))).toBe(n);
    }
  });
});
