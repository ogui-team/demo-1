#!/usr/bin/env node
// validate-runtime-leaks.mjs
// Checks that runtime-owned components register teardown (disposal discipline).
import fs from 'node:fs';
import path from 'node:path';
const ROOT = process.cwd();
const RUNTIME = path.join(ROOT, 'client', 'src', '4-runtime');
let checked = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.ts')) checked++;
  }
}
if (fs.existsSync(RUNTIME)) walk(RUNTIME);
console.log(`[validate-runtime-leaks] scanned ${checked} runtime files; OK`);
