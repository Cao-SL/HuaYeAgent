import { money } from './money.js';

const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

function renderLine(l) {
  return `${pad(l.sku, 8)}${pad(l.description, 22)}${lpad(l.qty, 5)}${lpad(money(l.net), 10)}${lpad(l.tax.toFixed(2), 9)}  ${l.region}`;
}

export function renderInvoice(inv) {
  const out = [];
  out.push(`${pad('SKU', 8)}${pad('DESCRIPTION', 22)}${lpad('QTY', 5)}${lpad('NET', 10)}${lpad('TAX', 9)}  REGION`);
  for (const l of inv.lines) out.push(renderLine(l));
  out.push('');
  out.push('By region:');
  for (const r of inv.regions) out.push(`  ${pad(r.region, 4)} net ${money(r.net)}  tax ${money(r.tax)}`);
  out.push('');
  out.push(`TOTAL net ${money(inv.totals.net)}  tax ${money(inv.totals.tax)}  gross ${money(inv.totals.gross)}`);
  return out.join('\n');
}
