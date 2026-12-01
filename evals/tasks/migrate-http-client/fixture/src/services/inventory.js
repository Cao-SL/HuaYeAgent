import { API } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

export async function getStock(sku) {
  const { available } = await fetchJson(`${API}/inventory/${sku}`);
  return available;
}

/**
 * Reserve stock. Returns { ok: true } or, when the warehouse refuses (409),
 * { ok: false, reason } with the reason sent by the warehouse.
 */
export async function reserve(sku, qty) {
  try {
    await fetchJson(`${API}/inventory/${sku}/reservations`, { method: 'POST', json: { qty } });
    return { ok: true };
  } catch (e) {
    if (e.statusCode === 409) return { ok: false, reason: e.body?.reason ?? 'conflict' };
    throw e;
  }
}
