import type { Usage } from '@huaye/shared';

export interface UsageRow {
  role: string;
  usage?: Usage;
}

const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const;

/**
 * M6-17 之前，一轮运行中每条助手消息存的是「到这一步为止的整轮累计」。按会话顺序把它换回单次请求：
 * user 消息开启新一轮；同一轮内各字段都不小于上一条才相减，否则当作新一轮从头算。
 * 排队插话之类的边界只会让结果少减（偏大），不会出现负数。
 *
 * 返回与输入等长的数组；不需要改动的位置为 undefined。
 */
export function cumulativeToRequestUsage(rows: readonly UsageRow[]): Array<Usage | undefined> {
  let prev: Usage | undefined;
  return rows.map((r) => {
    if (r.role === 'user') {
      prev = undefined;
      return undefined;
    }
    if (r.role !== 'assistant' || !r.usage) return undefined;
    const cur = r.usage;
    const base = prev && FIELDS.every((k) => (cur[k] ?? 0) >= (prev![k] ?? 0)) ? prev : undefined;
    prev = cur;
    if (!base) return undefined;
    const out: Usage = {
      inputTokens: cur.inputTokens - base.inputTokens,
      outputTokens: cur.outputTokens - base.outputTokens,
    };
    const read = (cur.cacheReadTokens ?? 0) - (base.cacheReadTokens ?? 0);
    const write = (cur.cacheWriteTokens ?? 0) - (base.cacheWriteTokens ?? 0);
    if (cur.cacheReadTokens !== undefined) out.cacheReadTokens = read;
    if (cur.cacheWriteTokens !== undefined) out.cacheWriteTokens = write;
    return out;
  });
}
