/**
 * validate-domain-leakage.mjs
 * ═════════════════════════════════════════════════════════════════════════════
 * Ratchet guard: domain vocabulary ("Aurelia") must not spread into the engine.
 *
 * WHY THIS IS NOT JUST A BAN
 * ═════════════════════════════════
 * A hard ban today fails on the first run, because the domain vocabulary is
 * already present in the layers we want to protect — and nobody can merge until
 * every extraction (steps 2-5) is done. That is the ratchet trap: a rule that
 * is correct on paper and useless in practice.
 *
 * So the rule is split in two, by what is actually true today:
 *
 *   1. SEALED LAYERS — zero tolerance, hard exit 1. `0-foundation` and
 *      `1-kernel` are at 0 occurrences. This seals them permanently.
 *
 *   2. RATCHET LAYERS — `2-systems`, `3-network`, `4-runtime`, `games`. The
 *      per-file baseline is frozen in `scripts/domain-leakage-baseline.json`.
 *      Debt may shrink, never grow:
 *        - a file that has no baseline entry but carries tokens -> FAIL
 *          (new leakage into a new file)
 *        - a file whose count exceeds its baseline            -> FAIL
 *        - the total exceeding the baseline total             -> FAIL
 *      Run with `--write-baseline` after a deliberate extraction to ratchet
 *      the ceiling down. Never up: if the total went UP, `--write-baseline`
 *      refuses without `--force-up` so a refactor can never quietly re-arm the
 *      guard with the debt it was meant to pay off.
 *
 * WHY THE TOKEN PATTERN IS CASE-SENSITIVE-AND-INSENSITIVE (i.e. both)
 * ════════════════════════════════════════════════════════════════════════
 * A single-case `\bAurelia[A-Za-z0-9_]*\b` is blind to two thirds of the real
 * surface area, and both thirds are load-bearing:
 *
 *   - `AURELIA_SPAWN_ZONES`, `AURELIA_STARTING_SPAWN` — the entire exported
 *     constant namespace. This is what `shared-contracts` and the server read.
 *   - `'aurelia_frontier'` (the mode + map id string), `aureliaZoneId` (a
 *     serialized spawner component field read by the spawner evaluator).
 *
 * A guard that misses the id string is not a guard: `aurelia_frontier` could
 * spread through every mode registry and the check would stay green.
 *
 * WHY COMMENTS ARE COUNTED
 * ═══════════════════════
 * Comments are counted deliberately. Most of the current debt IS explanatory
 * comments ("Aurelia Frontier spans 1024 m with..."), and those comments are
 * exactly the coupling markers: a comment naming a domain concept in an engine
 * layer is a to-do list for the next reader, and it goes stale the moment the
 * concept is extracted. Comments also give the stable, greppable baseline that
 * a rename cannot silently dodge.
 *
 * Usage:
 *   node scripts/validate-domain-leakage.mjs                  # verify (CI)
 *   node scripts/validate-domain-leakage.mjs --write-baseline # ratchet down
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const scriptFile = fileURLToPath(import.meta.url);
const __dirname = path.dirname(scriptFile);
const ROOT_DIR = path.resolve(__dirname, '..');

const CLIENT_SRC = path.join(ROOT_DIR, 'client', 'src');
const BASELINE_PATH = path.join(__dirname, 'domain-leakage-baseline.json');

/**
 * Zero tolerance. Verified at 0 occurrences — sealing them costs nothing and
 * they are the two layers every other layer imports from, so leakage there is
 * the most expensive kind.
 */
const SEALED_DIRS = [
  path.join(CLIENT_SRC, '0-foundation'),
  path.join(CLIENT_SRC, '1-kernel'),
];

/** Ratcheted. Baseline in BASELINE_PATH. */
const RATCHET_DIRS = [
  path.join(CLIENT_SRC, '2-systems'),
  path.join(CLIENT_SRC, '3-network'),
  path.join(CLIENT_SRC, '4-runtime'),
  path.join(CLIENT_SRC, 'games'),
];

const SKIP_DIRS = new Set(['node_modules', 'dist', 'archive', 'coverage', '.git']);

