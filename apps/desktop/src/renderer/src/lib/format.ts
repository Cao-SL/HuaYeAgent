import type { ConversationRecord } from '@huaye/shared';

const DAY = 86_400_000;

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export type TimeGroup = '置顶' | '今天' | '昨天' | '近 7 天' | '近 30 天' | '更早';

export function groupConversations(list: ConversationRecord[], now = Date.now()): Array<[TimeGroup, ConversationRecord[]]> {
  const today = startOfDay(now);
  const groups = new Map<TimeGroup, ConversationRecord[]>();
  const push = (g: TimeGroup, c: ConversationRecord) => {
    const arr = groups.get(g) ?? [];
    arr.push(c);
    groups.set(g, arr);
  };
  for (const c of list) {
    if (c.pinned) push('置顶', c);
    else if (c.updatedAt >= today) push('今天', c);
    else if (c.updatedAt >= today - DAY) push('昨天', c);
    else if (c.updatedAt >= today - 7 * DAY) push('近 7 天', c);
    else if (c.updatedAt >= today - 30 * DAY) push('近 30 天', c);
    else push('更早', c);
  }
  const order: TimeGroup[] = ['置顶', '今天', '昨天', '近 7 天', '近 30 天', '更早'];
  return order.filter((g) => groups.has(g)).map((g) => [g, groups.get(g)!]);
}

export function formatTime(t: number, now = Date.now()): string {
  const d = new Date(t);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (t >= startOfDay(now)) return hm;
  if (t >= startOfDay(now) - DAY) return `昨天 ${hm}`;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `${sameYear ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()} ${hm}`;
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
    r.onerror = () => reject(r.error ?? new Error('读取文件失败'));
    r.readAsDataURL(file);
  });
}
