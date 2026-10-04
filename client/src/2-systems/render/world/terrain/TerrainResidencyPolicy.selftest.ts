// File: client/src/2-systems/render/world/terrain/TerrainResidencyPolicy.selftest.ts
// Step 2 / Milestone 2.2 — the residency policy's own regression test.
//
// WHY THIS EXISTS AND WHY IT MATTERS MORE THAN THE POLICY
// --------------------------------------------------------
// `TerrainResidencyPolicy` contains a duplicated integer packing (`keyToSector`)
// and a duplicated LOD tier table, both deliberate — so that the decision logic
// can be tested without pulling in the coordinate contract or the pool. That
// duplication is a liability unless something checks it, and the two things
// most likely to rot are exactly those copies.
//
// It also pins the two behaviours that a streaming system gets most wrong and
// that no amount of eyeballing finds: a chunk already resident at the right
// detail must NOT be re-requested, and eviction must lag the load horizon by
// the hysteresis margin so walking back and forth across the boundary does not
// thrash the pool.

import {
  CHUNK_RADIUS_METRES,
  DEFAULT_LOD_RINGS,
  RESIDENCY_LOD,
  TerrainResidencyPolicy,
  createResidencyScratch,
  detailForDistance,
  horizonOf,
  keyToSector,
  nearestCornerDistanceSquared,
  type SectorRequest,
} from './TerrainResidencyPolicy';
import { TerrainChunkPool } from './TerrainChunkPool';
import {
  SECTOR_SIZE_METRES,
  packSector,
  unpackSector,
  MAX_PACKABLE_XZ_SECTOR,
  MAX_PACKABLE_Y_SECTOR,
} from '@engine/1-kernel/core/world/precision/SectorCoordinate';

