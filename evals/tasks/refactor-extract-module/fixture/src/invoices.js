import { orderTotal } from './orders.js';

const TAX_RATE = 0.08;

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

export function invoiceLines(order) {
  const subtotal = orderTotal(order);
  const tax = Math.round(subtotal * TAX_RATE);
  return [
    ...order.items.map((i) => `${i.name} x${i.qty}  ${formatMoney(i.priceCents * i.qty, order.currency)}`),
    `Subtotal  ${formatMoney(subtotal, order.currency)}`,
    `Tax  ${formatMoney(tax, order.currency)}`,
    `Total  ${formatMoney(subtotal + tax, order.currency)}`,
  ];
}
