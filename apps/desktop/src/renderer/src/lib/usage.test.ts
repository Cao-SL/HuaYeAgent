import { describe, expect, it } from 'vitest';
import { cacheHitRate, EMPTY_TOTALS, fillDays, formatRate, rangeQuery, totalInput, totalTokens } from './usage';

const u = (inputTokens: number, cacheReadTokens: number, cacheWriteTokens: number, outputTokens = 0) => ({
  ...EMPTY_TOTALS,
  inputTokens,
  cacheReadTokens,
  cacheWriteTokens,
  outputTokens,
});

describe('usage helpers', () => {
  it('counts cache reads and writes as input', () => {
    expect(totalInput(u(10, 80, 10, 5))).toBe(100);
    expect(totalTokens(u(10, 80, 10, 5))).toBe(105);
  });

  it('computes hit rate over total input, null without cache data', () => {
    expect(cacheHitRate(u(10, 80, 10))).toBe(0.8);
    expect(cacheHitRate(u(10, 0, 10))).toBe(0);
    expect(cacheHitRate(u(10, 0, 0))).toBeNull();
    expect(cacheHitRate(u(0, 0, 0))).toBeNull();
  });

  it('formats rates', () => {
    expect(formatRate(null)).toBe('—');
    expect(formatRate(0.8)).toBe('80%');
    expect(formatRate(0.9234)).toBe('92.3%');
    expect(formatRate(0)).toBe('0%');
  });

  it('builds range queries from local midnight', () => {
    const now = new Date(2026, 11, 4, 15, 30).getTime();
    expect(rangeQuery('7d', now).since).toBe(new Date(2026, 10, 28).getTime());
    expect(rangeQuery('all', now).since).toBeUndefined();
    expect(rangeQuery('all', now).tzOffsetMinutes).toBe(-new Date(now).getTimezoneOffset());
  });

  it('fills missing days with zeros', () => {
    const now = new Date(2026, 11, 4, 9).getTime();
    const days = fillDays([{ ...EMPTY_TOTALS, day: '2026-12-02', requests: 3 }], '7d', now);
    expect(days).toHaveLength(7);
    expect(days[0]!.day).toBe('2026-11-28');
    expect(days.at(-1)!.day).toBe('2026-12-04');
    expect(days.find((d) => d.day === '2026-12-02')!.requests).toBe(3);
    expect(fillDays([{ ...EMPTY_TOTALS, day: '2026-12-03' }], 'all', now).map((d) => d.day)).toEqual(['2026-12-03', '2026-12-04']);
    expect(fillDays([], 'all', now)).toEqual([]);
  });
});
