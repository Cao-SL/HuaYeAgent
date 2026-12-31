import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lastDue, nextRun, taskScheduleSchema, validateCron, type TaskSchedule } from './schedule';

/** 本地时间；month 从 1 开始，读起来和日历一致 */
const at = (y: number, month: number, d: number, h = 0, mi = 0, s = 0): number => new Date(y, month - 1, d, h, mi, s).getTime();
const cron = (expr: string): TaskSchedule => ({ kind: 'cron', expr });

describe('nextRun', () => {
  it('hourly：本小时还没到就在本小时，过了就下一小时，能跨天', () => {
    const s: TaskSchedule = { kind: 'hourly', minute: 15 };
    expect(nextRun(s, at(2026, 12, 30, 9, 0))).toBe(at(2026, 12, 30, 9, 15));
    expect(nextRun(s, at(2026, 12, 30, 9, 15))).toBe(at(2026, 12, 30, 10, 15));
    expect(nextRun(s, at(2026, 12, 31, 23, 20))).toBe(at(2027, 1, 1, 0, 15));
  });

  it('daily：不含当前时刻，跨天、跨月、跨年', () => {
    const s: TaskSchedule = { kind: 'daily', hour: 9, minute: 0 };
    expect(nextRun(s, at(2026, 4, 30, 8, 59, 59))).toBe(at(2026, 4, 30, 9));
    expect(nextRun(s, at(2026, 4, 30, 9))).toBe(at(2026, 5, 1, 9));
    expect(nextRun(s, at(2026, 12, 31, 12))).toBe(at(2027, 1, 1, 9));
  });

  it('daily：平年和闰年的 2 月底', () => {
    const s: TaskSchedule = { kind: 'daily', hour: 9, minute: 30 };
    expect(nextRun(s, at(2027, 2, 28, 10))).toBe(at(2027, 3, 1, 9, 30));
    expect(nextRun(s, at(2028, 2, 28, 10))).toBe(at(2028, 2, 29, 9, 30));
  });

  it('weekdays：周五之后是下周一', () => {
    const s: TaskSchedule = { kind: 'weekdays', hour: 18, minute: 30 };
    // 2027-01-01 是周五
    expect(nextRun(s, at(2027, 1, 1, 10))).toBe(at(2027, 1, 1, 18, 30));
    expect(nextRun(s, at(2027, 1, 1, 19))).toBe(at(2027, 1, 4, 18, 30));
    expect(nextRun(s, at(2027, 1, 3, 10))).toBe(at(2027, 1, 4, 18, 30));
  });

  it('weekly：当天还没到、当天已过、周日', () => {
    // 2026-12-30 是周三
    expect(nextRun({ kind: 'weekly', day: 3, hour: 9, minute: 0 }, at(2026, 12, 30, 8))).toBe(at(2026, 12, 30, 9));
    expect(nextRun({ kind: 'weekly', day: 3, hour: 9, minute: 0 }, at(2026, 12, 30, 9))).toBe(at(2027, 1, 6, 9));
    expect(nextRun({ kind: 'weekly', day: 0, hour: 9, minute: 0 }, at(2026, 12, 30, 9))).toBe(at(2027, 1, 3, 9));
  });

  it('manual 和无效 cron 没有下一次', () => {
    expect(nextRun({ kind: 'manual' }, at(2026, 12, 30))).toBeNull();
    expect(nextRun(cron('nope'), at(2026, 12, 30))).toBeNull();
    expect(nextRun(cron('*/30 * * * *'), at(2026, 12, 30))).toBeNull();
  });
});

