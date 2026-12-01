import { AppError } from './app-error.js';

export class NotFoundError extends AppError {
  static code = 'NOT_FOUND';
  static status = 404;
}
