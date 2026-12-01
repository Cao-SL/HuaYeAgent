/** Round to cents, half up. Works in integer cents to avoid 1.005 -> 1.00 style float surprises. */
export function round2(x) {
  return Math.round(Math.round(x * 1000) / 10) / 100;
}

export function sumCents(values) {
  return values.reduce((a, v) => a + Math.round(v * 100), 0) / 100;
}

export function money(x) {
  return x.toFixed(2);
}
