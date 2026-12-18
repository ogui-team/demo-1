#!/usr/bin/env node
/**
 * `npm run bench:engine-sim` — headless engine simulation benchmark.
 *
 * Runs 1,000 fixed-timestep ticks with 200 entities and a spatial grid in plain
 * Node, reporting per-tick ms. The E24/E5 gate requires < 2 ms/tick on the
 * reference host. Uses the same pure `runEngineSimBench` the tests use.
 *
 * Usage: node scripts/bench-engine-sim.mjs [--ticks=1000] [--entities=200]
 */

import { runEngineSimBench } from '../server/src/gameplay/EngineSimBench.ts';

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.slice(name.length + 3)) : fallback;
}

const ticks = arg('ticks', 1000);
const entities = arg('entities', 200);

const result = runEngineSimBench({ ticks, entities });

const fmt = (n) => n.toFixed(3);
console.log('Engine Sim Benchmark (fixed timestep, headless Node)');
console.log(`  ticks: ${ticks}   entities: ${entities}`);
console.log(`  per tick: ${fmt(result.perTickMs)} ms   total: ${fmt(result.perTickMs * ticks)} ms`);
console.log(`  budget (<2 ms/tick): ${result.perTickMs < 2 ? 'PASS' : 'FAIL'}`);

if (result.perTickMs >= 2) process.exitCode = 2;
