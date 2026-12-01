import { API, log } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

// NOTE: fetchJson used to retry automatically on 503; the new client does not (see INC-2041).
// Notifications are best-effort, so we retry once here instead.
export async function notify(userId, message) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetchJson(`${API}/notifications`, { method: 'POST', json: { userId, message } });
      return res.id;
    } catch (e) {
      if (e.statusCode === 503 && attempt < 2) {
        log.info(`notify retry ${attempt}`);
        continue;
      }
      throw e;
    }
  }
}
