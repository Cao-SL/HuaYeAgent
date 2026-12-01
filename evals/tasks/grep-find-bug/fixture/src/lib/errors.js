export class LedgerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const Errors = {
  monthRange: (raw) => new LedgerError('ERR_MONTH_RANGE', `month out of range (${raw})`),
  monthFormat: (raw) => new LedgerError('ERR_MONTH_FORMAT', `expected YYYY-MM, got "${raw}"`),
  noEntries: () => new LedgerError('ERR_NO_ENTRIES', 'no entries for the selected period'),
};