describe('cron', () => {
  it('列表、范围、步长', () => {
    expect(nextRun(cron('0 9,18 * * *'), at(2026, 12, 30, 10))).toBe(at(2026, 12, 30, 18));
    expect(nextRun(cron('0 9-11 * * *'), at(2026, 12, 30, 11))).toBe(at(2026, 12, 31, 9));
    expect(nextRun(cron('0 */6 * * *'), at(2026, 12, 30, 7))).toBe(at(2026, 12, 30, 12));
    expect(nextRun(cron('5 8-18/5 * * *'), at(2026, 12, 30, 9))).toBe(at(2026, 12, 30, 13, 5));
    expect(nextRun(cron('  0   9 * * 1  '), at(2026, 12, 30))).toBe(at(2027, 1, 4, 9));
  });

  it('月末与不存在的日期', () => {
    expect(nextRun(cron('0 0 31 * *'), at(2027, 1, 31, 1))).toBe(at(2027, 3, 31));
    expect(nextRun(cron('0 0 31 2 *'), at(2027, 1, 1))).toBeNull();
    expect(nextRun(cron('0 0 29 2 *'), at(2028, 1, 1))).toBe(at(2028, 2, 29));
    // 只向前找一年
    expect(nextRun(cron('0 0 29 2 *'), at(2028, 3, 1))).toBeNull();
  });

  it('周日写 0 或 7 都行，范围可以到 7', () => {
    const sunday = at(2027, 1, 3, 9);
    expect(nextRun(cron('0 9 * * 0'), at(2026, 12, 30))).toBe(sunday);
    expect(nextRun(cron('0 9 * * 7'), at(2026, 12, 30))).toBe(sunday);
    expect(nextRun(cron('0 9 * * 6-7'), at(2027, 1, 2, 10))).toBe(sunday);
  });

  it('日和周同时指定时满足任意一个；有一段是 * 时两段都要满足', () => {
    // 15 号，或者周一
    const either = cron('0 9 15 * 1');
    expect(nextRun(either, at(2027, 1, 4, 10))).toBe(at(2027, 1, 11, 9));
    expect(nextRun(either, at(2027, 1, 11, 10))).toBe(at(2027, 1, 15, 9));
    expect(nextRun(either, at(2027, 1, 15, 10))).toBe(at(2027, 1, 18, 9));
    expect(nextRun(cron('0 9 15 * *'), at(2027, 1, 4))).toBe(at(2027, 1, 15, 9));
  });

  it('接受标准写法', () => {
    for (const e of ['0 * * * *', '59 23 31 12 7', '0 0 1,15 * *', '0 */2 * * 1-5', '0 0-23/3 * 1-6 *']) {
      expect(validateCron(e), e).toBeNull();
    }
  });

  it('拒绝写错的', () => {
    const bad = [
      '', '* * * *', '0 9 * * * *', '60 9 * * *', '0 24 * * *', '0 0 0 * *', '0 0 32 * *', '0 0 * 0 *', '0 0 * 13 *',
      '0 0 * * 8', '0 9 * * mon', '0 9 * jan *', '0 9-8 * * *', '0 */0 * * *', '0 5/2 * * *', '0 9, * * *', '-1 9 * * *',
      '0 9 * * 1-', '@daily', '0 9 ? * *', '0 1.5 * * *',
    ];
    for (const e of bad) expect(validateCron(e), e).toBe('syntax');
  });

  it('间隔不足一小时的不接受', () => {
    for (const e of ['* * * * *', '*/30 * * * *', '0,30 * * * *', '0-1 9 * * *', '0,59 9 1 1 *']) {
      expect(validateCron(e), e).toBe('too-frequent');
    }
    expect(validateCron('0,0 * * * *')).toBeNull();
    // 步长大到一小时里只剩一次
    expect(validateCron('*/60 * * * *')).toBeNull();
  });
});

