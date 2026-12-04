import type { ConversationRecord } from '@huaye/shared';
import { t, type MessageKey } from '../i18n/core';

const DAY = 86_400_000;

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export type TimeGroup = 'pinned' | 'today' | 'yesterday' | 'last7' | 'last30' | 'older';

export const TIME_GROUP_LABELS: Record<TimeGroup, MessageKey> = {
  pinned: 'time.pinned',
  today: 'time.today',
  yesterday: 'time.yesterday',
  last7: 'time.last7',
  last30: 'time.last30',
  older: 'time.older',
};

export function groupConversations(list: ConversationRecord[], now = Date.now()): Array<[TimeGroup, ConversationRecord[]]> {
  const today = startOfDay(now);
  const groups = new Map<TimeGroup, ConversationRecord[]>();
  const push = (g: TimeGroup, c: ConversationRecord) => {
    const arr = groups.get(g) ?? [];
    arr.push(c);
    groups.set(g, arr);
  };
  for (const c of list) {
    if (c.pinned) push('pinned', c);
    else if (c.updatedAt >= today) push('today', c);
    else if (c.updatedAt >= today - DAY) push('yesterday', c);
    else if (c.updatedAt >= today - 7 * DAY) push('last7', c);
    else if (c.updatedAt >= today - 30 * DAY) push('last30', c);
    else push('older', c);
  }
  const order: TimeGroup[] = ['pinned', 'today', 'yesterday', 'last7', 'last30', 'older'];
  return order.filter((g) => groups.has(g)).map((g) => [g, groups.get(g)!]);
}

export function formatTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (ts >= startOfDay(now)) return hm;
  if (ts >= startOfDay(now) - DAY) return t('time.yesterdayAt', { time: hm });
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `${sameYear ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/**
 * 存储层用固定的「新对话」作为未命名会话的标题（主进程据此判断是否需要自动起标题），
 * 所以不能直接改存储里的值；显示时再换成当前语言。
 */
const UNTITLED = '新对话';

export function displayTitle(title: string): string {
  return title === UNTITLED ? t('common.newChat') : title;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m${s ? ` ${s}s` : ''}`;
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** 整千、整百万写成 300k / 1M，比 300000 好认；解析时两种写法都接受 */
export function formatTokenDraft(n: number | undefined): string {
  if (n === undefined) return '';
  if (n >= 1_000_000 && n % 100_000 === 0) return `${n / 1_000_000}M`;
  if (n >= 1_000 && n % 1_000 === 0) return `${n / 1_000}k`;
  return String(n);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error ?? new Error(t('error.readFile')));
    r.readAsDataURL(file);
  });
}
