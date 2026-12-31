import { describe, expect, it } from 'vitest';
import { countLineChanges } from './line-diff';

const lines = (...xs: Array<string | number>) => xs.map((x) => `${x}\n`).join('');

describe('countLineChanges', () => {
  it('新增、删除、修改', () => {
    expect(countLineChanges('', lines('a', 'b'))).toEqual({ added: 2, removed: 0 });
    expect(countLineChanges(lines('a', 'b'), '')).toEqual({ added: 0, removed: 2 });
    expect(countLineChanges(lines('a', 'b', 'c'), lines('a', 'x', 'c'))).toEqual({ added: 1, removed: 1 });
    expect(countLineChanges(lines('a', 'b', 'c'), lines('a', 'b', 'c'))).toEqual({ added: 0, removed: 0 });
  });

  it('中间插入重复行、多处改动取最小编辑', () => {
    expect(countLineChanges(lines('a', 'a'), lines('a', 'a', 'a'))).toEqual({ added: 1, removed: 0 });
    // LCS 为 4：b c b a（或等长的其他子序列）
    expect(countLineChanges(lines(...'abcabba'), lines(...'cbabac'))).toEqual({ added: 2, removed: 3 });
    // 移动一行算一删一增
    expect(countLineChanges(lines(1, 2, 3, 4), lines(2, 3, 4, 1))).toEqual({ added: 1, removed: 1 });
  });

  it('末尾换行与 git 一致', () => {
    expect(countLineChanges('a', 'a\n')).toEqual({ added: 1, removed: 1 });
    expect(countLineChanges('', 'a')).toEqual({ added: 1, removed: 0 });
  });

  it('与动态规划求出的结果一致', () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 200; round++) {
      const a = Array.from({ length: rand(12) }, () => rand(4));
      const b = Array.from({ length: rand(12) }, () => rand(4));
      const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = 1; i <= a.length; i++)
        for (let j = 1; j <= b.length; j++)
          dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
      const lcs = dp[a.length]![b.length]!;
      expect(countLineChanges(lines(...a), lines(...b))).toEqual({ added: b.length - lcs, removed: a.length - lcs });
    }
  });

  it('改动超过上限时退化为粗略计数，净增减仍然准确', () => {
    const a = Array.from({ length: 50 }, (_, i) => i);
    const r = countLineChanges(lines(...a), lines(...[...a].reverse(), 'new'), 10);
    expect(r).toEqual({ added: 1, removed: 0 });
  });

  it('大文件：整篇重写和整篇倒序都能很快算完', () => {
    const a = Array.from({ length: 100_000 }, (_, i) => i);
    const t0 = Date.now();
    expect(countLineChanges(lines(...a), lines(...a.map((x) => `x${x}`)))).toEqual({ added: 100_000, removed: 100_000 });
    countLineChanges(lines(...a), lines(...[...a].reverse()));
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});
