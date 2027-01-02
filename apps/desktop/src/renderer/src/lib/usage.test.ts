import { describe, expect, it } from 'vitest';
import {
  cacheHitRate,
  EMPTY_TOTALS,
  exactUsd,
  fillDays,
  formatRate,
  formatShare,
  formatUsd,
  rangeQuery,
  totalInput,
  totalTokens,
  withShare,
} from './usage';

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

  it('formats dollars by size; less than a cent is never written as free', () => {
    const cases: Array<[number, string]> = [
      [0, '$0.00'],
      [0.0000001, '<$0.01'],
      [0.0099, '<$0.01'],
      [0.01, '$0.01'],
      [0.126, '$0.13'],
      [1.5, '$1.50'],
      [99.99, '$99.99'],
      [99.996, '$100'],
      [123.4, '$123'],
      [12345.6, '$12,346'],
    ];
    for (const [usd, text] of cases) expect(formatUsd(usd), String(usd)).toBe(text);
  });

  it('gives the full amount only when the short one drops detail', () => {
    expect(exactUsd(0)).toBeUndefined();
    expect(exactUsd(1.5)).toBeUndefined();
    expect(exactUsd(0.00342)).toBe('$0.0034');
    expect(exactUsd(0.00001)).toBe('<$0.0001');
    expect(exactUsd(1234.5)).toBe('$1,234.50');
  });

  it('computes the share of all tokens per row, cache included, in the given order', () => {
    const rows = withShare([{ ...u(10, 60, 0, 5), kind: 'chat' }, { ...u(20, 0, 0, 5), kind: 'title' }]);
    expect(rows.map((r) => [r.kind, r.share])).toEqual([['chat', 0.75], ['title', 0.25]]);
    expect(withShare([u(0, 0, 0)])[0]!.share).toBe(0);
    expect(withShare([])).toEqual([]);
  });

  it('does not round a tiny share to 0% or an almost full one to 100%', () => {
    expect(formatShare(0)).toBe('0%');
    expect(formatShare(0.0004)).toBe('<0.1%');
    expect(formatShare(0.25)).toBe('25%');
    expect(formatShare(0.9996)).toBe('>99.9%');
    expect(formatShare(1)).toBe('100%');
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
    // 费用跟着有数据的那天走；补出来的空日子没有费用，不是 $0
    const cost = { usd: 1, partial: true };
    expect(fillDays([{ ...EMPTY_TOTALS, day: '2026-12-03', cost }], 'all', now).map((d) => d.cost)).toEqual([cost, undefined]);
  });
});
