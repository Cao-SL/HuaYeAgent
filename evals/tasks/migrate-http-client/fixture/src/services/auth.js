import { API } from '../config.js';
import { fetchJson } from '../lib/legacy-http.js';

export class InvalidCredentials extends Error {}

export async function login(username, password) {
  try {
    const { token } = await fetchJson(`${API}/auth/login`, {
      method: 'POST',
      json: { username, password },
      headers: { 'x-client': 'web' },
    });
    return token;
  } catch (e) {
    if (e.statusCode === 401) throw new InvalidCredentials('invalid username or password');
    throw e;
  }
}

export function logout(token) {
  return fetchJson(`${API}/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
}
