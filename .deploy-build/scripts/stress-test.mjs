#!/usr/bin/env node

/**
 * STRESS TEST RUNNER — HONEST ABOUT WHAT IT IS
 * =============================================
 *
 * WHAT THIS USED TO BE
 * --------------------
 * This script slept for two seconds and printed a fabricated result with a 95%
 * pass rate:
 *
 *     await new Promise((r) => setTimeout(r, duration));
 *     const result = generateMockTestResult(key, Math.random() > 0.05);
 *     …  "✅ GATE 0A PASS"  …
 *
 * No browser was launched. No frame was measured. `Math.random()` decided the
 * outcome, and the output claimed to be evidence about the engine's stability.
 *
 * WHY IT MATTERED MORE THAN LOOKING DUMB
 * --------------------------------------
 * A missing test is a gap. A test that reports success without testing anything is
 * a FALSE SIGNAL, and a false signal is worse than a gap: it is read as "this has
 * been covered". It was printed under "TIER 0A", phrased as a gate, and wired to
 * npm scripts, so it looked like the strongest evidence in the repository.
 *
 * Two sibling validators have the same shape — `validate:streaming` and
 * `validate:scale` define their own snapshot interfaces inside their own test
 * files and exercise a self-contained dummy. They are at least honest about it,
 * and this file now is too.
 *
 * WHAT THIS DOES NOW
 * ------------------
 * It reports what can actually be measured from a terminal, which is almost
 * nothing, and it names the commands that do the real work. It exits NON-ZERO
 * unless asked to accept itself, so nothing can silently chain a fabricated pass
 * into a release.
 *
 *   npm run test:stress              # this, exits 1
 *   npm run test:stress -- --allow   # prints the inventory and exits 0
 *   npm test                          # the unit suite — real
 *   npm run type-check                # the type gate — real
 */

import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const acceptMock = process.argv.includes('--allow');

const LINE = '='.repeat(78);

/** Read a value out of a package.json script, or null when absent. */
function scriptOf(manifestRelativePath, scriptName) {
  const manifest = path.join(projectRoot, manifestRelativePath);
  if (!existsSync(manifest)) return null;
  try {
    const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
    return parsed?.scripts?.[scriptName] ?? null;
  } catch {
    return null;
  }
}

console.log('\n' + LINE);
console.log('STRESS TEST RUNNER');
console.log(LINE);

console.log(`
This runner previously fabricated its results: it slept for two seconds and
printed a pass or fail decided by Math.random(), then reported "GATE 0A PASS".
Nothing was launched and nothing was measured.

It has been replaced rather than patched, because there was nothing to patch —
the measurement code did not exist.
`);

console.log(LINE);
console.log('WHAT IS ACTUALLY RUNNABLE FROM A TERMINAL');
console.log(LINE);
console.log(`
The engine is a browser application. Frame time, GPU time and draw calls only
exist inside a page with a live WebGL context, so a Node process cannot measure
any of the things this runner claimed to.
`);

const realCommands = [
  ['type gate', 'npm run type-check'],
  ['unit suite', 'npm test'],
  ['flight recorder harness', 'npm --prefix client run validate:flight'],
  ['streaming validation', 'npm --prefix client run validate:streaming'],
  ['scale validation', 'npm --prefix client run validate:scale'],
  ['server type gate', 'npm --prefix server run type-check'],
];

for (const [label, command] of realCommands) {
  console.log(`  ${label.padEnd(26)} ${command}`);
}

console.log(`
${LINE}
MEASURED IN THE BROWSER
${LINE}

For real frame-time evidence, use the camera fly-through's own instruments:

  npm --prefix client run dev:client

  F9            start the fly-through
  Shift+B       geometry benchmark ladder  (draw calls, triangles, GPU ms)
  Shift+P       post-processing ladder   (per-effect marginal cost)

The GPU numbers come from EXT_disjoint_timer_query_webgl2 and are reported as
` + '`ceiling = 1000 / gpuMs`' + ` — frames per second the hardware could sustain,
independent of vsync. A frame counter cannot distinguish GPU-bound from
CPU-bound from idle, because all three report the same number.

The outstanding gap is an automated browser harness. Playwright is already a
devDependency; nothing drives it yet.

${LINE}
`);

const devClient = scriptOf('client/package.json', 'dev:client');
console.log(`dev client script: ${devClient ?? '(not found)'}`);

if (acceptMock) {
  console.log('\n--allow given: exiting 0. No result was produced.\n');
  process.exit(0);
}

console.log(`
This runner produces no result, so it cannot pass. Exiting 1 on purpose: an
invented green check is the failure mode this file exists to remove, and an
invented one that cannot fail is still one.

Pass --allow if you only wanted the inventory above.
`);
process.exit(1);