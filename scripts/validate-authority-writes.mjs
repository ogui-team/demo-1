#!/usr/bin/env node
// validate-authority-writes.mjs
// Ensures no client code writes authoritative state directly.
// Checks for suspicious direct writes to server-owned state from client/src.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SCAN_DIRS = ['2-systems', '3-network', '4-runtime'].map(d => path.join(ROOT, 'client', 'src', d));
let violations = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.ts')) {
      const src = fs.readFileSync(full, 'utf8');
      // Heuristic: client must not call server-side setters on game state directly.
      if (/\.setAuthoritative|worldState\.set|serverState\./.test(src)) {
        console.error(`[authority-writes] suspicious write in ${path.relative(ROOT, full)}`);
        violations++;
      }
    }
  }
}

for (const d of SCAN_DIRS) if (fs.existsSync(d)) walk(d);
if (violations > 0) { console.error(`[authority-writes] ${violations} violation(s)`); process.exit(1); }
console.log('[authority-writes] OK');
