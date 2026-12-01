import { API } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

const buffer = [];

/** Event names are a contract with the analytics team; never rename them. */
export const EVENTS = {
  HTTP_CALL: 'fetchJson.call',
  HTTP_ERROR: 'fetchJson.error',
};

export function track(name, props = {}) {
  buffer.push({ name, props });
}

export async function flush() {
  if (!buffer.length) return 0;
  const events = buffer.splice(0);
  track(EVENTS.HTTP_CALL, { path: '/telemetry' });
  await fetchJson(`${API}/telemetry`, { method: 'POST', json: { events } });
  return events.length;
}
