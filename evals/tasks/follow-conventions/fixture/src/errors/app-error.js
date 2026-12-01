/** Base class of every error that may be sent to a client. See docs/CONVENTIONS.md#errors. */
export class AppError extends Error {
  static code = 'INTERNAL';
  static status = 500;

  constructor(message, { details, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.code = new.target.code;
    this.status = new.target.status;
    if (details !== undefined) this.details = details;
  }

  /** Extra response headers. Must only depend on `this.details`. */
  headers() {
    return {};
  }

  toJSON() {
    return { code: this.code, message: this.message, ...(this.details === undefined ? {} : { details: this.details }) };
  }
}
