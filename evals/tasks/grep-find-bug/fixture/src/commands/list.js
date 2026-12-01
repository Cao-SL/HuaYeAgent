import { ENTRIES } from '../lib/entries.js';
import { formatAmount } from '../lib/numbers.js';
import { inMonth, parseMonth } from '../lib/period.js';

export function runList(flags) {
  const rows = flags.month ? ENTRIES.filter((e) => inMonth(e.date, parseMonth(flags.month))) : ENTRIES;
  return rows.map((e) => `${e.date}  ${formatAmount(e.amountCents).padStart(10)}  ${e.memo}`).join('\n');
}
