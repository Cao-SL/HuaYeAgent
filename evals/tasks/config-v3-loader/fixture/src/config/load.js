import { readFileSync } from 'node:fs';
import { ConfigError } from './errors.js';
import { isObject } from './util.js';
import { migrateV1 } from './v1.js';
import { normalizeV2 } from './v2.js';

/**
 * Turn a parsed config file into the internal config (see normalizeV2 for the shape).
 *
 * @param raw   parsed JSON
 * @param opts  { env?: string, warn?: (message: string) => void }
 *              env defaults to 'development'; warn receives deprecation warnings.
 */
export function loadConfig(raw, { env = 'development', warn = () => {} } = {}) {
  if (!isObject(raw)) throw new ConfigError('config must be a JSON object');
  const version = raw.version ?? 1;
  switch (version) {
    case 1:
      return normalizeV2(migrateV1(raw));
    case 2:
      return normalizeV2(raw);
    default:
      throw new ConfigError(`unsupported config version: ${JSON.stringify(version)}`);
  }
}

export function loadConfigFile(path, opts) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ConfigError(`cannot read ${path}: ${e.message}`);
  }
  return loadConfig(raw, opts);
}
