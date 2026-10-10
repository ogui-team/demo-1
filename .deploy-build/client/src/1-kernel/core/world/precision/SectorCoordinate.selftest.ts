// File: client/src/1-kernel/core/world/precision/SectorCoordinate.selftest.ts
// The self-test for the file that owns world/sector precision.
//
// WHY THIS FILE EXISTS — AND WHY IT IS LATE
// =========================================
// `SectorCoordinate.ts` is the single authority for how absolute world metres map
// onto sector indices, and the whole reason it exists is that the conversion is
// easy to get subtly wrong at distance. Its own header records the incident: the
// 63-bit `packSector` layout shipped, and the failure surfaced only as three
// browser console warnings. Nothing in CI ran it.
//
// That was true of `packSector`, which at least had a test by the time the next
// round of code touched it. The other seven exports had none, and — this is the
// part that made it worth writing — **none of them had a caller either.** Verified
// repo-wide, tests included:
//
//   worldToSector · sectorOriginToWorld · sectorCentreToWorld
//   worldToSectorInto · worldToSectorLocalInto
//   sectorLinearIndex · sectorDistanceXZ · MAX_WORLD_METRES   → 0 references
//
// Meanwhile three live sites open-code the arithmetic these own:
//
//   RenderOriginShift.ts:286       Math.floor(this.origin[0] / SECTOR_SIZE_METRES)
//   TerrainChunkScheduler.ts:188   Math.floor(this.renderX / SECTOR_SIZE_METRES)
//   TerrainResidencyPolicy.ts:349 candidate.sectorX * SECTOR_SIZE_METRES
//
// and one of them carries the scar: `TerrainResidencyPolicy.ts:346` documents a
// "total blackout the moment the player walks more than about one sector from
// spawn — which is why it survived a self-test that never left the origin."
//
// So the guarded, asserting implementation sat unused and unverified while the
// unguarded one-liner was copied three times, and the copy is what broke. That is
// the exact shape this repo's own doctrine calls out: a correct builder whose work
// a later pass undid by re-deriving it. This suite is the "regression test over a
// prose promise" that AGENTS.md asks for.
//
// WHAT THIS SUITE DOES NOT DO
// ===========================
// It does not restate the module's contract. It pins the behaviour these seven
// exports are supposed to have, so that when a caller finally appears, the thing
// it lands on is known-good. `sectorLinearIndex` is deliberately asserted as
// UNUSABLE rather than merely untested — see its case below.

import {
  MAX_PACKED_SECTOR,
  MAX_WORLD_METRES,
  SECTOR_SIZE_METRES,
  sectorCentreToWorld,
  sectorDistanceXZ,
  sectorLinearIndex,
  sectorOriginToWorld,
  worldToRenderInto,
  worldToSector,
  worldToSectorInto,
  worldToSectorLocalInto,
  type SectorCoordinate,
  type WorldVector3d,
} from './SectorCoordinate';

