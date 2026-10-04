#!/usr/bin/env node
/**
 * scripts/v8-jit-scorecard.mjs
 *
 * Measures V8's optimisation behaviour of the combat tick and fails on a
 * regression. This is the "don't test it with console.log" step: the engine's
 * hot path is checked against the compiler's own view of itself.
 *
 * WHAT IT RUNS
 * ------------
 * `scripts/v8-jit/hot-loop-harness.ts` in a child `node` with the flags that only
 * work at process start:
 *
 *   --trace-opt              which functions get compiled, and to which tier
 *   --trace-deopt            every deoptimisation, with its reason
 *   --allow-natives-syntax   %GetOptimizationStatus, the direct query
 *
 * The child is required rather than run in-process because there is no API to
 * enable these after startup, and neither vitest nor webpack gives a harness
 * control of the flags.
 *
 * THE TWO GATES
 * -------------
 * **Gate 1 — steady-state stability: zero.** Sampled directly, from the harness,
 * by re-reading `%GetOptimizationStatus` for every tracked function across the
 * measured phase. A tracked function found *not* optimised has been
 * deoptimised since the last sample. This is a direct measurement with no log
 * parsing in it, and that is the whole point — see the note below on why the
 * log-parsed variant cannot be trusted.
 *
 * **Gate 2 — every hot function optimised at the end.** Zero deopts is not the
 * same as optimised code: a function can never deoptimise because it was never
 * compiled, which happens when it is called too rarely to matter and a caller
 * inlines it instead.
 *
* WHY THE TRACED BAILOUT COUNT IS ADVISORY, NOT A GATE
 * -----------------------------------------------------
 * The obvious measurement is "count `[bailout ...]` lines after the warm-up
 * marker". It does not work, and it fails *green*.
 *
 * V8's `--trace-opt` output is written through C++ `stdout` buffering while the
 * harness writes through Node's stream buffering. Those layers share no
 * ordering: a marker can land before trace lines that followed it in wall-clock
 * order, "bailouts after the marker" silently becomes "almost none", and the
 * gate reports PASS while the engine deoptimises every frame. This was not
 * theoretical � that version of this script passed with a deliberately
 * polymorphic call site in the measured phase.
 *
 * Differencing two runs (`--mode=warmup` vs `--mode=full`) fixes the ordering
 * problem but not the noise: JIT tier-up is concurrent and its scheduling varies
 * per process, so the two runs differ by hundreds of bailouts in *either*
 * direction for reasons that have nothing to do with the code. Observed on a
 * healthy engine: 1067 bailouts in the warm-up run, 624 in the full run.
 *
 * So the counts are reported as context and Gate 1 measures the thing directly.
 * The report says so rather than quietly rounding a noisy number down to a pass.
 *
 * WHAT THIS GATE DOES **NOT** CATCH � READ THIS BEFORE TRUSTING A GREEN RESULT
 * -------------------------------------------------------------------------
 * Megamorphic property access. Verified directly on Node v24:
 *
 *     function readA(o) { return o.isDead ? 1 : 0; }   // one shape
 *     readA({isDead:false});                             // status 49, optimised
 *
 *     function readB(o) { return o.isDead ? 1 : 0; }   // FOUR shapes
 *     readB({isDead:false}); readB({isDead:false,x:1}); // status 49, optimised
 *     �                                                  // NO deoptimisation
 *
 * Identical status bits. V8 does not deoptimise a megamorphic load � it emits a
 * generic load through the megamorphic stub and keeps running at full tier. So a
 * green scorecard says NOTHING about whether the objects on a hot path share one
 * hidden class.
 *
 * That class of regression is caught by `test/spawning/DummyEnemyShape.test.ts`,
 * which is static and deterministic. The two tools cover different failures and
 * neither substitutes for the other:
 *
 *   this scorecard  ?  a call site seeing a shape mid-loop, a cold branch going
 *                      warm, a typed-array bound changing under an access guard
 *   DummyEnemyShape ?  one `Map` holding several object shapes
 *
 * Usage:
 *   node scripts/v8-jit-scorecard.mjs
 *   node scripts/v8-jit-scorecard.mjs --json
 *   node scripts/v8-jit-scorecard.mjs --trace          # keep the raw V8 log
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');

const HARNESS = path.join(SCRIPT_DIR, 'v8-jit', 'hot-loop-harness.ts');
const LOADER = path.join(SCRIPT_DIR, 'v8-jit', 'register-ts.cjs');
const TRACE_LOG = path.join(ROOT_DIR, 'tmp', 'v8-jit-trace.log');

/** V8 status bits, matching `hot-loop-harness.ts`. */
const STATUS_OPTIMIZED = 1 << 4;
const STATUS_MAGLEVVED = 1 << 5;
const STATUS_TURBOFANNED = 1 << 6;

