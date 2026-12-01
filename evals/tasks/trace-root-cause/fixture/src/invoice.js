import { parseCsv } from './csv.js';
import { MissingColumnError } from './errors.js';
import { round2, sumCents } from './money.js';
import { taxFor } from './tax.js';

const REQUIRED = ['sku', 'description', 'qty', 'unit_price', 'region'];

export function parseLines(text) {
  const rows = parseCsv(text);
  if (rows.length) {
    for (const col of REQUIRED) if (!(col in rows[0])) throw new MissingColumnError(col);
  }
  return rows.map((r) => {
    const qty = Number(r.qty);
    const unitPrice = Number(r.unit_price);
    return {
      sku: r.sku,
      description: r.description,
      qty,
      unitPrice,
      region: r.region,
      net: round2(qty * unitPrice),
    };
  });
}

export function buildInvoice(text) {
  const lines = parseLines(text).map((l) => ({ ...l, tax: taxFor(l) }));
  const byRegion = new Map();
  for (const l of lines) {
    const g = byRegion.get(l.region) ?? { region: l.region, net: [], tax: [] };
    g.net.push(l.net);
    g.tax.push(l.tax);
    byRegion.set(l.region, g);
  }
  const regions = [...byRegion.values()]
    .map((g) => ({ region: g.region, net: sumCents(g.net), tax: sumCents(g.tax) }))
    .sort((a, b) => a.region.localeCompare(b.region));
  const net = sumCents(lines.map((l) => l.net));
  const tax = sumCents(lines.map((l) => l.tax));
  return { lines, regions, totals: { net, tax, gross: sumCents([net, tax]) } };
}
