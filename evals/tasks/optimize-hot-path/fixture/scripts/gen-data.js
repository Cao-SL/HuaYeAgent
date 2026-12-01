#!/usr/bin/env node
// Generates a deterministic event dump similar to production: node scripts/gen-data.js 200000 > data/big.json
const n = Number(process.argv[2] ?? 1000);
let seed = 7;
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const types = ['view', 'click', 'search', 'cart', 'buy', 'share'];
const users = Math.max(5, Math.floor(n / 40));
const events = [];
let ts = Date.UTC(2024, 4, 1);
for (let i = 0; i < n; i++) {
  ts += Math.floor(rand() * 4000);
  const dup = i > 10 && rand() < 0.2;
  const id = dup ? events[Math.floor(rand() * events.length)].id : `e${i}`;
  events.push({
    id,
    user: `u${Math.floor(rand() * users)}`,
    ts: ts - Math.floor(rand() * 600_000),
    type: types[Math.floor(rand() * types.length)],
    value: Math.floor(rand() * 100),
  });
}
process.stdout.write(JSON.stringify(events));
