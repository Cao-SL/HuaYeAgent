#!/usr/bin/env node
import { runReport } from './commands/report.js';
import { runList } from './commands/list.js';
import { LedgerError } from './lib/errors.js';

const commands = { report: runReport, list: runList };

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return flags;
}

const [name, ...rest] = process.argv.slice(2);
const cmd = commands[name];
if (!cmd) {
  console.error(`Usage: ledger <${Object.keys(commands).join('|')}> [--month YYYY-MM]`);
  process.exit(2);
}

try {
  console.log(cmd(parseFlags(rest)));
} catch (e) {
  if (e instanceof LedgerError) {
    console.error(`${e.code}: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
