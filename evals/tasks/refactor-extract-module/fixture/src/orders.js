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

export function orderTotal(order) {
  return order.items.reduce((sum, item) => sum + item.priceCents * item.qty, 0);
}

export function describeOrder(order) {
  const total = formatMoney(orderTotal(order), order.currency);
  return `Order #${order.id}: ${order.items.length} item(s), total ${total}`;
}