// All three casings. See the header for why a single-case match is useless here.
const TOKEN_RE = /\b(?:Aurelia|AURELIA|aurelia)[A-Za-z0-9_]*\b/g;

const SCAN_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs'];

/**
 * Exported for `test/runtime/DomainLeakageValidator.test.ts` — same contract as
 * `validate-authority-enforcement.mjs`: the rule logic is a pure function the
 * tests feed synthetic content, so the guard's behaviour is pinned without
 * spawning a child process or mutating the real baseline.
 */
export function collectDomainTokenMatches(content) {
  const matches = content.match(TOKEN_RE);
  return matches ? matches : [];
}

export function countTokens(content) {
  return collectDomainTokenMatches(content).length;
}

/**
 * The comparison itself, as a pure function.
 *
 * Kept separate from `main()` so a test can assert the ratchet semantics
 * (new file -> fail, per-file growth -> fail, total growth -> fail, shrink ->
 * pass + prompt to ratchet) without touching the repo state.
 */
export function compareToBaseline(current, expectedFiles, expectedTotal) {
  const unapproved = [...current.entries()].filter(([file]) => !(file in expectedFiles));
  const grown = [...current.entries()]
    .filter(([file, count]) => file in expectedFiles && count > expectedFiles[file])
    .map(([file, count]) => ({ file, count, allowed: expectedFiles[file] }));
  const improved = [...Object.entries(expectedFiles)]
    .filter(([file, allowed]) => !current.has(file) || current.get(file) < allowed)
    .map(([file, allowed]) => ({ file, allowed, actual: current.get(file) ?? 0 }));
  const currentTotal = sumCounts(current);
  const totalExceeded = currentTotal > expectedTotal;

  return { unapproved, grown, improved, currentTotal, totalExceeded };
}

export function collectFiles(dir, fileList = []) {
  if (!fs.existsSync(dir)) return fileList;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, fileList);
    } else if (SCAN_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      fileList.push(fullPath);
    }
  }
  return fileList;
}

function toRepoRelative(filePath) {
  return path.relative(ROOT_DIR, filePath).split(path.sep).join('/');
}

function scanDirs(dirs) {
  const perFile = new Map();
  for (const dir of dirs) {
    for (const file of collectFiles(dir)) {
      const count = countTokens(fs.readFileSync(file, 'utf-8'));
      if (count > 0) perFile.set(toRepoRelative(file), count);
    }
  }
  return perFile;
}

function sumCounts(map) {
  let total = 0;
  for (const count of map.values()) total += count;
  return total;
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null;
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf-8'));
}

