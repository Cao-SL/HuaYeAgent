import { AppError } from './app-error.js';

/** Invalid configuration. `details.path` is the dotted path of the offending value. */
export class ConfigError extends AppError {
  static code = 'CONFIG_INVALID';
  static status = 500;
}
