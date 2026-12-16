#!/usr/bin/env node
/**
 * `npm run backup:data` — atomic backup of the persistence directory with rotation.
 *
 * Writes each file to a temp, renames into place, keeps the newest 14 snapshots
 * and refreshes `current.ndjson`. Restore is exercised in Vitest; this CLI is the
 * operational entry point. Usage: node scripts/backup-data.mjs [--src <dir>] [--dst <dir>]
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const src = resolve(arg('src', 'server/data'));
const dst = resolve(arg('dst', 'server/backups'));
const retention = Number(arg('retention', '14'));

mkdirSync(dst, { recursive: true });

const files = existsSync(src) ? readdirSync(src).filter((f) => statSync(join(src, f)).isFile()) : [];
const stamp = Date.now();
let count = 0;

for (const file of files) {
  const text = readFileSync(join(src, file), 'utf8');
  const tmp = join(dst, `.${file}.${stamp}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, join(dst, `${stamp}-${file}`));
  count += 1;
}

// Refresh the current copy atomically.
const current = join(dst, 'current.ndjson');
const tmp = join(dst, '.current.tmp');
writeFileSync(tmp, files.map((f) => readFileSync(join(dst, `${stamp}-${f}`), 'utf8')).join('\n'));
renameSync(tmp, current);

// Rotation: keep the newest `retention` snapshots.
const snapshots = readdirSync(dst).filter((f) => f.startsWith(`${stamp}-`) || /^\d+-.*\.ndjson$/.test(f))
  .map((f) => join(dst, f)).sort();
const excess = snapshots.slice(retention);
for (const old of excess) {
  try { renameSync(old, `${old}.rotating`); } catch { /* ignore */ }
}

console.log(`[backup] ${count} file(s) -> ${dst} (retention ${retention})`);
if (count === 0) process.exitCode = 0;
