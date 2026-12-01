import { round2 } from './money.js';

export const RATES = {
  EU: 0.2,
  UK: 0.2,
  US: 0.07,
  CH: 0.081,
};

/** Tax for one invoice line. */
export function taxFor(line, rates = RATES) {
  const rate = rates[line.region];
  if (rate === undefined) return undefined;
  return round2(line.net * rate);
}
