/**
 * Diff two `measure-pack-aoi.mjs` runs and say which one was cheaper.
 *
 * The comparison is per player, and that is the whole point: with the filter OFF
 * the server sends one shared stream, so the total is already the per-player cost.
 * With the filter ON the total covers every recipient, so dividing by the player
 * count is what makes the two numbers mean the same thing.
 *
 * USAGE
 *   node scripts/compare-pack-aoi.mjs aoi-off.json aoi-on.json
 */

import { readFile } from 'node:fs/promises';

async function load(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    console.error(`compare-pack-aoi: cannot read ${path} (${error.message})`);
    process.exit(2);
  }
}

function perPlayerBytes(run) {
  if (run.aoiEnabled === false) {
    return typeof run.unfilteredBytesPerSecond === 'number' ? run.unfilteredBytesPerSecond : null;
  }
  return typeof run.aoiBytesPerSecondPerPlayer === 'number' ? run.aoiBytesPerSecondPerPlayer : null;
}

function label(run) {
  return `${run.url} · ${run.samples} samples over ${run.elapsedSeconds}s · ${run.players} player(s) · aoi=${run.aoiEnabled}`;
}

const [offPath, onPath] = process.argv.slice(2);
if (!offPath || !onPath) {
  console.error('usage: node scripts/compare-pack-aoi.mjs <aoi-off.json> <aoi-on.json>');
  process.exit(2);
}

const off = await load(offPath);
const on = await load(onPath);

console.log(`baseline (filter off) : ${label(off)}`);
console.log(`candidate (filter on) : ${label(on)}`);

const baseline = perPlayerBytes(off);
const candidate = perPlayerBytes(on);

if (baseline === null || candidate === null) {
  console.error('one of the runs did not report a per-player byte rate — is /status missing frontierPackSender?');
  process.exit(1);
}

const saved = baseline - candidate;
const percent = baseline === 0 ? null : (saved / baseline) * 100;

console.log('');
console.log(`unfiltered bytes/s/player : ${baseline.toFixed(1)}`);
console.log(`filtered   bytes/s/player : ${candidate.toFixed(1)}`);
console.log(`saved                    : ${saved.toFixed(1)} bytes/s${percent === null ? '' : ` (${percent.toFixed(1)}%)`}`);
console.log('');

// A run that improved the ratio but kept every mob inside the radius was not
// cheaper, it was identical. Say so rather than letting the headline number stand.
const ratio = typeof on.deliveredRatio === 'number' ? on.deliveredRatio : null;
if (ratio !== null && ratio > 0.9) {
  console.log('WARNING deliveredRatio is above 0.9 — the players stood close enough that the');
  console.log('         filter withheld almost nothing. Move them apart and measure again before');
  console.log('         believing any number above.');
  console.log('');
}

if (typeof on.membershipForcedFulls === 'number' && on.membershipForcedFulls > (on.samples * 20)) {
  console.log('WARNING membershipForcedFulls is climbing faster than one per send per player —');
  console.log('         boundary crossings are dominating. The filter is paying for full frames.');
  console.log('');
}

if (candidate > baseline) {
  console.log('RESULT the filtered path was MORE expensive. Keeping FRONTIER_PACK_AOI unset.');
  process.exit(1);
}
console.log('RESULT the filtered path is cheaper. The flag can stay a candidate for default-on.');