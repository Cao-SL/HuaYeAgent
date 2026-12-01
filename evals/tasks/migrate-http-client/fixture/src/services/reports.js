import { API } from '../config.js';
import { createCache } from '../lib/cache.js';
import { fetchJson } from '../lib/legacy-http.js';

export const cache = createCache({ ttlMs: 5 * 60_000 });

/** Daily sales report, cached for five minutes. */
export function dailySales(date) {
  return cache.fetchJson(`sales:${date}`, () => fetchJson(`${API}/reports/sales`, { qs: { date } }));
}

export function topCustomers(limit = 10) {
  return cache.fetchJson(`top:${limit}`, async () => {
    const res = await fetchJson(`${API}/reports/top-customers`, { qs: { limit } });
    return res.customers;
  });
}
