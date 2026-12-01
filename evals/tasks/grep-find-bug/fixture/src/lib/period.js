import { Errors } from './errors.js';
import { toInt } from './numbers.js';

/** Parse "YYYY-MM" into { year, month } with month in 1..12. */
export function parseMonth(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}$/.test(raw)) throw Errors.monthFormat(raw);
  const [y, m] = raw.split('-');
  const year = toInt(y);
  const month = toInt(m);
  if (!(month >= 1 && month <= 12)) throw Errors.monthRange(raw);
  return { year, month };
}

export function inMonth(dateStr, { year, month }) {
  const [y, m] = dateStr.split('-').map(Number);
  return y === year && m === month;
}
