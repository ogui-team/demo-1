#!/usr/bin/env node
// stress-streaming-churn.mjs
// Smoke check that streaming/churn test files exist and are non-empty.
import fs from 'node:fs';
import path from 'node:path';
const ROOT = process.cwd();
const targets = [
  'test/client/runtime/StreamingStability.test.ts',
  'test/client/runtime/ChunkChurnBenchmark.test.ts',
];
let ok = true;
for (const t of targets) {
  const p = path.join(ROOT, t);
  if (!fs.existsSync(p) || fs.statSync(p).size < 100) { console.error(`[stress-streaming-churn] missing/empty: ${t}`); ok = false; }
}
if (!ok) process.exit(1);
console.log('[stress-streaming-churn] OK');
