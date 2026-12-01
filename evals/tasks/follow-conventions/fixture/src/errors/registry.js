import { AppError } from './app-error.js';
import { ConfigError } from './config-error.js';
import { MethodNotAllowedError } from './method-not-allowed-error.js';
import { NotFoundError } from './not-found-error.js';
import { ValidationError } from './validation-error.js';

/** Every AppError subclass. The client SDK and the job runner depend on this list. */
export const ERROR_CLASSES = [AppError, ConfigError, MethodNotAllowedError, NotFoundError, ValidationError];

/** Rebuild an error from its `toJSON()` form. Unknown codes become a plain AppError. */
export function errorFromJSON(json) {
  const Cls = ERROR_CLASSES.find((c) => c.code === json.code) ?? AppError;
  return new Cls(json.message, json.details === undefined ? {} : { details: json.details });
}

export function describeErrors() {
  return ERROR_CLASSES.map((c) => ({ code: c.code, status: c.status, name: c.name }));
}
