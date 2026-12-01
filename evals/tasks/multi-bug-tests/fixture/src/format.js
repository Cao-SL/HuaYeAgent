import { DAY, HOUR, MINUTE, SECOND } from './units.js';

const pad2 = (n) => String(n).padStart(2, '0');

export function formatDuration(ms) {
  const neg = ms < 0;
  let rest = Math.abs(ms);
  const d = Math.floor(rest / DAY);
  rest -= d * DAY;
  const h = Math.floor(rest / HOUR);
  const m = Math.floor(ms / MINUTE);
  const s = Math.floor((rest % MINUTE) / SECOND);
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (s) parts.push(`${s}s`);
  if (!parts.length) return '0s';
  return (neg ? '-' : '') + parts.join(' ');
}

export function formatClock(ms) {
  const total = Math.floor(Math.abs(ms) / SECOND);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${pad2(h)}:${pad2(m)}:${s}`;
}
