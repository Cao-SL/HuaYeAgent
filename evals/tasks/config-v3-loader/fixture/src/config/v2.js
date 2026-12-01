import { ConfigError } from './errors.js';
import { isObject, parseHostString, requireInt, requireString } from './util.js';

export const BACKOFFS = ['none', 'linear', 'exponential'];

/**
 * v2 file format -> internal config:
 *
 *   {
 *     name: string,
 *     servers: [{ host, port, weight }],
 *     timeoutMs: number,
 *     retries: number,
 *     backoff: 'none' | 'linear' | 'exponential',
 *     tls: { enabled: boolean, ca: string | null },
 *     tags: string[],
 *   }
 */
export function normalizeV2(raw) {
  const name = requireString(raw.name, 'name');

  const defaults = raw.defaults ?? {};
  if (!isObject(defaults)) throw new ConfigError('defaults must be an object');
  const defaultPort = defaults.port === undefined ? 8080 : requireInt(defaults.port, 'defaults.port', { min: 1 });

  if (!Array.isArray(raw.hosts) || raw.hosts.length === 0) throw new ConfigError('hosts must be a non-empty array');
  const servers = raw.hosts.map((h, i) => ({ ...parseHostString(h, defaultPort, `hosts[${i}]`), weight: 1 }));

  // v2 timeouts are whole seconds
  const timeout = raw.timeout === undefined ? 30 : requireInt(raw.timeout, 'timeout', { min: 1 });

  const retries = raw.retries === undefined ? 0 : requireInt(raw.retries, 'retries', { min: 0 });
  const backoff = raw.backoff ?? 'none';
  if (!BACKOFFS.includes(backoff)) throw new ConfigError(`backoff must be one of ${BACKOFFS.join(', ')}`);

  let tls = { enabled: false, ca: null };
  if (raw.tls !== undefined) {
    if (!isObject(raw.tls)) throw new ConfigError('tls must be an object');
    tls = { enabled: raw.tls.enabled === true, ca: raw.tls.ca ?? null };
  }

  const tags = raw.tags ?? [];
  if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string')) throw new ConfigError('tags must be an array of strings');

  return { name, servers, timeoutMs: timeout * 1000, retries, backoff, tls, tags: [...tags] };
}
