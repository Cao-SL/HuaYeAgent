import { API } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

export async function getInvoice(id) {
  return fetchJson(`${API}/invoices/${id}`, { headers: { accept: 'application/json' } });
}

/** Plain-text rendering of an invoice (the endpoint returns text/plain, not JSON). */
export async function getInvoiceText(id) {
  return fetchJson(`${API}/invoices/${id}/text`, { raw: true });
}
