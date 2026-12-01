/** Errors that represent bad input data. The CLI prints these without a stack trace. */
export class DataError extends Error {
  constructor(message) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class UnknownRegionError extends DataError {
  constructor(region) {
    super(`unknown region "${region}"`);
    this.region = region;
  }
}

export class MissingColumnError extends DataError {
  constructor(column) {
    super(`missing column "${column}"`);
    this.column = column;
  }
}
