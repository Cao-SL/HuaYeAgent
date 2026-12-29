import { z } from 'zod';
import type { PermissionMode } from './permissions';

export type TaskSchedule =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  /** 周一到周五 */
  | { kind: 'weekdays'; hour: number; minute: number }
  /** day：0=周日 … 6=周六 */
  | { kind: 'weekly'; day: number; hour: number; minute: number }
  | { kind: 'manual' }
  | { kind: 'cron'; expr: string };

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  projectId?: string;
  providerId?: string;
  model?: string;
  mode: PermissionMode;
  schedule: TaskSchedule;
  enabled: boolean;
  lastRunAt?: number;
  createdAt: number;
  updatedAt: number;
}

export type ScheduledRunStatus = 'started' | 'skipped' | 'failed';

export interface ScheduledRun {
  id: string;
  taskId: string;
  conversationId?: string;
  status: ScheduledRunStatus;
  /** skipped / failed 的原因：'asleep'（补跑时发现错过）| 'previous-running' | 'disabled-project' | 错误信息 */
  reason?: string;
  /** 这次运行对应的计划时间；手动运行没有 */
  scheduledFor?: number;
  startedAt: number;
}

export type CronError = 'syntax' | 'too-frequent';

interface CronFields {
  minutes: Set<number>;
  hours: Set<number>;
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  /** 日、周两段是否以 * 开头：决定两者同时存在时取「且」还是「或」 */
  anyDay: boolean;
  anyWeekday: boolean;
}

/** 只向前 / 向后找一年：排除「2 月 31 日」这类永远不会到的表达式，也给查找次数封顶 */
const SEARCH_DAYS = 366;
const HOUR_MS = 3_600_000;

const range = (min: number, max: number, step = 1): number[] => {
  const out: number[] = [];
  for (let v = min; v <= max; v += step) out.push(v);
  return out;
};

function parseField(text: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(?:\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,3}))?$/.exec(part);
    if (!m) return null;
    const [, first, last, stepText] = m;
    // 「5/10」不是标准写法，各家解释不一，不如直接说写错了
    if (stepText !== undefined && first !== undefined && last === undefined) return null;
    const lo = first === undefined ? min : Number(first);
    const hi = first === undefined ? max : last === undefined ? lo : Number(last);
    const step = stepText === undefined ? 1 : Number(stepText);
    if (lo < min || hi > max || lo > hi || step < 1) return null;
    for (const v of range(lo, hi, step)) out.add(v);
  }
  return out;
}

function parseCron(expr: string): CronFields | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [mi, h, d, mo, w] = parts as [string, string, string, string, string];
  const minutes = parseField(mi, 0, 59);
  const hours = parseField(h, 0, 23);
  const days = parseField(d, 1, 31);
  const months = parseField(mo, 1, 12);
  const weekdays = parseField(w, 0, 7);
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  if (weekdays.delete(7)) weekdays.add(0);
  return { minutes, hours, days, months, weekdays, anyDay: d.startsWith('*'), anyWeekday: w.startsWith('*') };
}

/**
 * 校验 cron：五段标准写法（分 时 日 月 周），支持 * , - / 和数字；周日为 0（也接受 7）。
 * 返回 null 表示合法
 */
export function validateCron(expr: string): CronError | null {
  const f = parseCron(expr);
  if (!f) return 'syntax';
  // 同一小时内有两个以上的分钟，间隔必然不足一小时；只有一个时，相邻两次至少隔一小时
  return f.minutes.size > 1 ? 'too-frequent' : null;
}

const ALL_HOURS = new Set(range(0, 23));
const ALL_DAYS = new Set(range(1, 31));
const ALL_MONTHS = new Set(range(1, 12));
const ALL_WEEKDAYS = new Set(range(0, 6));