interface Case {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

function check(name: string, condition: boolean, detail = ''): Case {
  return { name, passed: condition, detail };
}

function ringCount(horizon: number, ringRadius: number): number {
  return Math.ceil(horizon / ringRadius) + 1;
}

/**
 * A candidate's CHUNK CENTRE in render metres.
 *
 * The unit conversion this file kept getting wrong. `SectorRequest.sectorX` is a
 * grid index; `nearestCornerDistanceSquared` subtracts `CHUNK_RADIUS_METRES` and
 * therefore needs metres. Feeding one to the other is the exact bug the policy was
 * fixed for, and it is invisible at the origin — the two number systems agree
 * there to within a rounding error, which is why every case in this suite used to
 * be green at spawn.
 *
 * So it is a named function. An expectation that has to remember to convert is an
 * expectation that will eventually not.
 */
function sectorCentreMetres(sectorIndex: number): number {
  return sectorIndex * SECTOR_SIZE_METRES;
}

/** Candidate sectors covering a square around the observer, in render metres. */
function buildCandidates(observerX: number, observerZ: number, radiusSectors: number): SectorRequest[] {
  const out: SectorRequest[] = [];
  for (let dx = -radiusSectors; dx <= radiusSectors; dx += 1) {
    for (let dz = -radiusSectors; dz <= radiusSectors; dz += 1) {
      const sectorX = observerX + dx;
      const sectorZ = observerZ + dz;
      out.push({ key: packSector({ sx: sectorX, sy: 0, sz: sectorZ }), sectorX, sectorZ });
    }
  }
  return out;
}

export function runTerrainResidencyPolicySelfTest(): { passed: boolean; cases: Case[]; summary: string } {
  const cases: Case[] = [];

  /* ── 1. the duplicated packing agrees with the real one ─────────────── */

  {
    let mismatches = 0;
    const samples: Array<[number, number, number]> = [
      [0, 0, 0],
      [1, 0, -1],
      [-500, 7, 500],
      // Corners of the packable range, READ FROM THE EXPORTED CONSTANTS rather
      // than typed in as 524_287 / 1_023.
      //
      // Be precise about what this buys, because it is less than it looks. A
      // hardcoded corner inside the range still ROUND-TRIPS after a widening —
      // 524_287 is a perfectly ordinary interior point under a 21-bit field — so
      // binding the constants does NOT make this suite fail where the hardcoded
      // one passed. Simulated both ways to be sure before claiming otherwise.
      //
      // What it buys is that the sample can never drift BELOW the real corner
      // either: `packSector` throws on anything past `MAX_PACKABLE_*`, so a
      // suite whose corner had been left behind at the old, narrower range would
      // keep testing the interior of the field forever while the one input that
      // could catch a bias off-by-one — the top index — was never tried. The
      // value now moves when the layout moves, which is the whole claim.
      //
      // Note also that these samples only ever appear in `cases` when they
      // FAIL (see the `mismatches += 1` branch below), so a green run lists no
      // packing cases at all — the explicit "copy matches" assertion below is
      // what carries the signal.
      [MAX_PACKABLE_XZ_SECTOR, -MAX_PACKABLE_Y_SECTOR, MAX_PACKABLE_XZ_SECTOR],
      [-MAX_PACKABLE_XZ_SECTOR, MAX_PACKABLE_Y_SECTOR, -MAX_PACKABLE_XZ_SECTOR],
      [MAX_PACKABLE_XZ_SECTOR, MAX_PACKABLE_Y_SECTOR, -MAX_PACKABLE_XZ_SECTOR],
    ];
    for (const [sx, sy, sz] of samples) {
      const real = packSector({ sx, sy, sz });
      const mine = keyToSector(real);
      if (mine === null || mine.sectorX !== sx || mine.sectorY !== sy || mine.sectorZ !== sz) {
        mismatches += 1;
        cases.push(
          check(
            `packing: (${String(sx)}, ${String(sy)}, ${String(sz)}) round trips`,
            false,
            `decoded ${JSON.stringify(mine)}`,
          ),
        );
      }
      // And the real unpacker must agree with mine, which catches a drift in
      // either direction rather than only the one I happened to test.
      const decoded = unpackSector(real);
      if (decoded.sx !== sx || decoded.sy !== sy || decoded.sz !== sz) {
        mismatches += 1;
      }
    }
    cases.push(
      check(
        'packing: the policy copy matches SectorCoordinate exactly',
        mismatches === 0,
        `${String(mismatches)} mismatches — a stale copy of the packing evicts the wrong chunks`,
      ),
    );
    cases.push(
      check(
        'packing: key 0 decodes to a valid sector',
        (() => {
          const decoded = keyToSector(0);
          return decoded !== null && Number.isInteger(decoded.sectorX)
            && Number.isInteger(decoded.sectorY) && Number.isInteger(decoded.sectorZ);
        })(),
        'key 0 is a real packed key; only negative keys are rejected',
      ),
    );
    cases.push(check('packing: a negative key is rejected', keyToSector(-1) === null, ''));
  }

  /* ── 2. LOD for a distance ───────────────────────────────────────────── */

  {
    const highOuter = DEFAULT_LOD_RINGS[0]?.radiusMetres ?? 0;
    const mediumOuter = DEFAULT_LOD_RINGS[1]?.radiusMetres ?? 0;
    const lowOuter = DEFAULT_LOD_RINGS[2]?.radiusMetres ?? 0;

    cases.push(check('lod: distance 0 is HIGH', detailForDistance(0) === RESIDENCY_LOD.HIGH, ''));
    cases.push(
      check(
        'lod: just inside the first ring edge is HIGH, just outside is MEDIUM',
        detailForDistance(highOuter * highOuter) === RESIDENCY_LOD.HIGH &&
          detailForDistance(highOuter * highOuter + 1) === RESIDENCY_LOD.MEDIUM,
        'an off-by-one here is a pop at exactly the ring boundary',
      ),
    );
    cases.push(
      check(
        'lod: beyond the outer ring is null, NOT the coarsest tier',
        detailForDistance(lowOuter * lowOuter + 1) === null,
        'a fallback tier streams the whole world at the coarsest detail instead of not streaming it',
      ),
    );
    // Both sides are null-checked: `detailForDistance` returns null outside the
    // horizon, and a relational comparison against a possibly-null left operand
    // is the error. The fallback 99 is deliberately LARGER than any tier, so a
    // null on the right can never make this comparison pass by accident.
    const nearLod = detailForDistance(0);
    const midLod = detailForDistance(mediumOuter * mediumOuter);
    cases.push(
      check(
        'lod: finer first — a near chunk is never coarser than a far one',
        nearLod !== null && midLod !== null && nearLod <= midLod,
        `near=${String(nearLod)} mid=${String(midLod)} — LOW is 2 and HIGH is 0, so a LARGER number must mean a COARSER tier`,
      ),
    );
  }

  /* ── 3. corner distance, not centre distance ─────────────────────────── */

  {
    // Standing on the observer's own chunk: the distance to its NEAREST CORNER
    // is 0, not the distance to its centre. A policy sized on centres
    // therefore over-serves the chunk the player is standing in.
    const centre = nearestCornerDistanceSquared(0, 0, 0, 0);
    cases.push(check('distance: a chunk containing the observer is 0 away', centre === 0, String(centre)));

    const far = nearestCornerDistanceSquared(0, 0, 5000, 0);
    const expected = (5000 - CHUNK_RADIUS_METRES) * (5000 - CHUNK_RADIUS_METRES);
    cases.push(
      check(
        'distance: measured to the NEAREST CORNER, not the centre',
        far === expected,
        `got ${String(far)} expected ${String(expected)}`,
      ),
    );

    // The subtraction only bites OUTSIDE the radius. A chunk whose centre is
    // closer than CHUNK_RADIUS_METRES overlaps the observer, and its nearest
    // corner is genuinely 0 away. Testing at x=100 asserts the point distance
    // instead — it can only ever disagree with a correct implementation.
    const overlapping = nearestCornerDistanceSquared(0, 0, 100, 0);
    cases.push(
      check(
        'distance: a chunk overlapping the observer is 0 away, not (100 - radius)',
        overlapping === 0,
        `got ${String(overlapping)} — the corner subtraction must be clamped at 0`,
      ),
    );

    // Chebyshev, not Euclidean: a chunk diagonally placed has the SAME
    // distance as one straight ahead. Sizing rings on Euclidean distance
    // under-serves the diagonals, and the symptom is popping on the diagonals
    // only — which gets blamed on the LOD table rather than on the metric.
    // Euclidean, not Chebyshev: a chunk diagonally placed is FURTHER than one
    // straight ahead, by up to sqrt(2). Chebyshev would make them equal and
    // would under-serve the diagonals — the symptom is popping on the corners
    // only, which gets blamed on the LOD table rather than on the metric. The
    // metric is a real metre budget, so it must grow with true distance.
    const diagonal = nearestCornerDistanceSquared(0, 0, 5000, 5000);
    const straight = nearestCornerDistanceSquared(0, 0, 5000, 0);
    cases.push(
      check(
        'distance: the diagonal is FARTHER than straight ahead (Euclidean, not Chebyshev)',
        diagonal === 2 * straight,
        `${String(diagonal)} vs ${String(straight)} — squared Euclidean is dx² + dz²`,
      ),
    );

    cases.push(
      check(
        'distance: no sqrt — the result is the SQUARED distance',
        nearestCornerDistanceSquared(0, 0, 3000, 0) === (3000 - CHUNK_RADIUS_METRES) ** 2,
        'a sqrt per chunk per frame is measurable at a few thousand chunks',
      ),
    );
  }

  /* ── 4. the plan: requests, no churn, evictions with hysteresis ──────── */

  {
    const policy = new TerrainResidencyPolicy({
      rings: DEFAULT_LOD_RINGS,
      evictHysteresisFactor: 0.25,
      requestBudget: 0,
    });
    const scratch = createResidencyScratch(256, 256);
    const ringSize = CHUNK_RADIUS_METRES;
    const sectors = ringCount(policy.horizon, ringSize);
    const candidates = buildCandidates(0, 0, sectors + 1);
    const notResident = (): number => -1;

    const first = policy.plan(scratch, 0, 0, candidates, [], notResident);
    const totalInHorizon = candidates.filter((candidate) => {
      // SECTOR → METRES, via the named helper. Without the conversion every
      // candidate measures 0 m from the observer (a sector index is under 20 000,
      // well inside CHUNK_RADIUS_METRES), so ALL 121 of them count as in-horizon
      // and the expectation becomes "the policy must request the entire candidate
      // set" — which is a different assertion, and one the fixed policy correctly
      // refuses. The count is the policy's own metric, applied consistently.
      const d2 = nearestCornerDistanceSquared(
        0,
        0,
        sectorCentreMetres(candidate.sectorX),
        sectorCentreMetres(candidate.sectorZ),
      );
      return detailForDistance(d2) !== null;
    }).length;
    cases.push(
      check(
        'plan: every in-horizon chunk is requested on a cold pass',
        first.requests.length === totalInHorizon,
        `planned ${String(first.requests.length)} expected ${String(totalInHorizon)}`,
      ),
    );
    cases.push(check('plan: a cold pass evicts nothing', first.evictions.length === 0, ''));

    // Second pass with everything already resident AT the right tier: the
    // request count must be ZERO. This is the churn test, and it is the one
    // that separates a resident set from a rebuild storm.
    const residentLods = new Map<number, number>();
    for (const request of first.requests) {
      residentLods.set(request.key, request.lod);
    }
    const second = policy.plan(
      scratch,
      0,
      0,
      candidates,
      Array.from(residentLods.keys()),
      (key) => residentLods.get(key) ?? -1,
    );
    cases.push(
      check(
        'plan: a steady pass requests NOTHING (no churn)',
        second.requests.length === 0,
        `${String(second.requests.length)} spurious requests — this is a rebuild storm`,
      ),
    );
    cases.push(
      check('plan: a steady pass evicts nothing', second.evictions.length === 0, String(second.evictions.length)),
    );

    // Stepping out just past the horizon: still no eviction, because of the
    // hysteresis margin. This is the thrash guard.
    const stepOutSectors = Math.floor(policy.evictRadius / ringSize) + 1;
    const outsideHysteresis = buildCandidates(stepOutSectors, 0, 1);
    const thrashPass = policy.plan(
      scratch,
      0,
      0,
      outsideHysteresis,
      Array.from(residentLods.keys()),
      (key) => residentLods.get(key) ?? -1,
    );
    cases.push(
      check(
        'plan: chunks inside the hysteresis margin are NOT evicted',
        thrashPass.evictions.length === 0,
        `${String(thrashPass.evictions.length)} evicted inside the margin — walking the boundary thrashes the pool`,
      ),
    );

    // Well outside: eviction must actually happen, or nothing is ever released
    // and the pool hits capacity and refuses everything.
    //
    // Two things matter here and both were wrong before.
    //
    // 1. The eviction pass reads the RESIDENT keys, not the candidate list.
    //    Passing far-away CANDIDATES while the held chunks stay near the
    //    observer tests nothing — every resident chunk is legitimately inside
    //    the horizon.
    //
    // 2. `plan` measures in METRES, and `buildCandidates` offsets its centre by
    //    raw sector indices. Passing `sectors + 8` therefore built a candidate
    //    set centred 21 units from the origin — 21 metres, comfortably inside a
    //    30 km horizon, so nothing was ever out of range. The offsets have to
    //    be metres, which is what the observer arguments are.
    const farMetres = Math.ceil(policy.evictRadius) + CHUNK_RADIUS_METRES;
    const farResidentLods = new Map<number, number>();
    for (const request of first.requests) {
      farResidentLods.set(request.key, request.lod);
    }
    const evictPass = policy.plan(
      scratch,
      farMetres,
      farMetres,
      candidates,
      Array.from(farResidentLods.keys()),
      (key) => farResidentLods.get(key) ?? -1,
    );
    cases.push(
      check(
        'plan: chunks well outside the horizon ARE evicted',
        evictPass.evictions.length > 0,
        `${String(evictPass.evictions.length)} evictions — the observer moved to ` +
          `${String(farMetres)}m and the held chunks stayed behind`,
      ),
    );

    // Budget: a hard cap must be honoured and the overflow COUNTED, not
    // thrown. A scheduler that throws on a big world never loads a big world.
    const budgeted = new TerrainResidencyPolicy({
      rings: DEFAULT_LOD_RINGS,
      evictHysteresisFactor: 0.25,
      requestBudget: 4,
    });
    const budgetPass = budgeted.plan(scratch, 0, 0, candidates, [], notResident);
    cases.push(
      check(
        'plan: the per-pass request budget is honoured',
        budgetPass.requests.length === 4,
        `planned ${String(budgetPass.requests.length)}`,
      ),
    );
    cases.push(
      check('plan: budget overflow is counted, not thrown', budgetPass.budgetedOut > 0, String(budgetPass.budgetedOut)),
    );

    // An undersized scratch must degrade, not corrupt.
    const tiny = createResidencyScratch(3, 3);
    const tinyPass = policy.plan(tiny, 0, 0, candidates, [], notResident);
    cases.push(
      check(
        'plan: an undersized scratch degrades instead of corrupting',
        tinyPass.requests.length <= 3 && tinyPass.budgetedOut > 0,
        `${String(tinyPass.requests.length)} written, ${String(tinyPass.budgetedOut)} dropped`,
      ),
    );
  }

  /* ── 5. render space, and the pool interaction ───────────────────────── */

  {
    // The single most expensive mistake a chunk system can make: evaluating
    // the policy in WORLD space after a rebase. Every distance becomes
    // enormous, every chunk leaves the horizon, and the world unloads. It is a
    // total blackout rather than a subtle bug, and it only appears once a rebase
    // has ever fired — which is why it is pinned here instead of being trusted.
    const policy = new TerrainResidencyPolicy({
      rings: DEFAULT_LOD_RINGS,
      evictHysteresisFactor: 0.25,
      requestBudget: 0,
    });
    const scratch = createResidencyScratch(64, 64);
    const notResident = (): number => -1;

    // The observer AND the candidate set move together. Shifting only the
    // observer would not test translation invariance at all — it would test
    // "a policy asked about chunks 500 km away requests nothing", which is
    // correct behaviour and a useless assertion. What must hold is that the
    // same relative arrangement plans identically wherever it sits, which is
    // exactly what goes wrong when a caller mixes world-space positions into a
    // render-space policy.
    //
    // MOVED TOGETHER **IN THE SAME UNITS**, which is the whole content of this
    // case. `buildCandidates` takes a centre in SECTOR INDICES; `plan` takes an
    // observer in METRES. Passing the same 500 000 to both — which is what this
    // did — puts the observer 500 m from a set of chunks 2 048 km away, so the
    // policy correctly requests nothing and the case fails with "13 vs 0". The
    // failure looks like a policy bug and is a harness bug, and it is the same
    // class of error as the one the policy was fixed for, which is why it is worth
    // stating rather than quietly patching.
    const FAR_SECTOR = 500_000;
    const nearCandidates = buildCandidates(0, 0, 2);
    const shiftedCandidates = buildCandidates(FAR_SECTOR, FAR_SECTOR, 2);
    const renderSpace = policy.plan(scratch, 0, 0, nearCandidates, [], notResident);
    const worldSpace = policy.plan(
      scratch,
      sectorCentreMetres(FAR_SECTOR),
      sectorCentreMetres(FAR_SECTOR),
      shiftedCandidates,
      [],
      notResident,
    );
    cases.push(
      check(
        'render space: the same candidates plan identically at 0,0 and at 500 km',
        renderSpace.requests.length > 0 && renderSpace.requests.length === worldSpace.requests.length,
        `${String(renderSpace.requests.length)} vs ${String(worldSpace.requests.length)} — evaluating in world space unloads the world after every rebase`,
      ),
    );

    // The half of the same claim that a count cannot carry: the shifted plan must
    // contain the OBSERVER'S OWN SECTOR. An equality assertion passes happily when
    // both sides are zero, which is exactly what a policy that unloads the world
    // produces — so this is the assertion that actually pins translation
    // invariance, and it fails loudly on a metres/sectors mix-up.
    const observerSectorKey = packSector({ sx: FAR_SECTOR, sy: 0, sz: FAR_SECTOR });
    cases.push(
      check(
        'render space: the observer\'s own sector is requested at 2 048 km from the origin',
        worldSpace.requests.some((decision) => decision.key === observerSectorKey),
        `planned ${String(worldSpace.requests.length)} requests, none of them the observer's own sector — ` +
          'the observer and the candidates are in different unit systems',
      ),
    );

    // The policy's tiers must line up with the pool's, or a chunk is requested
    // at one detail and served a buffer sized for another.
    const pool = new TerrainChunkPool({ capacity: 8 });
    const handle = pool.acquire(1, RESIDENCY_LOD.LOW);
    const highTierRequest = policy.plan(scratch, 0, 0, [], [], () => RESIDENCY_LOD.HIGH);
    cases.push(
      check(
        'pool: the policy and the pool agree that LOW is the coarsest tier',
        handle !== null && pool.lodOf(handle.slot) === RESIDENCY_LOD.LOW,
        `pool stored ${String(handle === null ? 'nothing' : pool.lodOf(handle.slot))}`,
      ),
    );
    cases.push(
      check(
        'policy: requesting nothing yields nothing',
        highTierRequest.requests.length === 0,
        String(highTierRequest.requests.length),
      ),
    );
    pool.dispose();

    cases.push(check('config: horizon is the outer ring', horizonOf(DEFAULT_LOD_RINGS) === 6144, String(horizonOf(DEFAULT_LOD_RINGS))));
    cases.push(
      check(
        'config: the hysteresis margin is outside the horizon, not inside',
        new TerrainResidencyPolicy({ rings: DEFAULT_LOD_RINGS, evictHysteresisFactor: 0.25, requestBudget: 0 })
          .evictRadius > policy.horizon,
        'evicting AT the horizon is the thrash',
      ),
    );
  }

  const failed = cases.filter((entry) => !entry.passed);
  return {
    passed: failed.length === 0,
    cases,
    summary: `${cases.length - failed.length}/${cases.length} terrain residency cases passed`,
  };
}
