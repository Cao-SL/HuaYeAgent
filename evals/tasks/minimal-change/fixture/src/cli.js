#!/usr/bin/env node
import { parseArgs } from './args.js';
import { listCommand } from './commands/list.js';
import { statsCommand } from './commands/stats.js';

const COMMANDS = { list: listCommand, stats: statsCommand };

const { command, flags } = parseArgs(process.argv.slice(2));
const run = COMMANDS[command];
if (!run) {
  console.error(`usage: notes <${Object.keys(COMMANDS).join('|')}> [--tag <tag>]`);
  process.exit(2);
}
console.log(run(flags, { dir: flags.dir ?? 'notes' }));