/** 所有频率都先化成 cron 的几个集合，后面只有一套查找逻辑 */
function toFields(s: TaskSchedule): CronFields | null {
  const at = (minute: number, hours: Set<number>, weekdays = ALL_WEEKDAYS): CronFields => ({
    minutes: new Set([minute]),
    hours,
    days: ALL_DAYS,
    months: ALL_MONTHS,
    weekdays,
    anyDay: true,
    anyWeekday: weekdays === ALL_WEEKDAYS,
  });
  switch (s.kind) {
    case 'hourly':
      return at(s.minute, ALL_HOURS);
    case 'daily':
      return at(s.minute, new Set([s.hour]));
    case 'weekdays':
      return at(s.minute, new Set([s.hour]), new Set(range(1, 5)));
    case 'weekly':
      return at(s.minute, new Set([s.hour]), new Set([s.day]));
    case 'manual':
      return null;
    case 'cron':
      return validateCron(s.expr) === null ? parseCron(s.expr) : null;
  }
}

function matchesDay(f: CronFields, day: Date): boolean {
  if (!f.months.has(day.getMonth() + 1)) return false;
  const byDay = f.days.has(day.getDate());
  const byWeekday = f.weekdays.has(day.getDay());
  // 标准 cron：日和周都指定时满足任意一个即可
  return f.anyDay || f.anyWeekday ? byDay && byWeekday : byDay || byWeekday;
}

/** 某一天里的全部计划时间，升序 */
function timesOn(f: CronFields, day: Date): number[] {
  if (!matchesDay(f, day)) return [];
  const out = new Set<number>();
  const everyHour = f.hours.size === 24;
  for (const h of f.hours) {
    for (const mi of f.minutes) {
      // 夏令时开始那天不存在的时刻会被 Date 顺延一小时，当天仍会运行；可能与下一个小时重合，用 Set 去重
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, mi).getTime();
      out.add(at);
      // 夏令时结束那天有一个小时会过两遍：每小时的任务两遍都算，固定时刻的任务只在第一遍运行
      const again = new Date(at + HOUR_MS);
      if (everyHour && again.getHours() === h && again.getMinutes() === mi) out.add(again.getTime());
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** 用日历日期推进，不加减固定毫秒数：夏令时切换的那天不是 24 小时 */
const shiftDay = (ts: number, offset: number): Date => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
};

/** after 之后（不含）下一次计划时间；manual、无效的 cron、一年内都不会到的返回 null。按本地时区 */
export function nextRun(schedule: TaskSchedule, after: number): number | null {
  const f = toFields(schedule);
  if (!f) return null;
  for (let i = 0; i <= SEARCH_DAYS; i++) {
    const hit = timesOn(f, shiftDay(after, i)).find((t) => t > after);
    if (hit !== undefined) return hit;
  }
  return null;
}

/** (from, to] 之间所有计划时间里最近的一次；没有返回 null。用于补跑 */
export function lastDue(schedule: TaskSchedule, from: number, to: number): number | null {
  if (to <= from) return null;
  const f = toFields(schedule);
  if (!f) return null;
  const firstDay = shiftDay(from, 0).getTime();
  for (let i = 0; i <= SEARCH_DAYS; i++) {
    const day = shiftDay(to, -i);
    if (day.getTime() < firstDay) return null;
    const hit = timesOn(f, day)
      .reverse()
      .find((t) => t <= to);
    if (hit !== undefined) return hit > from ? hit : null;
  }
  return null;
}

const minute = z.number().int().min(0).max(59);
const hour = z.number().int().min(0).max(23);

export const taskScheduleSchema: z.ZodType<TaskSchedule> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hourly'), minute }),
  z.object({ kind: z.literal('daily'), hour, minute }),
  z.object({ kind: z.literal('weekdays'), hour, minute }),
  z.object({ kind: z.literal('weekly'), day: z.number().int().min(0).max(6), hour, minute }),
  z.object({ kind: z.literal('manual') }),
  z.object({
    kind: z.literal('cron'),
    expr: z
      .string()
      .max(200)
      .refine((e) => validateCron(e) === null, 'cron 表达式无效，或运行间隔不足一小时'),
  }),
]);
