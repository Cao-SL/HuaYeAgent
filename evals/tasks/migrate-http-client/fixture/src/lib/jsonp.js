import { request } from './http.js';

/** JSONP endpoint of the legacy partner: body is `callback({...})`. Not related to fetchJson. */
export async function fetchJsonp(url, callback = 'cb') {
  const { data } = await request({ url, query: { callback }, responseType: 'text' });
  const m = new RegExp(`^\\s*${callback}\\(([\\s\\S]*)\\)\\s*;?\\s*$`).exec(data);
  if (!m) throw new Error(`fetchJsonp: unexpected body from ${url}`);
  return JSON.parse(m[1]);
}
