import type { UsageQuery, UsageReport, UsageTotals } from '@huaye/shared';

const DAY = 86_400_000;

type TokenFields = Pick<UsageTotals, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>;

export const EMPTY_TOTALS: UsageTotals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 };

/** 模型实际读入的全部 token：inputTokens 不含缓存读写，三者相加才是总输入 */
export function totalInput(u: TokenFields): number {
  return u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
}

export function totalTokens(u: TokenFields): number {
  return totalInput(u) + u.outputTokens;
}

/**
 * 缓存命中率 = 缓存读 ÷ 总输入。没有任何缓存读写时返回 null：多半是服务商没有报告缓存，
 * 显示 0% 会让人误以为缓存失效。
 */
export function cacheHitRate(u: TokenFields): number | null {
  const input = totalInput(u);
  if (input <= 0 || (u.cacheReadTokens <= 0 && u.cacheWriteTokens <= 0)) return null;
  return u.cacheReadTokens / input;
}

export function formatRate(r: number | null): string {
  if (r === null) return '—';
  // 命中率常在 90% 以上，整数位区分不开，保留一位小数；整数时省掉 .0
  const s = (r * 100).toFixed(1);
  return `${s.endsWith('.0') ? s.slice(0, -2) : s}%`;
}

/**
 * 估算费用（美元）。不到一分钱写成「<$0.01」：四舍五入成 $0.00 会被当成免费。
 * 没有价格时没有金额可写，不要用 0 代替，由调用方显示「—」。
 */
export function formatUsd(usd: number): string {
  if (usd <= 0) return '$0.00';
  if (usd < 0.01) return '<$0.01';
  const cents = usd.toFixed(2);
  // 用舍入后的值分档，免得 99.996 写成 $100.00
  return Number(cents) >= 100 ? `$${Math.round(usd).toLocaleString('en-US')}` : `$${cents}`;
}

/** formatUsd 省掉了细节时的完整写法，放在悬停提示里；没有省略时返回 undefined */
export function exactUsd(usd: number): string | undefined {
  if (usd > 0 && usd < 0.01) return usd < 0.0001 ? '<$0.0001' : `$${usd.toFixed(4)}`;
  if (usd >= 100) return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return undefined;
}

/** 各用途占总 token 的比例（0–1），顺序不变 */
export function withShare<T extends TokenFields>(rows: readonly T[]): Array<T & { share: number }> {
  const sum = rows.reduce((n, r) => n + totalTokens(r), 0);
  return rows.map((r) => ({ ...r, share: sum > 0 ? totalTokens(r) / sum : 0 }));
}

/** 生成标题这类请求常常不到 0.1%，写成 0% 像是没有；同理，不是全部时不写 100% */
export function formatShare(share: number): string {
  if (share > 0 && share < 0.001) return '<0.1%';
  if (share < 1 && share > 0.999) return '>99.9%';
  return formatRate(share);
}

export type UsageRange = '7d' | '30d' | 'all';

const RANGE_DAYS: Record<Exclude<UsageRange, 'all'>, number> = { '7d': 7, '30d': 30 };

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 本地日期 YYYY-MM-DD，与主进程按 tzOffsetMinutes 分组的结果对齐 */
export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 「近 N 天」含今天，从 N-1 天前的零点算起 */
export function rangeQuery(range: UsageRange, now = Date.now()): UsageQuery {
  const tzOffsetMinutes = -new Date(now).getTimezoneOffset();
  if (range === 'all') return { tzOffsetMinutes };
  return { since: startOfDay(now) - (RANGE_DAYS[range] - 1) * DAY, tzOffsetMinutes };
}

export type DayUsage = UsageTotals & { day: string };

/**
 * 把只含有数据日子的 byDay 补成连续的日期序列（空的日子为 0），柱状图才能体现时间间隔。
 * 「全部」从第一天有数据的日子开始。
 */
export function fillDays(byDay: UsageReport['byDay'], range: UsageRange, now = Date.now()): DayUsage[] {
  const map = new Map(byDay.map((d) => [d.day, d]));
  let start: number;
  if (range === 'all') {
    const first = byDay[0]?.day;
    if (!first) return [];
    const [y, m, d] = first.split('-').map(Number);
    start = new Date(y!, m! - 1, d!).getTime();
  } else {
    start = startOfDay(now) - (RANGE_DAYS[range] - 1) * DAY;
  }
  const out: DayUsage[] = [];
  // 按日历日步进而不是加 24h：跨夏令时的日子不是 24 小时
  for (const d = new Date(start); d.getTime() <= now; d.setDate(d.getDate() + 1)) {
    const key = dayKey(d.getTime());
    out.push(map.get(key) ?? { ...EMPTY_TOTALS, day: key });
  }
  return out;
}
