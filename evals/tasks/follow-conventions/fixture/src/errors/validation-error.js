import { AppError } from './app-error.js';

/** Bad request payload. `details.fields` maps field names to a reason. */
export class ValidationError extends AppError {
  static code = 'VALIDATION_FAILED';
  static status = 400;
}
