import { API, log } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

const lastKnown = new Map();

export async function createOrder(order) {
  const created = await fetchJson(`${API}/orders`, { method: 'POST', json: order });
  lastKnown.set(created.id, created);
  return created;
}

export async function getOrder(id) {
  try {
    const order = await fetchJson(`${API}/orders/${id}`);
    lastKnown.set(id, order);
    return order;
  } catch (e) {
    if (e.statusCode >= 500 && lastKnown.has(id)) {
      log.warn('fetchJson failed, falling back to cached order');
      return { ...lastKnown.get(id), stale: true };
    }
    throw e;
  }
}

export async function cancelOrder(id, reason) {
  await fetchJson(`${API}/orders/${id}`, { method: 'DELETE', qs: { reason } });
  lastKnown.delete(id);
  return true;
}
