/**
 * @deprecated Use `request()` from ./http.js. See docs/MIGRATION.md.
 * Kept as a thin wrapper until every caller is migrated.
 */
import { HttpError, request } from './http.js';

export async function fetchJson(url, opts = {}) {
  const { method = 'GET', qs, json, headers, raw = false } = opts;
  try {
    const res = await request({ url, method, query: qs, body: json, headers, responseType: raw ? 'text' : 'json' });
    return res.data;
  } catch (e) {
    if (e instanceof HttpError) {
      const err = new Error(`fetchJson: HTTP ${e.status} for ${url}`);
      err.statusCode = e.status;
      err.body = e.data;
      throw err;
    }
    throw e;
  }
}
