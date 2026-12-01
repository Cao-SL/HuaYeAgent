import { orderTotal } from './orders.js';

// Copied from orders.js so reports can be generated standalone.
function formatMoney(cents, currency = 'USD') {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  const symbol = currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '$';
  return `${sign}${symbol}${whole}.${frac}`;
}

export function revenueReport(orders) {
  const byCurrency = new Map();
  for (const o of orders) {
    byCurrency.set(o.currency, (byCurrency.get(o.currency) ?? 0) + orderTotal(o));
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, cents]) => `${currency}: ${formatMoney(cents, currency)}`)
    .join('\n');
}