describe('lastDue', () => {
  const daily: TaskSchedule = { kind: 'daily', hour: 9, minute: 0 };

  it('左开右闭', () => {
    expect(lastDue(daily, at(2026, 12, 30, 8), at(2026, 12, 30, 9))).toBe(at(2026, 12, 30, 9));
    expect(lastDue(daily, at(2026, 12, 30, 9), at(2026, 12, 30, 10))).toBeNull();
    expect(lastDue(daily, at(2026, 12, 30, 9, 30), at(2026, 12, 30, 10))).toBeNull();
  });

  it('只返回最近的一次', () => {
    expect(lastDue(daily, at(2026, 12, 23), at(2026, 12, 30, 8))).toBe(at(2026, 12, 29, 9));
    expect(lastDue({ kind: 'hourly', minute: 5 }, at(2026, 12, 29), at(2026, 12, 30, 0, 4))).toBe(at(2026, 12, 29, 23, 5));
    expect(lastDue({ kind: 'weekdays', hour: 9, minute: 0 }, at(2026, 12, 28), at(2027, 1, 3, 12))).toBe(at(2027, 1, 1, 9));
  });

  it('没有计划、区间为空或倒置', () => {
    expect(lastDue({ kind: 'weekly', day: 1, hour: 9, minute: 0 }, at(2026, 12, 29), at(2026, 12, 31))).toBeNull();
    expect(lastDue({ kind: 'manual' }, 0, at(2026, 12, 30))).toBeNull();
    expect(lastDue(daily, at(2026, 12, 30), at(2026, 12, 30))).toBeNull();
    expect(lastDue(daily, at(2026, 12, 31), at(2026, 12, 30))).toBeNull();
  });
});

describe('夏令时', () => {
  const tz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'America/New_York';
  });
  afterAll(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  // 2027 年：3 月 14 日 02:00 拨快到 03:00，11 月 7 日 02:00 拨回 01:00
  it('测试环境确实换成了有夏令时的时区', () => {
    expect(at(2027, 3, 15) - at(2027, 3, 14)).toBe(23 * 3_600_000);
  });

  it('切换前后都在同一钟面时刻', () => {
    const s: TaskSchedule = { kind: 'daily', hour: 9, minute: 0 };
    expect(nextRun(s, at(2027, 3, 13, 9))).toBe(at(2027, 3, 14, 9));
    expect(nextRun(s, at(2027, 11, 6, 9))).toBe(at(2027, 11, 7, 9));
    expect(at(2027, 3, 14, 9) - at(2027, 3, 13, 9)).toBe(23 * 3_600_000);
  });

  it('不存在的时刻顺延，当天仍运行一次', () => {
    const s: TaskSchedule = { kind: 'daily', hour: 2, minute: 30 };
    const first = nextRun(s, at(2027, 3, 13, 12))!;
    expect(first).toBe(at(2027, 3, 14, 3, 30));
    expect(nextRun(s, first)).toBe(at(2027, 3, 15, 2, 30));
  });

  it('重复的一小时：每小时的任务都跑，每天的任务只跑一次', () => {
    const one = at(2027, 11, 7, 1, 0);
    expect(nextRun({ kind: 'hourly', minute: 0 }, one)).toBe(one + 3_600_000);
    expect(nextRun({ kind: 'hourly', minute: 0 }, one + 3_600_000)).toBe(at(2027, 11, 7, 2));
    expect(nextRun({ kind: 'daily', hour: 1, minute: 0 }, one)).toBe(at(2027, 11, 8, 1));
  });
});

describe('taskScheduleSchema', () => {
  it('接受各种频率', () => {
    const ok: TaskSchedule[] = [
      { kind: 'hourly', minute: 0 },
      { kind: 'daily', hour: 23, minute: 59 },
      { kind: 'weekdays', hour: 0, minute: 0 },
      { kind: 'weekly', day: 6, hour: 9, minute: 0 },
      { kind: 'manual' },
      cron('0 9 * * 1'),
    ];
    for (const s of ok) expect(taskScheduleSchema.parse(s)).toEqual(s);
  });

  it('拒绝超出范围、缺字段和无效 cron', () => {
    const bad: unknown[] = [
      { kind: 'hourly', minute: 60 },
      { kind: 'daily', hour: 24, minute: 0 },
      { kind: 'daily', hour: 9 },
      { kind: 'weekly', day: 7, hour: 9, minute: 0 },
      { kind: 'yearly' },
      cron('*/10 * * * *'),
      cron(''),
      null,
    ];
    for (const s of bad) expect(taskScheduleSchema.safeParse(s).success, JSON.stringify(s)).toBe(false);
  });
});
