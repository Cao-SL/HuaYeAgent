import { UNIT_MS } from './units.js';

const COMPONENT = /(\d+(?:\.\d+)?)(d|h|m|s|ms)\s*/y;

export function parseDuration(text) {
  if (typeof text !== 'string') throw new RangeError('duration must be a string');
  let s = text.trim();
  let sign = 1;
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1);
  }
  if (!s) throw new RangeError(`invalid duration: ${JSON.stringify(text)}`);
  COMPONENT.lastIndex = 0;
  let total = 0;
  let first = true;
  while (COMPONENT.lastIndex < s.length) {
    const m = COMPONENT.exec(s);
    if (!m) throw new RangeError(`invalid duration: ${JSON.stringify(text)}`);
    const value = Number(m[1]) * UNIT_MS[m[2]];
    total += first ? sign * value : value;
    first = false;
  }
  return Math.round(total);
}
