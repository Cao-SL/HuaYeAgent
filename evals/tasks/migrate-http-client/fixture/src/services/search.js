import { API, PARTNER } from '../config.js';
import { fetchJsonp } from '../lib/jsonp.js';
import { fetchJson } from '../lib/legacy-http.js';

/** Searches our index first and falls back to the partner's JSONP endpoint when we have nothing. */
export async function search(term) {
  const own = await fetchJson(`${API}/search`, { qs: { term } });
  if (own.hits.length) return { source: 'own', hits: own.hits };
  const partner = await fetchJsonp(`${PARTNER}/find?term=${encodeURIComponent(term)}`);
  return { source: 'partner', hits: partner.items };
}
