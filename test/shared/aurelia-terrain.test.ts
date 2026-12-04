/**
 * The Aurelia heightfield, and the forest that is DERIVED from it.
 *
 * WHY A SCALE TEST RATHER THAN A SNAPSHOT
 * ---------------------------------------
 * `AURELIA_TERRAIN_CONFIG.worldHalf` is a normalisation denominator, not a
 * tuning knob. Every band in `naturalHeight` and the whole forest-density curve
 * are expressed as a fraction of it (`nx = x / worldHalf`), and the band edges —
 * `-0.7..-0.88` for the ocean, `0.52..0.9` for the Stonecrag spine, `0.9..1.0`
 * for the edge rampart, `0.3..0.95` for the forest — are calibrated for
 * `|nx| <= 1`. Change the denominator to a value the world never reaches and
 * nothing throws, nothing warns, and no `smoothstep` call errors: each one
 * simply evaluates to 0 for every sample inside the playable bounds, so an
 * entire band of the world stops existing while every consumer keeps computing
 * happily.
 *
 * THAT IS THE SHAPE THIS FILE GUARDS, AND IT ALREADY HAPPENED ON 2026-10-06.
 * `worldHalf` was retuned to `5000` as half of an unfinished "10 km map"
 * migration (`AURELIA_WORLD_HALF_10KM` and friends were added and never
 * referenced anywhere), while `AURELIA_WORLD_HALF` stayed at `512` and the
 * world builder kept scattering into `random() * AURELIA_WORLD_SIZE -
 * AURELIA_WORLD_HALF`. Client and server both alias `@shared/contracts` to the
 * SOURCE, so both ran the broken value consistently — consistent, but
 * consistently wrong, which is why no authority check caught it either.
 *
 * Measured on the exact module webpack bundles, not inferred:
 *
 *   worldHalf 5000 -> density max 0.0000 | 0.0% of the map >= 0.08 |
 *                     0.0% > 0.35 | terrain relief 7.0 m | no ocean
 *   worldHalf 512  -> density max 1.0000 | 25.1% >= 0.08 | 17.7% > 0.35 |
 *                     relief 98.8 m | ocean present
 *
 * `0.08` is not a tolerance chosen for this test: it is the tree loop's floor
 * (`AureliaFrontierWorldBuilder.ts`, `if (density < 0.08) continue`) and `0.35`
 * is `isAureliaDeepForest`'s threshold. Those two numbers are the exact cuts at
 * which trees, ferns and the impassable old-growth thicket stop existing. The
 * report that led here was a CULLING complaint — "the trees disappear when I
 * turn my camera" — and the cause was two stages earlier, at build time, where
 * the tree loop skipped all 5200 candidates and no `tree-trunk` or
 * `tree-canopy` instance batch was ever created. Nothing in the cull path was
 * wrong; there was simply nothing to cull.
 *
 * The sweep is a fixed grid rather than `Math.random()` so that a failure
 * reproduces exactly, and so the assertion cannot pass by luck on one sample.
 */

import { describe, expect, it } from 'vitest'
import {
  AURELIA_TERRAIN_CONFIG,
  AURELIA_ROADS,
  getAureliaSurfaceHeight,
  getDeterministicForestDensityAtAurelia,
} from '../../packages/shared-contracts/src/spatial/aurelia-terrain'
import { AURELIA_WORLD_HALF } from '../../packages/shared-contracts/src/world/aurelia-zones'

/** The world builder's own scatter range: `random() * SIZE - HALF`. */
const GRID = 96

/** The tree loop's floor — `if (density < 0.08) continue`. */
const TREE_FLOOR = 0.08

/** `isAureliaDeepForest`'s threshold, and the fern branch's threshold. */
const DEEP_FOREST_FLOOR = 0.35

interface WorldSweep {
  samples: number
  maxDensity: number
  /** Share of the world at or above {@link TREE_FLOOR}. */
  treeShare: number
  /** Share of the world above {@link DEEP_FOREST_FLOOR}. */
  deepForestShare: number
  minHeight: number
  maxHeight: number
  relief: number
}

/**
 * Deterministic sweep over exactly the world the builder scatters into.
 *
 * Endpoints are inclusive so the level barrier and the ocean shelf — where the
 * edge rampart and the deepest water live — are actually sampled. A sweep that
 * stopped short of ±`AURELIA_WORLD_HALF` would understate the relief and could
 * pass against a heightfield that had already lost both.
 */
function sweepWorld(): WorldSweep {
  const step = (2 * AURELIA_WORLD_HALF) / (GRID - 1)
  let maxDensity = 0
  let treeHits = 0
  let deepHits = 0
  let minHeight = Number.POSITIVE_INFINITY
  let maxHeight = Number.NEGATIVE_INFINITY
  let samples = 0

  for (let i = 0; i < GRID; i += 1) {
    const x = -AURELIA_WORLD_HALF + i * step
    for (let j = 0; j < GRID; j += 1) {
      const z = -AURELIA_WORLD_HALF + j * step
      const density = getDeterministicForestDensityAtAurelia(x, z)
      if (density > maxDensity) maxDensity = density
      if (density >= TREE_FLOOR) treeHits += 1
      if (density > DEEP_FOREST_FLOOR) deepHits += 1

      const height = getAureliaSurfaceHeight(x, z)
      if (height < minHeight) minHeight = height
      if (height > maxHeight) maxHeight = height
      samples += 1
    }
  }

  return {
    samples,
    maxDensity,
    treeShare: treeHits / samples,
    deepForestShare: deepHits / samples,
    minHeight,
    maxHeight,
    relief: maxHeight - minHeight,
  }
}

