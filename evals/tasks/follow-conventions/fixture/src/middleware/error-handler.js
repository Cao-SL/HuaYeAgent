import { AppError } from '../errors/index.js';

export function toResponse(err) {
  const e = err instanceof AppError ? err : new AppError('internal error', { cause: err });
  return { status: e.status, headers: { 'Content-Type': 'application/json', ...e.headers() }, body: { error: e.toJSON() } };
}

/** Second in the pipeline: anything downstream may throw an AppError. */
export function errorHandler({ log }) {
  return (req, next) => {
    try {
      return next();
    } catch (err) {
      if (!(err instanceof AppError)) log('error', `${req.id} unhandled: ${err?.stack ?? err}`);
      return toResponse(err);
    }
  };
}
