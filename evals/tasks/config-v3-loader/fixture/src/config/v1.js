import { ConfigError } from './errors.js';
import { requireInt, requireString } from './util.js';

/**
 * v1 (2019): a single upstream.
 *   { host, port?, timeout? (seconds), retry? (boolean), name? }
 * Converted to the v2 file format so that it can go through normalizeV2.
 */
export function migrateV1(raw) {
  requireString(raw.host, 'host');
  const port = raw.port === undefined ? 80 : requireInt(raw.port, 'port', { min: 1 });
  if (raw.retry !== undefined && typeof raw.retry !== 'boolean') throw new ConfigError('retry must be a boolean');
  return {
    version: 2,
    name: raw.name ?? raw.host,
    hosts: [`${raw.host}:${port}`],
    timeout: raw.timeout ?? 30,
    retries: raw.retry ? 3 : 0,
    backoff: raw.retry ? 'linear' : 'none',
  };
}
