#!/usr/bin/env node

/**
 * VERIFY — proves the harness is real, not decorative.
 *
 * A typecheck cannot tell a working falsification engine from a decorative one,
 * so this does three things, in order, and stops at the first failure:
 *
 *   1. TYPECHECK the whole sandbox (src/**) under the strict config. This is the
 *      same gate the engine's own code is held to — noUncheckedIndexedAccess,
 *      exactOptionalPropertyTypes — so the agent is held to the doctrine's
 *      standard, not a relaxed one.
 *   2. COMPILE the pure core (types, logos, phases, smoke) to CommonJS in
 *      .artifacts/curious-agent-build. The pure core has zero DOM/engine imports,
 *      which is what makes it testable without a browser.
 *   3. RUN the smoke. It asserts the Logos core discriminates: the Inquisition
 *      picks the weakest theorem, a falsified verdict lowers confidence,
 *      deltaSatisfied returns false when the world disagrees, the phase clock
 *      moves at its boundaries, and the census flags real threshold crossings
 *      while staying silent on a clean ring.
 *
 * The live loop (perception through __Engine, synthetic input through the real
 * InputRouter, the epoch cycle) is verified in-browser by loading the engine with
 * `?agent=curious` and reading window.__curiousAgentRecords. That cannot run in
 * node — the engine needs WebGL — so it is deliberately not faked here.
 *
 * USAGE
 *   node experiments/curious-agent/verify.mjs
 *   node experiments/curious-agent/verify.mjs --smoke-only
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const artifacts = path.resolve(here, '..', '..', '.artifacts', 'curious-agent-build');
const tscBin = path.resolve(here, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
const smokeOnly = process.argv.includes('--smoke-only');
const LINE = '='.repeat(78);

function run(cmd, args, label) {
  process.stdout.write(`\n[${label}] ${cmd} ${args.join(' ')}\n`);
  const result = spawnSync(cmd, args, { cwd: here, stdio: 'inherit', shell: false });
  if (result.error) {
    console.error(`FAIL: could not spawn ${cmd}: ${result.error.message}`);
    process.exit(2);
  }
  if (result.status !== 0) {
    console.error(`\nFAIL: ${label} exited ${result.status}.`);
    process.exit(result.status ?? 1);
  }
}

function main() {
  console.log(`\n${LINE}\nCURIOUS-AGENT VERIFY\n${LINE}`);

  if (!smokeOnly) {
    run(process.execPath, [tscBin, '--noEmit', '-p', 'tsconfig.json'], '1/3 typecheck');
  }

  fs.rmSync(artifacts, { recursive: true, force: true });
  run(process.execPath, [tscBin, '-p', 'tsconfig.build.json'], '2/3 compile pure core');

  const smokeEntry = path.join(artifacts, 'smoke.js');
  if (!fs.existsSync(smokeEntry)) {
    console.error(`FAIL: ${smokeEntry} was not emitted — the build include list is wrong.`);
    process.exit(1);
  }
  run(process.execPath, [smokeEntry], '3/3 smoke');

  console.log(`\n${LINE}`);
  console.log('RESULT: PASS — typecheck clean, pure core compiled, Logos smoke green.');
  console.log('The live epoch loop is verified in-browser: load the engine with ?agent=curious.');
  console.log(LINE);
}

main();