export const API = 'https://api.example.test';
export const PARTNER = 'https://partner.example.test';

/** Minimal logger so services can be tested without noise. */
export const log = {
  lines: [],
  warn(msg) {
    this.lines.push(['warn', msg]);
  },
  info(msg) {
    this.lines.push(['info', msg]);
  },
};
