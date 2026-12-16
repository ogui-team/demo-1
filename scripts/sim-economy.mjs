#!/usr/bin/env node
/**
 * `npm run sim:economy` — deterministic economy simulation.
 *
 * Runs the same pure `runEconomySim` the server tests use (shared drop weights,
 * gold values, sinks) over the plan's scenario: 10,000 kills + 500 runs, one
 * hour. Reports gold/hour, rarity mix and an inflation warning when creation
 * exceeds the configured sink ceiling.
 *
 * Usage: node scripts/sim-economy.mjs [--kills=10000] [--runs=500] [--seed=7]
 */

import { runEconomySim, ECONOMY_SINKS_PER_HOUR, DEFAULT_SINK_CEILING_GOLD_PER_HOUR } from '../server/src/gameplay/EconomySim.ts';

function arg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? Number(hit.slice(prefix.length)) : fallback;
}

const kills = arg('kills', 10_000);
const runs = arg('runs', 500);
const seed = arg('seed', 7);
const floor = arg('floor', DEFAULT_SINK_CEILING_GOLD_PER_HOUR);

const result = runEconomySim({ kills, runs, seed, sinkCeilingPerHour: floor });

const fmt = (n) => Math.round(n).toLocaleString('en-US');

console.log('Aurelia Economy Simulation (1 hour, seeded)');
console.log(`  kills: ${fmt(kills)}   runs: ${fmt(runs)}   seed: ${seed}`);
console.log(`  gold created: ${fmt(result.goldCreated)}`);
console.log(`  gold sunk:    ${fmt(result.goldSunk)}`);
console.log(`  gold/hour:    ${fmt(result.goldPerHour)}`);
console.log(`  kills/hour:   ${fmt(result.killsPerHour)}`);
const rarity = Object.entries(result.rarityCounts).map(([r, c]) => `${r}=${fmt(c)}`).join('  ');
console.log(`  rarity mix:   ${rarity}`);
console.log(`  sink ceiling/hour: ${fmt(floor)} (respec ${ECONOMY_SINKS_PER_HOUR.respecCostGold} + guild-create ${ECONOMY_SINKS_PER_HOUR.guildCreateGold} + reroll ${ECONOMY_SINKS_PER_HOUR.rerollAffixBaseGold} + rent prorated)`);
console.log(`  within sink ceiling: ${result.withinSinkCeiling ? 'yes' : 'WARNING — inflation'}`);
console.log(`  runtime: ${result.durationMs.toFixed(1)} ms`);

if (!result.withinSinkCeiling) process.exitCode = 2;
