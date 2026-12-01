import { API } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

/** Returns the user, or null when it does not exist. */
export async function getUser(id) {
  try {
    return await fetchJson(`${API}/users/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e.statusCode === 404) return null;
    throw e;
  }
}

export async function listUsers({ page = 1, perPage = 50 } = {}) {
  const body = await fetchJson(`${API}/users`, { qs: { page, per_page: perPage } });
  return body.items;
}
