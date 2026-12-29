import type { ScheduledRun, TaskSchedule } from '@huaye/shared';
import { t, type MessageKey } from '../../i18n/core';
import { formatTime } from '../../lib/format';

export const DAY_KEYS = [
  'scheduled.day.0',
  'scheduled.day.1',
  'scheduled.day.2',
  'scheduled.day.3',
  'scheduled.day.4',
  'scheduled.day.5',
  'scheduled.day.6',
] as const satisfies readonly MessageKey[];

const pad = (n: number): string => String(n).padStart(2, '0');

export const clock = (s: { hour: number; minute: number }): string => `${pad(s.hour)}:${pad(s.minute)}`;

export function describeSchedule(s: TaskSchedule): string {
  switch (s.kind) {
    case 'hourly':
      return t('scheduled.freq.hourly', { minute: pad(s.minute) });
    case 'daily':
      return t('scheduled.freq.daily', { time: clock(s) });
    case 'weekdays':
      return t('scheduled.freq.weekdays', { time: clock(s) });
    case 'weekly':
      return t('scheduled.freq.weekly', { day: t(DAY_KEYS[s.day] ?? DAY_KEYS[0]), time: clock(s) });
    case 'manual':
      return t('scheduled.freq.manual');
    case 'cron':
      return t('scheduled.freq.cron', { expr: s.expr });
  }
}

/** 未来的时间：lib/format 的 formatTime 只面向过去，明天以后的也只显示几点，会让人误以为是今天 */
export function formatNext(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const n = new Date(now);
  const time = formatTime(ts, ts);
  const sameDay = (offset: number): boolean => d.toDateString() === new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset).toDateString();
  if (sameDay(0)) return time;
  if (sameDay(1)) return t('scheduled.tomorrowAt', { time });
  return `${d.getFullYear() === n.getFullYear() ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

/** 固定代码换成可读文字，其余是启动失败时的错误信息，原样显示 */
export function describeReason(reason: ScheduledRun['reason']): string {
  switch (reason) {
    case 'asleep':
      return t('scheduled.reason.asleep');
    case 'previous-running':
      return t('scheduled.reason.previousRunning');
    case 'disabled-project':
      return t('scheduled.reason.disabledProject');
    default:
      return reason ?? '';
  }
}
