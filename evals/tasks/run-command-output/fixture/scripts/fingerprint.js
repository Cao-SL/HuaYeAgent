import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const started = Date.now();
const files = readdirSync(dataDir).filter((f) => f.endsWith('.csv')).sort();
console.log(`[fingerprint] scanning ${files.length} files in data/`);

const hash = createHash('sha256');
let rows = 0;
for (const f of files) {
  // Normalise line endings so the fingerprint is stable across platforms
  const text = readFileSync(path.join(dataDir, f), 'utf8').replace(/\r\n/g, '\n').trim();
  const lines = text.split('\n').slice(1);
  rows += lines.length;
  hash.update(`${f}\0${lines.sort().join('\n')}\0`);
  console.log(`[fingerprint]   ${f}: ${lines.length} rows`);
}

const sample = createHash('md5').update(String(rows)).digest('hex');
console.log(`[fingerprint] sample id ${sample}`);
console.log(`[fingerprint] dataset fingerprint: ${hash.digest('hex').slice(0, 24)}`);
console.log(`[fingerprint] done in ${Date.now() - started}ms`);
