#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { count } from './count.js';

const HELP = `Usage: wc-lite [options] <file...>

Count lines, words and characters in files.

Options:
  -h, --help   Show this help
`;

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  process.stdout.write(HELP);
  process.exit(0);
}

const files = args.filter((a) => !a.startsWith('-'));
if (files.length === 0) {
  process.stderr.write(HELP);
  process.exit(2);
}

let total = { lines: 0, words: 0, chars: 0 };
for (const file of files) {
  const c = count(readFileSync(file, 'utf8'));
  total = { lines: total.lines + c.lines, words: total.words + c.words, chars: total.chars + c.chars };
  console.log(`${String(c.lines).padStart(7)} ${String(c.words).padStart(7)} ${String(c.chars).padStart(7)} ${file}`);
}
if (files.length > 1) {
  console.log(`${String(total.lines).padStart(7)} ${String(total.words).padStart(7)} ${String(total.chars).padStart(7)} total`);
}