/**
 * Deopt reasons that are expected and are not a pessimisation.
 *
 * `prepare for on stack replacement (OSR)` fires when a long-running loop is
 * entered mid-execution and V8 recompiles it with OSR enabled. That is a
 * warm-up mechanism: it happens before the function has feedback, and the
 * recompiled code it produces is what runs for the rest of the loop.
 *
 * `unused function` / `too many` style "optimized but never executed" reasons
 * are bookkeeping, not bailouts.
 */
const IGNORED_DEOPT_REASONS = [
  /prepare for on stack replacement/i,
  /^unused function$/i,
];

/**
 * Node version this script's optimisation-tier expectations were verified against.
 *
 * Gate 2 asks whether a function has optimised code attached, and the TIERS V8
 * reaches before that are version-dependent: Maglev's on-by-default status, the
 * tier-up thresholds, and whether a given function reaches TurboFan at all have
 * all moved between releases. Gate 1 is not affected � a deoptimisation is a
 * deoptimisation on any version.
 *
 * So an unverified Node version downgrades Gate 2 to an explicit SKIP rather than
 * letting it report a confident PASS it has not earned, or a FAIL that is really
 * just a different compiler. Guessing either way is worse than saying so.
 */
const VERIFIED_NODE_MAJOR = 24;

const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
const nodeVersionVerified = nodeMajor === VERIFIED_NODE_MAJOR;

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const keepTrace = args.includes('--trace');

function fail(message, detail) {
  process.stderr.write(`\n[V8 JIT] FAILED: ${message}\n`);
  if (detail) {
    process.stderr.write(`${detail}\n`);
  }
  process.exit(1);
}

if (!fs.existsSync(HARNESS) || !fs.existsSync(LOADER)) {
  fail('harness or loader missing', `expected ${HARNESS} and ${LOADER}`);
}

// ── Run the children ──────────────────────────────────────────────────────

process.stdout.write('[V8 JIT] tracing the combat tick (warm-up run)...\n');

/**
 * One harness run, with V8's optimisation trace on.
 *
 * `mode=full` runs warm-up + measured; `mode=warmup` runs the warm-up only.
 * Differencing the two isolates the measured phase with no dependence on log
 * ordering — see the header for why that matters.
 */
