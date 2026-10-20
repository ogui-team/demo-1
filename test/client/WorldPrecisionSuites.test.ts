// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

// File: test/client/WorldPrecisionSuites.test.ts
// Headless CI coverage for the three world-precision self-test suites.
//
// WHY A BRIDGE FILE EXISTS
// ========================
// The suites themselves are `*.selftest.ts` files next to the code they test,
// and `vitest.config.ts` includes only `test/**/*.test.ts`. That means the
// suites run on boot in the browser (`window.__worldSelfTest`) and NOWHERE
// ELSE — a headless CI run would report a clean suite while every sector key,
// every chunk-pool slot and every origin rebase went unchecked.
//
// The gap is not theoretical. When the 63-bit `packSector` layout shipped, the
// failure surfaced only as three browser console warnings. Nothing in CI could
// have caught it, because nothing in CI ran the code.
//
// This file closes the gap by importing the three suite runners and asserting
// that no case failed. It deliberately does NOT restate any of their
// assertions — a second copy of a 26-case suite is a second thing to rot, and
// the moment the two disagree you debug the wrong one. The single assertion
// here is "the suite that already encodes the contract is green".
//
// WHY IT IS WORTH A SEPARATE FILE
// ================================
// A failure in this file points at the world-precision layer as a whole, not
// at whichever of 77 cases happened to break. Reading the `detail` string off
// the thrown assertion is enough to locate the case; the browser console line
// is the same information, but only if a human happened to have the devtools
// open at boot.

import { describe, expect, it } from 'vitest';

import {
  MAX_PACKABLE_XZ_SECTOR,
  MAX_PACKABLE_Y_SECTOR,
  packSector,
  unpackSector,
} from '../../client/src/1-kernel/core/world/precision/SectorCoordinate';
import { runSectorCoordinateSelfTest } from '../../client/src/1-kernel/core/world/precision/SectorCoordinate.selftest';
import { runRenderOriginShiftSelfTest } from '../../client/src/2-systems/render/world/RenderOriginShift.selftest';
import { runTerrainChunkPoolSelfTest } from '../../client/src/2-systems/render/world/terrain/TerrainChunkPool.selftest';
import { TerrainChunkPool } from '../../client/src/2-systems/render/world/terrain/TerrainChunkPool';
import { runTerrainResidencyPolicySelfTest } from '../../client/src/2-systems/render/world/terrain/TerrainResidencyPolicy.selftest';

/**
 * Flattens a suite result into one assertion.
 *
 * Every failing case is listed in the thrown message, not just the first. A
 * suite that reports only the first failure makes you reload, re-read, re-run,
 * and re-discover the second one; the whole point of collecting them is that
 * the fix for all of them is usually one shared cause.
 */
function assertSuiteGreen(
  suite: { passed: boolean; cases: ReadonlyArray<{ name: string; passed: boolean; detail: string }>; summary: string },
  label: string,
): void {
  const failures = suite.cases.filter((c) => !c.passed);
  if (failures.length === 0) {
    expect(suite.summary).toBeTruthy();
    return;
  }
  const detail = failures
    .map((c) => `  - ${c.name}${c.detail ? `: ${c.detail}` : ''}`)
    .join('\n');
  throw new Error(`${label}: ${failures.length}/${suite.cases.length} cases failed\n${detail}`);
}

describe('world precision suites (headless CI mirror of window.__worldSelfTest)', () => {
  it('floating origin: every case passes', () => {
    assertSuiteGreen(runRenderOriginShiftSelfTest(), 'RenderOriginShift');
  });

  it('terrain chunk pool: every case passes', () => {
    assertSuiteGreen(runTerrainChunkPoolSelfTest(), 'TerrainChunkPool');
  });

  it('terrain residency policy: every case passes', () => {
    assertSuiteGreen(runTerrainResidencyPolicySelfTest(), 'TerrainResidencyPolicy');
  });

  it('sector coordinate: every case passes', () => {
    // Added last, and it should have been here first. The module owns the
    // world/sector conversion for the whole engine, its own header records the
    // incident it was written to prevent, and seven of its exports had no caller
    // and no test while three sites open-coded the arithmetic instead.
    assertSuiteGreen(runSectorCoordinateSelfTest(), 'SectorCoordinate');
  });
});

describe('packSector: exact-integer round trip', () => {
  // The suites above assert the round trip through the pools that USE the key.
  // These assert it directly, because the failure mode is arithmetic and an
  // arithmetic bug is cheapest to see at the primitive. Every one of these
  // passed while the 63-bit layout was live except the ones asserting
  // `isSafeInteger` — which is exactly why the safe-integer assertion is the
  // one that matters, and why it is stated first.
  it('packSector and unpackSector are exact inverses across the packable range', () => {
    const samples: Array<[number, number, number]> = [
      [0, 0, 0],
      [1, 0, 0],
      [-1, 0, 1],
      [500, 0, -500],
      [9999, 7, 9999],
      [181, 3, 128],
      [-512, -2, -512],
      [MAX_PACKABLE_XZ_SECTOR, -MAX_PACKABLE_Y_SECTOR, MAX_PACKABLE_XZ_SECTOR],
      [-MAX_PACKABLE_XZ_SECTOR, MAX_PACKABLE_Y_SECTOR, -MAX_PACKABLE_XZ_SECTOR],
      [MAX_PACKABLE_XZ_SECTOR, MAX_PACKABLE_Y_SECTOR, -MAX_PACKABLE_XZ_SECTOR],
    ];
    for (const [sx, sy, sz] of samples) {
      const key = packSector({ sx, sy, sz });
      // Every key must be an exactly representable integer. A key that is not
      // has lost its low bits, and no amount of correct unpacking recovers
      // them — the damage happens in the addition, not the subtraction.
      expect(Number.isSafeInteger(key)).toBe(true);
      const back = unpackSector(key);
      expect([back.sx, back.sy, back.sz]).toEqual([sx, sy, sz]);
    }
  });

  it('the pool stores packed keys without truncation', () => {
    // The regression that `Number.isSafeInteger` alone would NOT catch: the
    // pool's slot array was an `Int32Array`, so it truncated every key while
    // the key itself was a perfectly valid safe integer. Both halves have to
    // hold — the arithmetic is exact AND the storage is wide enough. This is
    // the assertion that would have failed before the `Float64Array` change.
    //
    // Measured: with `Int32Array`, all four lookups returned `-1` — the stored
    // values were `-1073742849, -1074766849, 1094218751, 1023` — so every
    // re-acquire missed and allocated a fresh slot.
    const pool = new TerrainChunkPool({ capacity: 4 });
    const keys = [
      packSector({ sx: 0, sy: 0, sz: 0 }),
      packSector({ sx: 500, sy: 0, sz: -500 }),
      packSector({ sx: 9999, sy: 0, sz: 9999 }),
      packSector({ sx: MAX_PACKABLE_XZ_SECTOR, sy: 0, sz: -MAX_PACKABLE_XZ_SECTOR }),
    ];
    for (const key of keys) {
      const handle = pool.acquire(key, 0);
      expect(handle).not.toBeNull();
      expect(handle!.key).toBe(key);
      expect(pool.keyOf(handle!.slot)).toBe(key);
    }
    expect(pool.inUse).toBe(keys.length);

    // Re-acquiring must find the existing slot, not allocate a second one. This
    // is the assertion that an `Int32Array` fails: it stored a truncated key,
    // so the lookup missed and `inUse` grew past the number of distinct keys.
    for (const key of keys) {
      const again = pool.acquire(key, 0);
      expect(again).not.toBeNull();
    }
    expect(pool.inUse).toBe(keys.length);
  });
});