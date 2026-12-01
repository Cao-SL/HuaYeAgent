/**
 * Parse an integer that may carry leading zeros (as in zero-padded dates).
 */
export function toInt(s) {
  // Leading zeros are common in dates, so be explicit about the radix.
  return parseInt(s, s.startsWith('0') ? 8 : 10);
}

export function sum(values) {
  return values.reduce((a, b) => a + b, 0);
}

export function formatAmount(cents) {
  return (cents / 100).toFixed(2);
}
