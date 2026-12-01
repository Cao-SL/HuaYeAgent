import { API } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

export function getProduct(sku) {
  return fetchJson(`${API}/products/${sku}`);
}

export async function searchProducts(q, { limit = 20 } = {}) {
  const res = await fetchJson(`${API}/products`, { qs: { q, limit } });
  return res.results.map((p) => p.sku);
}