function runHarness(mode) {
  const child = spawnSync(
    process.execPath,
    [
      '--trace-opt',
      '--trace-deopt',
      '--allow-natives-syntax',
      '--no-logfile-per-isolate',
      '-r',
      LOADER,
      HARNESS,
      `--mode=${mode}`,
    ],
    {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  const combined = `${child.stdout ?? ''}\n${child.stderr ?? ''}`;
  if (child.status !== 0) {
    const tail = combined.split('\n').slice(-25).join('\n');
    fail(`${mode} run exited with status ${child.status}`, tail);
  }

  const resultMatch = combined.match(/JITRESULT\s+(\{.*\})/);
  if (!resultMatch) {
    fail(`${mode} run produced no JITRESULT line`, combined.split('\n').slice(-20).join('\n'));
  }

  let harnessResult;
  try {
    harnessResult = JSON.parse(resultMatch[1]);
  } catch (error) {
    fail(`${mode} JITRESULT was not valid JSON: ${error.message}`, resultMatch[1]);
  }

  const bailouts = combined
    .split('\n')
    .map((line) => line.match(BAILOUT_RE))
    .filter(Boolean)
    .map((match) => ({ kind: match[1].trim(), reason: match[2].trim(), line: match[0] }))
    .filter((entry) => !isIgnorable(entry));

  const optimizedTiers = parseOptimizedTiers(combined);

  return { mode, combined, harnessResult, bailouts, optimizedTiers };
}

// ── Parse helpers ─────────────────────────────────────────────────────────

/** Matches the line V8 prints for each deoptimisation, capturing the reason. */
const BAILOUT_RE = /\[bailout \((?:kind: ([^,]+), reason: ([^)]+))\): begin\./;

function isIgnorable(entry) {
  return IGNORED_DEOPT_REASONS.some((pattern) => pattern.test(entry.reason));
}

/** Name of the function V8 blames, if the trace carries one. */
function functionOf(line) {
  const match = line.match(/<JSFunction(?: ([^ )]+))? \(sfi =/);
  return match && match[1] ? match[1] : '<anonymous>';
}

/** `[completed optimizing ... <JSFunction NAME ...> (target TIER)]` */
function parseOptimizedTiers(trace) {
  const tiers = new Map();
  for (const line of trace.split('\n')) {
    const match = line.match(/\[completed optimizing .*<JSFunction(?: ([^ )]+))? \(sfi =.*\(target (\w+)\)/);
    if (!match) {
      continue;
    }
    tiers.set(match[1] ?? '<anonymous>', match[2]);
  }
  return tiers;
}

const warmupRun = runHarness('warmup');
process.stdout.write('[V8 JIT] tracing the combat tick (full run)...\n');
const fullRun = runHarness('full');

if (keepTrace) {
  fs.mkdirSync(path.dirname(TRACE_LOG), { recursive: true });
  fs.writeFileSync(TRACE_LOG, fullRun.combined, 'utf8');
  process.stdout.write(`[V8 JIT] raw trace written to ${path.relative(ROOT_DIR, TRACE_LOG)}\n`);
}

const combined = fullRun.combined;
const harnessResult = fullRun.harnessResult;

/**
 * `JITSTATUS name=bits` lines, in harness order.
 *
 * Matched with a search rather than a `startsWith`, because V8's C++ trace and
 * Node's JS stream write to the same fd with independent buffering: a status
 * line can arrive glued to the tail of a `[compiling method ...]` line. Anchoring
 * at the start of the line silently drops exactly the reports that matter most,
 * which is the worst possible failure mode for a gate.
 */
const statuses = [...combined.matchAll(/JITSTATUS\s+([A-Za-z_$][\w$]*)=(\d+)/g)].map((match) => ({
  name: match[1],
  bits: Number.parseInt(match[2], 10),
}));

const warmupDeopts = warmupRun.bailouts;
const measuredDeopts = fullRun.bailouts;
const tiers = fullRun.optimizedTiers;

/**
 * Bailouts that only the full run produced.
 *
 * ADVISORY ONLY. Reported as context, never gated on: JIT tier-up is concurrent
 * and its scheduling varies between processes, so the two runs differ by
 * hundreds of bailouts in either direction on a perfectly healthy engine.
 * Gate 1 uses the harness's sampled status readings instead — see the header.
 */
const warmupKeys = new Set(warmupDeopts.map((entry) => `${entry.reason} :: ${functionOf(entry.line)}`));
const advisoryNewDeopts = measuredDeopts.filter(
  (entry) => !warmupKeys.has(`${entry.reason} :: ${functionOf(entry.line)}`),
);

/** The measurement Gate 1 trusts: sampled directly by the harness, in-process. */
const steadyState = harnessResult.steadyState ?? {
  samples: 0,
  instabilityEvents: 0,
  unstableSamples: {},
};
const unstableSamples = Object.entries(steadyState.unstableSamples)
  .sort((a, b) => b[1] - a[1]);

// ── Report ────────────────────────────────────────────────────────────────

const unoptimized = statuses.filter((entry) => (entry.bits & STATUS_OPTIMIZED) === 0);
const maglevOnly = statuses.filter(
  (entry) => (entry.bits & STATUS_TURBOFANNED) === 0 && (entry.bits & STATUS_OPTIMIZED) !== 0,
);

function tierOf(bits) {
  if ((bits & STATUS_TURBOFANNED) !== 0) return 'TurboFan';
  if ((bits & STATUS_MAGLEVVED) !== 0) return 'Maglev';
  return 'baseline';
}

if (asJson) {
  process.stdout.write(`${JSON.stringify({
    harness: harnessResult,
    steadyState,
    statuses: statuses.map((entry) => ({
      name: entry.name,
      statusBits: entry.bits,
      tier: tierOf(entry.bits),
    })),
    // Advisory only � cross-process JIT scheduling noise makes these two runs
    // differ in either direction on a healthy engine.
    advisoryBailoutCounts: {
      warmupRun: warmupDeopts.length,
      fullRun: measuredDeopts.length,
      newInFullRun: advisoryNewDeopts.length,
    },
    unoptimized: unoptimized.map((entry) => entry.name),
    maglevOnly: maglevOnly.map((entry) => entry.name),
    // Filtered to the tracked functions. Unfiltered this is a map of every
    // engine function V8 compiled � several hundred entries of TypeScript
    // compiler internals, which is noise in a CI log and buries the three
    // functions a reader actually came for.
    optimizedTiers: Object.fromEntries(
      statuses
        .filter((entry) => tiers.has(entry.name))
        .map((entry) => [entry.name, tiers.get(entry.name)]),
    ),
    pass: steadyState.instabilityEvents === 0 && (nodeVersionVerified ? unoptimized.length === 0 : true),
    nodeVersionVerified,
    gate2: nodeVersionVerified ? 'checked' : 'skipped (unverified node major)',
  }, null, 2)}\n`);
} else {
  const lines = [];
  lines.push('');
  lines.push('='.repeat(72));
  lines.push('  V8 JIT SCORECARD - combat tick');
  lines.push('='.repeat(72));
  lines.push(`  node              ${process.version}`);
  lines.push(`  entities          ${harnessResult.entities}`);
  lines.push(`  ticks per phase   ${harnessResult.ticks}`);
  lines.push(`  active entities   ${harnessResult.activeEntities}   (held stable by matched churn)`);
  lines.push('');
  lines.push('  FUNCTION                          TIER       BITS');
  lines.push('  ' + '-'.repeat(52));
  for (const entry of statuses) {
    const name = entry.name.padEnd(32, ' ');
    const tier = tierOf(entry.bits).padEnd(10, ' ');
    lines.push(`  ${name}${tier}${entry.bits}`);
  }
  lines.push('');
  lines.push('  STEADY-STATE STABILITY  (sampled from inside the measured phase)');
  lines.push(`    samples taken              ${steadyState.samples}`);
  lines.push(`    samples with a deoptimised function   ${steadyState.instabilityEvents}`);
  if (unstableSamples.length > 0) {
    lines.push('');
    lines.push('    per function:');
    for (const [name, count] of unstableSamples) {
      lines.push(`      ${name.padEnd(30, ' ')} ${count} sample(s)`);
    }
    lines.push('');
    lines.push('    A function found unoptimised during the measured phase was');
    lines.push('    deoptimised and had not yet been re-optimised. The usual causes,');
    lines.push('    in the order worth checking:');
    lines.push('      wrong map / wrong instance type   a call site saw an object shape');
    lines.push('                                    it had not seen before � the');
    lines.push('                                    polymorphic / megamorphic signature.');
    lines.push('      insufficient type feedback       a path that never ran during');
    lines.push('                                    warm-up started running.');
    lines.push('      overflow                        a typed-array access left its bounds,');
    lines.push('                                    or an integer left the small-integer');
    lines.push('                                    range and became a HeapNumber.');
  }
  lines.push('');
  lines.push('  GATES');
  const stabilityPass = steadyState.instabilityEvents === 0;
  const optPass = unoptimized.length === 0;
  lines.push(`    [${stabilityPass ? 'PASS' : 'FAIL'}] no steady-state deoptimisation`);
  lines.push(`    [${nodeVersionVerified ? (optPass ? 'PASS' : 'FAIL') : 'SKIP'}] every hot function is optimised`);
  if (!nodeVersionVerified) {
    // Stated rather than quietly passed. A gate that reports a success it did not
    // verify is worse than one that reports nothing at all.
    lines.push(`            Node ${process.versions.node} is not the verified major (${VERIFIED_NODE_MAJOR}),`);
    lines.push('            and WHICH optimisation tier a function reaches is');
    lines.push('            version-dependent. Gate 1 above still applies: a');
    lines.push('            deoptimisation is one on any version.');
  } else if (!optPass) {
    lines.push(`            not optimised: ${unoptimized.map((entry) => entry.name).join(', ')}`);
  }
  if (maglevOnly.length > 0) {
    lines.push('');
    lines.push('  NOTE: Maglev-only is not a failure. Maglev is the mid-tier: optimised');
    lines.push('  code without TurboFan speculative inlining. A function that spends');
    lines.push('  its time calling into other optimised code lands here, which is correct.');
    lines.push(`        ${maglevOnly.map((entry) => entry.name).join(', ')}`);
  }
  lines.push('');
  lines.push('  CONTEXT (advisory, not gated)');
  lines.push(`    traced bailouts, warm-up run   ${warmupDeopts.length}`);
  lines.push(`    traced bailouts, full run      ${measuredDeopts.length}`);
  lines.push(`    new in the full run            ${advisoryNewDeopts.length}`);
  lines.push('    Not gated on. JIT tier-up is concurrent and its scheduling varies');
  lines.push('    per process, so these two runs differ by hundreds in either');
  lines.push('    direction on a healthy engine. Gate 1 above is the measurement;');
  lines.push('    these numbers are the trace a human reads when Gate 1 fails.');
  lines.push('='.repeat(72));
  lines.push('');
  process.stdout.write(`${lines.join('\n')}\n`);
}

if (steadyState.instabilityEvents > 0 || (nodeVersionVerified && unoptimized.length > 0)) {
  const detail = unstableSamples
    .map(([name, count]) => `  ${name}: unoptimised in ${count} of ${steadyState.samples} samples`)
    .join('\n');
  fail(
    `${steadyState.instabilityEvents} steady-state deoptimisation sample(s), `
    + `${nodeVersionVerified ? `${unoptimized.length} unoptimised function(s) at end of phase` : 'Gate 2 skipped'}`,
    detail || undefined,
  );
}

process.stdout.write('[V8 JIT] PASS\n');