function writeBaselineFile(payload) {
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`);
}

function buildBaselinePayload(current, total) {
  return {
    _comment:
      'Frozen debt ceiling for scripts/validate-domain-leakage.mjs. Regenerate with\n' +
      '--write-baseline after a deliberate extraction. Entries may be REMOVED or\n' +
      'LOWERED freely; adding one is a deliberate debt decision.',
    total,
    files: Object.fromEntries([...current.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
  };
}

function formatTop(map, limit = 12) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([file, count]) => `     ${String(count).padStart(4)}  ${file}`)
    .join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  const writeBaseline = argv.includes('--write-baseline');
  const forceUp = argv.includes('--force-up');

  console.log('====================================================');
  console.log('🔒 DOMAIN LEAKAGE RATCHET');
  console.log('====================================================');

  // ── Phase A: sealed layers, zero tolerance ────────────────────────────────
  const sealed = scanDirs(SEALED_DIRS);
  const sealedTotal = sumCounts(sealed);
  let violations = 0;

  if (sealedTotal > 0) {
    console.error(`\n❌ SEALED LAYER LEAKAGE (${sealedTotal} token(s)) — these layers must stay domain-agnostic:`);
    for (const [file, count] of sealed) {
      console.error(`   [${count}] ${file}`);
      violations++;
    }
  } else {
    console.log(`✅ Sealed layers clean (0 tokens): ${SEALED_DIRS.map(toRepoRelative).join(', ')}`);
  }

  // ── Phase B: ratchet layers ───────────────────────────────────────────────
  const current = scanDirs(RATCHET_DIRS);
  const currentTotal = sumCounts(current);
  const baseline = loadBaseline();

  console.log(`\n📊 Ratchet layers: ${currentTotal} token(s) across ${current.size} file(s).`);

  // No baseline yet: seed it rather than fail. The debt already exists and is
  // measured above; refusing to run would just mean nobody ever installs the
  // guard. A missing baseline is reported loudly so it cannot be committed
  // silently, but it is not an error — the whole point is to start from today.
  if (!baseline) {
    writeBaselineFile(buildBaselinePayload(current, currentTotal));
    console.log(
      `   ⚠️  No baseline found — seeded ${toRepoRelative(BASELINE_PATH)} at ${currentTotal} token(s).\n` +
        `      Commit it. The ceiling can only ratchet DOWN from here.`,
    );
    process.exit(0);
  }

  const expectedFiles = baseline.files ?? {};
  const expectedTotal = baseline.total;

  console.log(`   Baseline ceiling: ${expectedTotal} token(s) across ${Object.keys(expectedFiles).length} file(s).`);

  if (writeBaseline) {
    if (currentTotal > expectedTotal && !forceUp) {
      console.error(
        `\n🚨 REFUSING TO RAISE THE BASELINE: ${currentTotal} > ${expectedTotal}.\n` +
          `   The ceiling may only shrink. If the growth is deliberate (a new\n` +
          `   authored feature, e.g. the steps 2-5 extractions), re-run with\n` +
          `   --force-up and justify it in review.`,
      );
      process.exit(1);
    }
    writeBaselineFile(buildBaselinePayload(current, currentTotal));
    console.log(`\n✅ Baseline written: ${currentTotal} token(s) across ${current.size} file(s).`);
    if (currentTotal < expectedTotal) {
      console.log(`   🎉 Debt paid: ${expectedTotal} -> ${currentTotal} (${expectedTotal - currentTotal} tokens retired).`);
    }
    process.exit(0);
  }

  const { unapproved, grown, improved, totalExceeded } = compareToBaseline(
    current,
    expectedFiles,
    expectedTotal,
  );

  if (unapproved.length > 0) {
    console.error(`\n❌ NEW LEAKAGE IN UNAPPROVED FILES (${unapproved.length}):`);
    for (const [file, count] of unapproved.sort((a, b) => b[1] - a[1])) {
      console.error(`   [${count}] ${file}`);
    }
    violations += unapproved.length;
  }

  if (grown.length > 0) {
    console.error(`\n❌ RATCHET VIOLATION — per-file allowance exceeded (${grown.length}):`);
    for (const g of grown) {
      console.error(`   ${g.file}: ${g.allowed} -> ${g.count} (+${g.count - g.allowed})`);
    }
    violations += grown.length;
  }

  if (totalExceeded) {
    console.error(`\n❌ TOTAL EXCEEDS CEILING: ${currentTotal} > ${expectedTotal} (+${currentTotal - expectedTotal}).`);
    violations++;
  }

  if (improved.length > 0) {
    const retired = improved.reduce((sum, i) => sum + (i.allowed - i.actual), 0);
    console.log(`\n🎉 ${improved.length} file(s) improved (${retired} token(s) retired). Ratchet down now:`);
    console.log(`   node scripts/validate-domain-leakage.mjs --write-baseline`);
    for (const i of improved.sort((a, b) => b.allowed - b.actual - (a.allowed - a.actual))) {
      console.log(`     ${String(i.allowed).padStart(4)} -> ${String(i.actual).padStart(4)}  ${i.file}`);
    }
  }

  if (violations > 0) {
    console.error(`\n🚨 DOMAIN LEAKAGE VALIDATION FAILED: ${violations} violation(s).\n`);
    process.exit(1);
  }

  console.log(`\n✅ Ratchet respected. Sealed layers clean; ratchet layers within ceiling.`);
  console.log(`   Top remaining debt:\n${formatTop(current)}\n`);
  process.exit(0);
}

// Only run when executed directly. Without this guard `import`ing the pure
// helpers from a vitest test would scan the repo and call `process.exit()`,
// killing the test runner — the same trap `validate-authority-enforcement.mjs`
// avoids with its `process.argv[1]` check.
if (process.argv[1] && path.resolve(process.argv[1]) === scriptFile) {
  main();
}