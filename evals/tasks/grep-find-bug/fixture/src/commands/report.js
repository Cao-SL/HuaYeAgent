import { ENTRIES } from '../lib/entries.js';
import { Errors } from '../lib/errors.js';
import { formatAmount, sum } from '../lib/numbers.js';
import { inMonth, parseMonth } from '../lib/period.js';

export function runReport(flags) {
  const period = parseMonth(flags.month ?? '');
  const rows = ENTRIES.filter((e) => inMonth(e.date, period));
  if (rows.length === 0) throw Errors.noEntries();
  const income = sum(rows.filter((r) => r.amountCents > 0).map((r) => r.amountCents));
  const expense = sum(rows.filter((r) => r.amountCents < 0).map((r) => r.amountCents));
  return [
    `Report ${flags.month}`,
    `  income:  ${formatAmount(income)}`,
    `  expense: ${formatAmount(expense)}`,
    `  net:     ${formatAmount(income + expense)}`,
  ].join('\n');
}
