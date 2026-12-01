import { AppError } from './app-error.js';

/** `details.allow` lists the methods the route supports. */
export class MethodNotAllowedError extends AppError {
  static code = 'METHOD_NOT_ALLOWED';
  static status = 405;

  headers() {
    return { Allow: (this.details?.allow ?? []).join(', ') };
  }
}
