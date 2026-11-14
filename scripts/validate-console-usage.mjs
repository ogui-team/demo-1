/**
 * validate-console-usage.mjs
 * ═════════════════════════════════════════════════════════════════════════════
 * Bans direct `console.*` calls in `client/src` EXCEPT the allowlist.
 *
 * THE RULE
 * ════════
 * `EngineLogger` (`client/src/0-foundation/logging/EngineLogger.ts`) is the ONE
 * owner of the console sink: it owns the level gate (`?loglevel=`), the dedup
 * window that collapses repeated lines into `(xN)`, and the ring buffer that
 * the bootloader's crash dump (`POST /api/diagnostics/crash`) carries. A raw
 * `console.log` in a system bypasses all three — it cannot be silenced in a
 * production build, cannot collapse, and never reaches a crash report.
 *
 * The ~277 files that predate this rule are GRANDFATHERED in
 * `scripts/console-usage-allowlist.json`. A file that is NOT in the allowlist
 * and calls `console.*` fails this check. The point is not to force a mass
 * migration today; it is to make the debt FROZEN and VISIBLE — new console
 * usage requires an allowlist edit, which a reviewer sees in the diff.
 *
 * SUPPRESSION
 * ═══════════
 * A single line can be exempted with a reason on the same line:
 *
 *     console.warn('[Bootloader] one-off'); // console-allow: boot path has no logger yet
 *
 * An unexplained `// console-allow` is a regression with extra paperwork.
 *
 * STALE ENTRIES
 * ═════════════
 * An allowlist entry that matches no file is reported. With `--strict` it is
 * an ERROR (rot check); otherwise a warning. Re-run with `--update` to
 * regenerate the allowlist from the current tree.
 *
 * Usage:
 *   node scripts/validate-console-usage.mjs            # verify
 *   node scripts/validate-console-usage.mjs --strict   # stale entries fail too
 *   node scripts/validate-console-usage.mjs --update   # regenerate allowlist
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptFile = fileURLToPath(import.meta.url);
const __dirname = path.dirname(scriptFile);
const repoRoot = path.resolve(__dirname, '..');
const clientSrc = path.join(repoRoot, 'client', 'src');
const allowlistFile = path.join(__dirname, 'console-usage-allowlist.json');

const CONSOLE_RE = /\bconsole\.(log|warn|error|info|debug|group|groupCollapsed|groupEnd|trace|table|dir|time|timeEnd|assert|count)\s*\(/;
const ALLOW_RE = /\/\/\s*console-allow(?::\s*(.+))?$/;

const strict = process.argv.includes('--strict');
const update = process.argv.includes('--update');

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (entry.name.endsWith('.ts')) {
      yield full;
    }
  }
}

function toPosix(p) {
  return path.relative(repoRoot, p).split(path.sep).join('/');
}

const usage = new Map(); // posix path -> [{ line, allowReason|null }]

for (const file of walk(clientSrc)) {
  const source = fs.readFileSync(file, 'utf8');
  const lines = source.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!CONSOLE_RE.test(lines[i])) continue;
    const allow = ALLOW_RE.exec(lines[i]);
    hits.push({ line: i + 1, allowReason: allow ? (allow[1]?.trim() || 'UNEXPLAINED') : null });
  }
  if (hits.length > 0) {
    usage.set(toPosix(file), hits);
  }
}

if (update) {
  const allowlisted = [...usage.keys()].sort();
  fs.writeFileSync(allowlistFile, `${JSON.stringify(allowlisted, null, 2)}\n`);
  console.log(`[validate-console-usage] Allowlist regenerated: ${allowlisted.length} files.`);
  process.exit(0);
}

const allowlist = new Set(
  fs.existsSync(allowlistFile) ? JSON.parse(fs.readFileSync(allowlistFile, 'utf8')) : [],
);

const violations = [];
const staleEntries = [];

for (const [file, hits] of usage) {
  if (allowlist.has(file)) {
    // Grandfathered file — but an UNEXPLAINED suppression is still a violation.
    for (const hit of hits) {
      if (hit.allowReason === 'UNEXPLAINED') {
        violations.push(`${file}:${hit.line} — console-allow without a reason`);
      }
    }
    continue;
  }
  for (const hit of hits) {
    if (hit.allowReason && hit.allowReason !== 'UNEXPLAINED') {
      continue; // explained per-line suppression
    }
    violations.push(
      `${file}:${hit.line} — direct console.* call${hit.allowReason === 'UNEXPLAINED' ? ' (console-allow without a reason)' : ''}; route through EngineLogger or add the file to scripts/console-usage-allowlist.json with a reason`,
    );
  }
}

for (const entry of allowlist) {
  if (!usage.has(entry)) {
    staleEntries.push(entry);
  }
}

if (staleEntries.length > 0) {
  const message = `${staleEntries.length} stale allowlist entries (no console usage anymore): ${staleEntries.slice(0, 5).join(', ')}${staleEntries.length > 5 ? ' …' : ''} — regenerate with --update`;
  if (strict) {
    violations.push(message);
  } else {
    console.warn(`[validate-console-usage] WARNING: ${message}`);
  }
}

if (violations.length > 0) {
  console.error(`[validate-console-usage] ${violations.length} violation(s):`);
  for (const v of violations) {
    console.error(`  ${v}`);
  }
  process.exit(1);
}

console.log(
  `[validate-console-usage] OK — ${usage.size} grandfathered files, ${staleEntries.length} stale entries.`,
);
