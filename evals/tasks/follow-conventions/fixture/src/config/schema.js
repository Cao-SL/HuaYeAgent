import { ConfigError } from '../errors/index.js';

/**
 * Declarative config schema. Field kinds:
 *   { type: 'integer', default, min?, max? }
 *   { type: 'string', default }
 *   { type: 'enum', values, default }
 *   { type: 'object', nullable?, default, fields }
 */
export const schema = {
  port: { type: 'integer', default: 3000, min: 1, max: 65535 },
  logLevel: { type: 'enum', values: ['debug', 'info', 'warn', 'error'], default: 'info' },
  cors: {
    type: 'object',
    nullable: true,
    default: null,
    fields: {
      origin: { type: 'string', default: '*' },
      maxAgeSec: { type: 'integer', default: 600, min: 0 },
    },
  },
};

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function bad(path, reason) {
  return new ConfigError(`invalid config at ${path}: ${reason}`, { details: { path, reason } });
}

function validateFields(fields, raw, prefix) {
  if (!isPlainObject(raw)) throw bad(prefix || '(root)', 'expected an object');
  for (const key of Object.keys(raw)) {
    if (!(key in fields)) throw bad(prefix ? `${prefix}.${key}` : key, 'unknown option');
  }
  const out = {};
  for (const [key, spec] of Object.entries(fields)) {
    out[key] = validateValue(spec, raw[key], prefix ? `${prefix}.${key}` : key);
  }
  return out;
}

function validateValue(spec, value, path) {
  if (value === undefined) {
    return spec.type === 'object' && spec.default !== null ? validateFields(spec.fields, {}, path) : spec.default;
  }
  switch (spec.type) {
    case 'integer':
      if (!Number.isInteger(value)) throw bad(path, 'expected an integer');
      if (spec.min !== undefined && value < spec.min) throw bad(path, `must be >= ${spec.min}`);
      if (spec.max !== undefined && value > spec.max) throw bad(path, `must be <= ${spec.max}`);
      return value;
    case 'string':
      if (typeof value !== 'string') throw bad(path, 'expected a string');
      return value;
    case 'enum':
      if (!spec.values.includes(value)) throw bad(path, `expected one of ${spec.values.join(', ')}`);
      return value;
    case 'object':
      if (value === null) {
        if (spec.nullable) return null;
        throw bad(path, 'must not be null');
      }
      return validateFields(spec.fields, value, path);
    default:
      throw new Error(`schema bug: unknown type ${spec.type} at ${path}`);
  }
}

/** Returns a fully-defaulted config object or throws ConfigError. */
export function validateConfig(raw = {}) {
  return validateFields(schema, raw, '');
}
