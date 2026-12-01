import { UNITS } from './units.js';

const plural = (n, word) => `${n} ${word}s`;

export function humanize(ms) {
  const a = Math.abs(ms);
  const sec = a / UNITS.s;
  if (sec < 45) return 'a few seconds';
  if (sec < 90) return '1 minute';
  const min = sec / 60;
  if (min < 45) return plural(Math.floor(min), 'minute');
  if (min < 90) return 'about 1 hour';
  const hours = min / 60;
  if (hours < 22) return `about ${plural(Math.round(hours), 'hour')}`;
  if (hours <= 36) return '1 day';
  return plural(Math.round(hours / 24), 'day');
}
