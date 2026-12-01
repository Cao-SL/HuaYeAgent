#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { buildReport } from './report.js';

const file = process.argv[2] ?? 'data/sample.json';
const events = JSON.parse(readFileSync(file, 'utf8'));
console.log(buildReport(events));