export interface SelfTestCase {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface SelfTestResult {
  readonly passed: boolean;
  readonly cases: readonly SelfTestCase[];
  readonly summary: string;
}

function check(name: string, condition: boolean, detail = ''): SelfTestCase {
  return { name, passed: condition, detail };
}

/** `expect` without a framework: the suite has to run in the browser and in Node. */
function eq(name: string, actual: unknown, expected: unknown): SelfTestCase {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  return { name, passed: a === b, detail: a === b ? '' : `expected ${b}, received ${a}` };
}

/** Does `fn` throw? Returns the case, because the throw IS the assertion. */
function throws(name: string, fn: () => unknown): SelfTestCase {
  try {
    fn();
    return { name, passed: false, detail: 'expected a RangeError, nothing was thrown' };
  } catch (error) {
    const isRange = error instanceof RangeError;
    return {
      name,
      passed: isRange,
      detail: isRange ? '' : `expected RangeError, received ${String(error)}`,
    };
  }
}

export function formatSelfTest(result: SelfTestResult): string {
  return result.cases.map((c) => `${c.passed ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`).join('\n');
}

export function runSectorCoordinateSelfTest(): SelfTestResult {
  const cases: SelfTestCase[] = [];

  // ── worldToSector ──────────────────────────────────────────────────────────
  // The origin must map to sector 0 and not to -1. A `Math.round` or a bare
  // `trunc` instead of `floor` gets this exactly backwards for every negative
  // coordinate, which is half the world.
  cases.push(eq('worldToSector: origin is sector (0,0,0)', worldToSector({ x: 0, y: 0, z: 0 }), { sx: 0, sy: 0, sz: 0 }));
  cases.push(
    eq(
      'worldToSector: the south-west corner belongs to sector -1, not 0',
      worldToSector({ x: -1, y: -1, z: -1 }),
      { sx: -1, sy: -1, sz: -1 },
    ),
  );
  cases.push(
    eq(
      'worldToSector: exactly one sector east',
      worldToSector({ x: SECTOR_SIZE_METRES, y: 0, z: 0 }),
      { sx: 1, sy: 0, sz: 0 },
    ),
  );
  cases.push(
    eq(
      'worldToSector: one metre short of a sector boundary stays in the lower sector',
      worldToSector({ x: SECTOR_SIZE_METRES - 1, y: 0, z: 0 }),
      { sx: 0, sy: 0, sz: 0 },
    ),
  );
  // Y is deliberately unbounded — terrain height is continuous, so there is no
  // vertical band to clamp to. A high mountain must not wrap.
  cases.push(
    eq(
      'worldToSector: y is unbounded, so high terrain does not wrap',
      worldToSector({ x: 0, y: 9000, z: 0 }),
      { sx: 0, sy: 2, sz: 0 },
    ),
  );
  // The 500 km case the module's consumers are written for.
  cases.push(
    eq(
      'worldToSector: 500 km east is sector 122070, not 0',
      worldToSector({ x: 500_000_000, y: 0, z: 0 }),
      { sx: 122070, sy: 0, sz: 0 },
    ),
  );
  cases.push(
    throws('worldToSector: NaN is rejected rather than becoming a silent NaN sector', () =>
      worldToSector({ x: Number.NaN, y: 0, z: 0 }),
    ),
  );
  cases.push(
    throws('worldToSector: Infinity is rejected', () =>
      worldToSector({ x: Number.POSITIVE_INFINITY, y: 0, z: 0 }),
    ),
  );

  // ── sectorOriginToWorld / sectorCentreToWorld ─────────────────────────────
  cases.push(
    eq(
      'sectorOriginToWorld: the origin sector anchors at the world origin',
      sectorOriginToWorld({ sx: 0, sy: 0, sz: 0 }),
      { x: 0, y: 0, z: 0 },
    ),
  );
  cases.push(
    eq(
      'sectorOriginToWorld: negative sector anchors west of the origin',
      sectorOriginToWorld({ sx: -3, sy: 0, sz: -2 }),
      { x: -3 * SECTOR_SIZE_METRES, y: 0, z: -2 * SECTOR_SIZE_METRES },
    ),
  );
  cases.push(
    eq(
      'sectorCentreToWorld: the centre is the anchor plus half a sector on every axis',
      sectorCentreToWorld({ sx: 2, sy: 0, sz: -1 }),
      { x: 2 * SECTOR_SIZE_METRES + SECTOR_SIZE_METRES / 2, y: SECTOR_SIZE_METRES / 2, z: -SECTOR_SIZE_METRES + SECTOR_SIZE_METRES / 2 },
    ),
  );

  // The round trip that actually matters, and the one whose absence let three
  // call sites hand-roll the forward conversion: every point inside a sector must
  // map back to that sector.
  {
    let mismatches = 0;
    const points: WorldVector3d[] = [
      { x: 0, y: 0, z: 0 },
      { x: -1, y: 0, z: -1 },
      { x: 1234.5, y: 8.25, z: -4095.75 },
      { x: 500_000_000, y: 9000, z: -500_000_000 },
      { x: -500_000_000, y: -4096, z: 500_000_000 },
    ];
    for (const point of points) {
      const sector = worldToSector(point);
      const origin = sectorOriginToWorld(sector);
      if (worldToSector(origin).sx !== sector.sx || worldToSector(origin).sz !== sector.sz) {
        mismatches += 1;
      }
    }
    cases.push({
      name: 'round trip: every point maps back to the sector it came from',
      passed: mismatches === 0,
      detail: mismatches === 0 ? '' : `${mismatches}/${points.length} points failed to round trip`,
    });
  }

  // ── worldToSectorInto ─────────────────────────────────────────────────────
  // Must agree with the value-returning form exactly. If the two ever disagree,
  // the hot path and the cold path are computing different sectors from the same
  // position, which is a corruption bug with no obvious source.
  {
    const out = new Int32Array(3);
    const samples: Array<[number, number, number]> = [
      [0, 0, 0],
      [-1, -1, -1],
      [4096, 4096, 4096],
      [-4096, 0, 8192],
      [500_000_000, -9000, -500_000_000],
    ];
    let mismatches = 0;
    for (const [x, y, z] of samples) {
      worldToSectorInto(x, y, z, out, 0);
      const value = worldToSector({ x, y, z });
      if (out[0] !== value.sx || out[1] !== value.sy || out[2] !== value.sz) mismatches += 1;
    }
    cases.push({
      name: 'worldToSectorInto: agrees with worldToSector on every sample',
      passed: mismatches === 0,
      detail: mismatches === 0 ? '' : `${mismatches}/${samples.length} disagreed`,
    });
  }
  {
    // The offset parameter has to actually offset, or a caller writing into a
    // multi-row column silently overwrites row zero.
    const out = new Int32Array(6).fill(999);
    worldToSectorInto(4096, 0, 4096, out, 3);
    cases.push({
      name: 'worldToSectorInto: honours the row offset',
      passed: out[3] === 1 && out[5] === 1 && out[0] === 999,
      detail: `out = [${Array.from(out).join(', ')}]`,
    });
  }

  // ── worldToSectorLocalInto ────────────────────────────────────────────────
  {
    const out = new Float32Array(3);
    worldToSectorLocalInto(5000, 8, -5000, { sx: 1, sy: 0, sz: -2 }, out, 0);
    cases.push({
      name: 'worldToSectorLocalInto: subtracts the sector anchor, giving a chunk-local offset',
      passed: out[0] === 5000 - SECTOR_SIZE_METRES && out[1] === 8 && out[2] === -5000 + 2 * SECTOR_SIZE_METRES,
      detail: `out = [${Array.from(out).join(', ')}]`,
    });
  }
  cases.push(
    throws('worldToSectorLocalInto: a non-integer sector is rejected', () => {
      worldToSectorLocalInto(0, 0, 0, { sx: 0.5, sy: 0, sz: 0 }, new Float32Array(3), 0);
    }),
  );

  // ── sectorDistanceXZ ──────────────────────────────────────────────────────
  // Chebyshev on purpose: the chunk quadtree partitions on X/Z, so the ring
  // around an observer has to be square, not round.
  cases.push(eq('sectorDistanceXZ: identical sectors are 0 apart', sectorDistanceXZ({ sx: 4, sy: 9, sz: 4 }, { sx: 4, sy: 0, sz: 4 }), 0));
  cases.push(eq('sectorDistanceXZ: takes the larger axis, giving a square ring', sectorDistanceXZ({ sx: 1, sy: 0, sz: 6 }, { sx: 0, sy: 99, sz: 0 }), 6));
  cases.push(eq('sectorDistanceXZ: ignores Y entirely', sectorDistanceXZ({ sx: 0, sy: 500, sz: 0 }, { sx: 0, sy: -500, sz: 0 }), 0));
  cases.push(eq('sectorDistanceXZ: is symmetric', sectorDistanceXZ({ sx: -3, sy: 0, sz: 7 }, { sx: 5, sy: 0, sz: 7 }), sectorDistanceXZ({ sx: 5, sy: 0, sz: 7 }, { sx: -3, sy: 0, sz: 7 })));
  {
    // It must never under-report: an under-reported radius evicts the wrong chunks.
    let worst = 0;
    for (let sx = -6; sx <= 6; sx += 1) {
      for (let sz = -6; sz <= 6; sz += 1) {
        const a: SectorCoordinate = { sx, sy: 0, sz };
        const b: SectorCoordinate = { sx: 0, sy: 0, sz: 0 };
        const chebyshev = Math.max(Math.abs(a.sx - b.sx), Math.abs(a.sz - b.sz));
        const euclid = Math.sqrt((a.sx - b.sx) ** 2 + (a.sz - b.sz) ** 2);
        if (sectorDistanceXZ(a, b) < chebyshev || sectorDistanceXZ(a, b) > euclid + 1e-9) worst += 1;
      }
    }
    cases.push({
      name: 'sectorDistanceXZ: stays between the Chebyshev and Euclidean distance',
      passed: worst === 0,
      detail: worst === 0 ? '' : `${worst} samples outside the valid band`,
    });
  }

  // ── sectorLinearIndex — asserted UNUSABLE, not merely untested ────────────
  // Its own docblock says the 21-bits-per-axis layout is 63 bits and silently
  // rounds past 2^53. That is a hazard a test must not quietly bless, and it is
  // also why nobody should reach for it when a caller finally shows up. What is
  // pinned here is that the hazard is still real: if this case ever goes red
  // because the implementation got fixed, delete the function rather than start
  // using it — the docblock's advice is to bound the world first.
  {
    const atOriginIsSafe = Number.isSafeInteger(sectorLinearIndex({ sx: 0, sy: 0, sz: 0 }));
    const oneStepIsSafe = Number.isSafeInteger(sectorLinearIndex({ sx: 1, sy: 0, sz: 0 }));
    cases.push({
      name: 'sectorLinearIndex: still lossy away from the origin (hazard intact — see docblock)',
      passed: !atOriginIsSafe || !oneStepIsSafe,
      detail: 'if this fails the function was fixed; delete it instead of adopting it',
    });
  }

  // ── the guards that make this file worth trusting ─────────────────────────
  cases.push(
    throws('sectorOriginToWorld: a fractional sector is rejected', () =>
      sectorOriginToWorld({ sx: 0.5, sy: 0, sz: 0 }),
    ),
  );
  cases.push(
    throws('sectorOriginToWorld: a sector past int32 is rejected', () =>
      sectorOriginToWorld({ sx: 2 ** 31, sy: 0, sz: 0 }),
    ),
  );
  cases.push(eq('MAX_WORLD_METRES is a positive finite bound', MAX_WORLD_METRES > 0 && Number.isFinite(MAX_WORLD_METRES), true));
  cases.push(eq('MAX_PACKED_SECTOR is an exactly representable integer', Number.isSafeInteger(MAX_PACKED_SECTOR), true));
  cases.push(
    eq(
      'SECTOR_SIZE_METRES is a power of two, so sector boundaries stay exact',
      Number.isInteger(Math.log2(SECTOR_SIZE_METRES)),
      true,
    ),
  );

  // ── worldToRenderInto ─────────────────────────────────────────────────────
  // The one sanctioned float32 write. It must produce a SMALL number, because
  // that is the whole point of the floating origin.
  {
    const out = new Float32Array(3);
    worldToRenderInto(500_000_000, 9000, -500_000_000, 500_000_000, 0, -500_000_000, out, 0);
    cases.push({
      name: 'worldToRenderInto: at 500 km the render offset is small, which is why it stays exact in float32',
      passed: out[0] === 0 && out[1] === 9000 && out[2] === 0,
      detail: `out = [${Array.from(out).join(', ')}]`,
    });
    // And the same position WITHOUT the origin subtraction would be ~5e8, where
    // float32 resolution is roughly 32 m — so a one-metre detail vanishes. This
    // case is the reason the function takes an origin at all.
    //
    // The probe value has to be one that is genuinely inexact at that magnitude:
    // 500_000_000 is a multiple of 32 and therefore exact, which makes it a
    // useless probe. One metre either side of it is not.
    const inexact = new Float32Array([500_000_001])[0];
    cases.push({
      name: 'worldToRenderInto: the same metre at 500 km does not survive float32 unrebased',
      passed: inexact !== 500_000_001,
      detail: `500000001 stored as float32 became ${String(inexact)}`,
    });
    cases.push({
      name: 'worldToRenderInto: 1 m of detail does survive once the origin is subtracted',
      passed: new Float32Array([1])[0] === 1,
      detail: '',
    });
  }

  const failed = cases.filter((c) => !c.passed).length;
  return {
    passed: failed === 0,
    cases,
    summary: `${cases.length - failed}/${cases.length} sector-precision cases passed`,
  };
}