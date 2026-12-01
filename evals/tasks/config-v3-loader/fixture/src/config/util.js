import { ConfigError } from './errors.js';

export const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function requireString(value, path) {
  if (typeof value !== 'string' || value.trim() === '') throw new ConfigError(`${path} must be a non-empty string`);
  return value;
}

export function requireInt(value, path, { min = -Infinity } = {}) {
  if (!Number.isInteger(value) || value < min) throw new ConfigError(`${path} must be an integer >= ${min}`);
  return value;
}

/** "host:port" or "host" (port taken from `defaultPort`). */
export function parseHostString(s, defaultPort, path) {
  requireString(s, path);
  const m = /^([^:\s]+)(?::(\d+))?$/.exec(s);
  if (!m) throw new ConfigError(`${path} must look like "host" or "host:port", got ${JSON.stringify(s)}`);
  const port = m[2] === undefined ? defaultPort : Number(m[2]);
  if (port < 1 || port > 65535) throw new ConfigError(`${path} has an invalid port`);
  return { host: m[1], port };
}