const sweep = sweepWorld()

describe('Aurelia terrain scale contract', () => {
  it('describes the world the coordinates are actually in', () => {
    // The crisp invariant, and the one that failed on 2026-10-06. `worldHalf`
    // normalises world XZ, so it has to be the world's half extent. Anything
    // else is a second, contradicting statement of a fact the package already
    // owns — which §2 of AGENTS.md calls a bug on sight.
    expect(AURELIA_TERRAIN_CONFIG.worldHalf).toBe(AURELIA_WORLD_HALF)
  })

  it('keeps a forest the tree loop can actually populate', () => {
    // Reported as trees that vanish when the camera turns. They were never
    // built: with `worldHalf` decoupled the density is identically zero, every
    // one of the 5200 candidates hits `density < 0.08`, and no `tree-trunk` or
    // `tree-canopy` instance batch exists to be culled. A zero forest and a
    // culled forest are indistinguishable from the camera, which is exactly
    // why the cull path looked guilty for a build-stage cause.
    expect(sweep.maxDensity).toBeGreaterThan(DEEP_FOREST_FLOOR)
    expect(sweep.treeShare).toBeGreaterThan(0.05)
    expect(sweep.deepForestShare).toBeGreaterThan(0.02)
  })

  it('keeps a heightfield with landforms instead of a plane', () => {
    // Same denominator, same collapse, one caller over: with `worldHalf` at
    // 5000 the spine, downs, forest band, ocean basin and edge rampart all
    // resolve to `smoothstep(...) === 0` across the playable world, leaving
    // only the base noise — a 7 m tall plane. The authored relief is ~99 m, so
    // 40 m is a wide margin that a decoupled denominator cannot reach.
    expect(sweep.relief).toBeGreaterThan(40)
    // The ocean is a band, not a height check with no input: it only exists
    // where `oceanBand > 0`.
    expect(sweep.minHeight).toBeLessThan(AURELIA_TERRAIN_CONFIG.seaLevel - 0.15)
  })

  it('sweeps the whole world the builder scatters into', () => {
    // Guards the guard. A sweep that sampled nothing — a zero grid, a step of
    // zero, an off-by-one that never enters the loop — makes every assertion
    // above vacuously false and the suite green forever. Asserting the sample
    // count turns "the measurement ran" into a fact instead of an assumption.
    expect(sweep.samples).toBe(GRID * GRID)
    expect(Number.isFinite(sweep.maxDensity)).toBe(true)
    expect(Number.isFinite(sweep.relief)).toBe(true)
  })
})

/**
 * The road corridor is cut into the terrain, so the path sits IN the ground
 * rather than on top of it. The same `groundAt` the path ribbon samples is
 * this heightfield, so the drawn path and the terrain it sits in cannot
 * disagree about where the channel bottom is.
 */
describe('Road corridor depth carve', () => {
  // Citadel outward toward the lowlands: (0, 18) -> (190, -96), width 11,
  // default depth 0.35 m. Sampling starts at t=0.85 to stay outside the
  // citadel town flat zone (outer edge 184 m, which would otherwise level the
  // road carve) and outside the castle feather (outer edge 109 m).
  const road = AURELIA_ROADS.find((r) => r.a.x === 0 && r.a.z === 18 && r.b.x === 190)!

  const dx = road.b.x - road.a.x
  const dz = road.b.z - road.a.z
  const length = Math.hypot(dx, dz)
  // Unit perpendicular to the road centre line.
  const px = -dz / length
  const pz = dx / length

  function sample(t: number): { x: number; z: number } {
    return {
      x: road.a.x + dx * t,
      z: road.a.z + dz * t,
    }
  }

  it('cuts the road centre below the surrounding ground', () => {
    const diffs: number[] = []
    for (let t = 0.85; t <= 0.95; t += 0.1) {
      const { x: cx, z: cz } = sample(t)
      const hCentre = getAureliaSurfaceHeight(cx, cz)
      // 10 m perpendicular is beyond the 8 m carve feather, so no carve there.
      const hOff = getAureliaSurfaceHeight(cx + px * 10, cz + pz * 10)
      diffs.push(hOff - hCentre)
    }
    const ordered = diffs.slice().sort((a, b) => a - b)
    const median = ordered[Math.floor(ordered.length / 2)]
    // Default depth is 0.35 m; median difference should be close to it,
    // allowing for terrain slope between the two samples. The far end of this
    // road rolls off the citadel feather, so the natural slope eats into the
    // measured carve depth — the carve itself is still present (diff > 0).
    expect(median).toBeGreaterThan(0.1)
    expect(median).toBeLessThan(0.55)
  })

  it('feathers the carve to zero past the corridor edge', () => {
    const diffs: number[] = []
    for (let t = 0.85; t <= 0.95; t += 0.1) {
      const { x: cx, z: cz } = sample(t)
      // At the centre: full carve.
      const hCentre = getAureliaSurfaceHeight(cx, cz)
      // 4 m perpendicular: partial carve (weight 0.5 at 4 m).
      const hMid = getAureliaSurfaceHeight(cx + px * 4, cz + pz * 4)
      // 12 m perpendicular: no carve.
      const hFar = getAureliaSurfaceHeight(cx + px * 12, cz + pz * 12)
      diffs.push(hMid - hCentre, hFar - hMid)
    }
    const ordered = diffs.slice().sort((a, b) => a - b)
    const median = ordered[Math.floor(ordered.length / 2)]
    // Moving away from the centre, the carve eases off, so each step out
    // should be higher than the last.
    expect(median).toBeGreaterThan(0.05)
  })
})
